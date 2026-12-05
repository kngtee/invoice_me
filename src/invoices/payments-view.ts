import { and, desc, eq } from 'drizzle-orm'
import { payments } from '../db/schema'
import { withTenant } from '../db/tenant/client'

/**
 * The payments a business has taken against one invoice.
 *
 * Read under RLS like everything else tenant-shaped. Only settled payments are
 * returned: a pending row is not money, and the invoice's own `amountPaid` is what
 * the page reconciles against.
 */

export interface InvoicePayment {
  id: string
  amount: number
  currency: string
  method: string
  status: string
  providerReference: string | null
  paidAt: string
}

export async function listInvoicePayments(
  businessId: string,
  invoiceId: string,
): Promise<InvoicePayment[]> {
  return withTenant(businessId, async (tx) => {
    const rows = await tx
      .select({
        id: payments.id,
        amount: payments.amount,
        currency: payments.currency,
        method: payments.method,
        status: payments.status,
        providerReference: payments.providerReference,
        paidAt: payments.paidAt,
      })
      .from(payments)
      .where(and(eq(payments.businessId, businessId), eq(payments.invoiceId, invoiceId)))
      .orderBy(desc(payments.paidAt))

    return rows.map((row) => ({ ...row, paidAt: row.paidAt.toISOString() }))
  })
}
