import { NextResponse } from 'next/server'
import { SESSION_COOKIE_MAX_AGE, sessionCookieHeader } from '@/auth/cookies'
import { findPlatformAdmin } from '@/auth/platform-admin'
import { ensureUserRow } from '@/auth/provision'
import { isSameOriginRequest, readJsonBody, requestOrigin, secureCookieFor } from '@/auth/request'
import { AuthServiceError, signInWithPassword, signOutSession } from '@/auth/service'
import { userHasWorkspace } from '@/db/tenant/access'

/**
 * Sign-in. The only place a session cookie is created.
 *
 * The flow is deliberately server-side:
 *
 *   browser → POST /api/auth/sign-in → auth service → token → Set-Cookie on OUR
 *   origin
 *
 * Doing it in the browser instead would put the session cookie on the auth
 * service's domain, where this app's server-side routes can never read it.
 *
 * What is set here is not the whole session: the value is the auth service's
 * token, so every request that uses it is checked against the service. That is
 * why a sign-out is immediate rather than eventual.
 */

export const dynamic = 'force-dynamic'

/** Same answer for "no body", "not JSON", "wrong types": one shape, no hints. */
function badRequest(message: string): NextResponse {
  return NextResponse.json({ error: message }, { status: 400 })
}

/**
 * Revokes a session from a sign-in that could not be completed.
 *
 * Best effort by design: if the service will not revoke it, the session expires on
 * its own, and failing the request harder would not help. What matters is that we
 * tried, and said so in the log.
 */
async function discardSession(sessionToken: string, origin: string): Promise<void> {
  try {
    await signOutSession(sessionToken, origin)
  } catch (error) {
    console.warn('[auth] could not revoke the session from an abandoned sign-in', {
      message: (error as Error).message,
    })
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: 'cross-origin sign-in refused' }, { status: 403 })
  }

  const body = await readJsonBody(request)
  if (!body) {
    return badRequest('Expected a JSON body with an email and a password.')
  }

  const email = typeof body.email === 'string' ? body.email.trim() : ''
  const password = typeof body.password === 'string' ? body.password : ''

  // Length ceilings match the database (users.email is varchar(320)) and cap the
  // work an unauthenticated caller can ask the auth service to do.
  if (email.length < 3 || email.length > 320 || !email.includes('@')) {
    return badRequest('Enter a valid email address.')
  }
  if (password.length < 1 || password.length > 512) {
    return badRequest('Enter your password.')
  }

  try {
    const user = await signInWithPassword(email, password, requestOrigin(request))

    // The session is verified, so the local row can be created or refreshed. Doing
    // this *before* handing out the cookie keeps the promise simple: a cookie from
    // this route always belongs to a user this app can resolve.
    try {
      await ensureUserRow({
        userId: user.userId,
        email: user.email,
        name: user.name,
        emailVerified: user.emailVerified,
      })
    } catch (error) {
      // The password was right but we cannot record the user, so no cookie is
      // issued. Revoke the session we just created rather than leaving a live
      // credential behind nobody can invalidate.
      await discardSession(user.sessionToken, requestOrigin(request))
      console.error('[auth] could not provision the users row', {
        name: (error as Error).name,
        message: (error as Error).message,
      })
      return NextResponse.json(
        { error: 'Could not prepare your account. Try again in a moment.' },
        { status: 502 },
      )
    }

    // The access gate, and the reason it lives here rather than in the auth service.
    //
    // Neon Auth accepts `POST /sign-up/email` from anyone. Its Management API does
    // have a switch to close it (`disable_sign_up`, see src/auth/neon-management.ts),
    // but it cannot be used: the management API can create an account with no
    // password and has no route to set one afterwards, so sign-up is the only path
    // that ever gives an invitee a credential. With it off, nobody new can ever sign
    // in. So an account can be created without an invitation and this route is what
    // makes it useless: what creates a *workspace* is only ever an invitation claim,
    // and an account with neither a membership nor a platform grant gets no session.
    //
    // Not a dead end for real invitees: `/api/invitations/[token]` signs the invitee
    // in itself once the claim succeeds, so an account stranded by a failed claim is
    // recovered by reopening the link — not by this route.
    const isAdmin = await findPlatformAdmin(user.userId)
    if (!isAdmin && !(await userHasWorkspace(user.userId))) {
      await discardSession(user.sessionToken, requestOrigin(request))
      return NextResponse.json(
        {
          error:
            'This account is not part of a workspace yet. Open the invitation link that was emailed to you to join one.',
        },
        { status: 403 },
      )
    }

    const response = NextResponse.json({
      user: { email: user.email, name: user.name },
    })

    response.headers.append(
      'set-cookie',
      sessionCookieHeader(user.sessionToken, {
        maxAge: SESSION_COOKIE_MAX_AGE,
        secure: secureCookieFor(request),
      }),
    )

    // The cookie value is a live credential: never store a response that carries
    // one in any cache.
    response.headers.set('cache-control', 'no-store')
    return response
  } catch (error) {
    if (error instanceof AuthServiceError) {
      // Only 401 is about the password. A 5xx from us means the auth service or its
      // configuration failed, and that distinction is logged, not shown: the client
      // gets a plain "unavailable" so an origin misconfiguration cannot be read as
      // "your password is wrong".
      if (error.status >= 500) {
        console.error('[auth] sign-in failed', { status: error.status, code: error.code })
      }
      const message = error.status === 401 ? 'Invalid email or password.' : error.message
      return NextResponse.json({ error: message }, { status: error.status })
    }
    throw error
  }
}
