import { NextResponse } from 'next/server'
import { guardAdminRoute } from '@/auth/platform-guard'
import { readJsonBody } from '@/auth/request'
import {
  AdminActionError,
  isAdminSettableStatus,
  setTenantStatusForAdmin,
} from '@/db/tenant/admin'

/**
 * Suspending or reactivating a tenant.
 *
 * `PATCH` rather than `PUT`: the console changes one field, and a replace-semantics
 * verb would invite a payload that looks like it could rewrite the tenant.
 *
 * The status list is closed (`isAdminSettableStatus`). `pending_invitation` is
 * deliberately absent — it is reachable only by inviting someone, which creates the
 * tenant in the first place. Allowing it here would let the console strand a live
 * tenant in a state nothing transitions it out of except a fresh invitation.
 */

export const dynamic = 'force-dynamic'

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ businessId: string }> },
): Promise<NextResponse> {
  const guard = await guardAdminRoute(request, { requireSameOrigin: true })
  if (!guard.ok) return guard.response

  const { businessId } = await params

  const body = await readJsonBody(request)
  if (!body) return NextResponse.json({ error: 'Expected a JSON body.' }, { status: 400 })

  const status = body.status
  if (!isAdminSettableStatus(status)) {
    return NextResponse.json({ error: 'Unknown status.' }, { status: 400 })
  }

  const notes = typeof body.notes === 'string' ? body.notes.slice(0, 500) : null

  try {
    const result = await setTenantStatusForAdmin({
      adminId: guard.admin.id,
      businessId,
      status,
      // The audit row's reference: which console screen, and who. Enough to answer
      // "why was this tenant suspended?" months later without asking a person.
      reference: `admin-console:${guard.admin.role}:${guard.session.email ?? 'unknown'}`,
      notes,
    })

    return NextResponse.json(
      { businessId, ...result },
      { headers: { 'cache-control': 'no-store' } },
    )
  } catch (error) {
    if (error instanceof AdminActionError) {
      // `unchanged` is a conflict, not a bad request: the request was well formed
      // and the state had simply moved on.
      const status = error.reason === 'not_found' ? 404 : 409
      return NextResponse.json({ error: error.message, reason: error.reason }, { status })
    }
    throw error
  }
}
