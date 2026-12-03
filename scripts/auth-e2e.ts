import { randomUUID } from 'node:crypto'
import { eq, inArray } from 'drizzle-orm'
import { neonAuthConfig } from '../src/auth/config'
import { SESSION_COOKIE, findSessionCookie, getSessionCookieName } from '../src/auth/cookies'
import { loadEnvFile } from '../src/db/env'
import { businesses, memberships, users } from '../src/db/schema'
import { withPlatform } from '../src/db/tenant/client'

/**
 * End-to-end proof of the browser session path.
 *
 * Everything up to here can pass while sign-in is still broken: the cookie
 * parser has unit tests, and the tenant route was proven with a bearer token.
 * What is unproven until this runs is the whole chain —
 *
 *   auth service account → our sign-in route → cookie on our origin →
 *   get-session verification → membership → RLS → 200
 *
 * and, just as important, the three ways it must NOT work: no cookie, a forged
 * cookie, and a signed-out cookie.
 *
 * Requires the app running (`npm run build && npm start`, or `npm run dev`) and
 * a development database. It creates a real auth-service account plus two
 * tenants, and removes all of it afterwards.
 *
 * Usage:  npm run auth:e2e            (APP_URL defaults to http://localhost:3000)
 */

loadEnvFile()

const APP_URL = (process.env.APP_URL ?? 'http://localhost:3000').replace(/\/$/, '')
const AUTH = neonAuthConfig()

const failures: string[] = []

