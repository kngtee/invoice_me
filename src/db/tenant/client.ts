import { sql } from 'drizzle-orm'
import { getAppDb, getPlatformDb, type AppDatabase } from '../client'
import { tenantSetting } from '../config'

/**
 * Tenant-scoped database access.
 *
 * This module is the only sanctioned way to run tenant queries. Everything else
 * in the app depends on it, and a lint rule bans importing the raw client from
 * feature code.
 *
 * The mechanism is one line: `set_config('app.business_id', $1, true)` at the
 * start of every transaction. `true` makes it transaction-local, so it is
 * correct under PgBouncer's transaction pooling — a session-level SET would
 * leak the tenant into the next request that borrowed the connection.
 */

export class TenantContextError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TenantContextError'
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

/**
 * Rejects anything that is not a uuid before it reaches the database. Not a
 * substitute for authorization — it just turns a malformed id into a clean
 * error instead of a Postgres cast failure.
 */
export function assertTenantId(value: unknown): string {
  if (typeof value !== 'string' || !UUID_RE.test(value)) {
    throw new TenantContextError(`Invalid tenant id: ${JSON.stringify(value)}`)
  }
  return value
}

export type TenantTx = Parameters<Parameters<AppDatabase['transaction']>[0]>[0]

/**
 * Runs `fn` inside a transaction whose tenant context is set. RLS then limits
 * every statement to that tenant — a forgotten WHERE clause returns nothing
 * rather than another merchant's data.
 *
 * The tenant id must come from a trusted resolution step (session membership,
 * public token, webhook reference), never from a request body.
 */
export async function withTenant<T>(
  businessId: string,
  fn: (tx: TenantTx) => Promise<T>,
): Promise<T> {
  const tenantId = assertTenantId(businessId)
  const db = getAppDb()

  return db.transaction(async (tx) => {
    // Parameterised: the setting name and the uuid are both bound, so neither
    // can smuggle SQL in.
    await tx.execute(sql`select set_config(${tenantSetting()}, ${tenantId}, true)`)
    return fn(tx as TenantTx)
  })
}

/**
 * Platform-scoped access, bypassing RLS. Use only where the work is inherently
 * cross-tenant, and log it: see admin_access_log.
 */
export type PlatformTx = TenantTx

export async function withPlatform<T>(fn: (tx: PlatformTx) => Promise<T>): Promise<T> {
  const db = getPlatformDb()
  return db.transaction(async (tx) => fn(tx as PlatformTx))
}

/** The tenant currently in scope, or null outside a tenant transaction. */
export async function currentTenantId(tx: TenantTx): Promise<string | null> {
  const result = (await tx.execute(
    sql`select current_setting(${tenantSetting()}, true) as id`,
  )) as unknown as { rows: Array<{ id: string | null }> }
  return result.rows[0]?.id ?? null
}

/**
 * Resolves the tenant that owns a payment reference, for the webhook.
 *
 * This is one of exactly two legitimate cross-tenant reads in the system (the
 * other is tenant provisioning). A webhook arrives with no session and no
 * tenant, so *something* has to look across tenants to find out which tenant
 * the event belongs to. That lookup is:
 *
 *   - a single indexed hit on the globally unique payment_intents.reference,
 *   - returning one column: the business id,
 *   - and nothing else.
 *
 * The caller then re-enters `withTenant(businessId, …)` for every subsequent
 * statement, so all the work after resolution is under RLS. Do not broaden this
 * function; if the webhook needs more fields, read them inside the tenant
 * transaction.
 */
export async function resolveBusinessIdByPaymentReference(
  reference: string,
): Promise<string | null> {
  if (typeof reference !== 'string' || !/^[A-Za-z0-9_.:-]{1,128}$/.test(reference)) {
    throw new TenantContextError(`Malformed provider reference: ${JSON.stringify(reference)}`)
  }

  const result = (await getPlatformDb().execute(
    sql`select business_id from payment_intents where reference = ${reference} limit 1`,
  )) as unknown as { rows: Array<{ business_id: string }> }

  const businessId = result.rows[0]?.business_id
  return businessId ? assertTenantId(businessId) : null
}

/**
 * Iterates active tenants one at a time, each in its own tenant transaction.
 *
 * This is the shape every scheduled job must take: enumerate with the platform
 * role, then do the work as each tenant. A job that batches across tenants in
 * one transaction loses the tenant context and, with RLS on, sees nothing — or
 * worse, tempts someone to reach for BYPASSRLS to "fix" it.
 */
export async function forEachActiveTenant(
  fn: (businessId: string) => Promise<void>,
): Promise<{ processed: number; failed: Array<{ businessId: string; error: unknown }> }> {
  const platform = getPlatformDb()
  const result = (await platform.execute(
    sql`select id from businesses where status = 'active' and deleted_at is null order by id`,
  )) as unknown as { rows: Array<{ id: string }> }

  const failed: Array<{ businessId: string; error: unknown }> = []
  let processed = 0

  for (const { id } of result.rows) {
    try {
      await fn(assertTenantId(id))
      processed += 1
    } catch (error) {
      // One tenant's failure must not stop the others — the next run retries it.
      failed.push({ businessId: id, error })
    }
  }

  return { processed, failed }
}
