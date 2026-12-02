import { createRemoteJWKSet, jwtVerify } from 'jose'
import { neonAuthConfig } from './config'

/**
 * Session verification against Neon Auth (Managed Better Auth).
 *
 * The token is verified against the JWKS the auth service publishes — never
 * against a claim the caller sent. That is the whole reason NEON_AUTH_JWKS_URL
 * is configured: without signature verification, `sub` is just a string an
 * attacker chooses.
 *
 * Deliberately absent: an issuer/audience check. The key set is specific to this
 * auth instance, so a signature that verifies against it came from this issuer;
 * audience matters only once a second token consumer exists. Tighten this when
 * that happens rather than guessing the claim shape now.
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

export async function verifySessionToken(token: string): Promise<Session> {
  const { jwksUrl } = neonAuthConfig()
  const { payload } = await jwtVerify(token, jwks(jwksUrl))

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

/**
 * The session for a request, or null.
 *
 * Only the Authorization header is supported for now. Cookie-session support
 * belongs with the sign-in page, because the cookie name and encryption scheme
 * are set by the auth service and should be read from it rather than guessed.
 */
export async function sessionFromRequest(request: Request): Promise<Session | null> {
  const header = request.headers.get('authorization')
  if (!header?.toLowerCase().startsWith('bearer ')) return null

  const token = header.slice(7).trim()
  if (!token) return null

  try {
    return await verifySessionToken(token)
  } catch {
    // Expired, wrong signature, malformed: all indistinguishable to the caller,
    // which is the point. The route returns 401 and nothing more.
    return null
  }
}
