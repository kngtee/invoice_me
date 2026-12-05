import { NextResponse } from 'next/server'
import { guardTenantRoute } from '@/auth/tenant-guard'
import { customers } from '@/db/schema'
import { withTenant } from '@/db/tenant/client'

/**
 * The reference request path: session → membership → tenant transaction → RLS.
 *
 * The first two steps live in `guardTenantRoute`, which every tenant route shares;
 * what is left here is the part that is specific to this table. The query below has
 * no `business_id` clause on purpose — it does not need one, because the transaction
 * already has `app.business_id` set and the policy filters every row. That is the
 * property being demonstrated: a forgotten WHERE clause returns this tenant's rows
 * and nothing else.
 */

export const dynamic = 'force-dynamic'

export async function GET(
  request: Request,
  { params }: { params: Promise<{ businessId: string }> },
): Promise<NextResponse> {
  const guard = await guardTenantRoute(request, params)
  if (!guard.ok) return guard.response

  const rows = await withTenant(guard.businessId, (tx) =>
    tx
      .select({
        id: customers.id,
        name: customers.name,
        email: customers.email,
        createdAt: customers.createdAt,
      })
      .from(customers)
      .limit(50),
  )

  return NextResponse.json({ businessId: guard.businessId, customers: rows })
}
