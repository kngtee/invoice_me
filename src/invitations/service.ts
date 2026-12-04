import { sql } from 'drizzle-orm'
import type { EmailSender } from '../email/sender'
import { invitationEmail } from '../email/sender'
import { adminAccessLog, businesses, invitations } from '../db/schema'
import { withPlatform, withTenant } from '../db/tenant/client'
import { InvitationError } from './errors'
import { shortSuffix, slugFor } from './slug'
import { createInvitationToken, hashInvitationToken, invitationExpiry } from './token'

/**
 * Invitations, and the tenant they create.
 *
 * Two shapes, and the difference is which authority writes the row:
 *
 * - **A platform admin invites a business onto the platform.** Creating a tenant is
 *   a cross-tenant act: `businesses` refuses INSERT to the app role by design
 *   (`tenant_self` only lets a tenant see its own root), so this runs through the
 *   platform role and is written to `admin_access_log` in the same transaction.
 *   The business is created immediately, in `pending_invitation` state.
 *
 * - **An owner invites a colleague into an existing tenant.** No new tenant, so no
 *   platform role: it runs as the tenant, inside `withTenant`.
 *
 * The business is created *before* the email is sent, and the send is allowed to
 * fail. That ordering is the whole point of `pending_invitation`: the row, the
 * slug and the invitation are durable facts, so a bounced message is a resend, not
 * a rollback. Rolling back would also mean a domain can be "held" by an invitation
 * that never arrived.
 */

export interface InviteResult {
  businessId: string
  invitationId: string
  /** False when the email could not be delivered. The invitation still stands. */
  emailDelivered: boolean
  emailError?: string
}

/** Sends, and reports failure instead of throwing. The caller decides what to do. */
async function trySend(sender: EmailSender, message: Parameters<EmailSender['send']>[0]): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await sender.send(message)
    return { ok: true }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'unknown email error' }
  }
}

export interface InviteNewTenantInput {
  /** The platform admin's `platform_admins.id` — required, because this is audited. */
  adminId: string
  businessName: string
  email: string
  invitedByName?: string | null
  /** Base URL the accept link is built from, e.g. NEXT_PUBLIC_APP_URL. */
  appUrl: string
  sender: EmailSender
  /** Shown in the audit row: who or what this access was for. */
  reference?: string | null
}

/**
 * Creates a pending tenant and its owner invitation.
 *
 * One transaction, three writes: the business row, the invitation row, and the
 * audit row that says a platform admin crossed the tenant boundary to make it.
 * The email goes out afterwards, outside the transaction — a mail service that is
 * down must not hold a database transaction open, and must not undo a tenant.
 */
export async function inviteNewTenant(input: InviteNewTenantInput): Promise<InviteResult> {
  const email = input.email.trim().toLowerCase()
  if (!email.includes('@')) throw new InvitationError('invalid_email', 'That is not an email address.')

  const rawToken = createInvitationToken()
  const tokenHash = hashInvitationToken(rawToken)
  const expiresAt = invitationExpiry()

  const created = await withPlatform(async (tx) => {
    const [business] = await tx
      .insert(businesses)
      .values({
        slug: slugFor(input.businessName, shortSuffix()),
        name: input.businessName.trim(),
        status: 'pending_invitation',
      })
      .returning({ id: businesses.id })

    if (!business) throw new InvitationError('create_failed', 'The business row was not created.')

    const [invitation] = await tx
      .insert(invitations)
      .values({
        businessId: business.id,
        email,
        // The person who claims a new tenant owns it. Anything else would create a
        // tenant nobody can administer.
        role: 'owner',
        tokenHash,
        expiresAt,
      })
      .returning({ id: invitations.id })

    if (!invitation) throw new InvitationError('create_failed', 'The invitation row was not created.')

    await tx.insert(adminAccessLog).values({
      adminId: input.adminId,
      businessId: business.id,
      action: 'invitation.create',
      reference: input.reference ?? null,
    })

    return { businessId: business.id, invitationId: invitation.id }
  })

  const acceptUrl = `${input.appUrl.replace(/\/$/, '')}/invite/${rawToken}`
  const message = {
    ...invitationEmail({
      businessName: input.businessName.trim(),
      invitedByName: input.invitedByName ?? null,
      acceptUrl,
      expiresOn: expiresAt,
    }),
    to: email,
  }

  const sent = await trySend(input.sender, message)
  return {
    ...created,
    emailDelivered: sent.ok,
    ...(sent.ok ? {} : { emailError: sent.error }),
    // The raw token is deliberately not returned: it belongs in the email and
    // nowhere else. If the send failed, resend rather than surface the link.
  }
}

export interface InviteToTenantInput {
  businessId: string
  invitedByUserId: string
  email: string
  role: 'admin' | 'accountant' | 'member' | 'viewer'
  appUrl: string
  sender: EmailSender
}

/** Invites someone into a tenant that already exists. Runs as that tenant. */
export async function inviteToTenant(input: InviteToTenantInput): Promise<InviteResult> {
  const email = input.email.trim().toLowerCase()
  const rawToken = createInvitationToken()
  const expiresAt = invitationExpiry()

  const created = await withTenant(
    input.businessId,
    async (tx) => {
      const [invitation] = await tx
        .insert(invitations)
        .values({
          businessId: input.businessId,
          email,
          role: input.role,
          tokenHash: hashInvitationToken(rawToken),
          expiresAt,
          invitedByUserId: input.invitedByUserId,
        })
        .returning({ id: invitations.id })

      if (!invitation) throw new InvitationError('create_failed', 'The invitation row was not created.')

      const rows = (await tx.execute(sql`select name from businesses limit 1`)) as unknown as {
        rows: Array<{ name: string }>
      }

      return { invitationId: invitation.id, businessName: rows.rows[0]?.name ?? 'your team' }
    },
    { userId: input.invitedByUserId },
  )

  const acceptUrl = `${input.appUrl.replace(/\/$/, '')}/invite/${rawToken}`
  const sent = await trySend(input.sender, {
    ...invitationEmail({
      businessName: created.businessName,
      invitedByName: null,
      acceptUrl,
      expiresOn: expiresAt,
    }),
    to: email,
  })

  return {
    businessId: input.businessId,
    invitationId: created.invitationId,
    emailDelivered: sent.ok,
    ...(sent.ok ? {} : { emailError: sent.error }),
  }
}
