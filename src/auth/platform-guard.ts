import { NextResponse } from 'next/server'
import { sessionFromRequest, type Session } from './session'
import { platformAdminFromSession, type PlatformAdmin } from './platform-admin'
import { isSameOriginRequest } from './request'

/**
 * The one guard every `/api/admin/*` handler starts with.
 *
 * Centralised so the answers cannot drift between routes, because the difference
 * between a 403 and a 404 here is a product decision, not a stylistic one:
 *
 *   no session        → 401  (sign in)
 *   session, no grant → 404  (this looks like a customer; the console does not
 *                             exist for them. A 403 would confirm it does, and
 *                             that they are one permission away.)
 *   cross-origin POST → 403  (checked first on writes: a cookie-authenticated
 *                             write from another site must never be considered,
 *                             whatever the session says)
 */
export type AdminGuard =
  | { ok: true; session: Session; admin: PlatformAdmin }
  | { ok: false; response: NextResponse }

export async function guardAdminRoute(
  request: Request,
  options: { requireSameOrigin?: boolean } = {},
): Promise<AdminGuard> {
  if (options.requireSameOrigin && !isSameOriginRequest(request)) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'cross-origin request refused' }, { status: 403 }),
    }
  }

  const session = await sessionFromRequest(request)
  if (!session) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'unauthenticated' }, { status: 401 }),
    }
  }

  const admin = await platformAdminFromSession(session)
  if (!admin) {
    return { ok: false, response: NextResponse.json({ error: 'not found' }, { status: 404 }) }
  }

  return { ok: true, session, admin }
}
