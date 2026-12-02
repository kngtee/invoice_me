import { describe, expect, it } from 'vitest'
import { buildTenantRlsSql, quoteIdent } from '../src/db/tenant/rls'
import { TENANT_ROOT_TABLES, TENANT_TABLES } from '../src/db/tenant/tables'

const config = {
  appRole: 'invoice_app',
  platformRole: 'invoice_platform',
  setting: 'app.business_id',
}

const POLICY_COUNT = TENANT_TABLES.length + TENANT_ROOT_TABLES.length

/** Block for one table, so assertions do not accidentally match a neighbour. */
function blockFor(sql: string, table: string): string {
  const start = sql.indexOf(`-- ${table}\n`)
  expect(start, `no block for ${table}`).toBeGreaterThanOrEqual(0)
  const end = sql.indexOf('\n\n', start)
  return end === -1 ? sql.slice(start) : sql.slice(start, end)
}

describe('buildTenantRlsSql', () => {
  it('is deterministic', () => {
    expect(buildTenantRlsSql(config)).toBe(buildTenantRlsSql(config))
  })

  it('emits one policy per protected table', () => {
    const sql = buildTenantRlsSql(config)
    const policies = sql.match(/^CREATE POLICY tenant_(isolation|self) ON/gm) ?? []
    expect(policies).toHaveLength(POLICY_COUNT)
  })

  it('enables, forces and checks every registered table', () => {
    const sql = buildTenantRlsSql(config)
    for (const { name } of TENANT_TABLES) {
      const block = blockFor(sql, name)
      expect(block, name).toContain('ENABLE ROW LEVEL SECURITY')
      expect(block, name).toContain('FORCE ROW LEVEL SECURITY')
      // WITH CHECK is what stops a write stamped with another tenant's id.
      expect(block, name).toContain('WITH CHECK')
      expect(block, name).toContain('current_setting')
    }
  })

  it('casts the setting to uuid rather than comparing text', () => {
    const sql = buildTenantRlsSql(config)
    expect(sql).toContain("current_setting('app.business_id')::uuid")
  })

  it('never writes policies without FORCE', () => {
    const sql = buildTenantRlsSql(config)
    // Anchored to whole statements: the header comment also mentions FORCE.
    const enables = sql.match(/^ALTER TABLE .+ ENABLE ROW LEVEL SECURITY;$/gm) ?? []
    const forces = sql.match(/^ALTER TABLE .+ FORCE ROW LEVEL SECURITY;$/gm) ?? []
    expect(enables).toHaveLength(POLICY_COUNT)
    expect(forces).toEqual(enables.map((line) => line.replace('ENABLE', 'FORCE')))
  })

  it('scopes the tenant root to its own row, not by business_id', () => {
    const sql = buildTenantRlsSql(config)
    for (const { name } of TENANT_ROOT_TABLES) {
      const block = blockFor(sql, name)
      expect(block).toContain('CREATE POLICY tenant_self')
      expect(block).toContain('"id" = current_setting(\'app.business_id\')::uuid')
      expect(block).toContain('WITH CHECK')
    }
  })

  it('grants privileges to the app and platform roles', () => {
    const sql = buildTenantRlsSql(config)
    expect(sql).toContain('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "public" TO "invoice_app"')
    expect(sql).toContain('TO "invoice_platform"')
    expect(sql).toContain('ALTER DEFAULT PRIVILEGES')
  })

  it('honours a custom setting name and schema', () => {
    const sql = buildTenantRlsSql({ ...config, setting: 'tenant.id', schema: 'app' })
    expect(sql).toContain("current_setting('tenant.id')::uuid")
    expect(sql).toContain('IN SCHEMA "app"')
  })

  it('refuses an unsafe setting name', () => {
    expect(() => buildTenantRlsSql({ ...config, setting: "app.x'); drop table invoices; --" })).toThrow(
      /unsafe setting/i,
    )
  })

  it('refuses an unsafe role or schema identifier', () => {
    expect(() => quoteIdent('invoice_app; drop table invoices')).toThrow(/unsafe identifier/i)
    expect(() => quoteIdent('Invoice_App')).toThrow(/unsafe identifier/i)
    expect(() => buildTenantRlsSql({ ...config, appRole: 'x"y' })).toThrow()
  })
})
