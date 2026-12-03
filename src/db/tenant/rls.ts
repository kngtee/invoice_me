import { getTableColumns } from 'drizzle-orm'
import {
  GLOBAL_TABLE_NAMES,
  IDENTITY_TABLES,
  TENANT_ROOT_TABLES,
  TENANT_TABLES,
} from './tables'

/**
 * RLS SQL generation.
 *
 * Why generated rather than written by hand: a policy that is missing on one
 * table is invisible until it leaks. Deriving every policy from the registry
 * means the only way to get isolation right is to register the table, and the
 * only way to forget is to also forget the registry — which `db:check` catches
 * against the live schema.
 */

/** Postgres identifiers we are willing to interpolate. */
const IDENT_RE = /^[a-z_][a-z0-9_]{0,62}$/
/** Custom GUC: app.business_id, tenant.id, … */
const SETTING_RE = /^[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)?$/

export function quoteIdent(name: string): string {
  if (!IDENT_RE.test(name)) {
    throw new Error(`Refusing to quote unsafe identifier "${name}". Use lowercase snake_case.`)
  }
  return `"${name}"`
}

export function quoteLiteral(value: string): string {
  // standard_conforming_strings is on by default, so doubling quotes is enough.
  return `'${value.replace(/'/g, "''")}'`
}

export interface TenantRlsConfig {
  /** Role that serves tenant traffic. Must be NOSUPERUSER and NOBYPASSRLS. */
  appRole: string
  /** Role with BYPASSRLS, used only by audited platform paths. */
  platformRole: string
  /** Transaction-local GUC holding the tenant uuid. */
  setting: string
  /** Transaction-local GUC holding the acting user uuid. Defaults to app.user_id. */
  userSetting?: string
  /** Postgres schema. */
  schema?: string
  /** Roles the policies apply to. Defaults to [appRole]. */
  tenantRoles?: readonly string[]
}

function policyRoles(config: Required<TenantRlsConfig>): string[] {
  const roles = config.tenantRoles.length > 0 ? [...config.tenantRoles] : [config.appRole]
  // De-dupe, keep deterministic order.
  return [...new Set(roles)].sort()
}

/**
 * Deterministic output: same registry + config ⇒ byte-identical SQL. This keeps
 * regenerated migrations diffable in review, and is asserted in tests.
 */
