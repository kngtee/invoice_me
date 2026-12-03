/**
 * The session cookie contract, as observed from the auth service.
 *
 * Nothing here invents a name: `AUTH_SESSION_COOKIE_NAME` was read off a live
 * `Set-Cookie` response, and `findSessionCookie` re-reads it from the service on
 * every sign-in. If the service renames the cookie, sign-in notices, logs it, and
 * the rest of the process follows — rather than failing silently. `npm run
 * auth:probe` checks the whole contract against the live service.
 *
 * Observed 2026-12-03:
 *
 *   set-cookie: __Secure-neon-auth.session_token=lvkh42…jj8.vlmjML…mU%3D;
 *               Max-Age=604800; Path=/; HttpOnly; Secure; SameSite=None; Partitioned
 *
 * Three things follow from that, and each one is a decision:
 *
 * 1. The value is NOT a JWT. It is `<token>.<hmac>` — opaque to us, verifiable
 *    only by the auth service. So a cookie session cannot be checked against the
 *    JWKS offline; the service is asked. See `sessionFromSessionToken`.
 *
 * 2. Better Auth scopes the cookie to ITS OWN origin, and the sign-in page is on
 *    ours. The browser therefore never sends it to us. Sign-in goes through our
 *    own route (server to server), which re-issues the token on our origin under
 *    our own cookie name, with our own attributes.
 *
 * 3. `SameSite=None` is required for the auth service because it is cross-site
 *    from our app. Our cookie is first-party, so it gets `SameSite=Lax` — the
 *    stricter setting, and one that stops another site from driving authenticated
 *    writes with the user's cookie.
 */

/** Cookie we set on our own origin, holding the auth service's session token. */
export const SESSION_COOKIE = 'invoice_session'

/** Session lifetime requested by the auth service (Max-Age 604800 = 7 days). */
export const SESSION_COOKIE_MAX_AGE = 7 * 24 * 60 * 60

/** Name the auth service gives its cookie, as observed on 2026-12-03. */
export const AUTH_SESSION_COOKIE_NAME = '__Secure-neon-auth.session_token'

/**
 * Better Auth names its cookie `<brand>.session_token`. Matching on the suffix
 * rather than the whole name survives a brand rename.
 */
const SESSION_COOKIE_SUFFIX = /^(?:__Secure-|__Host-)?[A-Za-z0-9._-]*\.session_token$/

/** `<token>.<signature>`, both base64url-ish. Guards before any network call. */
const SESSION_TOKEN_SHAPE = /^[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_%+=/-]{8,}$/

export interface SessionCookie {
  /** Name as set by the service — reported, never relied on. */
  name: string
  /** `<token>.<signature>`, verbatim, ready to send back as a Cookie header. */
  value: string
}

/**
 * The name to use when handing a token back to the service.
 *
 * Learnt at sign-in from the service's own header (see `noteSessionCookieName`).
 * Before any sign-in in this process it is the observed constant, which is the
 * only honest option: signing out requires a cookie name, and guessing one would
 * make the service treat the request as anonymous — the session would survive a
 * sign-out while the user believes it ended.
 */
let sessionCookieName = AUTH_SESSION_COOKIE_NAME

export function getSessionCookieName(): string {
  return sessionCookieName
}

/**
 * Records the name the service actually used. Called after every sign-in.
 *
 * A change is logged because it is either an upstream rename (harmless, we adapt)
 * or an attack-relevant misconfiguration (a `__Secure-` cookie downgraded to a
 * plain one, which a network attacker could overwrite).
 */
export function noteSessionCookieName(name: string): void {
  if (name === sessionCookieName) return
  console.warn(
    `[auth] session cookie renamed by the auth service: ${sessionCookieName} -> ${name}. Adapting.`,
  )
  sessionCookieName = name
}

/** Test seam: restore the observed default. */
export function resetSessionCookieName(): void {
  sessionCookieName = AUTH_SESSION_COOKIE_NAME
}

/** Splits one `Set-Cookie` header into its name/value pair. */
function cookiePair(header: string): SessionCookie | null {
  const eq = header.indexOf('=')
  if (eq <= 0) return null
  const name = header.slice(0, eq).trim()
  const rest = header.slice(eq + 1)
  const semi = rest.indexOf(';')
  const value = (semi === -1 ? rest : rest.slice(0, semi)).trim()
  if (!value) return null
  return { name, value }
}

/**
 * Finds the session cookie in a response's `Set-Cookie` headers.
 *
 * Takes several headers because a response may set more than one cookie, and
 * because `Headers.getSetCookie()` returns them as a list. The exact known name
 * wins; otherwise the `__Secure-`/`__Host-` variant is preferred over a plain one.
 */
export function findSessionCookie(setCookieHeaders: readonly string[]): SessionCookie | null {
  const candidates: SessionCookie[] = []

  for (const header of setCookieHeaders) {
    const pair = cookiePair(header)
    if (pair && SESSION_COOKIE_SUFFIX.test(pair.name)) candidates.push(pair)
  }

  return (
    candidates.find((candidate) => candidate.name === AUTH_SESSION_COOKIE_NAME) ??
    candidates.find(
      (candidate) =>
        candidate.name.startsWith('__Secure-') || candidate.name.startsWith('__Host-'),
    ) ??
    candidates[0] ??
    null
  )
}

/**
 * Reads a cookie from a request's `Cookie` header.
 *
 * `name` is matched exactly, never as a substring: `x` matching `xx` would let a
 * cookie planted by another path on the same origin stand in for ours.
 */
export function readCookie(cookieHeader: string | null | undefined, name: string): string | null {
  if (!cookieHeader) return null

  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=')
    if (eq <= 0) continue
    if (part.slice(0, eq).trim() !== name) continue
    const value = part.slice(eq + 1).trim()
    return value === '' ? null : value
  }

  return null
}

/**
 * True when a string could be an auth-service session token.
 *
 * Cheap shape check that runs before any outbound request: the session endpoint
 * is called once per authenticated request, and without this an unauthenticated
 * caller could make us perform that call on demand. This rejects garbage; it is
 * not authentication — the service still decides.
 */
export function looksLikeSessionToken(value: string | null): value is string {
  return value !== null && SESSION_TOKEN_SHAPE.test(value)
}

/** Serialises our own Set-Cookie header. Attributes live here, in one place. */
export function sessionCookieHeader(
  value: string,
  options: { maxAge: number; secure: boolean },
): string {
  const parts = [`${SESSION_COOKIE}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Lax']
  if (options.maxAge > 0) parts.push(`Max-Age=${Math.floor(options.maxAge)}`)
  // Secure in production only: on http://localhost a Secure cookie is dropped by
  // some browsers, which would make local sign-in look broken for no good reason.
  if (options.secure) parts.push('Secure')
  return parts.join('; ')
}

/** Serialises the header that removes our cookie. */
export function clearedSessionCookieHeader(options: { secure: boolean }): string {
  // Max-Age=0 plus an empty value: some clients ignore one without the other.
  const parts = [`${SESSION_COOKIE}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0']
  if (options.secure) parts.push('Secure')
  return parts.join('; ')
}
