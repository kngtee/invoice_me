import { NextResponse } from 'next/server'
import { sessionFromRequest } from '@/auth/session'

/**
 * Who is signed in on this request.
 *
 * Exists so the shell can render identity without every page re-deriving it, and
 * so the cookie path can be tested with one curl. It returns only the caller's
 * own identity: the user id comes from the verified session, never from input.
 */

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<NextResponse> {
  const session = await sessionFromRequest(request)

  if (!session) {
    return NextResponse.json(
      { authenticated: false },
      { status: 401, headers: { 'cache-control': 'no-store' } },
    )
  }

  return NextResponse.json(
    {
      authenticated: true,
      userId: session.userId,
      email: session.email,
      expiresAt: session.expiresAt?.toISOString() ?? null,
    },
    { headers: { 'cache-control': 'no-store' } },
  )
}
