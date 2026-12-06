import { and, desc, eq, isNull, sql } from 'drizzle-orm'
import { businesses, expenseCategories, expenses } from '../db/schema'
import { withTenant, type TenantTx } from '../db/tenant/client'
import { assertAmount } from '../invoices/totals'
import { isDate, monthOf, todayIn } from '../lib/dates'

/**
 * The other half of the ledger.
 *
 * An expense is filed against a category the business owns, and the category is part of
 * the row's tenant: `expenses_category_tenant_fk` is a composite FK on
 * `(category_id, business_id)`, so a category id guessed from another business is
 * refused by the database rather than by a check here. That is the same guard the
 * invoice's customer id gets, and it is the reason a bad id reads as a 400 below.
 *
 * Amounts are kobo, positive, integers — `expenses_amount_positive` would refuse a zero
 * anyway, and a zero expense is almost always a form submitted before it was filled in.
 *
 * Categories are never deleted, only archived: an expense still pointing at a deleted
 * category would have no way to explain itself, and a year of "Transport" that has been
 * archived is still a year of transport.
 */

export class ExpenseError extends Error {
  constructor(
    readonly code:
      | 'invalid'
      | 'unknown_category'
      | 'duplicate_category'
      | 'not_found'
      | 'write_failed',
    message: string,
  ) {
    super(message)
    this.name = 'ExpenseError'
  }
}

/** Mirrors the `expense_method` enum. Adding a value there is a migration first. */
const METHODS = ['cash', 'transfer', 'card', 'other'] as const

const MAX_NAME = 80
const MAX_VENDOR = 200
const MAX_NOTES = 2000

/** How many months the summary reports. Two years, matching the income panel. */
const MONTHS = 24

/** How many individual expenses the list returns. Recent first. */
const ENTRIES = 50

/** Payment methods the form may offer, in the order the enum lists them. */
export const EXPENSE_METHODS: readonly string[] = METHODS

interface TenantContext {
  currency: string
  timezone: string
}

/** The business's own currency and timezone, the two things every read and write needs. */
async function tenantContext(tx: TenantTx, businessId: string): Promise<TenantContext> {
  const [tenant] = await tx
    .select({ currency: businesses.currency, settings: businesses.settings })
    .from(businesses)
    .where(eq(businesses.id, businessId))
    .limit(1)

  const settings = tenant?.settings
  const timezone =
    settings &&
    typeof settings === 'object' &&
    typeof settings.timezone === 'string' &&
    settings.timezone
      ? settings.timezone
      : 'Africa/Lagos'

  return { currency: tenant?.currency ?? 'NGN', timezone }
}

/* --------------------------------- categories --------------------------------- */

export interface Category {
  id: string
  name: string
  isDefault: boolean
}

export async function listCategories(businessId: string): Promise<Category[]> {
  return withTenant(businessId, (tx) =>
    tx
      .select({
        id: expenseCategories.id,
        name: expenseCategories.name,
        isDefault: expenseCategories.isDefault,
      })
      .from(expenseCategories)
      .where(
        and(eq(expenseCategories.businessId, businessId), isNull(expenseCategories.archivedAt)),
      )
      .orderBy(expenseCategories.name)
      .limit(200),
  )
}

export async function createCategory(
  businessId: string,
  input: { name: string },
): Promise<Category> {
  const name = input.name.trim()
  if (name === '') throw new ExpenseError('invalid', 'A category needs a name.')
  if (name.length > MAX_NAME) {
    throw new ExpenseError('invalid', `Keep the name under ${MAX_NAME} characters.`)
  }

  try {
    const [row] = await withTenant(businessId, (tx) =>
      tx
        .insert(expenseCategories)
        .values({ businessId, name })
        .returning({
          id: expenseCategories.id,
          name: expenseCategories.name,
          isDefault: expenseCategories.isDefault,
        }),
    )
    if (!row) throw new ExpenseError('write_failed', 'The category was not created.')
    return row
  } catch (error) {
    // `expense_categories_business_name_uq` is the guard, and a duplicate is the
    // business's own mistake worth saying plainly. It is raised inside the transaction,
    // so the insert has already rolled back by the time it is read here.
    if (/expense_categories_business_name_uq/.test(errorText(error))) {
      throw new ExpenseError('duplicate_category', `You already have a category called ${name}.`)
    }
    throw error
  }
}

