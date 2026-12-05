import { describe, expect, it } from 'vitest'
import { AmountError, formatKobo, invoiceTotals, lineTotal } from '../src/invoices/totals'

/**
 * Money in integer kobo.
 *
 * These are the rules the create route trusts, so they are tested without a database:
 * a quantity that is a decimal (2.5 hours), a unit price that is not a whole number of
 * kobo, a discount larger than the subtotal. Each must fail loudly rather than round
 * into a plausible-looking total.
 */

describe('lineTotal', () => {
  it('multiplies whole quantities exactly', () => {
    expect(lineTotal('3', 150_000)).toBe(450_000)
  })

  it('rounds a fractional quantity to kobo', () => {
    // 2.5 hours at ₦1,200.00 → ₦3,000.00
    expect(lineTotal('2.5', 120_000)).toBe(300_000)
    // 0.333 × ₦0.03 (3 kobo) = 0.999 kobo → 1 kobo, not 0.
    expect(lineTotal('0.333', 3)).toBe(1)
  })

  it('accepts a number as well as a string', () => {
    expect(lineTotal(2, 500)).toBe(1_000)
  })

  it('refuses text that Number() would quietly accept', () => {
    // Number('') is 0 and Number('2,5') is NaN; both would be silent arithmetic.
    expect(() => lineTotal('', 100)).toThrow(AmountError)
    expect(() => lineTotal('2,5', 100)).toThrow(AmountError)
    expect(() => lineTotal('abc', 100)).toThrow(AmountError)
    expect(() => lineTotal('-1', 100)).toThrow(AmountError)
    expect(() => lineTotal('0', 100)).toThrow(AmountError)
  })

  it('refuses more than three decimal places', () => {
    expect(() => lineTotal('1.0001', 100)).toThrow(AmountError)
  })

  it('refuses a unit price that is not a whole number of kobo', () => {
    expect(() => lineTotal('1', 100.5)).toThrow(AmountError)
    expect(() => lineTotal('1', -100)).toThrow(AmountError)
    expect(() => lineTotal('1', Number.NaN)).toThrow(AmountError)
  })
})

describe('invoiceTotals', () => {
  it('sums lines when there is no tax or discount', () => {
    expect(invoiceTotals({ lineTotals: [100_000, 250_000] })).toEqual({
      subtotal: 350_000,
      discount: 0,
      tax: 0,
      total: 350_000,
    })
  })

  it('applies tax to the discounted subtotal', () => {
    // ₦5,000 − ₦500 = ₦4,500; 7.5% VAT = ₦337.50 → 33,750 kobo (half-up).
    expect(invoiceTotals({ lineTotals: [500_000], discountKobo: 50_000, taxBasisPoints: 750 }))
      .toEqual({ subtotal: 500_000, discount: 50_000, tax: 33_750, total: 483_750 })
  })

  it('rounds tax half-up on the exact half-kobo', () => {
    // 1 kobo × 50% = 0.5 kobo → 1, not 0.
    expect(invoiceTotals({ lineTotals: [1], taxBasisPoints: 5_000 }).tax).toBe(1)
  })

  it('refuses a discount larger than the subtotal', () => {
    expect(() => invoiceTotals({ lineTotals: [100], discountKobo: 101 })).toThrow(AmountError)
  })

  it('refuses a tax rate outside 0–100%', () => {
    expect(() => invoiceTotals({ lineTotals: [100], taxBasisPoints: -1 })).toThrow(AmountError)
    expect(() => invoiceTotals({ lineTotals: [100], taxBasisPoints: 10_001 })).toThrow(AmountError)
  })

  it('refuses a fractional discount', () => {
    expect(() => invoiceTotals({ lineTotals: [100], discountKobo: 1.5 })).toThrow(AmountError)
  })

  it('adds up to zero for an empty invoice', () => {
    expect(invoiceTotals({ lineTotals: [] }).total).toBe(0)
  })
})

describe('formatKobo', () => {
  it('writes naira with two kobo digits', () => {
    expect(formatKobo(483_750)).toBe('₦4,837.50')
    expect(formatKobo(1)).toBe('₦0.01')
    expect(formatKobo(0)).toBe('₦0.00')
  })

  it('keeps a negative sign outside the symbol', () => {
    expect(formatKobo(-1_000)).toBe('-₦10.00')
  })

  it('names the currency when it is not naira', () => {
    expect(formatKobo(1_000, 'USD')).toBe('USD 10.00')
  })
})
