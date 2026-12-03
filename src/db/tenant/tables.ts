import { getTableColumns, getTableName } from 'drizzle-orm'
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core'
import {
  adminAccessLog,
  auditLogs,
  bankAccounts,
  businesses,
  customers,
  expenseCategories,
  expenses,
  files,
  invitations,
  invoiceItems,
  invoices,
  memberships,
  notifications,
  paymentIntents,
  payments,
  platformAdmins,
  subscriptions,
  users,
  webhookEvents,
} from '../schema'

/**
 * THE single source of truth for tenant isolation.
 *
 * Adding a tenant-scoped table means adding it here. The RLS policies are
 * generated from this list (`npm run db:rls`), and `npm run db:check` fails the
 * build if a table carrying business_id exists in the schema but not here.
 *
 * Deliberately absent, each covered by another registry below:
 *   users, platform_admins       — identity rows; see IDENTITY_TABLES
 *   businesses                   — the tenant root; see TENANT_ROOT_TABLES
 *   webhook_events,
 *   admin_access_log             — no correct predicate exists; see GLOBAL_TABLES
 *
 * Every exported table in src/db/schema must appear in exactly one of the four
 * registries. `npm run db:check` enforces that, so "new table, no policy" is a
 * build failure rather than a discovery made during an incident.
 */
export interface TenantTableEntry {
  readonly table: PgTable
  readonly name: string
  readonly businessIdColumn: PgColumn
}

function entry(table: PgTable): TenantTableEntry {
  const name = getTableName(table)
  const columns = getTableColumns(table) as Record<string, PgColumn | undefined>
  const businessIdColumn = columns.businessId

  if (!businessIdColumn) {
    throw new Error(
      `Table "${name}" is registered as a tenant table but has no businessId column. ` +
        `Every tenant table needs business_id for row-level security.`,
    )
  }
  if (businessIdColumn.name !== 'business_id') {
    throw new Error(
      `Table "${name}" maps businessId to column "${businessIdColumn.name}", expected "business_id". ` +
        `The RLS policies are generated against the snake_case name.`,
    )
  }

  return { table, name, businessIdColumn }
}

export const TENANT_TABLES: readonly TenantTableEntry[] = [
  memberships,
  invitations,
  bankAccounts,
  customers,
  invoices,
  invoiceItems,
  paymentIntents,
  payments,
  expenseCategories,
  expenses,
  files,
  notifications,
  auditLogs,
  subscriptions,
].map(entry)

export const TENANT_TABLE_NAMES: ReadonlySet<string> = new Set(TENANT_TABLES.map((t) => t.name))

/**
 * The tenant root itself. It has no business_id — its primary key IS the tenant
 * id — so it needs a different predicate: "this row is the tenant I am acting
 * as", not "this row belongs to my tenant".
 *
 * Without this, `businesses` was readable in full by the app role, and one
 * missing WHERE clause would have listed every merchant on the platform. It is
 * kept separate from TENANT_TABLES because the predicate differs, not because
 * the protection does.
 *
 * Consequence to be aware of: provisioning a new tenant cannot happen under
 * this policy — the row being inserted is not the current tenant. Tenant
 * creation runs through the platform role (see withPlatform), which is correct:
 * creating a tenant is a platform operation, not a tenant one.
 */
export const TENANT_ROOT_TABLES: readonly Pick<TenantTableEntry, 'table' | 'name'>[] = [
  { table: businesses, name: getTableName(businesses) },
]

/**
 * Identity tables: global rows that belong to one person rather than one tenant.
 *
 * `users` and `platform_admins` are readable by the app role and carry no
 * business_id, so neither tenant policy applies. Without a policy here the app
 * role could read every row — the full list of merchants' staff, and who holds
 * platform admin. That is the same class of leak as a cross-tenant read, one
 * level up: it crosses *people* instead of businesses.
 *
 * The predicate is "this row is me", keyed on `app.user_id` — the companion of
 * `app.business_id` — which `withUser` (and `withTenant(…, { userId })`) set.
 *
 * The self column differs per table: `users.id` IS the person, while
 * `platform_admins` has its own surrogate key and points at a person through
 * `user_id`. Naming it per entry keeps the predicate honest instead of assuming
 * every identity table is keyed like `users`.
 *
 * Consequences worth knowing:
 *   - Provisioning must run inside `withUser(newId)`: the INSERT is checked
 *     against the setting, so "insert my own row" is the only allowed write.
 *   - Nobody can read another person's row, including an admin reading a
 *     support case — that path goes through the platform role, as it should.
 */
export interface IdentityTableEntry {
  readonly table: PgTable
  readonly name: string
  /** Column holding the acting user's id. Compared to `app.user_id`. */
  readonly selfColumn: PgColumn
}

function identityEntry(table: PgTable, selfColumnKey: string): IdentityTableEntry {
  const name = getTableName(table)
  const columns = getTableColumns(table) as Record<string, PgColumn | undefined>
  const selfColumn = columns[selfColumnKey]

  if (!selfColumn) {
    throw new Error(
      `Table "${name}" is registered as an identity table but has no "${selfColumnKey}" column. ` +
        `The generated policy compares that column to the app.user_id setting.`,
    )
  }
  if ('businessId' in columns) {
    throw new Error(
      `Table "${name}" carries business_id and is registered as an identity table. ` +
        `Tenant-scoped tables belong in TENANT_TABLES.`,
    )
  }

  return { table, name, selfColumn }
}

export const IDENTITY_TABLES: readonly IdentityTableEntry[] = [
  identityEntry(users, 'id'),
  identityEntry(platformAdmins, 'userId'),
]

export const IDENTITY_TABLE_NAMES: ReadonlySet<string> = new Set(IDENTITY_TABLES.map((t) => t.name))

/**
 * Tables with no correct predicate at all, and therefore no policy.
 *
 * RLS cannot protect them: `webhook_events` is written before a tenant is known,
 * and `admin_access_log` records access that happened *outside* the tenant being
 * accessed. A policy here would either hide the rows an operator needs or be a
 * tautology. The protection is the opposite of a predicate: the app role is
 * revoked on these tables outright, and only the platform role — BYPASSRLS,
 * audited — may touch them.
 *
 * Keep this list short, and give every entry a reason. `db:check` fails on any
 * table that is in none of the four registries, so nothing lands here by
 * omission.
 */
export const GLOBAL_TABLES: Readonly<Record<string, string>> = {
  webhook_events:
    'Raw provider log. Must record events whose tenant cannot be resolved (unknown reference) — the exact case an operator needs. Platform role only.',
  admin_access_log:
    'Audit of platform access to tenants. Written and read from outside a tenant, so it cannot itself be tenant-scoped. Platform role only.',
}

export const GLOBAL_TABLE_NAMES: ReadonlySet<string> = new Set(Object.keys(GLOBAL_TABLES))
