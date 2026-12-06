import { describe, expect, it } from 'vitest'
import { longDate, methodLabel, safeColor } from '../src/invoices/print-format'

/**
 * The guards on the printed invoice.
 *
 * `safeColor` is the one that matters: `businesses.brand_color` is a varchar, so it
 * holds whatever was typed into it, and it is written into a `style` attribute on a
 * document that gets printed and forwarded. The test below is not about colours — it
 * is about a value that is not one ever reaching CSS.
 */

describe('safeColor', () => {
  it('passes a six-digit hex', () => {
    expect(safeColor('#1a2b3c')).toBe('#1a2b3c')
  })

  it('refuses a three-digit hex', () => {
    // The column is a seven-character hex. Accepting `#abc` would mean the page and
    // the database disagree about what a brand colour is.
    expect(safeColor('#abc')).toBeNull()
  })

  it('refuses a style injection', () => {
    expect(safeColor('red; background-image: url(https://example.test/x)')).toBeNull()
  })

  it('refuses a css variable reference', () => {
    expect(safeColor('var(--oc-ink)')).toBeNull()
  })

  it('refuses null and the empty string', () => {
    expect(safeColor(null)).toBeNull()
    expect(safeColor('')).toBeNull()
  })

  it('refuses a hex with a trailing character', () => {
    expect(safeColor('#1a2b3cz')).toBeNull()
  })
})

describe('longDate', () => {
  it('renders a date in long form', () => {
    expect(longDate('2026-04-17')).toBe('17 April 2026')
  })

  it('renders the first of a month', () => {
    expect(longDate('2026-01-01')).toBe('1 January 2026')
  })

  it('passes an unparseable value through rather than printing 1970', () => {
    // A bad value is a data problem worth seeing on the page, not a silent epoch.
    expect(longDate('not-a-date')).toBe('not-a-date')
  })

  it('does not shift the day across midnight', () => {
    // Rendered in UTC on purpose: a date column has no time, and formatting it in a
    // locale behind UTC would print the day before.
    expect(longDate('2026-03-01')).toBe('1 March 2026')
  })
})

describe('methodLabel', () => {
  it('names the three methods a payment can carry', () => {
    expect(methodLabel('link')).toBe('Card / transfer via link')
    expect(methodLabel('cash')).toBe('Cash')
    expect(methodLabel('transfer')).toBe('Bank transfer')
  })

  it('passes an unknown method through rather than blanking the line', () => {
    expect(methodLabel('cheque')).toBe('cheque')
  })
})