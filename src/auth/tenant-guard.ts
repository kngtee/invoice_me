import { NextResponse } from 'next/server'
import { TenantContextError, assertTenantId } from '@/db/tenant/client'
import { membershipInTenant, type TenantRole } from '@/db/tenant/membership'
import { sessionFromRequest } from './session'

/**
 * The first half of every `/api/tenants/{businessId}/*` route.
 *
 * Four routes now ask the same three questions — is there a session, is the tenant id
 * even a uuid, and is this person a member — and each answer has a status code. Doing
 * it once keeps them from drifting apart, which matters because the status codes are
 * the security property here:
 *
 *   401 no credential        the tenant id never stands alone as authority
 *   400 malformed id         refused before any round trip
 *   403 valid credential,    the membership check runs under RLS, so a non-member
 *       not a member         cannot distinguish "not mine" from "does not exist"
 *
 * There is no 404 for an unknown tenant on purpose: tenants are not enumerable, and a
 * distinct status would make them so.
 */
export type TenantGuardResult =
  | { ok: true; businessId: string; userId: string; role: TenantRole }
  | { ok: false; response: NextResponse }

export async function guardTenantRoute(
  request: Request,
  params: Promise<{ businessId: string }>,
): Promise<TenantGuardResult> {
  const session = await sessionFromRequest(request)
  if (!session) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'unauthenticated' }, { status: 401 }),
    }
  }

  let businessId: string
  try {
    businessId = assertTenantId((await params).businessId)
  } catch (error) {
    if (error instanceof TenantContextError) {
      return {
        ok: false,
        response: NextResponse.json({ error: 'invalid tenant id' }, { status: 400 }),
      }
    }
    throw error
  }

  const role = await membershipInTenant(businessId, session.userId)
  if (!role) {
    return { ok: false, response: NextResponse.json({ error: 'forbidden' }, { status: 403 }) }
  }

  return { ok: true, businessId, userId: session.userId, role }
}
