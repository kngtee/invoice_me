import { neonAuthConfig } from './config'
import {
  findSessionCookie,
  getSessionCookieName,
  noteSessionCookieName,
} from './cookies'

/**
 * Server-side calls to the Neon Auth service.
 *
 * Sign-in is a server-to-server call on purpose. If the browser talked to the
 * auth service directly, the session cookie it gets back would be scoped to the
 * auth service's domain and our server would never see it. Doing the exchange
 * here lets us re-issue the token on our origin (see `SESSION_COOKIE`).
 *
 * Credentials never come from this module: they arrive in a request body and are
 * passed straight through. Nothing here logs a password or a session token.
 */

export class AuthServiceError extends Error {
  constructor(
    message: string,
    /** Status our route should answer with. */
    readonly status: number,
    /** The service's error code, when it gave one. Never shown to the client. */
    readonly code: string | null = null,
  ) {
    super(message)
    this.name = 'AuthServiceError'
  }
}

/** What a successful sign-in yields. */
export interface SignedInUser {
  userId: string
  email: string | null
  name: string | null
  emailVerified: boolean
  /** Value for our cookie: `<token>.<signature>`. */
  sessionToken: string
  /** Name the service used for its own cookie, for drift detection. */
  cookieName: string
}

interface SignInResponse {
  token?: unknown
  user?: { id?: unknown; email?: unknown; name?: unknown; emailVerified?: unknown }
}

const REQUEST_TIMEOUT_MS = 10_000

function endpoint(path: string): string {
  return `${neonAuthConfig().baseUrl}/${path}`
}

async function postJson(path: string, body: unknown, headers: HeadersInit = {}): Promise<Response> {
  const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  try {
    return await fetch(endpoint(path), {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal,
      // No redirect following: a redirecting auth endpoint is a misconfiguration,
      // and silently following it would send credentials wherever it points.
      redirect: 'error',
      cache: 'no-store',
    })
  } catch (error) {
    throw new AuthServiceError(`Auth service unreachable: ${(error as Error).message}`, 502)
  }
}

/** Reads the service's own error message without assuming a body shape. */
async function errorDetail(response: Response): Promise<{ message: string; code: string | null }> {
  try {
    const body = (await response.json()) as { message?: unknown; code?: unknown }
    return {
      message: typeof body.message === 'string' ? body.message : `HTTP ${response.status}`,
      code: typeof body.code === 'string' ? body.code : null,
    }
  } catch {
    return { message: `HTTP ${response.status}`, code: null }
  }
}

/**
 * Creates an account at the auth service, for the invitation flow only.
 *
 * There is deliberately no public sign-up route behind this: the only caller is
 * `/invite/[token]`, where an invitation has already proved the address belongs to
 * someone the platform decided to admit. Open registration would let anyone mint a
 * tenant, which is the decision this product made not to allow.
 *
 * Sign-up (unlike sign-in) needs an `origin` header — the service treats it as a
 * callback origin — so the caller passes its own.
 *
 * Returns the new user id. The caller then signs in normally, so there is one path
 * that establishes a session rather than two.
 */
export async function signUpWithPassword(
  email: string,
  password: string,
  name: string,
  origin: string,
): Promise<string> {
  const response = await postJson('sign-up/email', { email, password, name }, { origin })

  if (!response.ok) {
    const { message, code } = await errorDetail(response)

    // An address that already has an account is not a service failure: the invitee
    // registered earlier, or opened this link twice. Reported as a conflict so the
    // page can tell them to sign in instead of showing a 502.
    if (response.status === 422 || response.status === 409 || /exist/i.test(message)) {
      throw new AuthServiceError(
        'An account already exists for this address. Sign in, then open the link again.',
        409,
        code,
      )
    }
    throw new AuthServiceError(
      'The auth service refused the sign-up.',
      response.status === 429 ? 429 : 502,
      code,
    )
  }

  let body: { user?: { id?: unknown } }
  try {
    body = (await response.json()) as { user?: { id?: unknown } }
  } catch {
    throw new AuthServiceError('Sign-up response was unreadable.', 502)
  }

  const userId = typeof body.user?.id === 'string' ? body.user.id : null
  if (!userId) throw new AuthServiceError('Sign-up returned no user.', 502)
  return userId
}

