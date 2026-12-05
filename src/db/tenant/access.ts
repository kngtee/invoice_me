import { sql } from 'drizzle-orm'
import { memberships } from '../schema'
import { withPlatform } from './client'

/**
 * "Does this person belong to any workspace?"
 *
 * This is the question sign-in needs to answer, and it is the one query in the app
 * that cannot be asked from a tenant context: at sign-in there is no tenant yet, and
 * the whole point is to find out whether there is one. `memberships` carries
 * `business_id`, so under RLS its rows are invisible without a tenant setting.
 *
 * Hence `withPlatform` — a single indexed `exists` on `user_id`, returning one
 * boolean and nothing else. It reveals no tenant id, no name, no role: only whether
 * the answer is "at least one". That narrowness is what makes it acceptable here;
 * `src/db/tenant/admin.ts` is the corresponding seam for the console.
 *
 * Why sign-in asks at all: the auth service accepts sign-ups on its own origin
 * (`POST /sign-up/email`) with no invitation — Neon exposes no switch to close that
 * (see README). An account created that way has no membership, because the only thing
 * that writes one is an invitation claim. So the account can exist; the session is
 * what we refuse. Refusing here is what turns "anyone can make an account" into
 * "anyone can make an account that cannot sign in", without needing the auth service
 * to cooperate.
 */
/**
 * The workspace to open after sign-in.
 *
 * Same narrow seam as `userHasWorkspace`, and for the same reason: the question is
 * asked before any tenant exists, so it cannot be asked inside one. It returns an id
 * and a role — no name, no settings, nothing that belongs to the tenant — and the
 * caller reads the tenant's own data afterwards, under `withTenant`, where RLS is
 * back in charge.
 *
 * Ordered so a platform admin's own workspace is preferred, then by age, which is
 * deterministic; MVP is one workspace per user, and the tenant switcher is the thing
 * that will replace this.
 */
export async function primaryWorkspace(
  userId: string,
): Promise<{ businessId: string; role: string } | null> {
  const [row] = await withPlatform((tx) =>
    tx
      .select({ businessId: memberships.businessId, role: memberships.role })
      .from(memberships)
      .where(sql`${memberships.userId} = ${userId}`)
      .orderBy(memberships.createdAt)
      .limit(1),
  )

  return row ?? null
}

export async function userHasWorkspace(userId: string): Promise<boolean> {
  const [row] = await withPlatform((tx) =>
    tx
      .select({ present: sql<boolean>`true` })
      .from(memberships)
      .where(sql`${memberships.userId} = ${userId}`)
      .limit(1),
  )

  return Boolean(row)
}
