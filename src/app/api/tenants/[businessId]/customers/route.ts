import { NextResponse } from 'next/server'
import { isSameOriginRequest, readJsonBody } from '@/auth/request'
import { guardTenantRoute } from '@/auth/tenant-guard'
import { canWriteInvoices } from '@/db/tenant/membership'
import { CustomerError, createCustomer, listCustomers } from '@/customers/service'

/**
 * The reference request path: session → membership → tenant transaction → RLS.
 *
 * The first two steps live in `guardTenantRoute`, which every tenant route shares;
 * what is left in the service is the part that is specific to this table. The queries
 * there carry their own `business_id` clause as well as running under the policy — the
 * clause is redundant, and it is the kind of redundancy worth keeping on the one table
 * every other table is a child of.
 *
 * `POST` exists because an invoice cannot be addressed to nobody: before this, a new
 * business had an empty customer dropdown and no way to fill it.
 */

export const dynamic = 'force-dynamic'

export async function GET(
  request: Request,
  { params }: { params: Promise<{ businessId: string }> },
): Promise<NextResponse> {
  const guard = await guardTenantRoute(request, params)
  if (!guard.ok) return guard.response

  const rows = await listCustomers(guard.businessId)
  return NextResponse.json(
    { businessId: guard.businessId, customers: rows },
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

  // Whoever may raise an invoice may add the person it is for. A viewer or member
  // cannot: a customer row is shared state for the whole tenant.
  if (!canWriteInvoices(guard.role)) {
    return NextResponse.json({ error: 'Your role cannot add customers.' }, { status: 403 })
  }

  const body = await readJsonBody(request)
  if (!body) return NextResponse.json({ error: 'Expected a JSON body.' }, { status: 400 })

  try {
    const customer = await createCustomer(guard.businessId, {
      name: typeof body.name === 'string' ? body.name : '',
      email: typeof body.email === 'string' ? body.email : null,
      phone: typeof body.phone === 'string' ? body.phone : null,
      address: typeof body.address === 'string' ? body.address : null,
    })
    return NextResponse.json({ customer }, { status: 201, headers: { 'cache-control': 'no-store' } })
  } catch (error) {
    if (error instanceof CustomerError) {
      return NextResponse.json({ error: error.message }, { status: 400 })
    }
    throw error
  }
}
