import { describe, expect, it } from 'vitest'
import { buildBootstrapRolesSql } from '../src/db/roles'

const names = { owner: 'invoice_owner', app: 'invoice_app', platform: 'invoice_platform' }
const passwords = { owner: 'owner', app: 'app', platform: 'platform' }

describe('buildBootstrapRolesSql', () => {
  const sql = buildBootstrapRolesSql(names, passwords)

  it('creates roles idempotently', () => {
    expect(sql.match(/CREATE ROLE/g)).toHaveLength(3)
    expect(sql.match(/IF NOT EXISTS \(SELECT 1 FROM pg_roles/g)).toHaveLength(3)
  })

  it('strips BYPASSRLS from the app and owner roles', () => {
    for (const role of ['invoice_app', 'invoice_owner']) {
      expect(sql).toMatch(new RegExp(`ALTER ROLE "${role}" WITH LOGIN NOBYPASSRLS`))
    }
  })

  it('gives BYPASSRLS only to the platform role', () => {
    expect(sql).toMatch(/ALTER ROLE "invoice_platform" WITH LOGIN BYPASSRLS/)
    expect(sql.match(/BYPASSRLS/g)?.filter(Boolean).length).toBe(3) // 2 NOBYPASSRLS + 1 BYPASSRLS
  })

  it('never sets NOSUPERUSER, which only a superuser may alter', () => {
    // Managed providers (Neon included) hand out no superuser, so a NOSUPERUSER
    // statement would fail the whole bootstrap with "permission denied".
    // CREATE ROLE defaults to it; db:check asserts the outcome instead.
    const statements = sql.split('\n').filter((line) => /^\s*(ALTER|CREATE) ROLE\b/.test(line))
    expect(statements.length).toBeGreaterThan(0)
    expect(statements.join('\n')).not.toContain('NOSUPERUSER')
  })

  it('sets server-side timeouts so a leaked context cannot linger', () => {
    expect(sql).toContain("ALTER ROLE \"invoice_app\" SET statement_timeout = '30s';")
    expect(sql).toContain('idle_in_transaction_session_timeout')
  })

  it('escapes passwords containing quotes', () => {
    const tricky = buildBootstrapRolesSql(names, {
      owner: "o'wner",
      app: 'a\\b',
      platform: "p'; DROP TABLE users; --",
    })
    expect(tricky).toContain("PASSWORD 'o''wner'")
    expect(tricky).toContain("PASSWORD 'p''; DROP TABLE users; --'")
    // The injected statement stays inside the literal.
    expect(tricky.match(/DROP TABLE/g)).toHaveLength(1)
  })

  it('refuses an unsafe role name', () => {
    expect(() => buildBootstrapRolesSql({ ...names, app: 'x; drop role y' }, passwords)).toThrow(
      /unsafe identifier/i,
    )
  })
})
