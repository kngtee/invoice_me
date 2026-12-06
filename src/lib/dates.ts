/**
 * The two date rules every tenant table needs, in one place.
 *
 * `invoices.issue_date`, `invoices.due_date` and `expenses.spent_on` are all `date`
 * columns, so all three take `YYYY-MM-DD` and all three must reject a date that does
 * not exist. `2026-02-31` parses happily in JavaScript and rolls over to March, which
 * would file an expense in the wrong month without anyone noticing.
 */

/** `YYYY-MM-DD`, and a real calendar date — `2026-02-31` is rejected. */
export function isDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

/**
 * Today in the business's own timezone, as a `date` column wants it.
 *
 * A business in Lagos closing its books at 23:30 WAT is still in the same day as its
 * ledger, whatever instant the server clock reads. A timezone stored badly falls back
 * to the one every other date in the app uses rather than failing the write.
 */
export function todayIn(timezone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date())
  } catch {
    return new Date().toISOString().slice(0, 10)
  }
}

/** The same calendar month as `on`, e.g. `2026-04` from `2026-04-17`. */
export function monthOf(on: string): string {
  return on.slice(0, 7)
}