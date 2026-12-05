import { and, eq } from 'drizzle-orm'
import { invoices, payments } from '../db/schema'
import { withTenant } from '../db/tenant/client'
import { recomputeInvoiceAmountPaid } from './amounts'

/**
 * Money that arrived outside Paystack: cash, or a bank transfer the customer made
 * directly.
 *
 * This is the path that makes the tracker useful on day one, before every customer is
 * paying through a link — and it is also the path with no third party to check the
 * claim. Two things follow from that:
 *
 *   - **`method` is `cash` or `transfer` only.** `link` is reserved for a payment the
 *     webhook settled, and the schema refuses a `link` payment without a provider
 *     reference precisely so a hand-entered row cannot masquerade as one.
 *   - **`recorded_by_user_id` is always written.** A manual payment is an assertion by
 *     a person, so the row says which person.
 *
 * Two deliberate limits:
 *
 *   - **No overpayment.** Paying more than the outstanding balance is far more often a
 *     typo (an extra zero, a stale balance in an open tab) than a real prepayment, and
 *     once recorded it silently distorts receivables. Refusing it costs a retry;
 *     accepting it costs a reconciliation.
 *   - **No manual payment against a void or draft invoice.** A void invoice is not owed,
 *     and a draft has not been issued, so money against either is money with nowhere
 *     to belong.
 */

export type ManualPaymentMethod = 'cash' | 'transfer'

export type ManualPaymentErrorCode =
  | 'not_found'
  | 'invalid'
  | 'closed'
  | 'overpaid'

export class ManualPaymentError extends Error {
  constructor(
    readonly code: ManualPaymentErrorCode,
    message: string,
    readonly status: number,
  ) {
    super(message)
    this.name = 'ManualPaymentError'
  }
}

export interface ManualPaymentInput {
  method: ManualPaymentMethod
  /** Minor units (kobo). Always a positive integer. */
  amountKobo: number
  paidAt?: Date | null
  /** Free text an accountant would want beside the row: a teller slip number, say. */
  note?: string | null
}

export interface ManualPaymentResult {
  paymentId: string
  amountPaid: number
  total: number
  status: 'paid' | 'partially_paid'
}

const CLOSED = new Set(['void', 'draft'])

export async function recordManualPayment(
  businessId: string,
  userId: string,
  invoiceId: string,
  input: ManualPaymentInput,
): Promise<ManualPaymentResult> {
  if (input.method !== 'cash' && input.method !== 'transfer') {
    throw new ManualPaymentError('invalid', 'A manual payment is cash or a transfer.', 400)
  }
  if (!Number.isSafeInteger(input.amountKobo) || input.amountKobo <= 0) {
    throw new ManualPaymentError('invalid', 'Enter an amount greater than zero.', 400)
  }

  // A payment dated in the future is a typo, and it would sit in "paid" before it
  // happened. Allow a small window for a clock that is a minute fast.
  const paidAt = input.paidAt ?? new Date()
  if (Number.isNaN(paidAt.getTime())) {
    throw new ManualPaymentError('invalid', 'That is not a real date.', 400)
  }
  if (paidAt.getTime() > Date.now() + 24 * 60 * 60 * 1000) {
    throw new ManualPaymentError('invalid', 'A payment cannot be dated in the future.', 400)
  }

  return withTenant(
    businessId,
    async (tx) => {
      // Lock the invoice for the duration: two people entering the same transfer at
      // once would otherwise both read the same outstanding balance and both pass the
      // overpayment check. The row lock serialises them, and the second sees the first.
      const [invoice] = await tx
        .select({
          id: invoices.id,
          status: invoices.status,
          total: invoices.total,
          amountPaid: invoices.amountPaid,
          currency: invoices.currency,
        })
        .from(invoices)
        .where(and(eq(invoices.businessId, businessId), eq(invoices.id, invoiceId)))
        .limit(1)
        .for('update')

      if (!invoice) {
        throw new ManualPaymentError('not_found', 'No such invoice.', 404)
      }
      if (CLOSED.has(invoice.status)) {
        throw new ManualPaymentError(
          'closed',
          'This invoice is not open for payment.',
          409,
        )
      }

      const outstanding = invoice.total - invoice.amountPaid
      if (outstanding <= 0) {
        throw new ManualPaymentError('closed', 'This invoice is already paid in full.', 409)
      }
      if (input.amountKobo > outstanding) {
        throw new ManualPaymentError(
          'overpaid',
          `That is more than the ${formatMinor(outstanding, invoice.currency)} outstanding.`,
          400,
        )
      }

      const [payment] = await tx
        .insert(payments)
        .values({
          businessId,
          invoiceId: invoice.id,
          amount: input.amountKobo,
          currency: invoice.currency,
          method: input.method,
          status: 'succeeded',
          // No provider reference: nothing outside this database knows about this money.
          providerReference: null,
          paidAt,
          recordedByUserId: userId,
          rawPayload: input.note ? { note: input.note.slice(0, 1000) } : null,
        })
        .returning({ id: payments.id })

      const balance = await recomputeInvoiceAmountPaid(tx, businessId, invoice.id)
      if (!balance || !payment) {
        throw new ManualPaymentError('not_found', 'No such invoice.', 404)
      }

      return {
        paymentId: payment.id,
        amountPaid: balance.paid,
        total: balance.total,
        status: balance.status,
      }
    },
    { userId },
  )
}

/** The balance in the invoice's own currency, for the overpayment message. */
function formatMinor(amount: number, currency: string): string {
  const value = (amount / 100).toFixed(2)
  return currency === 'NGN' ? `₦${value}` : `${value} ${currency}`
}
