import { getTableColumns, getTableName, is } from 'drizzle-orm'
import { PgTable } from 'drizzle-orm/pg-core'
import { Client } from 'pg'
import { connectionString, roleNames } from '../src/db/config'
import { loadEnvFile } from '../src/db/env'
import * as schema from '../src/db/schema'
import {
  GLOBAL_TABLES,
  IDENTITY_TABLES,
  IDENTITY_TABLE_NAMES,
  TENANT_ROOT_TABLES,
  TENANT_TABLES,
  TENANT_TABLE_NAMES,
} from '../src/db/tenant/tables'

loadEnvFile()

/**
 * Two levels of verification:
 *
 *   default  — static. Compares the schema modules against TENANT_TABLES. Runs
 *              in CI with no database. This is the check that stops a new
 *              business_id table from shipping without a policy.
 *
 *   --db     — live. Inspects pg_class / pg_policies. Catches the opposite
 *              failure: registered and generating SQL, but never applied, or a
 *              role flag that silently disables everything.
 */

const problems: string[] = []
const lines: string[] = []

function ok(message: string): void {
  lines.push(`  ok    ${message}`)
}
function bad(message: string): void {
  lines.push(`  FAIL  ${message}`)
  problems.push(message)
}
function note(message: string): void {
  lines.push(`  note  ${message}`)
}

// ---------------------------------------------------------------- static ----

const exportedTables = new Map<string, PgTable>()
for (const value of Object.values(schema)) {
  if (is(value, PgTable)) {
    exportedTables.set(getTableName(value), value)
  }
}

lines.push('static: schema ↔ registry')

if (TENANT_TABLE_NAMES.size !== TENANT_TABLES.length) {
  bad(`TENANT_TABLES contains duplicate entries (${TENANT_TABLES.length} rows, ${TENANT_TABLE_NAMES.size} names)`)
} else {
  ok(`${TENANT_TABLES.length} tenant tables registered`)
}

for (const { name } of TENANT_TABLES) {
  if (!exportedTables.has(name)) {
    bad(`registry table "${name}" is not exported from src/db/schema (typo, or missing from index.ts)`)
  }
}

const unregistered: string[] = []
for (const [name, table] of exportedTables) {
  const columns = getTableColumns(table) as Record<string, unknown>
  const hasBusinessId = 'businessId' in columns
  const registered = TENANT_TABLE_NAMES.has(name)
  const allowed = name in GLOBAL_TABLES

  if (hasBusinessId && !registered && !allowed) unregistered.push(name)
  if (!hasBusinessId && registered) bad(`registry table "${name}" has no businessId column`)
  if (allowed && registered) bad(`"${name}" is both allowlisted and registered as a tenant table`)
  if (allowed && !exportedTables.has(name)) bad(`allowlisted table "${name}" does not exist in the schema (stale entry)`)
}

if (unregistered.length > 0) {
  bad(`tables carry business_id but are not in TENANT_TABLES: ${unregistered.join(', ')}`)
} else {
  ok('every table carrying business_id is registered or explicitly allowlisted')
}

lines.push('static: every table classified')

// The check that would have caught `users`. A table readable by the app role
// with no entry in any registry has no policy and no reason to be trusted, so it
// is a failure — not a note. This is the rule, not a list of exceptions.
const rootNames = new Set(TENANT_ROOT_TABLES.map((t) => t.name))
const unclassified: string[] = []
for (const name of exportedTables.keys()) {
  if (
    TENANT_TABLE_NAMES.has(name) ||
    rootNames.has(name) ||
    IDENTITY_TABLE_NAMES.has(name) ||
    name in GLOBAL_TABLES
  ) {
    continue
  }
  unclassified.push(name)
}

if (unclassified.length > 0) {
  bad(
    `no policy and no registry entry: ${unclassified.join(', ')} — ` +
      `add to TENANT_TABLES, TENANT_ROOT_TABLES, IDENTITY_TABLES or GLOBAL_TABLES`,
  )
} else {
  ok(`${exportedTables.size} tables, each tenant-, root-, identity- or global-scoped`)
}

