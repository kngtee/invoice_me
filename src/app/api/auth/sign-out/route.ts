import { NextResponse } from 'next/server'
import { SESSION_COOKIE, clearedSessionCookieHeader, readCookie } from '@/auth/cookies'
import { isSameOriginRequest, requestOrigin, secureCookieFor } from '@/auth/request'
import { AuthServiceError, signOutSession } from '@/auth/service'

/**
 * Sign-out.
 *
 * Two steps, in this order: revoke the session at the auth service, then clear
 * our cookie. Clearing first would leave a token alive at the service with no
 * record of it here — a stolen copy would keep working.
 *
 * If revocation fails the cookie is still cleared, and the response says so
 * (`revoked: false`) plus logs. Refusing to clear the cookie would be worse: the
 * user asked to be signed out and would stay signed in.
 */

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<NextResponse> {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: 'cross-origin sign-out refused' }, { status: 403 })
  }

  const sessionToken = readCookie(request.headers.get('cookie'), SESSION_COOKIE)

  let revoked = true
  let warning: string | null = null

  if (sessionToken) {
    try {
      await signOutSession(sessionToken, requestOrigin(request))
    } catch (error) {
      revoked = false
      warning = 'Signed out here, but the auth service did not confirm revocation.'
      console.error('[auth] sign-out revocation failed', {
        message: error instanceof AuthServiceError ? error.message : String(error),
      })
    }
  }

  const response = NextResponse.json({ signedOut: true, revoked, warning })
  response.headers.append(
    'set-cookie',
    clearedSessionCookieHeader({ secure: secureCookieFor(request) }),
  )
  response.headers.set('cache-control', 'no-store')
  return response
}
