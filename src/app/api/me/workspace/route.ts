import { eq } from 'drizzle-orm'
import { NextResponse } from 'next/server'
import { sessionFromRequest } from '@/auth/session'
import { businesses } from '@/db/schema'
import { primaryWorkspace } from '@/db/tenant/access'
import { withTenant } from '@/db/tenant/client'

/**
 * "Where do I work?"
 *
 * The one question a signed-in page needs before it can call any tenant route, and
 * the nearest thing this build has to a tenant switcher: the sign-in gate already
 * guarantees a membership exists, so this returns the oldest one.
 *
 * The lookup happens in two steps on purpose. Finding the id needs the platform role
 * (there is no tenant context yet to filter by), so `primaryWorkspace` returns only an
 * id and a role. The business name, currency and settings then come from
 * `withTenant`, where `tenant_self` allows exactly this one row — the platform seam
 * never sees tenant content.
 */

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<NextResponse> {
  const session = await sessionFromRequest(request)
  if (!session) {
    return NextResponse.json({ error: 'unauthenticated' }, { status: 401 })
  }

  const workspace = await primaryWorkspace(session.userId)
  if (!workspace) {
    // Reachable for a platform admin who belongs to no tenant of their own; the
    // console is where they work, not the dashboard.
    return NextResponse.json({ workspace: null }, { headers: { 'cache-control': 'no-store' } })
  }

  const business = await withTenant(workspace.businessId, async (tx) => {
    const [row] = await tx
      .select({
        name: businesses.name,
        slug: businesses.slug,
        status: businesses.status,
        currency: businesses.currency,
        invoicePrefix: businesses.invoicePrefix,
      })
      .from(businesses)
      .where(eq(businesses.id, workspace.businessId))
      .limit(1)
    return row ?? null
  })

  return NextResponse.json(
    {
      workspace: business
        ? { ...business, businessId: workspace.businessId, role: workspace.role }
        : null,
    },
    { headers: { 'cache-control': 'no-store' } },
  )
}
