import { and, eq } from 'drizzle-orm'
import { NextResponse } from 'next/server'
import { sessionFromRequest } from '@/auth/session'
import { customers, memberships } from '@/db/schema'
import { TenantContextError, assertTenantId, withTenant } from '@/db/tenant/client'

/**
 * The reference request path: session → membership → tenant transaction → RLS.
 *
 * Every step matters and each one is a different failure mode:
 *
 *   1. No session                → 401. The tenant id must never come from the
 *                                   caller alone.
 *   2. Malformed tenant id       → 400. Cheap rejection before a round trip.
 *   3. Not a member of that tenant → 403. The membership check runs *inside*
 *                                   the tenant transaction, so it is itself
 *                                   under RLS — a user cannot probe which
 *                                   tenants exist by watching status codes,
 *                                   because a non-member sees zero memberships
 *                                   either way.
 *   4. Member                    → the query below runs with app.business_id
 *                                   set, so a forgotten WHERE clause returns
 *                                   this tenant's rows and nothing else.
 */

export const dynamic = 'force-dynamic'

export async function GET(
  request: Request,
  { params }: { params: Promise<{ businessId: string }> },
) {
  const session = await sessionFromRequest(request)
  if (!session) {
    return NextResponse.json({ error: 'unauthenticated' }, { status: 401 })
  }

  let businessId: string
  try {
    businessId = assertTenantId((await params).businessId)
  } catch (error) {
    if (error instanceof TenantContextError) {
      return NextResponse.json({ error: 'invalid tenant id' }, { status: 400 })
    }
    throw error
  }

  const rows = await withTenant(businessId, async (tx) => {
    const [membership] = await tx
      .select({ id: memberships.id })
      .from(memberships)
      .where(and(eq(memberships.businessId, businessId), eq(memberships.userId, session.userId)))
      .limit(1)

    if (!membership) return null

    return tx
      .select({
        id: customers.id,
        name: customers.name,
        email: customers.email,
        createdAt: customers.createdAt,
      })
      .from(customers)
      .limit(50)
  })

  if (rows === null) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 })
  }

  return NextResponse.json({ businessId, customers: rows })
}
