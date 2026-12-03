import { getTableColumns, getTableName, is } from 'drizzle-orm'
import { PgTable } from 'drizzle-orm/pg-core'
import { describe, expect, it } from 'vitest'
import * as schema from '../src/db/schema'
import {
  GLOBAL_TABLE_NAMES,
  GLOBAL_TABLES,
  IDENTITY_TABLE_NAMES,
  IDENTITY_TABLES,
  TENANT_ROOT_TABLES,
  TENANT_TABLE_NAMES,
  TENANT_TABLES,
} from '../src/db/tenant/tables'

const exportedTables = new Map<string, PgTable>()
for (const value of Object.values(schema)) {
  if (is(value, PgTable)) exportedTables.set(getTableName(value), value)
}

const rootNames = new Set(TENANT_ROOT_TABLES.map((t) => t.name))

/** Every name that appears in one of the four registries. */
const classifiedNames = new Set([
  ...TENANT_TABLE_NAMES,
  ...rootNames,
  ...IDENTITY_TABLE_NAMES,
  ...GLOBAL_TABLE_NAMES,
])

describe('TENANT_TABLES registry', () => {
  it('has no duplicate entries', () => {
    expect(TENANT_TABLE_NAMES.size).toBe(TENANT_TABLES.length)
  })

  it('maps every entry to a business_id column', () => {
    for (const entry of TENANT_TABLES) {
      expect(entry.businessIdColumn.name, entry.name).toBe('business_id')
    }
  })

  it('only registers tables that exist in the schema', () => {
    for (const entry of TENANT_TABLES) {
      expect(exportedTables.has(entry.name), entry.name).toBe(true)
    }
  })

  it('registers every exported table that carries a businessId', () => {
    const unregistered: string[] = []
    for (const [name, table] of exportedTables) {
      const columns = getTableColumns(table) as Record<string, unknown>
      if ('businessId' in columns && !TENANT_TABLE_NAMES.has(name) && !GLOBAL_TABLE_NAMES.has(name)) {
        unregistered.push(name)
      }
    }
    expect(unregistered).toEqual([])
  })

  it('does not allowlist tables that are already tenant-scoped', () => {
    for (const name of GLOBAL_TABLE_NAMES) {
      expect(TENANT_TABLE_NAMES.has(name), name).toBe(false)
      expect(exportedTables.has(name), name).toBe(true)
    }
  })

  it('keeps the tenant root and identity tables out of the registry', () => {
    for (const globalTable of ['users', 'businesses', 'platform_admins']) {
      expect(TENANT_TABLE_NAMES.has(globalTable), globalTable).toBe(false)
    }
  })

  it('covers the tenancy baseline the PRD depends on', () => {
    for (const required of [
      'memberships',
      'customers',
      'invoices',
      'invoice_items',
      'payment_intents',
      'payments',
      'expenses',
      'files',
      'audit_logs',
      'subscriptions',
    ]) {
      expect(TENANT_TABLE_NAMES.has(required), required).toBe(true)
    }
  })
})

describe('coverage', () => {
  // The rule that makes a missing policy a build failure instead of an incident.
  it('classifies every table in the schema exactly once', () => {
    const unclassified = [...exportedTables.keys()].filter((name) => !classifiedNames.has(name))
    expect(unclassified).toEqual([])
  })

  it('puts each table in one registry only', () => {
    for (const name of classifiedNames) {
      const memberships = [
        TENANT_TABLE_NAMES.has(name),
        rootNames.has(name),
        IDENTITY_TABLE_NAMES.has(name),
        GLOBAL_TABLE_NAMES.has(name),
      ].filter(Boolean)
      expect(memberships, name).toHaveLength(1)
    }
  })

  it('never names a table that does not exist', () => {
    for (const name of classifiedNames) {
      expect(exportedTables.has(name), name).toBe(true)
    }
  })
})

describe('IDENTITY_TABLES registry', () => {
  it('keys each entry on a column the table actually has', () => {
    for (const { name, selfColumn } of IDENTITY_TABLES) {
      const columns = getTableColumns(exportedTables.get(name)!) as Record<string, { name: string }>
      const columnNames = Object.values(columns).map((c) => c.name)
      expect(columnNames, name).toContain(selfColumn.name)
    }
  })

  it('holds no tenant-scoped table', () => {
    for (const { name } of IDENTITY_TABLES) {
      const columns = getTableColumns(exportedTables.get(name)!) as Record<string, unknown>
      expect('businessId' in columns, name).toBe(false)
    }
    expect(IDENTITY_TABLE_NAMES.size).toBe(IDENTITY_TABLES.length)
  })

  it('protects the two tables a signed-in person owns a row in', () => {
    // users: the mirror row the app writes on first sign-in.
    // platform_admins: read by the app role to answer "am I an admin" — which it
    // could not answer safely while the table was globally readable.
    expect(IDENTITY_TABLE_NAMES.has('users')).toBe(true)
    expect(IDENTITY_TABLE_NAMES.has('platform_admins')).toBe(true)
  })
})

describe('GLOBAL_TABLES registry', () => {
  it('gives every entry a reason', () => {
    for (const [name, reason] of Object.entries(GLOBAL_TABLES)) {
      expect(reason.length, name).toBeGreaterThan(40)
    }
  })
})