export function buildTenantRlsSql(input: TenantRlsConfig): string {
  if (!SETTING_RE.test(input.setting)) {
    throw new Error(`Refusing to use unsafe setting name "${input.setting}".`)
  }

  const userSetting = input.userSetting ?? 'app.user_id'
  if (!SETTING_RE.test(userSetting)) {
    throw new Error(`Refusing to use unsafe user setting name "${userSetting}".`)
  }

  const config: Required<TenantRlsConfig> = {
    appRole: input.appRole,
    platformRole: input.platformRole,
    setting: input.setting,
    userSetting,
    schema: input.schema ?? 'public',
    tenantRoles: input.tenantRoles ?? [],
  }

  const schema = quoteIdent(config.schema)
  const appRole = quoteIdent(config.appRole)
  const platformRole = quoteIdent(config.platformRole)
  const settingLiteral = quoteLiteral(config.setting)
  const userSettingLiteral = quoteLiteral(config.userSetting)
  const roles = policyRoles(config).map(quoteIdent).join(', ')
  const predicate = `business_id = current_setting(${settingLiteral})::uuid`

  const out: string[] = []

  out.push(
    '-- ============================================================================',
    '-- Tenant isolation policies',
    '--',
    '-- GENERATED FILE. Do not edit by hand.',
    '--   source : src/db/tenant/tables.ts',
    '--            (TENANT_TABLES, TENANT_ROOT_TABLES, IDENTITY_TABLES, GLOBAL_TABLES)',
    '--   builder: src/db/tenant/rls.ts',
    '--   command: npm run db:rls          (regenerate)',
    '--            npm run db:rls:apply    (apply with the owner role)',
    '--',
    '-- Applied by the owner role, NOT by drizzle-kit: drizzle-kit has no way to',
    '-- express FORCE ROW LEVEL SECURITY or the role grants. Run after migrations.',
    '-- Safe to re-run: every statement is idempotent.',
    '-- ============================================================================',
    '',
    '-- 1. Privileges -------------------------------------------------------------',
    '-- Object privileges and row visibility are separate concerns. RLS decides',
    '-- WHICH ROWS; GRANT decides whether the role may touch the table at all.',
    '',
    `GRANT USAGE ON SCHEMA ${schema} TO ${appRole}, ${platformRole};`,
    `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${schema} TO ${appRole};`,
    `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${schema} TO ${platformRole};`,
    `ALTER DEFAULT PRIVILEGES IN SCHEMA ${schema}`,
    `  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${appRole}, ${platformRole};`,
    '',
  )

  // Global tables get the opposite of a grant: see GLOBAL_TABLES. There is no
  // predicate that would be correct for them, so the protection is "the app role
  // may not touch this table at all" — enforced below the policy layer, where it
  // cannot be defeated by a missing WHERE clause.
  if (GLOBAL_TABLE_NAMES.size > 0) {
    out.push(
      '-- Deliberately global, therefore unreadable to the app role.',
      '-- Revoking here is not belt-and-braces: RLS cannot protect a table that has',
      '-- no tenant and no acting user to key on, so privilege denial is the control.',
    )
    for (const name of [...GLOBAL_TABLE_NAMES].sort()) {
      const table = quoteIdent(name)
      out.push(`REVOKE ALL ON ${table} FROM ${appRole};`, `REVOKE ALL ON ${table} FROM PUBLIC;`)
    }
    out.push('')
  }

  out.push(
    '-- 2. Row-level security -----------------------------------------------------',
    '-- FORCE matters: without it the table owner bypasses every policy, and the',
    '-- owner is the role that connects during migrations and maintenance.',
    '--',
    '-- A missing tenant context must fail loudly, never return an empty set that',
    '-- hides the bug. Hence no missing_ok fallback, and a direct ::uuid cast:',
    '-- whether the GUC is untouched (unrecognized configuration parameter) or',
    '-- left as an empty string by a reused backend (invalid input syntax for',
    '-- uuid), the statement raises instead of matching zero rows. Verified',
    '-- against a live database by `npm run db:prove`.',
    '',
  )

  for (const { name } of TENANT_TABLES) {
    const table = quoteIdent(name)
    out.push(
      `-- ${name}`,
      `ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;`,
      `ALTER TABLE ${table} FORCE ROW LEVEL SECURITY;`,
      `DROP POLICY IF EXISTS tenant_isolation ON ${table};`,
      `CREATE POLICY tenant_isolation ON ${table}`,
      `  AS PERMISSIVE`,
      `  FOR ALL`,
      `  TO ${roles}`,
      `  USING (${predicate})`,
      `  WITH CHECK (${predicate});`,
      '',
    )
  }

  // The tenant root. business_id does not exist on it — its primary key is the
  // tenant id — so the predicate is "this is the tenant I am acting as".
  if (TENANT_ROOT_TABLES.length > 0) {
    out.push(
      '-- Tenant root: a tenant may see exactly its own row -------------------------',
      '-- Note: INSERT is refused for the app role here, by design.',
      '-- Provisioning runs through the platform role.',
      '',
    )
    for (const { table, name } of TENANT_ROOT_TABLES) {
      const tableSql = quoteIdent(name)
      const columns = getTableColumns(table as Parameters<typeof getTableColumns>[0]) as Record<
        string,
        { name: string } | undefined
      >
      const idName = quoteIdent(columns.id?.name ?? 'id')
      const selfPredicate = `${idName} = current_setting(${settingLiteral})::uuid`
      out.push(
        `-- ${name}`,
        `ALTER TABLE ${tableSql} ENABLE ROW LEVEL SECURITY;`,
        `ALTER TABLE ${tableSql} FORCE ROW LEVEL SECURITY;`,
        `DROP POLICY IF EXISTS tenant_self ON ${tableSql};`,
        `CREATE POLICY tenant_self ON ${tableSql}`,
        `  AS PERMISSIVE`,
        `  FOR ALL`,
        `  TO ${roles}`,
        `  USING (${selfPredicate})`,
        `  WITH CHECK (${selfPredicate});`,
        '',
      )
    }
  }

  // Identity tables. Global rows belonging to one person, so the predicate is
  // "this row is me", keyed on app.user_id — the companion setting to
  // app.business_id. Same shape as the tenant root, one level up: it crosses
  // people instead of businesses.
  if (IDENTITY_TABLES.length > 0) {
    out.push(
      '-- Identity: a signed-in person may see exactly their own row ---------------',
      '-- No business_id to test, so these are scoped by app.user_id instead.',
      '-- Provisioning inserts the row inside withUser(id), which is why "insert my',
      '-- own row" satisfies WITH CHECK while "insert somebody else" cannot.',
      '',
    )
    for (const { name, selfColumn } of IDENTITY_TABLES) {
      const tableSql = quoteIdent(name)
      const selfPredicate = `${quoteIdent(selfColumn.name)} = current_setting(${userSettingLiteral})::uuid`
      out.push(
        `-- ${name}`,
        `ALTER TABLE ${tableSql} ENABLE ROW LEVEL SECURITY;`,
        `ALTER TABLE ${tableSql} FORCE ROW LEVEL SECURITY;`,
        `DROP POLICY IF EXISTS user_self ON ${tableSql};`,
        `CREATE POLICY user_self ON ${tableSql}`,
        `  AS PERMISSIVE`,
        `  FOR ALL`,
        `  TO ${roles}`,
        `  USING (${selfPredicate})`,
        `  WITH CHECK (${selfPredicate});`,
        '',
      )
    }
  }

  out.push(
    '-- 4. Sanity ----------------------------------------------------------------',
    '-- Verify after applying:',
    '--   npm run db:check:live',
    '--',
    '-- That check asserts, for every registry table, relrowsecurity = true,',
    '-- relforcerowsecurity = true and exactly one policy (tenant_isolation,',
    '-- tenant_self or user_self as appropriate); that the app role holds no',
    '-- privilege on the GLOBAL_TABLES; and that the app role is neither superuser',
    '-- nor BYPASSRLS. Either of those would make every policy above decorative.',
    '',
  )

  return out.join('\n')
}