/* ---------------------------------- expenses ---------------------------------- */

export interface ExpenseEntry {
  id: string
  categoryId: string
  categoryName: string
  amount: number
  currency: string
  spentOn: string
  vendor: string | null
  method: string
  notes: string | null
  createdAt: string
}

export interface NewExpenseInput {
  categoryId: string
  amountKobo: number
  spentOn?: string | null
  vendor?: string | null
  method?: string
  notes?: string | null
}

/** The joined read the list and the create both return, so the shape cannot drift. */
function expenseSelection() {
  return {
    id: expenses.id,
    categoryId: expenses.categoryId,
    categoryName: expenseCategories.name,
    amount: expenses.amount,
    currency: expenses.currency,
    spentOn: expenses.spentOn,
    vendor: expenses.vendor,
    method: expenses.method,
    notes: expenses.notes,
    createdAt: expenses.createdAt,
  }
}

function tenantCategoryJoin() {
  return and(
    eq(expenseCategories.id, expenses.categoryId),
    eq(expenseCategories.businessId, expenses.businessId),
  )
}

function toEntry(row: { createdAt: Date } & Omit<ExpenseEntry, 'createdAt'>): ExpenseEntry {
  return { ...row, createdAt: row.createdAt.toISOString() }
}

export async function listExpenses(businessId: string): Promise<ExpenseEntry[]> {
  const rows = await withTenant(businessId, (tx) =>
    tx
      .select(expenseSelection())
      .from(expenses)
      .innerJoin(expenseCategories, tenantCategoryJoin())
      .where(eq(expenses.businessId, businessId))
      .orderBy(desc(expenses.spentOn), desc(expenses.createdAt))
      .limit(ENTRIES),
  )

  return rows.map((row) => toEntry(row))
}

export async function createExpense(
  businessId: string,
  userId: string,
  input: NewExpenseInput,
): Promise<ExpenseEntry> {
  const categoryId = input.categoryId.trim()
  if (categoryId === '') throw new ExpenseError('invalid', 'Choose a category.')

  // `assertAmount` accepts zero — a zero *invoice* total is legitimate — so the
  // "greater than nothing" half of the rule is stated here, where it belongs to
  // expenses alone. `expenses_amount_positive` would refuse it in the database.
  if (!Number.isSafeInteger(input.amountKobo) || input.amountKobo <= 0) {
    throw new ExpenseError('invalid', 'An expense needs a whole number of kobo, above zero.')
  }
  try {
    assertAmount(input.amountKobo, 'Amount')
  } catch (error) {
    throw new ExpenseError(
      'invalid',
      error instanceof Error ? error.message : 'Bad amount.',
    )
  }

  const spentOn = input.spentOn ?? null
  if (spentOn !== null && !isDate(spentOn)) {
    throw new ExpenseError('invalid', 'That is not a real date (YYYY-MM-DD).')
  }

  // Narrowed rather than passed through as a string: the column is an enum, and the
  // check above is what makes the cast below true rather than a guess.
  const requested = input.method ?? 'cash'
  if (!(METHODS as readonly string[]).includes(requested)) {
    throw new ExpenseError('invalid', 'Unknown payment method.')
  }
  const method = requested as (typeof METHODS)[number]

  const vendor = input.vendor?.trim() || null
  if (vendor && vendor.length > MAX_VENDOR) {
    throw new ExpenseError('invalid', `Keep the vendor under ${MAX_VENDOR} characters.`)
  }
  const notes = input.notes?.trim() || null
  if (notes && notes.length > MAX_NOTES) {
    throw new ExpenseError('invalid', `Keep the notes under ${MAX_NOTES} characters.`)
  }

  try {
    return await withTenant(
      businessId,
      async (tx) => {
        const { currency, timezone } = await tenantContext(tx, businessId)

        const [row] = await tx
          .insert(expenses)
          .values({
            businessId,
            categoryId,
            amount: input.amountKobo,
            currency,
            spentOn: spentOn ?? todayIn(timezone),
            vendor,
            method,
            notes,
            createdByUserId: userId,
          })
          .returning({ id: expenses.id })

        if (!row) throw new ExpenseError('write_failed', 'The expense was not recorded.')

        // Read back rather than assembling the response from the values just written:
        // the category name is the one field this insert cannot supply, and echoing
        // back what was sent would hide a category that belongs to another tenant.
        const [entry] = await tx
          .select(expenseSelection())
          .from(expenses)
          .innerJoin(expenseCategories, tenantCategoryJoin())
          .where(and(eq(expenses.id, row.id), eq(expenses.businessId, businessId)))
          .limit(1)

        if (!entry) throw new ExpenseError('write_failed', 'The expense was not recorded.')
        return toEntry(entry)
      },
      { userId },
    )
  } catch (error) {
    // The composite FK is the cross-tenant guard: a category id from another business
    // lands here, and must read as "unknown category" rather than as a 500.
    if (/expenses_category_tenant_fk/.test(errorText(error)) || /foreign key/i.test(errorText(error))) {
      throw new ExpenseError('unknown_category', 'That category does not belong to this business.')
    }
    throw error
  }
}

