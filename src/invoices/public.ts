import { and, eq, sql } from 'drizzle-orm'
import { businesses, customers, invoiceItems, invoices } from '../db/schema'
import { withTenant } from '../db/tenant/client'
import { resolveBusinessIdByPublicToken } from '../db/tenant/public-invoice'

/**
 * What a customer sees at `/i/{token}`.
 *
 * Deliberately not the internal detail: there is no `publicToken`, no user id, no
 * tenant id, and no notes the business wrote for itself. A stranger holding a link is
 * a stranger, and the page should give them exactly the invoice and nothing that
 * would help them find the rest of the tenant.
 */

export interface PublicInvoice {
  number: string
  status: string
  currency: string
  issueDate: string
  dueDate: string | null
  terms: string | null
  notes: string | null
  subtotal: number
  discount: number
  tax: number
  total: number
  amountPaid: number
  business: { name: string; slug: string; brandColor: string | null }
  customer: { name: string }
  items: Array<{ description: string; quantity: string; unitPrice: number; lineTotal: number }>
}

export interface PublicInvoiceView {
  businessId: string
  invoice: PublicInvoice
}

/**
 * Resolve, then read.
 *
 * The token is validated by `resolveBusinessIdByPublicToken` before any tenant
 * context exists; nothing after this point trusts the token itself. `void` and
 * `draft` invoices are included on purpose — a customer who was sent a link before a
 * void should still be able to see what it said.
 */
export async function viewPublicInvoice(token: string): Promise<PublicInvoiceView | null> {
  const businessId = await resolveBusinessIdByPublicToken(token)
  if (!businessId) return null

  return withTenant(businessId, async (tx) => {
    const [row] = await tx
      .select({
        number: invoices.number,
        status: invoices.status,
        currency: invoices.currency,
        issueDate: invoices.issueDate,
        dueDate: invoices.dueDate,
        terms: invoices.terms,
        notes: invoices.notes,
        subtotal: invoices.subtotal,
        discount: invoices.discount,
        tax: invoices.tax,
        total: invoices.total,
        amountPaid: invoices.amountPaid,
        id: invoices.id,
        businessName: businesses.name,
        businessSlug: businesses.slug,
        brandColor: businesses.brandColor,
        customerName: customers.name,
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
      .where(
        and(eq(invoiceItems.invoiceId, row.id), eq(invoiceItems.businessId, businessId)),
      )
      .orderBy(invoiceItems.position)

    return {
      businessId,
      invoice: {
        number: row.number,
        status: row.status,
        currency: row.currency,
        issueDate: row.issueDate,
        dueDate: row.dueDate,
        terms: row.terms,
        notes: row.notes,
        subtotal: row.subtotal,
        discount: row.discount,
        tax: row.tax,
        total: row.total,
        amountPaid: row.amountPaid,
        business: { name: row.businessName, slug: row.businessSlug, brandColor: row.brandColor },
        customer: { name: row.customerName },
        items,
      },
    }
  })
}

/**
 * Records the first time a customer opened the link, and moves a sent invoice to
 * `viewed`. Idempotent: `viewed_at` is only written when it is null, and a draft or
 * void invoice is never moved.
 */
export async function markInvoiceViewed(businessId: string, token: string): Promise<void> {
  await withTenant(businessId, async (tx) => {
    const [row] = await tx
      .select({ viewedAt: invoices.viewedAt, status: invoices.status })
      .from(invoices)
      .where(and(eq(invoices.businessId, businessId), eq(invoices.publicToken, token)))
      .limit(1)

    if (!row || row.viewedAt) return

    await tx
      .update(invoices)
      .set({
        viewedAt: new Date(),
        // `sent` → `viewed` only. A paid invoice stays paid, and a draft has not been
        // sent to anyone, so being opened by its own author's link must not move it.
        status: row.status === 'sent' ? 'viewed' : row.status,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(invoices.businessId, businessId),
          eq(invoices.publicToken, token),
          sql`${invoices.viewedAt} is null`,
        ),
      )
  })
}
