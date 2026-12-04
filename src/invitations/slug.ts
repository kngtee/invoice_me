import { createInvitationToken } from './token'

/**
 * Tenant slugs, derived from the business name.
 *
 * Pure and separate from the service so it can be tested without a database — and
 * so the rule lives in one place when slugs become routable (`{slug}.app.com`).
 */

/** Lowercase, alphanumeric and dashes, truncated, always suffixed. */
export function slugFor(name: string, suffix: string): string {
  const base = name
    .toLowerCase()
    .normalize('NFKD')
    // Strip the diacritics NFKD just split off, so "Café" becomes "cafe", not "caf-".
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)

  // Always suffixed: two customers may legitimately share a name, and a suffix
  // stops a never-claimed signup from holding a name someone else wants.
  return `${base || 'business'}-${suffix}`
}

/** Six lowercase characters for the suffix, taken from the same CSPRNG. */
export function shortSuffix(): string {
  return createInvitationToken().slice(0, 6).toLowerCase().replace(/[^a-z0-9]/g, 'x')
}
