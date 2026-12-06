import { NextResponse } from 'next/server'
import { guardTenantRoute } from '@/auth/tenant-guard'
import { incomeSummary } from '@/income/service'

/**
 * What this business has earned, and what it is still owed.
 *
 * Open to every member, viewers included: income is a read-only roll-up of records
 * they can already see on individual invoices, and a member who cannot see the total
 * would simply open each invoice and add them up by hand. Nothing here writes.
 */

export const dynamic = 'force-dynamic'

export async function GET(
  request: Request,
  { params }: { params: Promise<{ businessId: string }> },
): Promise<NextResponse> {
  const guard = await guardTenantRoute(request, params)
  if (!guard.ok) return guard.response

  const income = await incomeSummary(guard.businessId)
  return NextResponse.json(
    { businessId: guard.businessId, income },
    { headers: { 'cache-control': 'no-store' } },
  )
}