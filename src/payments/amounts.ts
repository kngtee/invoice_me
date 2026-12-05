import { and, eq, sql } from 'drizzle-orm'
import { invoices, payments } from '../db/schema'
import type { TenantTx } from '../db/tenant/client'

/**
 * The one place `invoices.amount_paid` is written.
 *
 * There are now two ways money arrives — a Paystack link and a payment someone records
 * by hand — and both have to leave the invoice in the same state. The rule is the same
 * for both: **recompute** the sum of succeeded payments rather than adding to a running
 * figure. An increment applied twice is a balance that is simply wrong, with nothing to
 * compare it against; a recomputed sum cannot drift from the rows it is derived from,
 * and a webhook redelivered a hundred times recomputes the same answer.
 *
 * `invoices.amountPaid` is documented in the schema as "derived from payments; never set
 * by hand". This function is what makes that true, so nothing else should update it.
 *
 * Takes a tenant transaction rather than opening one: a manual payment and the invoice
 * it lands on must commit together, and the webhook path already holds a transaction
 * open when it gets here.
 */

export interface InvoiceBalance {
  paid: number
  total: number
  status: 'paid' | 'partially_paid'
}

export async function recomputeInvoiceAmountPaid(
  tx: TenantTx,
  businessId: string,
  invoiceId: string,
): Promise<InvoiceBalance | null> {
  const [totals] = await tx
    .select({ paid: sql<number>`coalesce(sum(${payments.amount}), 0)::bigint` })
    .from(payments)
    .where(
      and(
        eq(payments.businessId, businessId),
        eq(payments.invoiceId, invoiceId),
        eq(payments.status, 'succeeded'),
      ),
    )

  const [invoice] = await tx
    .select({ total: invoices.total })
    .from(invoices)
    .where(and(eq(invoices.businessId, businessId), eq(invoices.id, invoiceId)))
    .limit(1)

  if (!invoice) return null

  const paid = Number(totals?.paid ?? 0)
  const status = paid >= invoice.total ? ('paid' as const) : ('partially_paid' as const)

  await tx
    .update(invoices)
    .set({ amountPaid: paid, status, updatedAt: new Date() })
    .where(and(eq(invoices.businessId, businessId), eq(invoices.id, invoiceId)))

  return { paid, total: invoice.total, status }
}
