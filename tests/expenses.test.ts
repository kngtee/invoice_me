import { describe, expect, it } from 'vitest'
import { ExpenseError, createExpense, createCategory } from '../src/expenses/service'
import { isDate, monthOf, todayIn } from '../src/lib/dates'

/**
 * The expense write path's validation, which is the part that runs before a database
 * is opened.
 *
 * Every case here is rejected inside `createExpense` before `withTenant` is called, so
 * none of them needs a connection — and that ordering is itself the thing under test.
 * A validation rule that ran *after* the insert would cost a round trip and a
 * transaction rollback to answer a question the process already knows.
 *
 * The tenant id is a well-formed uuid throughout: `withTenant` rejects anything else
 * first, and a test that passed a junk id would be asserting the wrong error.
 */

const BUSINESS = '11111111-1111-4111-8111-111111111111'
const CATEGORY = '22222222-2222-4222-8222-222222222222'

function invalid(partial: Record<string, unknown>): Promise<unknown> {
  return createExpense(BUSINESS, CATEGORY, {
    categoryId: CATEGORY,
    amountKobo: 10_000,
    ...partial,
  }) as Promise<unknown>
}

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise
  } catch (error) {
    if (error instanceof ExpenseError) return error.code
    throw error
  }
  return 'no error'
}

describe('expense validation', () => {
  it('refuses a zero amount', async () => {
    expect(await codeOf(invalid({ amountKobo: 0 }))).toBe('invalid')
  })

  it('refuses a negative amount', async () => {
    expect(await codeOf(invalid({ amountKobo: -500 }))).toBe('invalid')
  })

  it('refuses a fractional kobo amount', async () => {
    // ₦19.995 is not a price. Rounding it here would mean two callers rounding the
    // same naira differently.
    expect(await codeOf(invalid({ amountKobo: 1999.5 }))).toBe('invalid')
  })

  it('refuses an amount beyond the column', async () => {
    expect(await codeOf(invalid({ amountKobo: 1_000_000_000_001 }))).toBe('invalid')
  })

  it('refuses a missing category', async () => {
    expect(await codeOf(invalid({ categoryId: '' }))).toBe('invalid')
  })

  it('refuses a whitespace-only category', async () => {
    expect(await codeOf(invalid({ categoryId: '   ' }))).toBe('invalid')
  })

  it('refuses a date that does not exist', async () => {
    expect(await codeOf(invalid({ spentOn: '2026-02-31' }))).toBe('invalid')
  })

  it('refuses a date in the wrong shape', async () => {
    expect(await codeOf(invalid({ spentOn: '31/02/2026' }))).toBe('invalid')
  })

  it('refuses a payment method outside the enum', async () => {
    expect(await codeOf(invalid({ method: 'bitcoin' }))).toBe('invalid')
  })

  it('refuses an over-long vendor', async () => {
    expect(await codeOf(invalid({ vendor: 'x'.repeat(201) }))).toBe('invalid')
  })

  it('refuses over-long notes', async () => {
    expect(await codeOf(invalid({ notes: 'x'.repeat(2001) }))).toBe('invalid')
  })

  it('refuses an unnamed category', async () => {
    try {
      await createCategory(BUSINESS, { name: '  ' })
    } catch (error) {
      expect(error).toBeInstanceOf(ExpenseError)
      expect((error as ExpenseError).code).toBe('invalid')
      return
    }
    throw new Error('expected an empty category name to be refused')
  })
})

describe('date helpers', () => {
  it('accepts a real date', () => {
    expect(isDate('2026-04-17')).toBe(true)
  })

  it('rejects a day the month does not have', () => {
    // The reason this helper exists: `new Date('2026-02-31')` rolls over to March
    // rather than failing, so a naive check would file the expense in the wrong month.
    expect(isDate('2026-02-31')).toBe(false)
    expect(isDate('2026-13-01')).toBe(false)
  })

  it('rejects anything not shaped YYYY-MM-DD', () => {
    expect(isDate('2026-4-17')).toBe(false)
    expect(isDate('17/04/2026')).toBe(false)
    expect(isDate('')).toBe(false)
  })

  it('cuts a month out of a date', () => {
    expect(monthOf('2026-04-17')).toBe('2026-04')
  })

  it('renders today in a named timezone', () => {
    expect(todayIn('Africa/Lagos')).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  it('falls back rather than failing on a bad timezone', () => {
    expect(todayIn('Mars/Olympus_Mons')).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })
})