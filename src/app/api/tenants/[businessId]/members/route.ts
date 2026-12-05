import { NextResponse } from 'next/server'
import { isSameOriginRequest, readJsonBody, requestOrigin } from '@/auth/request'
import { guardTenantRoute } from '@/auth/tenant-guard'
import { memberships } from '@/db/schema'
import { withTenant } from '@/db/tenant/client'
import { INVITABLE_ROLES, canInviteMembers, type TenantRole } from '@/db/tenant/membership'
import { lazyEmailSenderFromEnv } from '@/email/sender'
import { InvitationError } from '@/invitations/errors'
import { inviteToTenant } from '@/invitations/service'

/**
 * The tenant-side member list and invite flow — what lets an owner bring in their own
 * staff, without a platform admin in the loop.
 *
 * The authority here is the caller's *membership in this tenant*, not a platform
 * grant. A platform admin reading every tenant is a different job (/api/admin/*); a
 * tenant's own people-managing is scoped to tenant_isolation like any other tenant
 * table, and INSERT into `invitations` only passes WITH CHECK because the caller is
 * acting as the tenant they belong to.
 */

export const dynamic = 'force-dynamic'

/**
 * Members, by membership row only.
 *
 * `users` is an identity table scoped by `user_self`, so a join to it inside a tenant
 * context resolves the caller and nobody else — every other member's name would come
 * back null. The roster with names is the platform console's job; this is the list of
 * seats and roles.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ businessId: string }> },
): Promise<NextResponse> {
  const guard = await guardTenantRoute(request, params)
  if (!guard.ok) return guard.response

  const members = await withTenant(guard.businessId, (tx) =>
    tx
      .select({
        id: memberships.id,
        userId: memberships.userId,
        role: memberships.role,
        acceptedAt: memberships.acceptedAt,
        createdAt: memberships.createdAt,
      })
      .from(memberships)
      .orderBy(memberships.createdAt),
  )

  return NextResponse.json({ businessId: guard.businessId, members })
}

/** Invites someone into this tenant. Owner and admin only. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ businessId: string }> },
): Promise<NextResponse> {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: 'cross-origin request refused' }, { status: 403 })
  }

  const guard = await guardTenantRoute(request, params)
  if (!guard.ok) return guard.response

  if (!canInviteMembers(guard.role)) {
    return NextResponse.json(
      { error: 'Only owners and admins can invite people.' },
      { status: 403 },
    )
  }

  const body = await readJsonBody(request)
  if (!body) return NextResponse.json({ error: 'Expected a JSON body.' }, { status: 400 })

  const email = typeof body.email === 'string' ? body.email.trim() : ''
  const role = typeof body.role === 'string' ? body.role : 'member'

  if (email.length < 3 || email.length > 320 || !email.includes('@')) {
    return NextResponse.json({ error: 'Enter a valid email address.' }, { status: 400 })
  }
  if (!(INVITABLE_ROLES as readonly string[]).includes(role)) {
    return NextResponse.json(
      { error: `Role must be one of: ${INVITABLE_ROLES.join(', ')}.` },
      { status: 400 },
    )
  }

  try {
    const result = await inviteToTenant({
      businessId: guard.businessId,
      invitedByUserId: guard.userId,
      email,
      role: role as Exclude<TenantRole, 'owner'>,
      appUrl: requestOrigin(request),
      sender: lazyEmailSenderFromEnv(),
    })

    return NextResponse.json(
      {
        invitationId: result.invitationId,
        emailDelivered: result.emailDelivered,
        ...(result.emailDelivered ? {} : { emailError: result.emailError }),
      },
      { status: 201, headers: { 'cache-control': 'no-store' } },
    )
  } catch (error) {
    if (error instanceof InvitationError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.code === 'taken' ? 409 : 400 },
      )
    }
    // The unique partial index on (business_id, lower(email)) where accepted_at is
    // null surfaces as a driver error, not an InvitationError — the constraint name
    // is what says a second open invitation already exists.
    const text = errorText(error)
    if (/invitations_open_uq/.test(text)) {
      return NextResponse.json(
        { error: 'That address already has an open invitation to this business.' },
        { status: 409 },
      )
    }
    throw error
  }
}

/** Drizzle wraps driver errors; the constraint name is on the cause chain. */
function errorText(error: unknown): string {
  const parts: string[] = []
  let current: unknown = error
  for (let depth = 0; current && depth < 5; depth += 1) {
    const message = (current as Error).message
    if (message) parts.push(message)
    current = (current as { cause?: unknown }).cause
  }
  return parts.join(' | ')
}
