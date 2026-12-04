import { desc, eq, sql } from 'drizzle-orm'
import { adminAccessLog, businesses, memberships, users } from '../schema'
import { withPlatform } from './client'

/**
 * The platform console's data layer.
 *
 * `withPlatform` bypasses RLS, and the lint rule bans importing it from request
 * handlers. This module is the sanctioned seam: each function here is a *named*,
 * narrow cross-tenant operation, so the set of queries that ignore tenant isolation
 * is finite and greppable instead of being whatever a route happens to need.
 *
 * Two rules hold for everything in this file:
 *
 *   - Reads return only what the console renders. No invoices, no customers.
 *   - Every write is paired with its `admin_access_log` row **in the same
 *     transaction**. An action that changes a tenant without a record of who did it
 *     is the failure mode the log exists to prevent, so they cannot be separable.
 *
 * None of this is authorization. Who may call it is decided by the route, which
 * checks the caller's own `platform_admins` grant through `withUser` first.
 */

export interface AdminTenantSummary {
  id: string
  name: string
  slug: string | null
  status: string
  createdAt: Date
  ownerEmail: string | null
  memberCount: number
}

/** Every tenant, newest first, with enough to act on: status, owner, size. */
export async function listTenantsForAdmin(limit = 100): Promise<AdminTenantSummary[]> {
  return withPlatform(async (tx) => {
    const rows = await tx
      .select({
        id: businesses.id,
        name: businesses.name,
        slug: businesses.slug,
        status: businesses.status,
        createdAt: businesses.createdAt,
        memberCount: sql<number>`(
          select count(*)::int from ${memberships} m where m.business_id = ${businesses.id}
        )`,
        ownerEmail: sql<string | null>`(
          select u.email from ${memberships} m
          join ${users} u on u.id = m.user_id
          where m.business_id = ${businesses.id} and m.role = 'owner'
          limit 1
        )`,
      })
      .from(businesses)
      .orderBy(desc(businesses.createdAt))
      .limit(limit)

    return rows.map((row) => ({ ...row, memberCount: Number(row.memberCount) }))
  })
}

/** Statuses the console may set. `pending_invitation` is set by inviting, not here. */
export const ADMIN_SETTABLE_STATUSES = [
  'active',
  'suspended_billing',
  'suspended_compliance',
  'deleted',
] as const

export type AdminSettableStatus = (typeof ADMIN_SETTABLE_STATUSES)[number]

export function isAdminSettableStatus(value: unknown): value is AdminSettableStatus {
  return typeof value === 'string' && (ADMIN_SETTABLE_STATUSES as readonly string[]).includes(value)
}

export class AdminActionError extends Error {
  constructor(
    readonly reason: 'not_found' | 'unchanged',
    message: string,
  ) {
    super(message)
    this.name = 'AdminActionError'
  }
}

/**
 * Sets a tenant's status and records the action.
 *
 * The log row is written only when the status actually changed, and both happen
 * inside one transaction: a `not_found` takes the log with it, so the log never
 * claims an action that did not land.
 */
export async function setTenantStatusForAdmin(input: {
  adminId: string
  businessId: string
  status: AdminSettableStatus
  reference: string | null
  notes?: string | null
}): Promise<{ previousStatus: string; status: AdminSettableStatus }> {
  return withPlatform(async (tx) => {
    const [current] = await tx
      .select({ status: businesses.status })
      .from(businesses)
      .where(eq(businesses.id, input.businessId))
      .limit(1)

    if (!current) throw new AdminActionError('not_found', 'No such tenant.')
    if (current.status === input.status) {
      throw new AdminActionError('unchanged', `That tenant is already ${input.status}.`)
    }

    await tx
      .update(businesses)
      .set({ status: input.status, updatedAt: new Date() })
      .where(eq(businesses.id, input.businessId))

    await tx.insert(adminAccessLog).values({
      adminId: input.adminId,
      businessId: input.businessId,
      action: `business.status.${input.status}`,
      reference: input.reference,
      notes: input.notes ?? `from ${current.status} to ${input.status}`,
    })

    return { previousStatus: current.status, status: input.status }
  })
}

export interface AdminLogEntry {
  id: string
  action: string
  reference: string | null
  businessId: string
  createdAt: Date
}

/** The most recent admin actions, for the console's audit strip. */
export async function recentAdminActions(limit = 20): Promise<AdminLogEntry[]> {
  return withPlatform(async (tx) =>
    tx
      .select({
        id: adminAccessLog.id,
        action: adminAccessLog.action,
        reference: adminAccessLog.reference,
        businessId: adminAccessLog.businessId,
        createdAt: adminAccessLog.createdAt,
      })
      .from(adminAccessLog)
      .orderBy(desc(adminAccessLog.createdAt))
      .limit(limit),
  )
}

/** A tenant for the console's detail row; `null` when it does not exist. */
export async function findTenantForAdmin(businessId: string): Promise<AdminTenantSummary | null> {
  const all = await listTenantsForAdmin(1000)
  return all.find((tenant) => tenant.id === businessId) ?? null
}

