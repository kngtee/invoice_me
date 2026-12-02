import { getTableColumns, getTableName, is } from 'drizzle-orm'
import { PgTable } from 'drizzle-orm/pg-core'
import { describe, expect, it } from 'vitest'
import * as schema from '../src/db/schema'
import {
  NON_TENANT_BUSINESS_SCOPED,
  TENANT_TABLE_NAMES,
  TENANT_TABLES,
} from '../src/db/tenant/tables'

const exportedTables = new Map<string, PgTable>()
for (const value of Object.values(schema)) {
  if (is(value, PgTable)) exportedTables.set(getTableName(value), value)
}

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
      if ('businessId' in columns && !TENANT_TABLE_NAMES.has(name) && !(name in NON_TENANT_BUSINESS_SCOPED)) {
        unregistered.push(name)
      }
    }
    expect(unregistered).toEqual([])
  })

  it('does not allowlist tables that are already tenant-scoped', () => {
    for (const name of Object.keys(NON_TENANT_BUSINESS_SCOPED)) {
      expect(TENANT_TABLE_NAMES.has(name), name).toBe(false)
      expect(exportedTables.has(name), name).toBe(true)
    }
  })

  it('keeps the tenant root and global tables out of the registry', () => {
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
