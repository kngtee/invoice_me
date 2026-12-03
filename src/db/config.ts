import { loadEnvFile, requireEnv } from './env'

/** Name of the transaction-local GUC that carries the tenant id for RLS. */
export function tenantSetting(): string {
  loadEnvFile()
  return process.env.TENANT_SETTING ?? 'app.business_id'
}

/**
 * Name of the transaction-local GUC that carries the *acting user* id for RLS.
 *
 * Two settings, two questions. `app.business_id` answers "which tenant am I
 * operating on"; `app.user_id` answers "on whose behalf". Global identity rows
 * (`users`, `platform_admins`) have no tenant to key on, so they are scoped to
 * the second question — a signed-in user sees their own row and nothing else.
 */
export function userSetting(): string {
  loadEnvFile()
  return process.env.USER_SETTING ?? 'app.user_id'
}

export interface RoleNames {
  owner: string
  app: string
  platform: string
}

export function roleNames(): RoleNames {
  loadEnvFile()
  return {
    owner: process.env.INVOICE_OWNER_ROLE ?? 'invoice_owner',
    app: process.env.INVOICE_APP_ROLE ?? 'invoice_app',
    platform: process.env.INVOICE_PLATFORM_ROLE ?? 'invoice_platform',
  }
}

export interface RolePasswords {
  owner: string
  app: string
  platform: string
}

export function rolePasswords(): RolePasswords {
  loadEnvFile()
  return {
    owner: requireEnv('INVOICE_OWNER_PASSWORD'),
    app: requireEnv('INVOICE_APP_PASSWORD'),
    platform: requireEnv('INVOICE_PLATFORM_PASSWORD'),
  }
}

/**
 * Which identity to connect as.
 *
 *   bootstrap — the provider's admin role. Creates the other three, then is used
 *               for nothing else. On Neon this is `neondb_owner`.
 *   owner     — owns the tables; runs migrations and the RLS DDL.
 *   app       — every tenant request. Subject to RLS.
 *   platform  — BYPASSRLS. Audited cross-tenant jobs only.
 */
export type RoleKey = 'bootstrap' | 'owner' | 'app' | 'platform'

/**
 * Neon hands out exactly two URLs, both for one role (`neondb_owner`). That role
 * carries BYPASSRLS, so using it for application traffic would leave every
 * policy in the database decorative — the precise failure this schema exists to
 * prevent.
 *
 * So the Neon URL is treated as the *address* of the database, and the role
 * credentials are swapped in. One host to keep in sync (Neon rotates it, not
 * us), three genuinely different identities. Connection pooling is preserved:
 * app and platform use the pooled endpoint, while owner/bootstrap use the
 * direct one, because DDL and role changes do not survive a transaction-mode
 * pooler.
 *
 * An explicit full URL always wins, which is how a local docker-compose stack
 * keeps working unchanged.
 */
export function connectionString(role: RoleKey): string {
  loadEnvFile()

  const names = roleNames()

  switch (role) {
    case 'bootstrap':
      return firstDefined([
        'INVOICE_BOOTSTRAP_DATABASE_URL',
        'DATABASE_SUPERUSER_URL',
        'DATABASE_URL_UNPOOLED',
        'DATABASE_URL',
      ])

    case 'owner':
      return (
        firstDefinedOrNull(['INVOICE_OWNER_DATABASE_URL', 'DATABASE_MIGRATION_URL']) ??
        withCredentials(directBaseUrl(), names.owner, rolePasswords().owner)
      )

    case 'app':
      return (
        firstDefinedOrNull(['INVOICE_APP_DATABASE_URL']) ??
        withCredentials(pooledBaseUrl(), names.app, rolePasswords().app)
      )

    case 'platform':
      return (
        firstDefinedOrNull(['INVOICE_PLATFORM_DATABASE_URL', 'DATABASE_PLATFORM_URL']) ??
        withCredentials(pooledBaseUrl(), names.platform, rolePasswords().platform)
      )
  }
}

/** Pooled endpoint: application traffic, reached through the provider's pooler. */
function pooledBaseUrl(): string {
  return firstDefined(['DATABASE_URL', 'DATABASE_URL_UNPOOLED'])
}

/** Direct endpoint: migrations, role changes, anything that needs a real session. */
function directBaseUrl(): string {
  return firstDefined(['DATABASE_URL_UNPOOLED', 'DATABASE_URL'])
}

function firstDefined(names: readonly string[]): string {
  const found = firstDefinedOrNull(names)
  if (found) return found
  throw new Error(
    `None of ${names.join(', ')} is set. Copy .env.example to .env, or run \`neon env pull\`.`,
  )
}

function firstDefinedOrNull(names: readonly string[]): string | null {
  for (const name of names) {
    const value = process.env[name]
    if (value && value.trim() !== '') return value.trim()
  }
  return null
}

/**
 * Replaces the user and password of a connection string, keeping scheme, host,
 * port, database and query parameters. `URL` handles the percent-encoding, so a
 * password with `/`, `@` or `:` cannot corrupt the string.
 */
export function withCredentials(baseUrl: string, user: string, password: string): string {
  let url: URL
  try {
    url = new URL(baseUrl)
  } catch {
    throw new Error(`Not a valid connection URL: ${redactUrl(baseUrl)}`)
  }
  url.username = user
  url.password = password
  return url.toString()
}

/** Logs and errors must never carry a password, so every message goes through this. */
export function redactUrl(value: string): string {
  return value.replace(/\/\/([^:/@]+):[^@]*@/, '//$1:***@')
}

/**
 * Refuses to hand back a pool whose identity is not the role we asked for.
 *
 * The expensive mistake in a setup like this is not a broken connection — it is
 * a working one as the wrong role. An app pool that quietly authenticates as a
 * BYPASSRLS superuser passes every test and isolates nothing.
 */
export function assertConnectsAs(connectionStringValue: string, expectedRole: string): void {
  const actual = decodeURIComponent(new URL(connectionStringValue).username)
  if (actual !== expectedRole) {
    throw new Error(
      `Refusing to connect as "${actual}": expected "${expectedRole}". ` +
        'Connection strings carry the role identity; a mismatch means the wrong ' +
        'credentials were configured and tenant isolation would be silently disabled.',
    )
  }
}