/**
 * Exchanges an email and password for a session.
 *
 * `origin` is the site the sign-in is happening on. It is not decoration: the
 * service rejects a request without one (`403 MISSING_OR_NULL_ORIGIN`), and the
 * origin our route passes is its own, because that is the site the session will
 * be used on.
 *
 * Every credential failure collapses to one message and one status. Keeping "no
 * such account" separate from "wrong password" would let an unauthenticated
 * caller enumerate the user base, which for an invoicing product is a customer
 * list.
 */
export async function signInWithPassword(
  email: string,
  password: string,
  origin: string,
): Promise<SignedInUser> {
  const response = await postJson('sign-in/email', { email, password }, { origin })

  if (!response.ok) {
    const { code } = await errorDetail(response)

    // 401 is the only answer that means "wrong credentials". Everything else is a
    // different problem wearing a status code, and saying "invalid email or
    // password" for an origin refusal sends users hunting for a password that was
    // never wrong.
    if (response.status === 401) {
      throw new AuthServiceError('Invalid email or password.', 401, code)
    }
    if (response.status === 429) {
      throw new AuthServiceError('Too many attempts. Try again shortly.', 429, code)
    }
    if (code === 'MISSING_OR_NULL_ORIGIN' || code === 'INVALID_ORIGIN') {
      // Our own configuration: the service does not trust the origin we claim.
      throw new AuthServiceError(
        'The auth service refused this origin. Register the app origin with Neon Auth.',
        502,
        code,
      )
    }
    throw new AuthServiceError(
      'Sign-in was refused by the auth service.',
      response.status === 403 ? 403 : 502,
      code,
    )
  }

  // The token to keep is the one in Set-Cookie: the JSON body's `token` is the
  // bare session token, while the cookie holds `token.signature`. Only the signed
  // pair is accepted back by the session endpoint.
  const cookie = findSessionCookie(response.headers.getSetCookie())

  let body: SignInResponse
  try {
    body = (await response.json()) as SignInResponse
  } catch {
    throw new AuthServiceError('Sign-in response was unreadable.', 502)
  }

  const userId = typeof body.user?.id === 'string' ? body.user.id : null
  if (!userId) {
    throw new AuthServiceError('Sign-in returned no user.', 502)
  }

  if (!cookie) {
    // The password was right but there is no session to keep. Rather than fall
    // back to the unsigned body token (which the session endpoint rejects), fail:
    // a half-signed-in user is worse than a clear error.
    throw new AuthServiceError(
      'The auth service did not set a session cookie; check for a service-side change.',
      502,
    )
  }

  // Learn the name the service used, so the rest of this process hands tokens
  // back under the right key.
  noteSessionCookieName(cookie.name)

  return {
    userId,
    email: typeof body.user?.email === 'string' ? body.user.email : null,
    name: typeof body.user?.name === 'string' ? body.user.name : null,
    emailVerified: body.user?.emailVerified === true,
    sessionToken: cookie.value,
    cookieName: cookie.name,
  }
}

/**
 * Revokes the session at the auth service.
 *
 * Called before the cookie is cleared. If this throws, the caller still clears
 * the cookie — but the failure is reported, because a token that survives
 * sign-out is a live credential.
 */
export async function signOutSession(sessionToken: string, origin: string): Promise<void> {
  const response = await postJson(
    'sign-out',
    {},
    { cookie: `${getSessionCookieName()}=${sessionToken}`, origin },
  )

  // 401 means the session was already gone, which is the state we wanted.
  if (!response.ok && response.status !== 401) {
    const { message } = await errorDetail(response)
    throw new AuthServiceError(`Sign-out failed: ${message}`, 502)
  }
}
