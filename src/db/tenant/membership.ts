import { and, eq } from 'drizzle-orm'
import { memberships } from '../schema'
import { withTenant } from './client'

/**
 * Who the caller is *in this tenant*.
 *
 * Every tenant route asks the same question before it does anything, and the answer
 * has to come from inside the tenant transaction: `memberships` carries
 * `business_id`, so under `tenant_isolation` a non-member sees zero rows. That is
 * also why the routes answer 403 rather than 404 for a tenant that exists — the
 * caller cannot tell the two cases apart, and must not be able to probe for them.
 */

export type TenantRole = 'owner' | 'admin' | 'accountant' | 'member' | 'viewer'

export async function membershipInTenant(
  businessId: string,
  userId: string,
): Promise<TenantRole | null> {
  const [row] = await withTenant(businessId, (tx) =>
    tx
      .select({ role: memberships.role })
      .from(memberships)
      .where(and(eq(memberships.businessId, businessId), eq(memberships.userId, userId)))
      .limit(1),
  )
  return row?.role ?? null
}

/**
 * Roles that may add people. `accountant` is deliberately excluded: the role grants
 * money, not headcount, and an invite is how someone gets a seat on the tenant.
 */
const INVITING_ROLES: ReadonlySet<TenantRole> = new Set(['owner', 'admin'])

/** Roles that may create and change invoices. Viewers and members cannot. */
const WRITING_ROLES: ReadonlySet<TenantRole> = new Set(['owner', 'admin', 'accountant'])

export function canInviteMembers(role: TenantRole): boolean {
  return INVITING_ROLES.has(role)
}

export function canWriteInvoices(role: TenantRole): boolean {
  return WRITING_ROLES.has(role)
}

/**
 * Roles that may record an expense.
 *
 * The same three as invoices, but deliberately its own function rather than an alias:
 * the day the two diverge — an accountant who may bill but not spend, or a member who
 * may log a taxi fare but not raise an invoice — is a one-line change here instead of
 * a hunt through every route that happens to call the other one.
 */
export function canRecordExpenses(role: TenantRole): boolean {
  return WRITING_ROLES.has(role)
}

/**
 * The roles an invitation may grant through the members route.
 *
 * `owner` is absent: changing who owns a tenant is a transfer, not an invite, and
 * `memberships_one_owner_uq` would refuse a second owner anyway.
 */
export const INVITABLE_ROLES: readonly TenantRole[] = ['admin', 'accountant', 'member', 'viewer']
