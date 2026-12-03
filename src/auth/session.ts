import { createRemoteJWKSet, jwtVerify } from 'jose'
import { neonAuthConfig } from './config'
import { SESSION_COOKIE, getSessionCookieName, looksLikeSessionToken, readCookie } from './cookies'

/**
 * Session resolution. Two credentials, two verification paths.
 *
 *   Authorization: Bearer <jwt>   verified locally against the JWKS (no I/O
 *                                 beyond a cached key fetch). For API clients.
 *   Cookie invoice_session        the auth service's session token, verified by
 *                                 asking the service. For the browser.
 *
 * Why the cookie is not verified locally: its value is `<token>.<hmac>`, not a
 * JWT (see `src/auth/cookies.ts` for the observed header). The HMAC key belongs
 * to the auth service, so a local check would be guesswork. The service is the
 * authority, and `GET /get-session` is the way to ask it.
 *
 * Why nothing is cached: the extra hop buys immediate revocation. A signed-out or
 * stolen cookie dies on the next request instead of at the end of a JWT's
 * 15-minute life. The cost is one call to the auth service per authenticated
 * request; if that latency ever matters, cache the minted JWT for well under a
 * minute — never past the token's own `exp`.
 */

export interface Session {
  /** Neon Auth user id. Corresponds to users.id. */
  userId: string
  email: string | null
  expiresAt: Date | null
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

type Jwks = ReturnType<typeof createRemoteJWKSet>

let cached: { url: string; set: Jwks } | null = null

/**
 * `createRemoteJWKSet` already caches keys in memory; this only avoids building
 * a second set if the URL were to change within a process (it does not, but the
 * cost of being wrong here is a fetch per request).
 */
function jwks(url: string): Jwks {
  if (cached?.url === url) return cached.set
  const set = createRemoteJWKSet(new URL(url), {
    cooldownDuration: 30_000,
    cacheMaxAge: 600_000,
  })
  cached = { url, set }
  return set
}

/**
 * The auth service's own origin — what it stamps into `iss` and `aud`.
 *
 * Observed in a live token: `iss` and `aud` are both
 * `https://ep-….neonauth.….tech`, i.e. the origin of NEON_AUTH_BASE_URL with the
 * `/neondb/auth` path stripped. Checking them rejects a token that verifies
 * against a key set but was minted for a different service.
 */
function authOrigin(): string {
  return new URL(neonAuthConfig().baseUrl).origin
}

/** Verifies a session JWT against the published JWKS. Throws on any doubt. */
export async function verifySessionToken(token: string): Promise<Session> {
  const { jwksUrl } = neonAuthConfig()
  const origin = authOrigin()

  const { payload } = await jwtVerify(token, jwks(jwksUrl), {
    issuer: origin,
    audience: origin,
  })

  const userId = payload.sub
  if (typeof userId !== 'string' || !UUID_RE.test(userId)) {
    throw new Error('Session token has no usable subject.')
  }

  return {
    userId,
    email: typeof payload.email === 'string' ? payload.email : null,
    expiresAt: typeof payload.exp === 'number' ? new Date(payload.exp * 1000) : null,
  }
}

interface GetSessionResponse {
  session?: { expiresAt?: unknown; userId?: unknown } | null
  user?: { id?: unknown; email?: unknown } | null
}

const AUTH_SERVICE_TIMEOUT_MS = 10_000

/**
 * Resolves a session from an auth-service session token, or null.
 *
 * Asks the service rather than decoding the token. Two details from the live
 * service shape this:
 *   - an invalid or expired cookie answers 200 with a body of `null`, not 401,
 *     so `response.ok` alone would read as a valid session;
 *   - the user id appears in both `session.userId` and `user.id`; they agree, and
 *     `user.id` is used as the fallback if one is ever absent.
 */
export async function sessionFromSessionToken(sessionToken: string): Promise<Session | null> {
  if (!looksLikeSessionToken(sessionToken)) return null

  const { baseUrl } = neonAuthConfig()

  let response: Response
  try {
    response = await fetch(`${baseUrl}/get-session`, {
      method: 'GET',
      headers: {
        accept: 'application/json',
        cookie: `${getSessionCookieName()}=${sessionToken}`,
      },
      signal: AbortSignal.timeout(AUTH_SERVICE_TIMEOUT_MS),
      // The token must never travel to a redirect target.
      redirect: 'error',
      cache: 'no-store',
    })
  } catch {
    // Unreachable, timed out, redirected: no session. Failing closed here means
    // an auth outage looks like "nobody is signed in", never like "everybody is".
    return null
  }

  if (!response.ok) return null

  let body: GetSessionResponse | null
  try {
    body = (await response.json()) as GetSessionResponse | null
  } catch {
    return null
  }

  if (!body || typeof body !== 'object') return null

  const userId =
    typeof body.session?.userId === 'string'
      ? body.session.userId
      : typeof body.user?.id === 'string'
        ? body.user.id
        : null

  if (!userId || !UUID_RE.test(userId)) return null

  const expiresAt =
    typeof body.session?.expiresAt === 'string' ? new Date(body.session.expiresAt) : null

  return {
    userId,
    email: typeof body.user?.email === 'string' ? body.user.email : null,
    expiresAt: expiresAt && !Number.isNaN(expiresAt.getTime()) ? expiresAt : null,
  }
}

/**
 * The session for a request, or null.
 *
 * The cookie is tried first: a browser carries it, and a stale Authorization
 * header left over from an earlier API call should not win over an explicit
 * sign-out. Neither credential is trusted because it was present.
 */
export async function sessionFromRequest(request: Request): Promise<Session | null> {
  return sessionFromHeaders(request.headers)
}

/**
 * The session behind a set of headers.
 *
 * Split out from `sessionFromRequest` so a server component can pass
 * `await headers()` without fabricating a `Request` — the page layer has no URL
 * to give one, and an invented one would be a place for a wrong origin to enter.
 */
export async function sessionFromHeaders(headers: Headers): Promise<Session | null> {
  const cookieToken = readCookie(headers.get('cookie'), SESSION_COOKIE)
  if (cookieToken) {
    const session = await sessionFromSessionToken(cookieToken)
    if (session) return session
  }

  const header = headers.get('authorization')
  if (!header?.toLowerCase().startsWith('bearer ')) return null

  const token = header.slice(7).trim()
  if (!token) return null

  try {
    return await verifySessionToken(token)
  } catch {
    // Expired, wrong signature, wrong issuer, malformed: all indistinguishable to
    // the caller, which is the point. The route returns 401 and nothing more.
    return null
  }
}
