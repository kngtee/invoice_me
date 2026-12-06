import { and, desc, eq } from 'drizzle-orm'
import { businesses, customers, invoiceItems, invoices, payments } from '../db/schema'
import { withTenant } from '../db/tenant/client'
import { resolveBusinessIdByPublicToken } from '../db/tenant/public-invoice'

/**
 * The document a printer produces, read from the same token the customer's link uses.
 *
 * One document, two readers. The business exports it for its own files and the
 * customer can print the link they were sent, and because both come from this function
 * they cannot disagree about what the invoice says. Splitting them into a "business
 * copy" and a "customer copy" would mean two renderers drifting apart, which is how a
 * PDF ends up quoting a total the dashboard does not show.
 *
 * **This deliberately does not record a view.** `viewPublicInvoice` calls
 * `markInvoiceViewed`, which moves a `sent` invoice to `viewed` — and the most common
 * person opening this page is the business printing its own copy. Recording that as a
 * customer viewing the invoice would tell the business someone looked at it when
 * nobody did.
 *
 * Payments are included, unlike the public JSON view. A PDF that says ₦500,000 due
 * after ₦200,000 has arrived is a demand for money already paid; the balance is the
 * honest number, and it is the customer's own money on the line.
 */

export interface PrintInvoice {
  number: string
  status: string
  currency: string
  template: 'minimal' | 'classic'
  issueDate: string
  dueDate: string | null
  terms: string | null
  notes: string | null
  subtotal: number
  discount: number
  tax: number
  total: number
  amountPaid: number
  business: { name: string; brandColor: string | null }
  customer: { name: string; email: string | null; phone: string | null; address: string | null }
  items: Array<{ description: string; quantity: string; unitPrice: number; lineTotal: number }>
  payments: Array<{ amount: number; method: string; paidAt: string }>
}

export interface PrintInvoiceView {
  businessId: string
  invoice: PrintInvoice
}

export async function printInvoice(token: string): Promise<PrintInvoiceView | null> {
  const businessId = await resolveBusinessIdByPublicToken(token)
  if (!businessId) return null

  return withTenant(businessId, async (tx) => {
    const [row] = await tx
      .select({
        id: invoices.id,
        number: invoices.number,
        status: invoices.status,
        currency: invoices.currency,
        template: invoices.template,
        issueDate: invoices.issueDate,
        dueDate: invoices.dueDate,
        terms: invoices.terms,
        notes: invoices.notes,
        subtotal: invoices.subtotal,
        discount: invoices.discount,
        tax: invoices.tax,
        total: invoices.total,
        amountPaid: invoices.amountPaid,
        businessName: businesses.name,
        brandColor: businesses.brandColor,
        customerName: customers.name,
        customerEmail: customers.email,
        customerPhone: customers.phone,
        customerAddress: customers.address,
      })
      .from(invoices)
      .innerJoin(businesses, eq(businesses.id, invoices.businessId))
      .innerJoin(
        customers,
        and(eq(customers.id, invoices.customerId), eq(customers.businessId, invoices.businessId)),
      )
      .where(and(eq(invoices.businessId, businessId), eq(invoices.publicToken, token)))
      .limit(1)

    if (!row) return null

    const items = await tx
      .select({
        description: invoiceItems.description,
        quantity: invoiceItems.quantity,
        unitPrice: invoiceItems.unitPrice,
        lineTotal: invoiceItems.lineTotal,
      })
      .from(invoiceItems)
      .where(and(eq(invoiceItems.invoiceId, row.id), eq(invoiceItems.businessId, businessId)))
      .orderBy(invoiceItems.position)

    // Only money that arrived. A pending intent is not a payment, and a refund has
    // already flipped its row out of `succeeded`.
    const received = await tx
      .select({
        amount: payments.amount,
        method: payments.method,
        paidAt: payments.paidAt,
      })
      .from(payments)
      .where(
        and(
          eq(payments.businessId, businessId),
          eq(payments.invoiceId, row.id),
          eq(payments.status, 'succeeded'),
        ),
      )
      .orderBy(desc(payments.paidAt))

    return {
      businessId,
      invoice: {
        number: row.number,
        status: row.status,
        currency: row.currency,
        template: row.template,
        issueDate: row.issueDate,
        dueDate: row.dueDate,
        terms: row.terms,
        notes: row.notes,
        subtotal: row.subtotal,
        discount: row.discount,
        tax: row.tax,
        total: row.total,
        amountPaid: row.amountPaid,
        business: { name: row.businessName, brandColor: row.brandColor },
        customer: {
          name: row.customerName,
          email: row.customerEmail,
          phone: row.customerPhone,
          address: row.customerAddress,
        },
        items,
        payments: received.map((payment) => ({
          amount: payment.amount,
          method: payment.method,
          paidAt: payment.paidAt.toISOString(),
        })),
      },
    }
  })
}