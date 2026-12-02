import { Client } from 'pg'
import { connectionString, redactUrl, roleNames, rolePasswords } from '../src/db/config'
import { loadEnvFile } from '../src/db/env'
import { buildBootstrapRolesSql } from '../src/db/roles'

loadEnvFile()

const names = roleNames()
const sql = buildBootstrapRolesSql(names, rolePasswords())

// The bootstrap identity is the provider's admin role (neondb_owner on Neon). It
// is used here and nowhere else: it can read across every tenant.
const url = connectionString('bootstrap')

const client = new Client({
  connectionString: url,
  application_name: 'invoice_bootstrap_roles',
})

await client.connect()
try {
  await client.query(sql)
  console.log(
    `roles ready: ${names.owner} (owner), ${names.app} (app), ${names.platform} (platform, BYPASSRLS)`,
  )
  console.log(`connected as: ${new URL(redactUrl(url)).username}`)
} finally {
  await client.end()
}
