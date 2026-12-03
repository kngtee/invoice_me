/**
 * Request-level helpers for the auth routes.
 *
 * Both routes here change authentication state, so both answer two questions
 * before doing anything: may a browser do this from this page, and is the
 * connection secure enough to carry a session cookie.
 */

/**
 * Rejects a cross-site browser request.
 *
 * A cookie-authenticated write triggered by another origin is the classic CSRF
 * shape: the victim's browser supplies the cookie and the attacker supplies the
 * request. `Origin` is the check with teeth, because browsers always send it on
 * a cross-site POST and cannot be tricked into omitting it.
 *
 * Requests with no `Origin` and no `Sec-Fetch-Site` are non-browser clients
 * (curl, a test, a server-side call). They are allowed: CSRF is a browser
 * capability, and such a caller has no victim's cookie to borrow.
 */
export function isSameOriginRequest(request: Request): boolean {
  const origin = request.headers.get('origin')

  if (origin) {
    // Behind a proxy `request.url` follows the forwarded host/proto headers, so
    // this compares against the origin the client actually used.
    return origin === new URL(request.url).origin
  }

  const site = request.headers.get('sec-fetch-site')
  return site === null || site === 'same-origin' || site === 'none'
}

/**
 * Whether the session cookie should carry `Secure`.
 *
 * https  → yes, always.
 * http   → yes everywhere except loopback, where browsers refuse to store a
 *          Secure cookie and local sign-in would appear broken.
 *
 * Note the deliberate asymmetry: a plain-http request to a real host gets a
 * Secure cookie, so the browser drops it. Sending a session token in the clear is
 * worse than failing to sign in.
 */
export function secureCookieFor(request: Request): boolean {
  const url = new URL(request.url)
  if (url.protocol === 'https:') return true
  return !isLoopback(url.hostname)
}

/**
 * The origin this request arrived on, as the auth service wants to hear it.
 *
 * Neon Auth rejects a sign-in with no Origin (`403 MISSING_OR_NULL_ORIGIN`),
 * because the endpoint's callback handling needs a site to return to. Server-to-
 * server calls inherit nothing, so our route has to state the origin it is acting
 * for — its own.
 *
 * Behind a TLS-terminating proxy, Next rebuilds `request.url` from the forwarded
 * headers, so this stays the origin the visitor used. If a deployment terminates
 * TLS without those headers, set APP_ORIGIN rather than guessing.
 */
export function requestOrigin(request: Request): string {
  const override = process.env.APP_ORIGIN?.trim()
  if (override) return override.replace(/\/$/, '')
  return new URL(request.url).origin
}

function isLoopback(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]'
}

/**
 * Reads a JSON body with a size ceiling.
 *
 * `request.json()` will happily buffer whatever it is given; auth bodies are two
 * short strings, so anything past a kilobyte is a mistake or an attempt.
 */
export async function readJsonBody(
  request: Request,
  limitBytes = 4_096,
): Promise<Record<string, unknown> | null> {
  const contentType = request.headers.get('content-type') ?? ''
  // Blocks the "simple request" form encodings a cross-origin page can send
  // without a preflight.
  if (!contentType.toLowerCase().startsWith('application/json')) return null

  const declared = Number(request.headers.get('content-length') ?? '0')
  if (Number.isFinite(declared) && declared > limitBytes) return null

  try {
    const text = await request.text()
    if (text.length > limitBytes) return null
    const parsed: unknown = JSON.parse(text)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return parsed as Record<string, unknown>
  } catch {
    return null
  }
}
