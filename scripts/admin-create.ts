import { neonAuthConfig } from '../src/auth/config'
import { ensureUserRow } from '../src/auth/provision'
import { closeDbPools, getPlatformDb } from '../src/db/client'
import { platformAdmins } from '../src/db/schema'
import { loadEnvFile } from '../src/db/env'

loadEnvFile()

/**
 * Creates a platform administrator: an auth account, the local `users` mirror row,
 * and the `platform_admins` grant, in that order.
 *
 *   npm run admin:create -- --email you@example.com [--password ...] [--role support]
 *
 * Why a script and not a route: becoming a platform admin is not something the app
 * may grant. There is no self-serve path to this table on purpose — the only
 * authority that can hand out BYPASSRLS-level oversight is whoever holds the
 * database credentials, so it takes a shell and a credential the app never sees.
 *
 * The three writes go through three different authorities, and that is deliberate:
 *
 *   - the auth account is created at the auth service, which owns identity;
 *   - the `users` row is provisioned as the app role inside withUser(userId), the
 *     same sanctioned path sign-in uses (see src/auth/provision.ts);
 *   - the grant itself is written as the platform role, the only role allowed near
 *     these tables — RLS is FORCEd everywhere, so even the owner is subject to the
 *     policies and cannot write them either.
 *
 * Re-running is safe: the account is signed into if it already exists, the users row
 * upserts, and the grant upserts the role.
 */

const ADMIN_ROLES = ['support', 'finance', 'engineer'] as const
type AdminRole = (typeof ADMIN_ROLES)[number]

function arg(name: string): string | null {
  const index = process.argv.indexOf(`--${name}`)
  if (index === -1) return null
  const value = process.argv[index + 1]
  return value && !value.startsWith('--') ? value : null
}

function randomPassword(): string {
  // 32 chars from the UUID alphabet. Printed once, never stored by this script.
  return `${crypto.randomUUID()}${crypto.randomUUID()}`.replace(/-/g, '').slice(0, 32)
}

const email = arg('email')?.trim() ?? ''
const name = arg('name')?.trim() ?? 'Platform Admin'
const roleArg = (arg('role') ?? 'support').trim() as AdminRole
const password = arg('password') ?? randomPassword()

if (!email || !email.includes('@')) {
  console.error('Usage: npm run admin:create -- --email you@example.com [--password ...] [--role support]')
  console.error(`Roles: ${ADMIN_ROLES.join(', ')}`)
  process.exit(1)
}

if (!ADMIN_ROLES.includes(roleArg)) {
  console.error(`Unknown role "${roleArg}". Roles: ${ADMIN_ROLES.join(', ')}`)
  process.exit(1)
}

/** The origin header a sign-up requires; our own routes use the same base. */
const appOrigin = process.env.APP_URL ?? 'http://localhost:3000'

const auth = neonAuthConfig()

interface AuthUser {
  id?: unknown
  email?: unknown
  name?: unknown
  emailVerified?: unknown
}

async function callAuth(path: string, body: Record<string, unknown>): Promise<{ status: number; json: unknown }> {
  const response = await fetch(`${auth.baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: appOrigin },
    body: JSON.stringify(body),
    redirect: 'error',
  })
  const text = await response.text()
  return { status: response.status, json: text ? (JSON.parse(text) as unknown) : null }
}

/**
 * Create the account, or sign in to it if it already exists.
 *
 * Sign-in is the fallback rather than a lookup endpoint: it needs no administrative
 * plugin, and it also proves the password is the one that will work in the UI.
 */
async function authIdentity(): Promise<{ id: string; email: string; name: string | null; verified: boolean }> {
  const signUp = await callAuth('/sign-up/email', { email, password, name })
  let user = (signUp.json as { user?: AuthUser } | null)?.user ?? null

  if (signUp.status >= 400) {
    const signIn = await callAuth('/sign-in/email', { email, password })
    if (signIn.status >= 400) {
      console.error(`Could not create or sign in to ${email}.`)
      console.error(`  sign-up: HTTP ${signUp.status} ${JSON.stringify(signUp.json)}`)
      console.error(`  sign-in: HTTP ${signIn.status} ${JSON.stringify(signIn.json)}`)
      console.error('If the account exists with a different password, pass --password.')
      console.error('Sign-up is only open on a development branch of the auth service.')
      process.exit(1)
    }
    user = (signIn.json as { user?: AuthUser } | null)?.user ?? null
  }

  if (!user || typeof user.id !== 'string') {
    console.error('The auth service returned no user id.')
    process.exit(1)
  }

  return {
    id: user.id,
    email: typeof user.email === 'string' ? user.email : email,
    name: typeof user.name === 'string' ? user.name : name,
    verified: user.emailVerified === true,
  }
}

const identity = await authIdentity()
console.log(`auth account : ${identity.email} (${identity.id})`)

try {
  await ensureUserRow({
    userId: identity.id,
    email: identity.email,
    name: identity.name,
    emailVerified: identity.verified,
  })
  console.log('users row    : ok')

  const [grant] = await getPlatformDb()
    .insert(platformAdmins)
    .values({ userId: identity.id, role: roleArg })
    .onConflictDoUpdate({
      target: platformAdmins.userId,
      set: { role: roleArg },
    })
    .returning({ id: platformAdmins.id, role: platformAdmins.role })

  if (!grant) throw new Error('Grant upsert returned no row.')
  console.log(`platform grant: ${grant.role} (${grant.id})`)

  console.log('\nSign in at /sign-in with:')
  console.log(`  email    : ${identity.email}`)
  console.log(`  password : ${password}`)
  console.log('\nThe password is printed once here; change it at the auth service when you like.')
} finally {
  await closeDbPools()
}
