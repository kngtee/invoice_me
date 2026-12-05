/**
 * Invoice arithmetic, in kobo.
 *
 * Every amount is an integer number of minor units and never a float, because
 * `0.1 + 0.2` is not a price. `quantity` is the one exception — 2.5 hours of work
 * is a real line item — so it arrives as a decimal string and is rounded back to
 * kobo once, per line, rather than being carried around as a float.
 *
 * The functions here are pure so the rules can be tested without a database, and so
 * the create route and any future edit route cannot disagree about what a total is.
 */

export class AmountError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AmountError'
  }
}

/** Largest value a bigint column will accept with a sane margin; beyond it is a typo. */
const MAX_AMOUNT = 1_000_000_000_000 // ₦10bn in kobo
const MAX_QUANTITY = 1_000_000

/**
 * `quantity × unitPrice`, rounded half-up to kobo.
 *
 * Read through `Number` after an explicit format check: `Number('2,5')` is NaN and
 * `Number('')` is 0, both of which would silently produce a wrong total instead of
 * an error, so the string is validated first.
 */
export function lineTotal(quantity: string | number, unitPriceKobo: number): number {
  const raw = typeof quantity === 'number' ? String(quantity) : quantity.trim()
  if (!/^\d+(\.\d{1,3})?$/.test(raw)) {
    throw new AmountError('Quantity must be a positive number with at most 3 decimals.')
  }

  const quantityValue = Number(raw)
  if (!Number.isFinite(quantityValue) || quantityValue <= 0) {
    throw new AmountError('Quantity must be greater than zero.')
  }
  if (quantityValue > MAX_QUANTITY) {
    throw new AmountError('Quantity is unreasonably large.')
  }

  assertAmount(unitPriceKobo, 'Unit price')

  // Both factors are non-negative and bounded, so the product is exact well inside
  // double precision; the rounding is for the 3-decimal quantity, not for the money.
  const total = Math.round(quantityValue * unitPriceKobo)
  if (total > MAX_AMOUNT) throw new AmountError('Line total is too large.')
  return total
}

/** Rejects a non-integer, a negative, or a value no invoice should carry. */
export function assertAmount(value: number, label: string): void {
  if (!Number.isSafeInteger(value)) {
    throw new AmountError(`${label} must be a whole number of kobo.`)
  }
  if (value < 0) throw new AmountError(`${label} cannot be negative.`)
  if (value > MAX_AMOUNT) throw new AmountError(`${label} is too large.`)
}

export interface Totals {
  subtotal: number
  discount: number
  tax: number
  total: number
}

/**
 * The invoice header, from its lines.
 *
 * Tax is applied to the discounted subtotal, which is the order a Nigerian VAT
 * invoice is written in. Discount is capped at the subtotal so a total can never go
 * negative — `invoices_total_nonneg` would refuse it at the database anyway, but a
 * clear error beats a constraint violation.
 */
export function invoiceTotals(input: {
  lineTotals: readonly number[]
  discountKobo?: number
  /** Basis points, e.g. 750 = 7.5%. Integer, so no float ever reaches the total. */
  taxBasisPoints?: number
}): Totals {
  const subtotal = input.lineTotals.reduce((sum, value) => sum + value, 0)
  if (subtotal > MAX_AMOUNT) throw new AmountError('Invoice subtotal is too large.')

  const discount = input.discountKobo ?? 0
  assertAmount(discount, 'Discount')
  if (discount > subtotal) {
    throw new AmountError('Discount cannot be larger than the subtotal.')
  }

  const basisPoints = input.taxBasisPoints ?? 0
  if (!Number.isSafeInteger(basisPoints) || basisPoints < 0 || basisPoints > 10_000) {
    throw new AmountError('Tax rate must be between 0 and 10000 basis points.')
  }

  const taxable = subtotal - discount
  const tax = Math.round((taxable * basisPoints) / 10_000)
  const total = taxable + tax

  if (total > MAX_AMOUNT) throw new AmountError('Invoice total is too large.')

  return { subtotal, discount, tax, total }
}

/** Kobo → "₦1,234.56". Display only; nothing compares formatted strings. */
export function formatKobo(amountKobo: number, currency = 'NGN'): string {
  const symbol = currency === 'NGN' ? '₦' : `${currency} `
  const sign = amountKobo < 0 ? '-' : ''
  const absolute = Math.abs(amountKobo)
  const naira = Math.floor(absolute / 100)
  const kobo = absolute % 100
  const grouped = naira.toLocaleString('en-NG')
  return `${sign}${symbol}${grouped}.${String(kobo).padStart(2, '0')}`
}
