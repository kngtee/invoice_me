import { NextResponse } from 'next/server'
import { SESSION_COOKIE_MAX_AGE, sessionCookieHeader } from '@/auth/cookies'
import { ensureUserRow } from '@/auth/provision'
import { isSameOriginRequest, readJsonBody, requestOrigin, secureCookieFor } from '@/auth/request'
import { AuthServiceError, signInWithPassword, signUpWithPassword } from '@/auth/service'
import { sessionFromRequest } from '@/auth/session'
import { acceptInvitation, findInvitation } from '@/invitations/accept'
import { InvitationError } from '@/invitations/errors'

/**
 * The public invitation endpoint: the one unauthenticated entry point to a tenant.
 *
 * Two shapes of caller, and they converge:
 *
 *   a stranger with the link      → account created here, then claimed.
 *   someone already signed in     → claimed directly, if the address matches.
 *
 * `GET` is a preview, and it is deliberately thin: the business name, the masked
 * address, and whether the link is still usable. Anyone holding the link can read
 * that much, which is the point of a link — but nothing inside the tenant, no
 * invoice, no member list.
 *
 * Ordering on `POST` matters. The auth account is created *first*, because identity
 * belongs to the auth service and cannot be rolled back by a database transaction;
 * the claim — invitation, membership, tenant activation — is one tenant transaction
 * that either lands or does not. If the claim then fails, the account remains and the
 * person is told to sign in and reopen the link, which is a recoverable state. Doing
 * it the other way round would leave a membership pointing at a user that does not
 * exist.
 */

export const dynamic = 'force-dynamic'

function maskedEmail(email: string): string {
  const [local = '', domain] = email.split('@')
  if (!domain) return '***'
  // One character is enough to recognise your own address; never the full local part.
  return `${local.slice(0, 1)}${'*'.repeat(Math.max(local.length - 1, 2))}@${domain}`
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ token: string }> },
): Promise<NextResponse> {
  const { token } = await params
  const invitation = await findInvitation(token)

  // Expired, used, and nonexistent all answer the same way, so a token cannot be
  // tested for existence by its error.
  if (!invitation || invitation.acceptedAt || invitation.expiresAt.getTime() <= Date.now()) {
    return NextResponse.json({ error: 'This invitation link is not valid.' }, { status: 404 })
  }

  return NextResponse.json(
    {
      businessName: invitation.businessName,
      email: maskedEmail(invitation.email),
      role: invitation.role,
      expiresAt: invitation.expiresAt,
      // How long the link was good for, so the page can say "expires in N days"
      // without trusting the client clock against an absolute timestamp.
      validForMs: Math.max(invitation.expiresAt.getTime() - Date.now(), 0),
    },
    { headers: { 'cache-control': 'no-store' } },
  )
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ token: string }> },
): Promise<NextResponse> {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: 'cross-origin request refused' }, { status: 403 })
  }

  const { token } = await params
  const invitation = await findInvitation(token)
  if (!invitation) {
    return NextResponse.json({ error: 'This invitation link is not valid.' }, { status: 404 })
  }

  const origin = requestOrigin(request)
  const session = await sessionFromRequest(request)

  try {
    // Already signed in: no account to create. The claim itself enforces the
    // address match, so a signed-in stranger cannot claim someone else's tenant.
    if (session) {
      const result = await acceptInvitation({
        rawToken: token,
        userId: session.userId,
        email: session.email,
      })
      return NextResponse.json(result, { headers: { 'cache-control': 'no-store' } })
    }

    const body = await readJsonBody(request)
    if (!body) {
      return NextResponse.json(
        { error: 'Expected a JSON body with a name and a password.' },
        { status: 400 },
      )
    }

    const name = typeof body.name === 'string' ? body.name.trim() : ''
    const password = typeof body.password === 'string' ? body.password : ''

    if (name.length < 2 || name.length > 120) {
      return NextResponse.json({ error: 'Enter your name.' }, { status: 400 })
    }
    // Length only. Composition rules are a UX tax that does not buy entropy; the
    // auth service also applies its own policy, and this is the floor we accept.
    if (password.length < 8 || password.length > 512) {
      return NextResponse.json(
        { error: 'Use a password of at least 8 characters.' },
        { status: 400 },
      )
    }

    // The invitation's own address, not the submitted one: the link decides who is
    // being admitted, so there is nothing for the caller to choose here.
    //
    // An address that already has an account is *not* a dead end. That state is
    // reachable — the auth service accepts sign-ups on its own origin, and a claim
    // can fail after the account exists — so the second half of this branch signs the
    // existing account in and claims with it. Because sign-in refuses accounts with
    // no workspace, this route is the only way an invitee ever gets a session, and
    // also how they recover one.
    let userId: string
    try {
      userId = await signUpWithPassword(invitation.email, password, name, origin)
    } catch (error) {
      if (!(error instanceof AuthServiceError) || error.status !== 409) throw error

      const existing = await signInWithPassword(invitation.email, password, origin)
      const accepted = await acceptInvitation({
        rawToken: token,
        userId: existing.userId,
        email: existing.email ?? invitation.email,
      })

      const response = NextResponse.json(accepted, { headers: { 'cache-control': 'no-store' } })
      response.headers.append(
        'set-cookie',
        sessionCookieHeader(existing.sessionToken, {
          maxAge: SESSION_COOKIE_MAX_AGE,
          secure: secureCookieFor(request),
        }),
      )
      return response
    }

    await ensureUserRow({ userId, email: invitation.email, name, emailVerified: false })

    // Sign in through the normal path so the session cookie is issued exactly once,
    // by code that is already trusted to do it.
    const signedIn = await signInWithPassword(invitation.email, password, origin)

    // The claim is the last step, so the account above is never left behind by a
    // failure that happened before it could be attached to anything.
    const accepted = await acceptInvitation({
      rawToken: token,
      userId,
      email: signedIn.email ?? invitation.email,
    })

    const response = NextResponse.json(accepted, {
      headers: { 'cache-control': 'no-store' },
    })
    response.headers.append(
      'set-cookie',
      sessionCookieHeader(signedIn.sessionToken, {
        maxAge: SESSION_COOKIE_MAX_AGE,
        secure: secureCookieFor(request),
      }),
    )
    return response
  } catch (error) {
    if (error instanceof InvitationError) {
      const status = error.code === 'not_found' ? 404 : error.code === 'expired' ? 410 : 409
      return NextResponse.json({ error: error.message, code: error.code }, { status })
    }
    if (error instanceof AuthServiceError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status })
    }
    throw error
  }
}
