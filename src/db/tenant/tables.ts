import { getTableColumns, getTableName } from 'drizzle-orm'
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core'
import {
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
  subscriptions,
} from '../schema'

/**
 * THE single source of truth for tenant isolation.
 *
 * Adding a tenant-scoped table means adding it here. The RLS policies are
 * generated from this list (`npm run db:rls`), and `npm run db:check` fails the
 * build if a table carrying business_id exists in the schema but not here.
 *
 * Deliberately absent:
 *   users, businesses           — global / the tenant root itself
 *   platform_admins             — global, not a tenant
 *   webhook_events              — global log; logged before a tenant is known
 *   admin_access_log            — global audit of platform access
 * See NON_TENANT_BUSINESS_SCOPED for the explanation of the last two.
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
 * Tables that carry a business_id but are intentionally NOT under tenant RLS.
 * They are reachable only through the platform role (BYPASSRLS) and every use
 * is audited. Keeping this list explicit is what lets the coverage check stay
 * strict instead of sprouting exceptions in the checker itself.
 */
export const NON_TENANT_BUSINESS_SCOPED: Readonly<Record<string, string>> = {
  webhook_events:
    'Raw provider log. Must record events whose tenant cannot be resolved (unknown reference) — the exact case an operator needs. Platform role only.',
  admin_access_log:
    'Audit of platform access to tenants. Written and read from outside a tenant, so it cannot itself be tenant-scoped.',
}
