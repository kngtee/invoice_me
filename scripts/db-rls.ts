import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { Client } from 'pg'
import { connectionString, roleNames, tenantSetting, userSetting } from '../src/db/config'
import { loadEnvFile } from '../src/db/env'
import { buildTenantRlsSql } from '../src/db/tenant/rls'

loadEnvFile()

const OUTPUT = resolve(process.cwd(), 'drizzle/rls/tenant_isolation.sql')
const mode = process.argv[2] ?? 'print'

if (mode !== 'print' && mode !== 'apply') {
  console.error(`Unknown mode "${mode}". Use "print" or "apply".`)
  process.exit(2)
}

const names = roleNames()
const sql = buildTenantRlsSql({
  appRole: names.app,
  platformRole: names.platform,
  setting: tenantSetting(),
  userSetting: userSetting(),
})

if (mode === 'print') {
  mkdirSync(dirname(OUTPUT), { recursive: true })
  writeFileSync(OUTPUT, sql, 'utf8')
  console.log(`wrote ${OUTPUT}`)
  process.exit(0)
}

// apply
const client = new Client({
  connectionString: connectionString('owner'),
  application_name: 'invoice_apply_rls',
})

await client.connect()
try {
  await client.query('begin')
  await client.query(sql)
  await client.query('commit')
  console.log(`applied tenant isolation policies with role ${names.owner}`)
} catch (error) {
  await client.query('rollback').catch(() => {})
  throw error
} finally {
  await client.end()
}
