import { randomBytes } from 'node:crypto'
import { and, desc, eq, sql } from 'drizzle-orm'
import { businesses, customers, invoiceItems, invoices } from '../db/schema'
import { withTenant } from '../db/tenant/client'
import { AmountError, invoiceTotals, lineTotal } from './totals'

/**
 * The invoice write path.
 *
 * Everything here runs inside `withTenant`, so `app.business_id` is set for the whole
 * transaction and every statement is filtered by RLS as well as by its own WHERE
 * clause. The tenant id comes from the caller's membership, never from the body.
 *
 * Two things a naive create gets wrong, and this does not:
 *
 *   1. **The invoice number.** `businesses.next_invoice_no` is bumped with
 *      `UPDATE … RETURNING` inside this transaction, so two invoices created at the
 *      same moment get different numbers. A `SELECT max(number) + 1` would hand the
 *      same number to both.
 *   2. **The customer.** `invoices_customer_tenant_fk` is a composite FK on
 *      `(customer_id, business_id)`, so an invoice cannot be filed against another
 *      tenant's customer even if the id is guessed correctly. The error is caught
 *      below and reported as a bad request instead of a 500.
 */

export class InvoiceError extends Error {
  constructor(
    readonly code: 'invalid' | 'unknown_customer' | 'not_found' | 'create_failed',
    message: string,
  ) {
    super(message)
    this.name = 'InvoiceError'
  }
}

export interface NewInvoiceInput {
  customerId: string
  issueDate?: string
  dueDate?: string | null
  notes?: string | null
  terms?: string | null
  discountKobo?: number
  taxBasisPoints?: number
  items: Array<{ description: string; quantity: string | number; unitPrice: number }>
}

const MAX_ITEMS = 50

/** Today in the business's own timezone, as the `date` column wants it. */
function today(timezone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date())
  } catch {
    // A timezone stored badly is not worth failing an invoice over.
    return new Date().toISOString().slice(0, 10)
  }
}

/** `YYYY-MM-DD`, and a real calendar date — `2026-02-31` is rejected. */
function isDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

export interface CreatedInvoice {
  id: string
  number: string
  status: string
  total: number
  publicToken: string
}

/**
 * The invoice header, from its priced lines.
 *
 * A function rather than a `try` around a `let` inside `createInvoice`: the totals are
 * read again inside the transaction callback below, and TypeScript will not carry a
 * "definitely assigned" `let` across a closure boundary. Returning a value from a
 * helper makes `totals` a `const`, which the closure can see.
 */
function pricedTotals(
  input: NewInvoiceInput,
  lines: ReadonlyArray<{ lineTotal: number }>,
): ReturnType<typeof invoiceTotals> {
  try {
    return invoiceTotals({
      lineTotals: lines.map((line) => line.lineTotal),
      discountKobo: input.discountKobo,
      taxBasisPoints: input.taxBasisPoints,
    })
  } catch (error) {
    if (error instanceof AmountError) throw new InvoiceError('invalid', error.message)
    throw error
  }
}

