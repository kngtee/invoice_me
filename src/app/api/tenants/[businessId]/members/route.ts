import { and, eq } from 'drizzle-orm'
import { NextResponse } from 'next/server'
import { readJsonBody, requestOrigin, isSameOriginRequest } from '@/auth/request'
import { sessionFromRequest } from '@/auth/session'
import { memberships } from '@/db/schema'
import { TenantContextError, assertTenantId, withTenant } from '@/db/tenant/client'
import { lazyEmailSenderFromEnv } from '@/email/sender'
import { InvitationError } from '@/invitations/errors'
import { inviteToTenant } from '@/invitations/service'

/**
 * The tenant-side member list and invite flow — what lets an owner bring in their
 * own staff, without a platform admin in the loop.
 *
 * The authority here is the caller's *membership in this tenant*, not a platform
 * grant. A platform admin reading every tenant is a different job (see
 * /api/admin/*); a tenant's own people-managing is scoped to tenant_isolation like
 * any other tenant table, and INSERT into `invitations` only passes WITH CHECK
 * because the caller is acting as the tenant they belong to.
 */

export const dynamic = 'force-dynamic'

/** Who may invite into this tenant. `viewer` is read-only, so it is excluded. */
const INVITING_ROLES = new Set(['owner', 'admin'])

/** Who may be assigned through this route. Owner is deliberately absent: switching
 * owners is a transfer, not an invite, and would violate memberships_one_owner_uq. */
const INVITABLE_ROLES = new Set(['admin', 'accountant', 'member', 'viewer'])

type Role = 'owner' | 'admin' | 'accountant' | 'member' | 'viewer'

interface Ctx {
  businessId: string
  userId: string
  role: Role
}

async function resolveContext(
  request: Request,
  params: Promise<{ businessId: string }>,
): Promise<{ ok: true; ctx: Ctx } | { ok: false; response: NextResponse }> {
  const session = await sessionFromRequest(request)
  if (!session) {
    return { ok: false, response: NextResponse.json({ error: 'unauthenticated' }, { status: 401 }) }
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

  // Same shape as the customers route: a non-member sees zero memberships, so the
  // 403 does not leak whether this tenant exists.
  const role = await withTenant(businessId, async (tx) => {
    const [row] = await tx
      .select({ role: memberships.role })
      .from(memberships)
      .where(and(eq(memberships.businessId, businessId), eq(memberships.userId, session.userId)))
      .limit(1)
    return row?.role ?? null
  })

  if (!role) {
    return { ok: false, response: NextResponse.json({ error: 'forbidden' }, { status: 403 }) }
  }
  return { ok: true, ctx: { businessId, userId: session.userId, role } }
}

/**
 * The member list, with the invitations still outstanding.
 *
 * `users` is an identity table, so under tenant context the only row a caller can
 * read is their own (`user_self`). Selecting `users.email` in this join would
 * therefore yield nulls for everyone else. `memberships` has no name — the join is
 * what would give one — so the list is built from `memberships` alone and the
 * platform console is where a full roster lives. When a display name is needed here,
 * it comes from a `users` read under `withUser` on the listed person's behalf, which
 * is a deliberate widening and not something to slip into a join by accident.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ businessId: string }> },
): Promise<NextResponse> {
  const resolved = await resolveContext(request, params)
  if (!resolved.ok) return resolved.response
  const { businessId } = resolved.ctx

  const rows = await withTenant(businessId, async (tx) => {
    const current = await tx
      .select({
        id: memberships.id,
        userId: memberships.userId,
        role: memberships.role,
        acceptedAt: memberships.acceptedAt,
        createdAt: memberships.createdAt,
      })
      .from(memberships)
      .orderBy(memberships.createdAt)

    return current
  })

  return NextResponse.json({ businessId, members: rows })
}

/**
 * Invites someone into this tenant.
 *
 * Checks the caller may invite before the service runs, and validates the target
 * role here rather than letting the service guess — the enum is what the database
 * would reject anyway, but a 400 with a sentence beats a 500 from a constraint.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ businessId: string }> },
): Promise<NextResponse> {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: 'cross-origin request refused' }, { status: 403 })
  }

  const resolved = await resolveContext(request, params)
  if (!resolved.ok) return resolved.response
  const { businessId, userId, role } = resolved.ctx

  if (!INVITING_ROLES.has(role)) {
    return NextResponse.json(
      { error: 'Only owners and admins can invite people.' },
      { status: 403 },
    )
  }

  const body = await readJsonBody(request)
  if (!body) return NextResponse.json({ error: 'Expected a JSON body.' }, { status: 400 })

  const email = typeof body.email === 'string' ? body.email.trim() : ''
  const targetRole = typeof body.role === 'string' ? body.role : 'member'

  if (email.length < 3 || email.length > 320 || !email.includes('@')) {
    return NextResponse.json({ error: 'Enter a valid email address.' }, { status: 400 })
  }
  if (!INVITABLE_ROLES.has(targetRole)) {
    return NextResponse.json(
      { error: `Role must be one of: ${[...INVITABLE_ROLES].join(', ')}.` },
      { status: 400 },
    )
  }

  try {
    const result = await inviteToTenant({
      businessId,
      invitedByUserId: userId,
      email,
      role: targetRole as 'admin' | 'accountant' | 'member' | 'viewer',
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
      // A second open invitation to the same address violates invitations_open_uq;
      // the service is the only place that knows that, so it is surfaced here as a
      // conflict the caller can act on (resend vs. invite someone new).
      const status = error.code === 'invalid_email' ? 400 : error.code === 'taken' ? 409 : 400
      return NextResponse.json({ error: error.message, code: error.code }, { status })
    }
    // Unique-constraint violations surface as generic driver errors from the insert,
    // not as InvitationError — the Postgres message is what says why.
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
