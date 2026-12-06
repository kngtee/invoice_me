import { NextResponse } from 'next/server'
import { isSameOriginRequest, readJsonBody } from '@/auth/request'
import { guardTenantRoute } from '@/auth/tenant-guard'
import { canRecordExpenses } from '@/db/tenant/membership'
import { ExpenseError, createCategory, listCategories } from '@/expenses/service'

/**
 * The categories an expense is filed against.
 *
 * `GET` is open to every member: a viewer reading where the money went is the whole
 * point of the panel. `POST` is not — a category changes what the ledger will accept
 * next month, so it belongs to the same roles that may write an invoice.
 *
 * Categories are archived, never deleted, so there is no `DELETE` here.
 */

export const dynamic = 'force-dynamic'

export async function GET(
  request: Request,
  { params }: { params: Promise<{ businessId: string }> },
): Promise<NextResponse> {
  const guard = await guardTenantRoute(request, params)
  if (!guard.ok) return guard.response

  const categories = await listCategories(guard.businessId)
  return NextResponse.json(
    { businessId: guard.businessId, categories },
    { headers: { 'cache-control': 'no-store' } },
  )
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ businessId: string }> },
): Promise<NextResponse> {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: 'cross-origin request refused' }, { status: 403 })
  }

  const guard = await guardTenantRoute(request, params)
  if (!guard.ok) return guard.response

  if (!canRecordExpenses(guard.role)) {
    return NextResponse.json(
      { error: 'Your role cannot add expense categories.' },
      { status: 403 },
    )
  }

  const body = await readJsonBody(request)
  if (!body) return NextResponse.json({ error: 'Expected a JSON body.' }, { status: 400 })

  try {
    const category = await createCategory(guard.businessId, {
      name: typeof body.name === 'string' ? body.name : '',
    })
    return NextResponse.json(
      { category },
      { status: 201, headers: { 'cache-control': 'no-store' } },
    )
  } catch (error) {
    if (error instanceof ExpenseError) {
      const status = error.code === 'duplicate_category' ? 409 : 400
      return NextResponse.json({ error: error.message, code: error.code }, { status })
    }
    throw error
  }
}