export async function createInvoice(
  businessId: string,
  userId: string,
  input: NewInvoiceInput,
): Promise<CreatedInvoice> {
  if (!Array.isArray(input.items) || input.items.length === 0) {
    throw new InvoiceError('invalid', 'An invoice needs at least one line item.')
  }
  if (input.items.length > MAX_ITEMS) {
    throw new InvoiceError('invalid', `An invoice can have at most ${MAX_ITEMS} lines.`)
  }

  // Lines are priced before the transaction opens: bad arithmetic is a 400, and it
  // should not cost a round trip or hold a connection.
  const lines = input.items.map((item, position) => {
    const description = typeof item.description === 'string' ? item.description.trim() : ''
    if (description.length === 0 || description.length > 500) {
      throw new InvoiceError('invalid', `Line ${position + 1} needs a description.`)
    }
    try {
      return {
        description,
        quantity: String(item.quantity),
        unitPrice: item.unitPrice,
        lineTotal: lineTotal(item.quantity, item.unitPrice),
        position,
      }
    } catch (error) {
      if (error instanceof AmountError) {
        throw new InvoiceError('invalid', `Line ${position + 1}: ${error.message}`)
      }
      throw error
    }
  })

  const totals = pricedTotals(input, lines)

  if (input.dueDate != null && !isDate(input.dueDate)) {
    throw new InvoiceError('invalid', 'Due date must be a real date (YYYY-MM-DD).')
  }
  if (input.issueDate != null && !isDate(input.issueDate)) {
    throw new InvoiceError('invalid', 'Issue date must be a real date (YYYY-MM-DD).')
  }

  try {
    return await withTenant(
      businessId,
      async (tx) => {
        // The tenant's own root row: tenant_self lets a tenant read and update
        // exactly this one. `next_invoice_no` comes back already incremented, so the
        // number this invoice takes is the previous value.
        const [tenant] = await tx
          .update(businesses)
          .set({ nextInvoiceNo: sql`${businesses.nextInvoiceNo} + 1`, updatedAt: new Date() })
          .where(eq(businesses.id, businessId))
          .returning({
            assigned: businesses.nextInvoiceNo,
            prefix: businesses.invoicePrefix,
            currency: businesses.currency,
            settings: businesses.settings,
          })

        if (!tenant) throw new InvoiceError('create_failed', 'The business row was not found.')

        const number = `${tenant.prefix}-${String(tenant.assigned - 1).padStart(4, '0')}`

        const [invoice] = await tx
          .insert(invoices)
          .values({
            businessId,
            customerId: input.customerId,
            number,
            status: 'draft',
            issueDate: input.issueDate ?? today(tenant.settings?.timezone ?? 'Africa/Lagos'),
            dueDate: input.dueDate ?? null,
            notes: input.notes ?? null,
            terms: input.terms ?? null,
            currency: tenant.currency,
            subtotal: totals.subtotal,
            discount: totals.discount,
            tax: totals.tax,
            total: totals.total,
            // 24 random bytes, so the public page is unguessable and needs no
            // session. Stored in the clear on purpose: it *is* the credential.
            publicToken: randomBytes(24).toString('base64url'),
            createdByUserId: userId,
          })
          .returning({
            id: invoices.id,
            number: invoices.number,
            status: invoices.status,
            total: invoices.total,
            publicToken: invoices.publicToken,
          })

        if (!invoice) throw new InvoiceError('create_failed', 'The invoice was not created.')

        await tx.insert(invoiceItems).values(
          lines.map((line) => ({
            businessId,
            invoiceId: invoice.id,
            description: line.description,
            quantity: line.quantity,
            unitPrice: line.unitPrice,
            lineTotal: line.lineTotal,
            position: line.position,
          })),
        )

        return invoice
      },
      { userId },
    )
  } catch (error) {
    // The composite FK is the cross-tenant guard. A guessed customer id from another
    // business lands here, and it must read as "unknown customer", not as a 500 that
    // hints at which ids exist elsewhere.
    const text = errorText(error)
    if (/invoices_customer_tenant_fk/.test(text) || /foreign key/i.test(text)) {
      throw new InvoiceError('unknown_customer', 'That customer does not belong to this business.')
    }
    throw error
  }
}

export interface InvoiceSummary {
  id: string
  number: string
  status: string
  customerName: string
  issueDate: string
  dueDate: string | null
  currency: string
  total: number
  amountPaid: number
}

export async function listInvoices(businessId: string): Promise<InvoiceSummary[]> {
  return withTenant(businessId, (tx) =>
    tx
      .select({
        id: invoices.id,
        number: invoices.number,
        status: invoices.status,
        customerName: customers.name,
        issueDate: invoices.issueDate,
        dueDate: invoices.dueDate,
        currency: invoices.currency,
        total: invoices.total,
        amountPaid: invoices.amountPaid,
      })
      .from(invoices)
      .innerJoin(
        customers,
        and(eq(customers.id, invoices.customerId), eq(customers.businessId, invoices.businessId)),
      )
      .orderBy(desc(invoices.createdAt))
      .limit(100),
  )
}

export interface InvoiceDetail extends InvoiceSummary {
  notes: string | null
  terms: string | null
  subtotal: number
  discount: number
  tax: number
  publicToken: string
  sentAt: Date | null
  items: Array<{
    id: string
    description: string
    quantity: string
    unitPrice: number
    lineTotal: number
  }>
}

