import { and, eq, sql } from 'drizzle-orm'
import { businesses, customers, invoiceItems, invoices, paymentIntents } from '../db/schema'
import { withTenant } from '../db/tenant/client'
import { resolveBusinessIdByPublicToken } from '../db/tenant/public-invoice'
import { initializeTransaction, newPaymentReference } from './paystack'

/**
 * "Pay this invoice", for a customer who is not signed in.
 *
 * The browser supplies only the public token and, optionally, an email. Everything
 * that decides what is charged — the tenant, the invoice, the amount, the subaccount —
 * is resolved on the server, in that order:
 *
 *   token → business_id (narrow platform read)
 *         → invoice, inside the tenant transaction (RLS)
 *         → a payment intent row, which is what the webhook will look itself up by
 *         → Paystack initialise
 *
 * The intent is written *before* Paystack is called, and a failure to initialise is
 * recorded on it as `failed`. That ordering is what makes a stale link safe: an intent
 * that never got a URL is visibly failed, rather than an orphan reference that a
 * webhook would later fail to resolve.
 */

export type CheckoutErrorCode =
  | 'not_found'
  | 'not_payable'
  | 'already_paid'
  | 'no_email'
  | 'provider_unavailable'
  | 'in_progress'

export class CheckoutError extends Error {
  constructor(
    readonly code: CheckoutErrorCode,
    message: string,
    readonly status: number,
  ) {
    super(message)
    this.name = 'CheckoutError'
  }
}

export interface CheckoutInput {
  token: string
  /** Optional override for the invoice's customer email; required if neither has one. */
  email?: string | null
  secretKey: string
  /** Where Paystack sends the customer after the transaction. */
  callbackUrl: string
  paystackBaseUrl?: string
}

export interface CheckoutResult {
  authorizationUrl: string
  reference: string
}

/** Statuses that mean "do not take money for this". */
const CLOSED = new Set(['draft', 'void'])

export async function startCheckout(input: CheckoutInput): Promise<CheckoutResult> {
  const businessId = await resolveBusinessIdByPublicToken(input.token)
  if (!businessId) {
    throw new CheckoutError('not_found', 'This invoice link is not valid.', 404)
  }

  const outcome = await withTenant(businessId, async (tx) => {
    const [invoice] = await tx
      .select({
        id: invoices.id,
        status: invoices.status,
        total: invoices.total,
        amountPaid: invoices.amountPaid,
        currency: invoices.currency,
        subaccountCode: businesses.paystackSubaccountCode,
        customerEmail: customers.email,
      })
      .from(invoices)
      .innerJoin(businesses, eq(businesses.id, invoices.businessId))
      .innerJoin(
        customers,
        and(eq(customers.id, invoices.customerId), eq(customers.businessId, invoices.businessId)),
      )
      .where(and(eq(invoices.businessId, businessId), eq(invoices.publicToken, input.token)))
      .limit(1)

    if (!invoice) return { kind: 'missing' as const }

    const outstanding = invoice.total - invoice.amountPaid
    if (outstanding <= 0 || invoice.status === 'paid') {
      throw new CheckoutError('already_paid', 'This invoice has already been paid.', 409)
    }
    if (CLOSED.has(invoice.status)) {
      throw new CheckoutError('not_payable', 'This invoice is not open for payment.', 409)
    }

    const email = (input.email ?? invoice.customerEmail ?? '').trim().toLowerCase()
    if (!email.includes('@')) {
      throw new CheckoutError(
        'no_email',
        'Enter an email address so Paystack can send the receipt.',
        400,
      )
    }

    // At most one live intent per invoice (`payment_intents_one_live_uq`). A second
    // Pay click is answered with the first link rather than racing it, because two
    // live references for one invoice is how the same money gets recorded twice.
    const [live] = await tx
      .select({ reference: paymentIntents.reference, url: paymentIntents.authorizationUrl })
      .from(paymentIntents)
      .where(
        and(
          eq(paymentIntents.businessId, businessId),
          eq(paymentIntents.invoiceId, invoice.id),
          eq(paymentIntents.status, 'pending'),
          sql`${paymentIntents.supersededAt} is null`,
        ),
      )
      .limit(1)

    if (live?.url) {
      return { kind: 'reuse' as const, url: live.url, reference: live.reference }
    }

    const reference = newPaymentReference()
    const [intent] = await tx
      .insert(paymentIntents)
      .values({
        businessId,
        invoiceId: invoice.id,
        reference,
        // The outstanding balance, which is the total while unpaid and the remainder
        // after a partial payment.
        amount: outstanding,
        currency: invoice.currency,
        status: 'pending',
      })
      .returning({ id: paymentIntents.id })

    // A line-item description makes the Paystack receipt recognisable to the customer.
    const items = await tx
      .select({ description: invoiceItems.description })
      .from(invoiceItems)
      .where(eq(invoiceItems.invoiceId, invoice.id))
      .orderBy(invoiceItems.position)
      .limit(1)

    return {
      kind: 'new' as const,
      intentId: intent?.id ?? null,
      reference,
      amount: outstanding,
      currency: invoice.currency,
      subaccountCode: invoice.subaccountCode,
      email,
      subject: items[0]?.description ?? null,
    }
  })

  if (outcome.kind === 'missing') {
    throw new CheckoutError('not_found', 'This invoice link is not valid.', 404)
  }
  if (outcome.kind === 'reuse') {
    return { authorizationUrl: outcome.url, reference: outcome.reference }
  }

  try {
    const initialized = await initializeTransaction({
      secretKey: input.secretKey,
      baseUrl: input.paystackBaseUrl,
      email: outcome.email,
      amountKobo: outcome.amount,
      reference: outcome.reference,
      callbackUrl: input.callbackUrl,
      subaccountCode: outcome.subaccountCode,
      metadata: { reference: outcome.reference, description: outcome.subject },
    })

    await withTenant(businessId, (tx) =>
      tx
        .update(paymentIntents)
        .set({ authorizationUrl: initialized.authorizationUrl })
        .where(
          and(
            eq(paymentIntents.businessId, businessId),
            eq(paymentIntents.reference, outcome.reference),
          ),
        ),
    )

    return { authorizationUrl: initialized.authorizationUrl, reference: outcome.reference }
  } catch {
    // The intent stays, marked failed: an operator can see that a customer tried and
    // the provider refused, which an absent row would hide.
    await withTenant(businessId, (tx) =>
      tx
        .update(paymentIntents)
        .set({ status: 'failed' })
        .where(
          and(
            eq(paymentIntents.businessId, businessId),
            eq(paymentIntents.reference, outcome.reference),
          ),
        ),
    ).catch(() => undefined)

    throw new CheckoutError(
      'provider_unavailable',
      'Payments are temporarily unavailable. Try again in a moment.',
      503,
    )
  }
}
