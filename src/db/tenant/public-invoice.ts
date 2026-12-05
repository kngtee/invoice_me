import { sql } from 'drizzle-orm'
import { getPlatformDb } from '../client'

/**
 * The tenant behind a public invoice token — the second unauthenticated entrance.
 *
 * `/i/{token}` has no session, and the token is the only thing the visitor holds, so
 * there is no `app.business_id` to set until the token has been resolved. That makes
 * this a platform-role read, and it is kept to one column of one table for exactly
 * that reason:
 *
 *   select business_id from invoices where public_token = $1 limit 1
 *
 * `public_token` is 24 random bytes behind a unique index, so the lookup cannot be
 * enumerated and cannot return two rows. It runs *before* the tenant transaction, and
 * everything afterwards — the invoice, its lines, its customer — runs inside
 * `withTenant`, where RLS is back in charge.
 *
 * This is the same shape as `resolveBusinessIdByPaymentReference`: resolve the tenant
 * narrowly, then do the work as that tenant.
 */
export async function resolveBusinessIdByPublicToken(token: string): Promise<string | null> {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(token)) {
    // A malformed token is indistinguishable from a wrong one on purpose: both are
    // "not found" to the visitor.
    return null
  }

  const result = (await getPlatformDb().execute(
    sql`select business_id from invoices where public_token = ${token} limit 1`,
  )) as unknown as { rows: Array<{ business_id: string }> }

  return result.rows[0]?.business_id ?? null
}