export async function getInvoice(
  businessId: string,
  invoiceId: string,
): Promise<InvoiceDetail | null> {
  return withTenant(businessId, async (tx) => {
    const [invoice] = await tx
      .select({
        id: invoices.id,
        number: invoices.number,
        status: invoices.status,
        customerName: customers.name,
        issueDate: invoices.issueDate,
        dueDate: invoices.dueDate,
        currency: invoices.currency,
        total: invoices.total,
        amountPaid: invoices.amountPaid,
        subtotal: invoices.subtotal,
        discount: invoices.discount,
        tax: invoices.tax,
        notes: invoices.notes,
        terms: invoices.terms,
        publicToken: invoices.publicToken,
        sentAt: invoices.sentAt,
      })
      .from(invoices)
      .innerJoin(
        customers,
        and(eq(customers.id, invoices.customerId), eq(customers.businessId, invoices.businessId)),
      )
      .where(and(eq(invoices.id, invoiceId), eq(invoices.businessId, businessId)))
      .limit(1)

    if (!invoice) return null

    const items = await tx
      .select({
        id: invoiceItems.id,
        description: invoiceItems.description,
        quantity: invoiceItems.quantity,
        unitPrice: invoiceItems.unitPrice,
        lineTotal: invoiceItems.lineTotal,
      })
      .from(invoiceItems)
      .where(
        and(eq(invoiceItems.invoiceId, invoiceId), eq(invoiceItems.businessId, businessId)),
      )
      .orderBy(invoiceItems.position)

    return { ...invoice, items }
  })
}

export type SendErrorCode = 'not_found' | 'void' | 'already_paid' | 'nothing_to_bill'

export class SendError extends Error {
  constructor(
    readonly code: SendErrorCode,
    message: string,
    readonly status: number,
  ) {
    super(message)
    this.name = 'SendError'
  }
}

/**
 * Issues an invoice: `draft` → `sent`.
 *
 * This transition is what makes an invoice payable. A draft is the business's own
 * working copy — its numbers may still be wrong, and a customer who opened the link
 * before it was issued should not have been able to pay it — so the public page refuses
 * to take money for one. Nothing moves a draft to `sent` on its own, which means without
 * this function no invoice can ever be paid.
 *
 * There is no email here on purpose. Sending is an assertion — "these numbers are final"
 * — and how the link reaches the customer (WhatsApp, email, printed) is the business's
 * business. Recording `sent_at` is what the timeline and the `viewed` transition read.
 *
 * Idempotent: calling it on an invoice that is already sent, viewed or part-paid leaves
 * the status alone and only refreshes `sent_at` if it was never set.
 */
export async function markInvoiceSent(businessId: string, invoiceId: string): Promise<void> {
  await withTenant(businessId, async (tx) => {
    const [invoice] = await tx
      .select({
        status: invoices.status,
        total: invoices.total,
        sentAt: invoices.sentAt,
      })
      .from(invoices)
      .where(and(eq(invoices.businessId, businessId), eq(invoices.id, invoiceId)))
      .limit(1)
      .for('update')

    if (!invoice) {
      throw new SendError('not_found', 'No such invoice.', 404)
    }
    if (invoice.status === 'void') {
      throw new SendError('void', 'This invoice was voided and cannot be sent.', 409)
    }
    if (invoice.total <= 0) {
      // A zero invoice is almost always a draft saved before the prices were filled in;
      // issuing it would send a customer a demand for nothing.
      throw new SendError('nothing_to_bill', 'Add line items before sending this invoice.', 409)
    }

    await tx
      .update(invoices)
      .set({
        status:
          invoice.status === 'draft'
            ? 'sent'
            : // Anything past `draft` keeps its status: a paid invoice that is re-sent is
              // still paid, and re-issuing must not reset that.
              invoice.status,
        sentAt: invoice.sentAt ?? new Date(),
        updatedAt: new Date(),
      })
      .where(and(eq(invoices.businessId, businessId), eq(invoices.id, invoiceId)))
  })
}

/** Drizzle wraps driver errors; the constraint name is on the cause chain. */
function errorText(error: unknown): string {
  const parts: string[] = []
  let current: unknown = error
  for (let depth = 0; current && depth < 5; depth += 1) {
    const message = (current as Error).message
    if (message) parts.push(message)
    current = (current as { cause?: unknown }).cause
  }
  return parts.join(' | ')
}
