import { NextResponse } from 'next/server'
import { guardAdminRoute } from '@/auth/platform-guard'
import { readJsonBody, requestOrigin } from '@/auth/request'
import { listTenantsForAdmin, recentAdminActions } from '@/db/tenant/admin'
import { lazyEmailSenderFromEnv } from '@/email/sender'
import { InvitationError } from '@/invitations/errors'
import { inviteNewTenant } from '@/invitations/service'

/**
 * The platform console's API: who may see every tenant, and who may write to one.
 *
 * Access control is `guardAdminRoute` (401 / 404 / cross-origin 403). It is not the
 * whole story: every write below also lands in `admin_access_log`, because an admin
 * can read any tenant and a privilege like that has to be attributable after the
 * fact. Authorization says who may act; the log says who did.
 */

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<NextResponse> {
  const guard = await guardAdminRoute(request)
  if (!guard.ok) return guard.response

  // One round trip for the console's whole first paint: tenants plus the audit strip.
  const [tenants, actions] = await Promise.all([listTenantsForAdmin(), recentAdminActions()])

  return NextResponse.json(
    { admin: { role: guard.admin.role }, tenants, actions },
    { headers: { 'cache-control': 'no-store' } },
  )
}

/**
 * Creates a tenant by invitation.
 *
 * This is the only way a tenant comes into existence. There is no public sign-up, by
 * design: an SME's invoices are not something to open to whoever finds the URL, and
 * "anyone may create a tenant" would also mean anyone may mint an outbound-email
 * identity.
 *
 * The response distinguishes the two outcomes that matter to the operator:
 *
 *   emailDelivered: true   → done.
 *   emailDelivered: false  → the tenant exists anyway, in `pending_invitation`, and
 *                            a resend is a new invitation, not a rollback.
 *
 * That second case is why the email is sent outside the transaction: a mail outage
 * must not be able to hold a transaction open or delete a tenant.
 */
export async function POST(request: Request): Promise<NextResponse> {
  const guard = await guardAdminRoute(request, { requireSameOrigin: true })
  if (!guard.ok) return guard.response

  const body = await readJsonBody(request)
  if (!body) return NextResponse.json({ error: 'Expected a JSON body.' }, { status: 400 })

  const businessName = typeof body.businessName === 'string' ? body.businessName.trim() : ''
  const email = typeof body.email === 'string' ? body.email.trim() : ''

  if (businessName.length < 2 || businessName.length > 120) {
    return NextResponse.json({ error: 'Enter the business name.' }, { status: 400 })
  }
  if (email.length < 3 || email.length > 320 || !email.includes('@')) {
    return NextResponse.json({ error: 'Enter a valid email address.' }, { status: 400 })
  }

  try {
    const result = await inviteNewTenant({
      adminId: guard.admin.id,
      businessName,
      email,
      // The session carries no display name, and the inviter here is a platform
      // admin rather than a tenant user, so the email names the console action
      // instead of a person.
      invitedByName: null,
      // The link must come back to the deployment the admin is using, so it is built
      // from this request's origin rather than a hard-coded host.
      appUrl: requestOrigin(request),
      // Lazy, so an unconfigured or unreachable mail provider becomes a failed send
      // (reported as `emailDelivered: false`) instead of a 500 with no tenant made.
      sender: lazyEmailSenderFromEnv(),
      // Shown in the audit row: which console action this access was for.
      reference: `admin-console:${guard.admin.role}`,
    })

    return NextResponse.json(
      {
        businessId: result.businessId,
        invitationId: result.invitationId,
        emailDelivered: result.emailDelivered,
        // Never the raw token: it belongs in the email alone. A failed send is
        // reported so the operator resends, not so they can hand out a link.
        ...(result.emailDelivered ? {} : { emailError: result.emailError }),
        status: 'pending_invitation',
      },
      { status: 201, headers: { 'cache-control': 'no-store' } },
    )
  } catch (error) {
    if (error instanceof InvitationError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: 400 })
    }
    throw error
  }
}
