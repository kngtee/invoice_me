import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import { businesses, customers, invoices, payments } from '../db/schema'
import { withTenant } from '../db/tenant/client'
import { monthOf, todayIn } from '../lib/dates'

/**
 * Income, recognised the way an accountant would recognise it.
 *
 * An invoice is a promise; a payment is money. So income here is **not** derived from
 * invoices at all — it is the sum of the payments that actually succeeded, dated by
 * when the money arrived rather than by when the invoice was issued. A ₦1,000,000
 * invoice sent in January and paid in March is March income. This is why the figure is
 * computed from `payments` and never from `invoices.total`.
 *
 * Two consequences worth stating, because both are how a naive version gets it wrong:
 *
 * 1. **Only `succeeded` rows count.** A `pending` payment is a card that may still
 *    fail, and a `refunded` one is money already given back — because a refund flips
 *    the row's own status, excluding the non-succeeded statuses also removes refunds,
 *    with no second clause needed.
 * 2. **Months are bucketed in the business's own timezone.** `paid_at` is a timestamptz;
 *    "March" for a Lagos business is not the same instant as "March" in UTC, and a
 *    payment at 23:30 on the 31st belongs to a different month depending on which one
 *    you bucket by.
 *
 * Outstanding is the one figure that *does* come from invoices: money owed is the
 * inverse of money received, and a draft is the business's own working copy, so drafts
 * and voids are left out of it.
 */

/** Invoice statuses where money can still be owed. Mirrors the public page's `CLOSED`. */
const OPEN_STATUSES = ['sent', 'viewed', 'partially_paid', 'overdue'] as const

/** How many months of history the panel asks for. A year, plus a page either side. */
const MONTHS = 24

/** How many individual payments the ledger lists. Recent first; the months above total. */
const LINES = 20

export interface IncomeCurrency {
  currency: string
  /** Everything received, never refunded. */
  collected: number
  /** Still owed on invoices that have been issued. */
  outstanding: number
}

export interface IncomeMonth {
  /** `YYYY-MM`, in the business's timezone. */
  month: string
  currency: string
  collected: number
  payments: number
}

export interface IncomeLine {
  id: string
  invoiceNumber: string
  customerName: string
  amount: number
  currency: string
  method: string
  paidAt: string
}

export interface IncomeSummary {
  currency: string
  timezone: string
  /**
   * The current month, `YYYY-MM`, in the business's timezone.
   *
   * The dashboard's profit line is income and expenses matched on this label, so both
   * services compute it the same way — from the business's own calendar, not the
   * server's clock or the viewer's.
   */
  thisMonth: string
  byCurrency: IncomeCurrency[]
  months: IncomeMonth[]
  lines: IncomeLine[]
}

export async function incomeSummary(businessId: string): Promise<IncomeSummary> {
  return withTenant(businessId, async (tx) => {
    const [tenant] = await tx
      .select({ currency: businesses.currency, settings: businesses.settings })
      .from(businesses)
      .where(eq(businesses.id, businessId))
      .limit(1)

    const currency = tenant?.currency ?? 'NGN'
    const settings = tenant?.settings
    const timezone =
      settings && typeof settings === 'object' && typeof settings.timezone === 'string' && settings.timezone
        ? settings.timezone
        : 'Africa/Lagos'
    const thisMonth = monthOf(todayIn(timezone))

    // Everything received, per currency. Grouping by currency rather than assuming one:
    // `payments.currency` is a column on every row, and a business that bills in two
    // currencies must not have them added together into a number that means neither.
    const collected = await tx
      .select({
        currency: payments.currency,
        collected: sql<number>`coalesce(sum(${payments.amount}), 0)::bigint`,
        payments: sql<number>`count(*)::int`,
      })
      .from(payments)
      .where(and(eq(payments.businessId, businessId), eq(payments.status, 'succeeded')))
      .groupBy(payments.currency)

    // Money still owed, on invoices that have been issued. `greatest` because an invoice
    // can be over-paid — a second click, a duplicate transfer — and a negative debt
    // would subtract from the rest.
    const owed = await tx
      .select({
        currency: invoices.currency,
        outstanding: sql<number>`coalesce(sum(greatest(${invoices.total} - ${invoices.amountPaid}, 0)), 0)::bigint`,
      })
      .from(invoices)
      .where(and(eq(invoices.businessId, businessId), inArray(invoices.status, [...OPEN_STATUSES])))
      .groupBy(invoices.currency)

    // The monthly ledger. `AT TIME ZONE` converts the instant into the business's local
    // calendar before it is cut into months.
    const months = await tx
      .select({
        month: sql<string>`to_char(${payments.paidAt} at time zone ${timezone}, 'YYYY-MM')`,
        currency: payments.currency,
        collected: sql<number>`coalesce(sum(${payments.amount}), 0)::bigint`,
        payments: sql<number>`count(*)::int`,
      })
      .from(payments)
      .where(and(eq(payments.businessId, businessId), eq(payments.status, 'succeeded')))
      .groupBy(sql`1`, payments.currency)
      .orderBy(sql`1 desc`)
      .limit(MONTHS)

    const lines = await tx
      .select({
        id: payments.id,
        invoiceNumber: invoices.number,
        customerName: customers.name,
        amount: payments.amount,
        currency: payments.currency,
        method: payments.method,
        paidAt: payments.paidAt,
      })
      .from(payments)
      .innerJoin(
        invoices,
        and(eq(invoices.id, payments.invoiceId), eq(invoices.businessId, payments.businessId)),
      )
      .innerJoin(
        customers,
        and(eq(customers.id, invoices.customerId), eq(customers.businessId, invoices.businessId)),
      )
      .where(and(eq(payments.businessId, businessId), eq(payments.status, 'succeeded')))
      .orderBy(desc(payments.paidAt))
      .limit(LINES)

    // One row per currency either figure mentions, so a currency with income but no open
    // invoices still shows its outstanding as 0 rather than going missing.
    const currencies = new Set([
      ...collected.map((row) => row.currency),
      ...owed.map((row) => row.currency),
    ])

    const byCurrency: IncomeCurrency[] = [...currencies]
      .map((code) => ({
        currency: code,
        collected: Number(collected.find((row) => row.currency === code)?.collected ?? 0),
        outstanding: Number(owed.find((row) => row.currency === code)?.outstanding ?? 0),
      }))
      // The business's own currency first, then alphabetical, so the headline never moves.
      .sort((a, b) =>
        a.currency === currency ? -1 : b.currency === currency ? 1 : a.currency.localeCompare(b.currency),
      )

    return {
      currency,
      timezone,
      thisMonth,
      byCurrency,
      months: months.map((row) => ({
        month: row.month,
        currency: row.currency,
        collected: Number(row.collected),
        payments: Number(row.payments),
      })),
      lines: lines.map((row) => ({
        id: row.id,
        invoiceNumber: row.invoiceNumber,
        customerName: row.customerName,
        amount: Number(row.amount),
        currency: row.currency,
        method: row.method,
        paidAt: row.paidAt.toISOString(),
      })),
    }
  })
}