function ok(message: string): void {
  console.log(`  ok    ${message}`)
}
function fail(message: string): void {
  console.log(`  FAIL  ${message}`)
  failures.push(message)
}
/** Something true but not a defect — a service limitation, or a leftover to remove. */
function note(message: string): void {
  console.log(`  note  ${message}`)
}
function expectEqual(label: string, actual: unknown, expected: unknown): void {
  if (actual === expected) ok(`${label}: ${JSON.stringify(actual)}`)
  else fail(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
}
function expectTrue(label: string, condition: boolean): void {
  if (condition) ok(label)
  else fail(label)
}

interface Reply {
  status: number
  json: unknown
  setCookies: string[]
}

/** One HTTP call, with the Set-Cookie headers kept for inspection. */
async function call(
  path: string,
  init: { method?: string; body?: unknown; cookie?: string | null; headers?: HeadersInit } = {},
): Promise<Reply> {
  const headers = new Headers(init.headers)
  if (init.body !== undefined) headers.set('content-type', 'application/json')
  if (init.cookie) headers.set('cookie', init.cookie)

  const response = await fetch(`${APP_URL}${path}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    redirect: 'manual',
  })

  let json: unknown = null
  try {
    json = await response.json()
  } catch {
    json = null
  }

  return { status: response.status, json, setCookies: response.headers.getSetCookie() }
}

/** `invoice_session=tok.sig`, as a browser would send it back. */
function ourCookie(reply: Reply): string | null {
  for (const header of reply.setCookies) {
    const pair = header.split(';')[0] ?? ''
    if (pair.startsWith(`${SESSION_COOKIE}=`)) {
      const value = pair.slice(SESSION_COOKIE.length + 1)
      return value ? pair : null
    }
  }
  return null
}

function attributeOf(reply: Reply, attribute: string): string | null {
  for (const header of reply.setCookies) {
    if (!header.startsWith(`${SESSION_COOKIE}=`)) continue
    const parts = header.split(';').map((part) => part.trim())
    const found = parts.find((part) => part.toLowerCase().startsWith(attribute.toLowerCase()))
    if (found) return found
    if (parts.some((part) => part.toLowerCase() === attribute.toLowerCase())) return attribute
  }
  return null
}

const suffix = randomUUID().replace(/-/g, '').slice(0, 10)
const email = `e2e-${suffix}@example.com`
// Generated per run, never committed, never printed. Because it is random and the
// address is unique, a leaked value in a log would still be useless.
const password = `${randomUUID()}${randomUUID()}`.replace(/-/g, '').slice(0, 40)

let authUserId: string | null = null
let tenantA: string | null = null
let tenantB: string | null = null

console.log('END-TO-END AUTH + COOKIE SESSION PROOF')
console.log(`  app           : ${APP_URL}`)
console.log(`  auth service  : ${new URL(AUTH.baseUrl).host}`)
console.log(`  test account  : ${email}  (password generated for this run only)`)

try {
  // 1. Create the account at the auth service. Sign-up is open on a development
  //    branch; the point of this script is the session, not the signup policy.
  //
  //    Sign-up (unlike sign-in) requires an Origin header: without one the service
  //    answers 400 MISSING_ORIGIN, because a signup implies a callback URL. Our own
  //    sign-in route sends no Origin and is accepted — verified, not assumed.
  const signUp = await fetch(`${AUTH.baseUrl}/sign-up/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: APP_URL },
    body: JSON.stringify({ email, password, name: 'E2E User' }),
    redirect: 'error',
  })

  if (!signUp.ok) {
    console.log(`\nCould not create a test account (HTTP ${signUp.status}).`)
    console.log(await signUp.text())
    console.log('Sign-up may be disabled on this branch; the rest cannot run.')
    process.exit(1)
  }

  const signUpBody = (await signUp.json()) as { user?: { id?: unknown } }
  authUserId = typeof signUpBody.user?.id === 'string' ? signUpBody.user.id : null
  ok(`auth account created (user id ${authUserId ?? 'missing'})`)
  if (!authUserId) throw new Error('sign-up returned no user id')

  // 2. Unauthenticated access is refused before the tenant is even resolved. A
  //    random uuid is used on purpose: a 401 here cannot be explained by a
  //    missing tenant, only by a missing credential.
  const probeId = randomUUID()
  const anonymous = await call(`/api/tenants/${probeId}/customers`)
  expectEqual('no cookie → status', anonymous.status, 401)

  const forged = await call(`/api/tenants/${probeId}/customers`, {
    cookie: `${SESSION_COOKIE}=aaaaaaaaaaaaaaaaaaaaaaaa.bbbbbbbbbbbbbbbb`,
  })
  expectEqual('forged cookie → status', forged.status, 401)

  const noSession = await call('/api/auth/session')
  expectEqual('no cookie → /api/auth/session status', noSession.status, 401)

  // 3. Wrong password must not create a session, and must not create a user row.
  const wrong = await call('/api/auth/sign-in', {
    method: 'POST',
    body: { email, password: 'definitely-not-the-password' },
  })
  expectEqual('wrong password → status', wrong.status, 401)
  expectEqual('wrong password → no session cookie', ourCookie(wrong), null)

  // 4. The real sign-in.
  const signIn = await call('/api/auth/sign-in', { method: 'POST', body: { email, password } })
  expectEqual('sign-in → status', signIn.status, 200)

  if (signIn.status !== 200) {
    // Distinguish the two ways this fails: the service refused the credentials, or
    // our route mishandled a sign-in the service would have accepted. Without this
    // the 401 alone is ambiguous, and the password must not be printed to find out.
    const direct = await fetch(`${AUTH.baseUrl}/sign-in/email`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: APP_URL },
      body: JSON.stringify({ email, password }),
      redirect: 'error',
    })
    console.log(`        our route: ${JSON.stringify(signIn.json)}`)
    console.log(`        auth service direct: HTTP ${direct.status}`)
    if (!direct.ok) console.log(`        service says: ${await direct.text()}`)
    throw new Error('sign-in through the app failed; see the two lines above')
  }

  const cookie = ourCookie(signIn)
  expectTrue('sign-in → sets invoice_session', cookie !== null)
  if (!cookie) throw new Error('no session cookie; the remaining assertions are meaningless')

  expectTrue('cookie is HttpOnly', attributeOf(signIn, 'HttpOnly') !== null)
  expectTrue('cookie is SameSite=Lax', /samesite=lax/i.test(attributeOf(signIn, 'SameSite') ?? ''))
  expectEqual('cookie Path', attributeOf(signIn, 'Path'), 'Path=/')
  expectEqual('cookie Max-Age (7 days)', attributeOf(signIn, 'Max-Age'), 'Max-Age=604800')
  // The auth service sets its own cookie on its own domain; nothing but our token
  // should reach this origin.
  expectTrue(
    'no __Secure-neon-auth cookie issued on our origin',
    !signIn.setCookies.some((header) => header.includes('neon-auth.session_token')),
  )

  // 5. The cookie identifies the same person the auth service created.
  const session = await call('/api/auth/session', { cookie })
  expectEqual('cookie → /api/auth/session status', session.status, 200)
  expectEqual(
    'cookie → userId matches the auth user',
    (session.json as { userId?: unknown } | null)?.userId,
    authUserId,
  )
  expectEqual('cookie → email', (session.json as { email?: unknown } | null)?.email, email)

  // 6. Signing in provisioned the local `users` row. Nothing else in this script
  //    inserts it: the row has to exist because sign-in created it.
  const localRows = await withPlatform((tx) =>
    tx
      .select({
        id: users.id,
        email: users.email,
        name: users.name,
        passwordHash: users.passwordHash,
      })
      .from(users)
      .where(eq(users.id, authUserId as string)),
  )
  expectEqual('users row count after first sign-in', localRows.length, 1)
  expectEqual('users row id matches the auth user', localRows[0]?.id, authUserId)
  expectEqual('users row email', localRows[0]?.email, email)
  expectEqual('users row name comes from the auth service', localRows[0]?.name, 'E2E User')
  // Passwords stay at the auth service; storing one here would mean two sources of
  // truth and a hash this app never needs.
  expectEqual('users row has no password hash', localRows[0]?.passwordHash, null)

  // 6b. Signing in again refreshes rather than duplicates — it is the normal case,
  //     not an edge one.
  const secondSignIn = await call('/api/auth/sign-in', { method: 'POST', body: { email, password } })
  expectEqual('second sign-in → status', secondSignIn.status, 200)
  const afterSecond = await withPlatform((tx) =>
    tx.select({ id: users.id }).from(users).where(eq(users.email, email)),
  )
  expectEqual('users rows after second sign-in', afterSecond.length, 1)

  // 7. Provision two tenants through the platform role — the sanctioned cross-tenant
  //    path. The user is a member of A only, which is what makes the 403 below a
  //    real membership check rather than a missing-row accident. The membership
  //    insert also proves the FK is satisfied by the provisioned row.
  const provisioned = await withPlatform(async (tx) => {
    const created = await tx
      .insert(businesses)
      .values([
        { slug: `e2e-a-${suffix}`, name: 'E2E Tenant A' },
        { slug: `e2e-b-${suffix}`, name: 'E2E Tenant B' },
      ])
      .returning({ id: businesses.id })

    const [a, b] = created
    if (!a || !b) throw new Error('tenant provisioning returned fewer than two rows')

    await tx.insert(memberships).values({
      businessId: a.id,
      userId: authUserId as string,
      role: 'owner',
      acceptedAt: new Date(),
    })

    return { a: a.id, b: b.id }
  })

  tenantA = provisioned.a
  tenantB = provisioned.b
  ok(`provisioned tenant A (${tenantA}) and tenant B (${tenantB}); member of A only`)

  // 8. The tenant route now works with the cookie — the whole point.
  const ownTenant = await call(`/api/tenants/${tenantA}/customers`, { cookie })
  expectEqual('member of A → status', ownTenant.status, 200)
  expectTrue(
    'member of A → sees A',
    Array.isArray((ownTenant.json as { customers?: unknown } | null)?.customers),
  )

  // 9. The bearer path, end to end. The two credentials must agree: a JWT minted
  //    from this session verifies locally against the JWKS, including the issuer
  //    and audience checks, and reaches the same tenant.
  const sessionValue = cookie.slice(`${SESSION_COOKIE}=`.length)
  const minted = await fetch(`${AUTH.baseUrl}/token`, {
    headers: { cookie: `${getSessionCookieName()}=${sessionValue}` },
    redirect: 'error',
  })
  const mintedBody = (await minted.json().catch(() => null)) as { token?: unknown } | null
  const jwt = typeof mintedBody?.token === 'string' ? mintedBody.token : null
  expectTrue('auth service minted a JWT for this session', jwt !== null)

  if (jwt) {
    const bearer = await call(`/api/tenants/${tenantA}/customers`, {
      headers: { authorization: `Bearer ${jwt}` },
    })
    expectEqual('bearer token → member of A status', bearer.status, 200)

    const bearerOther = await call(`/api/tenants/${tenantB}/customers`, {
      headers: { authorization: `Bearer ${jwt}` },
    })
    expectEqual('bearer token → not a member of B status', bearerOther.status, 403)
  }

  // 10. Authenticated, but not a member: 403, not a leak and not a 404 oracle.
  const otherTenant = await call(`/api/tenants/${tenantB}/customers`, { cookie })
  expectEqual('not a member of B → status', otherTenant.status, 403)

  // 11. A malformed tenant id is rejected before any database work.
  const badId = await call('/api/tenants/not-a-uuid/customers', { cookie })
  expectEqual('malformed tenant id → status', badId.status, 400)

  // 12. Cross-site sign-in is refused, so another origin cannot drive a login.
  const crossSite = await call('/api/auth/sign-in', {
    method: 'POST',
    headers: { origin: 'https://evil.example' },
    body: { email, password },
  })
  expectEqual('cross-origin sign-in → status', crossSite.status, 403)

  // 13. Sign-out revokes at the service, then clears the cookie.
  const signOut = await call('/api/auth/sign-out', { method: 'POST', cookie })
  expectEqual('sign-out → status', signOut.status, 200)
  expectEqual('sign-out → revocation confirmed', (signOut.json as { revoked?: unknown }).revoked, true)
  expectTrue('sign-out → clears the cookie', ourCookie(signOut) === null)

  // 14. The old cookie value is dead, not merely forgotten by the browser. This is
  //     what the missing session cache buys: revocation is immediate.
  const afterSignOut = await call('/api/auth/session', { cookie })
  expectEqual('signed-out cookie → /api/auth/session status', afterSignOut.status, 401)

  const tenantAfterSignOut = await call(`/api/tenants/${tenantA}/customers`, { cookie })
  expectEqual('signed-out cookie → tenant route status', tenantAfterSignOut.status, 401)
} catch (error) {
  fail(`unexpected error: ${(error as Error).message}`)
} finally {
  // Cleanup: tenant data and the local user row through the platform role, then a
  // fresh session only so the auth account can be deleted too (delete-user needs
  // the account's own credentials).
  try {
    if (authUserId) {
      await withPlatform(async (tx) => {
        const scope = [tenantA, tenantB].filter((id): id is string => id !== null)
        if (scope.length > 0) {
          await tx.delete(memberships).where(inArray(memberships.businessId, scope))
          await tx.delete(businesses).where(inArray(businesses.id, scope))
        }
        await tx.delete(users).where(inArray(users.id, [authUserId as string]))
      })
      ok('removed seeded tenants and the local user row')
    }
  } catch (error) {
    fail(`cleanup failed: ${(error as Error).message}`)
  }

  try {
    const again = await fetch(`${AUTH.baseUrl}/sign-in/email`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: APP_URL },
      body: JSON.stringify({ email, password }),
      redirect: 'error',
    })
    const fresh = findSessionCookie(freshCookieHeaders(again))
    if (!fresh) {
      note(`could not sign in again, so ${email} stays behind; remove it in the Neon console`)
    } else {
      const deleted = await fetch(`${AUTH.baseUrl}/delete-user`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: `${fresh.name}=${fresh.value}`,
          origin: APP_URL,
        },
        body: JSON.stringify({ password }),
        redirect: 'error',
      })
      if (deleted.ok) {
        ok('deleted the auth account')
      } else if (deleted.status === 404) {
        // Managed Neon Auth does not expose delete-user. Not a defect in this repo,
        // so it is reported and left alone rather than failing the run.
        note(`auth service has no delete-user endpoint; remove ${email} in the Neon console`)
      } else {
        note(`auth account ${email} not deleted (HTTP ${deleted.status}); remove it by hand`)
      }
    }
  } catch (error) {
    note(`auth account cleanup skipped: ${(error as Error).message}`)
  }

  console.log('')
  if (failures.length === 0) {
    console.log('auth:e2e — all checks passed')
  } else {
    console.log(`auth:e2e — ${failures.length} failure(s)`)
    for (const failure of failures) console.log(`  - ${failure}`)
    process.exitCode = 1
  }

  const { closeDbPools } = await import('../src/db/client')
  await closeDbPools()
}

/** Headers from a Response, tolerant of older runtimes without getSetCookie. */
function freshCookieHeaders(response: Response): string[] {
  const withGetter = response.headers as Headers & { getSetCookie?: () => string[] }
  if (typeof withGetter.getSetCookie === 'function') return withGetter.getSetCookie()
  const combined = response.headers.get('set-cookie')
  return combined ? [combined] : []
}