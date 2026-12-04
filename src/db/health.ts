import { sql } from 'drizzle-orm'
import { getAppDb } from './client'

/**
 * Deployment liveness probe, as the app role.
 *
 * Lives here rather than in the route because reaching for the raw client is
 * confined to src/db — a lint rule enforces that, and it is right to: every
 * other caller in the app must go through withTenant/withUser, where the tenant
 * context is set and RLS applies. This is the one query that is deliberately
 * about the connection rather than about any tenant's data.
 *
 * `select 1` touches no table, so it reads nothing and can leak nothing. It does
 * prove the things that actually break: the pool, the TLS mode, the app role's
 * password and its grants.
 */
export async function pingDatabase(): Promise<void> {
  await getAppDb().execute(sql`select 1`)
}