for (const { name, selfColumn } of IDENTITY_TABLES) {
  const table = exportedTables.get(name)
  if (!table) {
    bad(`identity table "${name}" is not exported from src/db/schema`)
    continue
  }
  const columns = getTableColumns(table) as Record<string, unknown>
  const columnNames = new Set(Object.values(columns).map((c) => (c as { name?: string }).name))
  const hasBusinessId = 'businessId' in columns

  if (!columnNames.has(selfColumn.name)) {
    bad(`identity table "${name}" has no "${selfColumn.name}" column to key the policy on`)
  } else if (hasBusinessId) {
    bad(`identity table "${name}" carries business_id; it belongs in TENANT_TABLES`)
  } else {
    ok(`${name}: self-scoped on "${selfColumn.name}"`)
  }
}

// ---------------------------------------------------------------- live ------

const live = process.argv.includes('--db')

if (!live) {
  note('skipped live database checks (pass --db, or run npm run db:check:live)')
} else {
  lines.push('live: database')

  const names = roleNames()
  const client = new Client({
    connectionString: connectionString('owner'),
    application_name: 'invoice_check_rls',
  })
  await client.connect()

  try {
    const tableRows = (
      await client.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
        `select c.relname, c.relrowsecurity, c.relforcerowsecurity
           from pg_class c
           join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'public'
            and c.relkind = 'r'
            and c.relname <> '__drizzle_migrations'`,
      )
    ).rows

    const policyRows = (
      await client.query<{
        tablename: string
        policyname: string
        cmd: string
        roles: string[]
        qual: string | null
        with_check: string | null
      }>(
        `select tablename, policyname, cmd, roles::text[] as roles, qual, with_check
           from pg_policies
          where schemaname = 'public'`,
      )
    ).rows

    const byTable = new Map(tableRows.map((r) => [r.relname, r]))

    for (const { name } of TENANT_TABLES) {
      const row = byTable.get(name)
      if (!row) {
        bad(`${name}: table does not exist — run npm run db:migrate`)
        continue
      }
      const policies = policyRows.filter((p) => p.tablename === name)
      const isolation = policies.find((p) => p.policyname === 'tenant_isolation')

      if (!row.relrowsecurity) bad(`${name}: RLS not enabled`)
      else if (!row.relforcerowsecurity) bad(`${name}: RLS not FORCEd (owner bypasses policies)`)
      else if (!isolation) bad(`${name}: no tenant_isolation policy`)
      else if (policies.length !== 1) bad(`${name}: expected 1 policy, found ${policies.length}`)
      else if (!isolation.qual?.includes('business_id')) bad(`${name}: policy USING clause does not test business_id`)
      else if (!isolation.with_check?.includes('business_id')) bad(`${name}: policy has no WITH CHECK on business_id`)
      else if (!isolation.with_check.includes('current_setting')) bad(`${name}: policy does not read the tenant setting`)
      else ok(`${name}: enabled, forced, 1 policy`)
    }

    // The tenant root: predicate on the primary key, so it gets its own policy name.
    for (const { name } of TENANT_ROOT_TABLES) {
      const row = byTable.get(name)
      if (!row) {
        bad(`${name}: table does not exist — run npm run db:migrate`)
        continue
      }
      const self = policyRows.find((p) => p.tablename === name && p.policyname === 'tenant_self')
      if (!row.relrowsecurity) bad(`${name}: RLS not enabled (every tenant's row is readable)`)
      else if (!row.relforcerowsecurity) bad(`${name}: RLS not FORCEd`)
      else if (!self) bad(`${name}: no tenant_self policy (every tenant's row is readable)`)
      else if (!self.qual?.includes('current_setting')) bad(`${name}: tenant_self does not read the tenant setting`)
      else ok(`${name}: enabled, forced, self-only policy`)
    }

    // Identity rows: no business_id, so they are keyed on app.user_id instead.
    for (const { name, selfColumn } of IDENTITY_TABLES) {
      const row = byTable.get(name)
      if (!row) {
        bad(`${name}: table does not exist — run npm run db:migrate`)
        continue
      }
      const policies = policyRows.filter((p) => p.tablename === name)
      const self = policies.find((p) => p.policyname === 'user_self')

      if (!row.relrowsecurity) bad(`${name}: RLS not enabled (every person's row is readable)`)
      else if (!row.relforcerowsecurity) bad(`${name}: RLS not FORCEd`)
      else if (!self) bad(`${name}: no user_self policy (every person's row is readable)`)
      else if (policies.length !== 1) bad(`${name}: expected 1 policy, found ${policies.length}`)
      else if (!self.qual?.includes(selfColumn.name)) bad(`${name}: user_self does not test "${selfColumn.name}"`)
      else if (!self.qual.includes('current_setting')) bad(`${name}: user_self does not read the user setting`)
      else if (!self.with_check?.includes('current_setting')) bad(`${name}: user_self has no WITH CHECK on the user setting`)
      else ok(`${name}: enabled, forced, self-only policy on "${selfColumn.name}"`)
    }

    // Global tables: revoked from the app role, which is the whole control.
    if (Object.keys(GLOBAL_TABLES).length > 0) {
      const globalNames = Object.keys(GLOBAL_TABLES).sort()
      const privs = (
        await client.query<{ relname: string; allowed: boolean }>(
          `select t as relname,
                  has_table_privilege($1, format('public.%I', t), 'SELECT,INSERT,UPDATE,DELETE') as allowed
             from unnest($2::text[]) as t`,
          [names.app, globalNames],
        )
      ).rows
      for (const { relname, allowed } of privs) {
        if (allowed) bad(`${relname}: app role still holds privileges; it is global and unprotected`)
        else ok(`${relname}: app role has no privilege (platform role only)`)
      }
    }

    // A table with business_id that is neither registered nor allowlisted is a
    // leak waiting for its first query.
    const businessScoped = (
      await client.query<{ table_name: string }>(
        `select table_name from information_schema.columns
          where table_schema = 'public' and column_name = 'business_id'`,
      )
    ).rows.map((r) => r.table_name)

    const unknown = businessScoped.filter(
      (t) => !TENANT_TABLE_NAMES.has(t) && !(t in GLOBAL_TABLES),
    )
    if (unknown.length > 0) {
      bad(`live tables carry business_id but are unregistered: ${unknown.join(', ')}`)
    } else {
      ok('no unregistered table carries business_id')
    }

    // The live twin of the static classification check: a table that exists in
    // the database but in no registry is unprotected right now, whatever the
    // code says. This catches a migration applied before its registry entry.
    const liveUnclassified = [...byTable.keys()].filter(
      (t) =>
        !TENANT_TABLE_NAMES.has(t) &&
        !rootNames.has(t) &&
        !IDENTITY_TABLE_NAMES.has(t) &&
        !(t in GLOBAL_TABLES),
    )
    if (liveUnclassified.length > 0) {
      bad(`live tables in no registry: ${liveUnclassified.join(', ')}`)
    } else {
      ok('every live table is in a registry')
    }

    // The roles decide whether any of the above means anything.
    const roleRows = (
      await client.query<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean }>(
        `select rolname, rolsuper, rolbypassrls from pg_roles where rolname = any($1::text[])`,
        [[names.app, names.platform, names.owner]],
      )
    ).rows
    const roleByName = new Map(roleRows.map((r) => [r.rolname, r]))

    const app = roleByName.get(names.app)
    if (!app) bad(`app role "${names.app}" does not exist — run npm run db:roles`)
    else if (app.rolsuper) bad(`app role "${names.app}" is SUPERUSER and bypasses every policy`)
    else if (app.rolbypassrls) bad(`app role "${names.app}" has BYPASSRLS and bypasses every policy`)
    else ok(`app role "${names.app}" is neither superuser nor BYPASSRLS`)

    const owner = roleByName.get(names.owner)
    if (owner?.rolbypassrls) bad(`owner role "${names.owner}" has BYPASSRLS; FORCE RLS is meaningless`)
    if (owner?.rolsuper) bad(`owner role "${names.owner}" is SUPERUSER; FORCE RLS is meaningless`)

    const platform = roleByName.get(names.platform)
    if (!platform) bad(`platform role "${names.platform}" does not exist — run npm run db:roles`)
    else if (!platform.rolbypassrls) bad(`platform role "${names.platform}" lacks BYPASSRLS; purge and reconciliation will see nothing`)
    else ok(`platform role "${names.platform}" has BYPASSRLS`)
  } finally {
    await client.end()
  }
}

// ---------------------------------------------------------------- report ----

console.log('TENANT ISOLATION CHECK')
console.log(lines.join('\n'))

if (problems.length > 0) {
  console.error(`\n${problems.length} problem(s) found.`)
  process.exit(1)
}

console.log('\nall checks passed')