/* ---------------------------------- summary ----------------------------------- */

export interface ExpenseMonth {
  month: string
  currency: string
  spent: number
  entries: number
}

export interface ExpenseCategoryTotal {
  categoryId: string
  name: string
  currency: string
  spent: number
}

export interface ExpenseSummary {
  currency: string
  timezone: string
  /** Everything recorded, ever, summed across currencies — a headline, not an account. */
  spent: number
  /**
   * The current month, `YYYY-MM`, in the business's timezone.
   *
   * Named rather than totalled because "this month" has to mean the same thing on both
   * sides of the ledger: the dashboard matches this label against the months in the
   * income summary to draw a profit line. Totalling it here would mean picking a
   * currency to total it in, and a business billing in two currencies has none.
   */
  thisMonth: string
  months: ExpenseMonth[]
  byCategory: ExpenseCategoryTotal[]
}

export async function expenseSummary(businessId: string): Promise<ExpenseSummary> {
  return withTenant(businessId, async (tx) => {
    const { currency, timezone } = await tenantContext(tx, businessId)
    const thisMonth = monthOf(todayIn(timezone))

    const totals = await tx
      .select({
        currency: expenses.currency,
        spent: sql<number>`coalesce(sum(${expenses.amount}), 0)::bigint`,
      })
      .from(expenses)
      .where(eq(expenses.businessId, businessId))
      .groupBy(expenses.currency)

    // `spent_on` is a `date`, already a local calendar day the business chose. It must
    // not be run through `AT TIME ZONE`: that would turn midnight Lagos into the
    // previous evening in UTC and slide the 1st into the month before.
    const months = await tx
      .select({
        month: sql<string>`to_char(${expenses.spentOn}, 'YYYY-MM')`,
        currency: expenses.currency,
        spent: sql<number>`coalesce(sum(${expenses.amount}), 0)::bigint`,
        entries: sql<number>`count(*)::int`,
      })
      .from(expenses)
      .where(eq(expenses.businessId, businessId))
      .groupBy(sql`1`, expenses.currency)
      .orderBy(sql`1 desc`)
      .limit(MONTHS)

    // By category, so the panel can say *where* the money went and not only how much.
    const byCategory = await tx
      .select({
        categoryId: expenses.categoryId,
        name: expenseCategories.name,
        currency: expenses.currency,
        spent: sql<number>`coalesce(sum(${expenses.amount}), 0)::bigint`,
      })
      .from(expenses)
      .innerJoin(expenseCategories, tenantCategoryJoin())
      .where(eq(expenses.businessId, businessId))
      .groupBy(expenses.categoryId, expenseCategories.name, expenses.currency)
      .orderBy(sql`coalesce(sum(${expenses.amount}), 0) desc`)

    return {
      currency,
      timezone,
      spent: totals.reduce((sum, row) => sum + Number(row.spent), 0),
      thisMonth,
      months: months.map((row) => ({
        month: row.month,
        currency: row.currency,
        spent: Number(row.spent),
        entries: Number(row.entries),
      })),
      byCategory: byCategory.map((row) => ({
        categoryId: row.categoryId,
        name: row.name,
        currency: row.currency,
        spent: Number(row.spent),
      })),
    }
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