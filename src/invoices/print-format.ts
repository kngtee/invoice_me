/**
 * The three formatting rules on the printed invoice, kept apart from the component.
 *
 * They are pure, and two of them are guards rather than formatting: a brand colour is
 * user-supplied text that ends up in a `style` attribute, and a date arrives as a
 * `YYYY-MM-DD` string that a document must render in the long form. Testing them needs
 * no DOM, no database and no React.
 */

/**
 * A brand colour is only ever used as a colour, never as CSS.
 *
 * `businesses.brand_color` is a varchar, so anything can be stored in it. Only a
 * six-digit hex passes, which is what makes it safe to put in an inline style at all:
 * a value like `red; background: url(...)` would otherwise be a style injection into
 * a document that gets printed and forwarded.
 */
export function safeColor(value: string | null): string | null {
  return value && /^#[0-9a-f]{6}$/i.test(value) ? value : null
}

/** `2026-04-17` as a reader expects to see it on a document. */
export function longDate(value: string): string {
  const parsed = new Date(`${value}T00:00:00Z`)
  if (Number.isNaN(parsed.getTime())) return value
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(parsed)
}

const METHOD_LABELS: Record<string, string> = {
  link: 'Card / transfer via link',
  cash: 'Cash',
  transfer: 'Bank transfer',
}

/** A stored enum value, in words. An unrecognised one is passed through rather than blanked. */
export function methodLabel(method: string): string {
  return METHOD_LABELS[method] ?? method
}