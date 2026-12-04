import { eq } from 'drizzle-orm'
import { platformAdmins } from '../db/schema'
import { withUser } from '../db/tenant/client'
import type { Session } from './session'

/**
 * Is the signed-in person a platform admin?
 *
 * Read through `withUser`, not the platform role: `platform_admins` has a `user_self`
 * policy, so a person may see exactly their own grant and nothing else. Answering
 * "am I an admin?" therefore never requires a cross-tenant read — which matters,
 * because the answer would otherwise be a way to enumerate admins.
 *
 * Authorization on the admin routes is two checks, and both are needed: this one
 * (who you are) and `withPlatform` (what the query is allowed to do). Neither
 * implies the other.
 */
export interface PlatformAdmin {
  id: string
  role: 'support' | 'finance' | 'engineer'
}

export async function findPlatformAdmin(userId: string): Promise<PlatformAdmin | null> {
  const [row] = await withUser(userId, (tx) =>
    tx
      .select({ id: platformAdmins.id, role: platformAdmins.role })
      .from(platformAdmins)
      .where(eq(platformAdmins.userId, userId))
      .limit(1),
  )

  return row ?? null
}

/** The admin behind a session, or null when there is no session or no grant. */
export async function platformAdminFromSession(
  session: Session | null,
): Promise<PlatformAdmin | null> {
  if (!session) return null
  return findPlatformAdmin(session.userId)
}
