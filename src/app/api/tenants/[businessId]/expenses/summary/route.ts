import { NextResponse } from 'next/server'
import { guardTenantRoute } from '@/auth/tenant-guard'
import { expenseSummary } from '@/expenses/service'

/**
 * What this business has spent, by month and by category.
 *
 * Read-only, open to every member — the same standing as the income route. It exists
 * separately from the expense list because the list is capped at the most recent fifty
 * entries, and a total taken from a capped list would quietly be a partial figure.
 */

export const dynamic = 'force-dynamic'

export async function GET(
  request: Request,
  { params }: { params: Promise<{ businessId: string }> },
): Promise<NextResponse> {
  const guard = await guardTenantRoute(request, params)
  if (!guard.ok) return guard.response

  const summary = await expenseSummary(guard.businessId)
  return NextResponse.json(
    { businessId: guard.businessId, summary },
    { headers: { 'cache-control': 'no-store' } },
  )
}