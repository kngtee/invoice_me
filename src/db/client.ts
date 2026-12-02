import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import {
  assertConnectsAs,
  connectionString as connectionUrl,
  roleNames,
  type RoleKey,
} from './config'
import { loadEnvFile } from './env'
import * as schema from './schema'

loadEnvFile()

export type AppDatabase = NodePgDatabase<typeof schema>

type DbKey = 'app' | 'platform' | 'migration'

interface DbSpec {
  key: DbKey
  label: string
  max: number
  /** Reject a pool that authenticates as any role other than this one. */
  assertRole?: 'app' | 'platform'
}

/** The migration pool connects as the owner role; the other two map one to one. */
const ROLE_FOR_KEY: Record<DbKey, RoleKey> = {
  app: 'app',
  platform: 'platform',
  migration: 'owner',
}

/**
 * Three separate connections, because tenancy is only real if the roles are.
 * Nothing in a request handler should ever reach for `getPlatformDb`.
 *
 * The URLs are resolved by `src/db/config.ts`, which swaps per-role credentials
 * into the provider-issued URL. Reading `DATABASE_URL` here directly would
 * authenticate as the provider's admin role — which carries BYPASSRLS — and
 * turn every policy in the database into a no-op.
 */
const SPECS: Record<DbSpec['key'], DbSpec> = {
  app: { key: 'app', label: 'invoice_app', max: 10, assertRole: 'app' },
  platform: { key: 'platform', label: 'invoice_platform', max: 3, assertRole: 'platform' },
  migration: { key: 'migration', label: 'invoice_owner', max: 2 },
}

const instances = new Map<DbSpec['key'], { pool: Pool; db: AppDatabase }>()

function get(spec: DbSpec): { pool: Pool; db: AppDatabase } {
  const existing = instances.get(spec.key)
  if (existing) return existing

  const connectionString = connectionUrl(ROLE_FOR_KEY[spec.key])
  if (spec.assertRole) {
    assertConnectsAs(connectionString, roleNames()[spec.assertRole])
  }

  const pool = new Pool({
    connectionString,
    max: spec.max,
    application_name: spec.label,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    // Statement and lock timeouts are set on the roles themselves
    // (src/db/roles.ts) so a single misbehaving connection cannot dodge them.
  })

  // Without this, an idle client error (server restart, network drop) crashes
  // the process with an unhandled 'error' event.
  pool.on('error', (err) => {
    console.error(`[db:${spec.label}] idle client error`, err)
  })

  const db = drizzle(pool, { schema, logger: process.env.DB_LOGGER === 'true' })
  const created = { pool, db }
  instances.set(spec.key, created)
  return created
}

/** Tenant traffic. NOSUPERUSER, NOBYPASSRLS: every query is subject to RLS. */
export function getAppDb(): AppDatabase {
  return get(SPECS.app).db
}

/**
 * BYPASSRLS. Only for: tenant purge, backups, cross-tenant reconciliation, and
 * the audited support path. Callers must write to admin_access_log.
 */
export function getPlatformDb(): AppDatabase {
  return get(SPECS.platform).db
}

/** DDL only: migrations and the RLS policies. */
export function getMigrationDb(): AppDatabase {
  return get(SPECS.migration).db
}

export async function closeDbPools(): Promise<void> {
  await Promise.all([...instances.values()].map(({ pool }) => pool.end()))
  instances.clear()
}
