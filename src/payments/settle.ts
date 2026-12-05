import { and, eq, sql } from 'drizzle-orm'
import { businesses, invoices, paymentIntents, payments } from '../db/schema'
import { resolveBusinessIdByPaymentReference, withTenant } from '../db/tenant/client'
import { verifyTransaction, type VerifiedTransaction } from './paystack'

/**
 * Turning a settled payment into one that the invoice agrees with.
 *
 * The webhook is unauthenticated, so its claim is checked three ways before a row is
 * written, and each check exists because of a specific way this goes wrong:
 *
 *   1. **Signature** (`verifyWebhookSignature`, in the route). Proves the request came
 *      from Paystack. A replay of a real event passes this, which is why there is a
 *      second check.
 *   2. **The provider is asked again** (`verifyTransaction`). The event's amount and
 *      status are not trusted; Paystack's own answer is. An event that claims a
 *      payment the provider has no record of writes nothing.
 *   3. **The tenant is checked against the transaction.** The reference resolves to a
 *      tenant; the verified transaction's subaccount must be that tenant's. This is
 *      the check that stops a reference being reused against the wrong merchant.
 *
 * Idempotency is a unique index, not a flag: `payments.provider_reference` is unique
 * when present, so 100 deliveries of the same event insert once and the other 99 are
 * recognised as already applied.
 */

export type SettleOutcome =
  | 'credited'
  | 'duplicate'
  | 'ignored'
  | 'unresolved'
  | 'mismatch'

export interface SettleResult {
  outcome: SettleOutcome
  reason?: string
  businessId?: string
  invoiceId?: string
}

/**
 * Applies a verified transaction to its invoice. `tenantSubaccountCode` is the
 * tenant's own Paystack subaccount — null in a development environment where the
 * platform account charges directly.
 */
export async function settleVerifiedTransaction(
  businessId: string,
  transaction: VerifiedTransaction,
  tenantSubaccountCode: string | null,
): Promise<SettleResult> {
  if (transaction.status !== 'success') {
    return { outcome: 'ignored', businessId, reason: `status ${transaction.status}` }
  }

  return withTenant(businessId, async (tx) => {
    const [intent] = await tx
      .select({
        id: paymentIntents.id,
        invoiceId: paymentIntents.invoiceId,
        amount: paymentIntents.amount,
        currency: paymentIntents.currency,
        status: paymentIntents.status,
      })
      .from(paymentIntents)
      .where(
        and(
          eq(paymentIntents.businessId, businessId),
          eq(paymentIntents.reference, transaction.reference),
        ),
      )
      .limit(1)

    if (!intent) {
      return { outcome: 'unresolved' as const, businessId, reason: 'no such reference for this tenant' }
    }

    // The third check. A subaccount configured on the tenant must match what settled;
    // when the tenant has none, there is nothing to compare and the reference and
    // signature checks are what stand between us and a misdirected payment.
    if (tenantSubaccountCode && transaction.subaccountCode !== tenantSubaccountCode) {
      return {
        outcome: 'mismatch' as const,
        businessId,
        invoiceId: intent.invoiceId,
        reason: 'transaction subaccount is not this tenant’s',
      }
    }

    if (transaction.amountKobo !== intent.amount) {
      // Pay what was asked for, not a different amount that happens to share a
      // reference. Partial payments need their own intent; this is not one.
      return {
        outcome: 'mismatch' as const,
        businessId,
        invoiceId: intent.invoiceId,
        reason: `amount ${transaction.amountKobo} ≠ intent ${intent.amount}`,
      }
    }

    if (transaction.currency !== intent.currency) {
      return {
        outcome: 'mismatch' as const,
        businessId,
        invoiceId: intent.invoiceId,
        reason: `currency ${transaction.currency} ≠ ${intent.currency}`,
      }
    }

    if (intent.status === 'succeeded') {
      return { outcome: 'duplicate', businessId, invoiceId: intent.invoiceId }
    }

    const inserted = await tx
      .insert(payments)
      .values({
        businessId,
        invoiceId: intent.invoiceId,
        amount: transaction.amountKobo,
        currency: transaction.currency,
        method: 'link',
        status: 'succeeded',
        providerReference: transaction.transactionId ?? transaction.reference,
        paidAt: transaction.paidAt ? new Date(transaction.paidAt) : new Date(),
        rawPayload: transaction.raw as Record<string, unknown>,
      })
      // The unique index is the lock: a concurrent second delivery loses here and the
      // invoice update below never runs twice.
      .onConflictDoNothing({ target: payments.providerReference })
      .returning({ id: payments.id })

    if (inserted.length === 0) {
      return { outcome: 'duplicate', businessId, invoiceId: intent.invoiceId }
    }

    await tx
      .update(paymentIntents)
      .set({ status: 'succeeded' })
      .where(and(eq(paymentIntents.businessId, businessId), eq(paymentIntents.id, intent.id)))

    // `amount_paid` is the sum of succeeded payments, recomputed rather than
    // incremented: an increment that runs twice is a wrong balance that nothing
    // notices, and this cannot drift.
    const [totals] = await tx
      .select({
        paid: sql<number>`coalesce(sum(${payments.amount}), 0)::bigint`,
      })
      .from(payments)
      .where(
        and(
          eq(payments.businessId, businessId),
          eq(payments.invoiceId, intent.invoiceId),
          eq(payments.status, 'succeeded'),
        ),
      )

    const [invoice] = await tx
      .select({ total: invoices.total })
      .from(invoices)
      .where(and(eq(invoices.businessId, businessId), eq(invoices.id, intent.invoiceId)))
      .limit(1)

    if (!invoice) {
      return { outcome: 'unresolved' as const, businessId, reason: 'invoice is gone' }
    }

    const paid = Number(totals?.paid ?? 0)
    await tx
      .update(invoices)
      .set({
        amountPaid: paid,
        status: paid >= invoice.total ? 'paid' : 'partially_paid',
        updatedAt: new Date(),
      })
      .where(and(eq(invoices.businessId, businessId), eq(invoices.id, intent.invoiceId)))

    return { outcome: 'credited', businessId, invoiceId: intent.invoiceId }
  })
}

/**
 * The whole webhook path after the signature check: resolve the tenant, ask Paystack
 * what actually happened, then settle. Kept here rather than in the route so it can
 * be reasoned about (and tested) without HTTP.
 */
export async function settleWebhookTransaction(
  reference: string,
  secrets: { secretKey: string; paystackBaseUrl?: string },
): Promise<SettleResult> {
  const businessId = await resolveBusinessIdByPaymentReference(reference)
  if (!businessId) {
    return { outcome: 'unresolved', reason: 'reference does not belong to any tenant' }
  }

  const transaction = await verifyTransaction(secrets.secretKey, reference, secrets.paystackBaseUrl)
  if (!transaction) {
    return { outcome: 'unresolved', businessId, reason: 'Paystack has no such transaction' }
  }

  const tenantSubaccount = await withTenant(businessId, async (tx) => {
    const [row] = await tx
      .select({ code: businesses.paystackSubaccountCode })
      .from(businesses)
      .where(eq(businesses.id, businessId))
      .limit(1)
    return row?.code ?? null
  })

  return settleVerifiedTransaction(businessId, transaction, tenantSubaccount)
}
