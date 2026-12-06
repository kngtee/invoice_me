import { NextResponse } from 'next/server'
import { isSameOriginRequest, readJsonBody } from '@/auth/request'
import { guardTenantRoute } from '@/auth/tenant-guard'
import { canRecordExpenses } from '@/db/tenant/membership'
import { ExpenseError, createExpense, listExpenses } from '@/expenses/service'

/**
 * The expense ledger, and the entry that adds to it.
 *
 * The amount arrives in **kobo**, the same unit the invoices API uses, and the route
 * does not convert from naira. A route that accepted naira would have to decide how to
 * round it, and two routes rounding the same ₦19.99 differently is two ledgers.
 *
 * `GET` is open to every member, viewers included. `POST` is not.
 */

export const dynamic = 'force-dynamic'

export async function GET(
  request: Request,
  { params }: { params: Promise<{ businessId: string }> },
): Promise<NextResponse> {
  const guard = await guardTenantRoute(request, params)
  if (!guard.ok) return guard.response

  const entries = await listExpenses(guard.businessId)
  return NextResponse.json(
    { businessId: guard.businessId, expenses: entries },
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
      { error: 'Your role cannot record expenses.' },
      { status: 403 },
    )
  }

  const body = await readJsonBody(request)
  if (!body) return NextResponse.json({ error: 'Expected a JSON body.' }, { status: 400 })

  try {
    const expense = await createExpense(guard.businessId, guard.userId, {
      categoryId: typeof body.categoryId === 'string' ? body.categoryId : '',
      amountKobo: typeof body.amountKobo === 'number' ? body.amountKobo : Number.NaN,
      spentOn: typeof body.spentOn === 'string' && body.spentOn !== '' ? body.spentOn : null,
      vendor: typeof body.vendor === 'string' ? body.vendor : null,
      method: typeof body.method === 'string' ? body.method : undefined,
      notes: typeof body.notes === 'string' ? body.notes : null,
    })
    return NextResponse.json(
      { expense },
      { status: 201, headers: { 'cache-control': 'no-store' } },
    )
  } catch (error) {
    if (error instanceof ExpenseError) {
      // `write_failed` is the server's own fault, not the caller's, so it is rethrown
      // rather than reported as a 400 the business cannot act on.
      if (error.code === 'write_failed') throw error
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: 400 },
      )
    }
    throw error
  }
}