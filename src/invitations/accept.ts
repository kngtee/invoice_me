import { and, eq, isNull, sql } from 'drizzle-orm'
import { businesses, invitations, memberships } from '../db/schema'
import { withPlatform, withTenant } from '../db/tenant/client'
import { InvitationError } from './errors'
import { hashInvitationToken, isPlausibleInvitationToken } from './token'

/**
 * Claiming an invitation: the only unauthenticated write in the product.
 *
 * A stranger holds a link and no session, so there is no tenant to open with. The
 * flow is therefore two halves with different authorities, and the split is the
 * point:
 *
 *   1. **Find the invitation** (platform role, one indexed hit on the token hash,
 *      returning the tenant id). Same shape as resolving a payment reference: a
 *      lookup that must cross tenants because the caller cannot yet name one.
 *   2. **Claim it** (app role, inside `withTenant`). The membership insert, the
 *      invitation's `accepted_at` and the flip from `pending_invitation` to `active`
 *      all happen as that tenant, under RLS. The app role never gets to see another
 *      tenant's rows to do this, and no second cross-tenant read is needed.
 *
 * The invitation is also *conditional* on the way through: `accepted_at is null` is
 * part of the WHERE clause. Two clicks on the same link race, and the second one
 * updates zero rows and is told the invitation is gone, rather than creating a
 * second membership or overwriting the first acceptance.
 */

export interface InvitationPreview {
  businessId: string
  businessName: string
  businessStatus: string
  /** The address the invitation was sent to. */
  email: string
  role: string
  expiresAt: Date
  acceptedAt: Date | null
}

interface InvitationRow {
  id: string
  business_id: string
  email: string
  role: string
  expires_at: string | Date
  accepted_at: string | Date | null
  business_name: string
  business_status: string
}

/**
 * Looks up an invitation by its raw token. Nothing else is returned — not the
 * hash, not the inviter, not the tenant's contents.
 */
export async function findInvitation(rawToken: string): Promise<InvitationPreview | null> {
  if (!isPlausibleInvitationToken(rawToken)) return null

  const result = (await withPlatform((tx) =>
    tx.execute(
      // The token is hashed in process so the raw value never reaches the database
      // or a query log — only the digest travels.
      sql`
        select i.id, i.business_id, i.email, i.role, i.expires_at, i.accepted_at,
               b.name as business_name, b.status as business_status
        from invitations i
        join businesses b on b.id = i.business_id
        where i.token_hash = ${hashInvitationToken(rawToken)}
        limit 1
      `,
    ),
  )) as unknown as { rows: InvitationRow[] }

  const row = result.rows[0]
  if (!row) return null

  return {
    businessId: row.business_id,
    businessName: row.business_name,
    businessStatus: row.business_status,
    email: row.email,
    role: row.role,
    expiresAt: new Date(row.expires_at),
    acceptedAt: row.accepted_at ? new Date(row.accepted_at) : null,
  }
}

export interface AcceptInvitationInput {
  rawToken: string
  /** The authenticated user claiming it — newly created, or already signed in. */
  userId: string
  email: string | null
  now?: Date
}

export interface AcceptedInvitation {
  businessId: string
  /** `activated` when the tenant was still pending; `joined` when it was already live. */
  outcome: 'joined' | 'activated'
}

/**
 * Attaches an existing auth user to the tenant the invitation names.
 *
 * The account is created *before* this runs (by the route, via the auth service),
 * because identity belongs to the auth service and a failure there must not leave a
 * membership behind. What this does is the part that can be transactional.
 */
export async function acceptInvitation(input: AcceptInvitationInput): Promise<AcceptedInvitation> {
  const now = input.now ?? new Date()
  const invitation = await findInvitation(input.rawToken)

  if (!invitation) throw new InvitationError('not_found', 'This invitation link is not valid.')
  if (invitation.acceptedAt) {
    throw new InvitationError('already_accepted', 'This invitation has already been used.')
  }
  if (invitation.expiresAt.getTime() <= now.getTime()) {
    throw new InvitationError('expired', 'This invitation has expired. Ask for a new one.')
  }

  // The address is the whole basis for sending it, so it has to match. Case is
  // irrelevant; a different local part is not.
  const invited = invitation.email.trim().toLowerCase()
  const claimant = input.email?.trim().toLowerCase() ?? null
  if (!claimant || claimant !== invited) {
    throw new InvitationError(
      'not_found',
      'This invitation was sent to a different address. Sign in with the address it was sent to.',
    )
  }

  return withTenant(
    invitation.businessId,
    async (tx) => {
      const [claimed] = await tx
        .update(invitations)
        .set({ acceptedAt: now })
        .where(
          and(
            eq(invitations.businessId, invitation.businessId),
            eq(invitations.email, invitation.email),
            isNull(invitations.acceptedAt),
          ),
        )
        .returning({ id: invitations.id, role: invitations.role })

      // Zero rows means somebody else's click won the race, or the invitation was
      // revoked between the lookup and here. Either way there is nothing to claim.
      if (!claimed) throw new InvitationError('already_accepted', 'This invitation has already been used.')

      await tx
        .insert(memberships)
        .values({
          businessId: invitation.businessId,
          userId: input.userId,
          role: claimed.role,
          invitedByUserId: null,
          acceptedAt: now,
        })
        // Re-accepting after a revoke must not fail the flow; the membership is the
        // thing that matters, and one row per (tenant, user) already exists.
        .onConflictDoNothing({ target: [memberships.businessId, memberships.userId] })

      const [business] = await tx
        .select({ status: businesses.status })
        .from(businesses)
        .where(eq(businesses.id, invitation.businessId))
        .limit(1)

      if (business?.status === 'pending_invitation') {
        await tx
          .update(businesses)
          .set({ status: 'active', updatedAt: now })
          .where(eq(businesses.id, invitation.businessId))
        return { businessId: invitation.businessId, outcome: 'activated' as const }
      }

      return { businessId: invitation.businessId, outcome: 'joined' as const }
    },
    { userId: input.userId },
  )
}
