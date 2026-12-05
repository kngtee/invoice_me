import { NextResponse } from 'next/server'
import { isSameOriginRequest, readJsonBody } from '@/auth/request'
import { guardTenantRoute } from '@/auth/tenant-guard'
import { canWriteInvoices } from '@/db/tenant/membership'
import { InvoiceError, createInvoice, listInvoices } from '@/invoices/service'

/**
 * The invoice list, and the draft that starts one.
 *
 * `GET` is open to every member, viewers included — an invoice is meant to be read
 * by the people who work on the account. `POST` is not: `canWriteInvoices` allows
 * owner, admin and accountant, and refuses member and viewer.
 */

export const dynamic = 'force-dynamic'

export async function GET(
  request: Request,
  { params }: { params: Promise<{ businessId: string }> },
): Promise<NextResponse> {
  const guard = await guardTenantRoute(request, params)
  if (!guard.ok) return guard.response

  const rows = await listInvoices(guard.businessId)
  return NextResponse.json(
    { businessId: guard.businessId, invoices: rows },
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

  if (!canWriteInvoices(guard.role)) {
    return NextResponse.json(
      { error: 'Your role cannot create invoices.' },
      { status: 403 },
    )
  }

  const body = await readJsonBody(request)
  if (!body) return NextResponse.json({ error: 'Expected a JSON body.' }, { status: 400 })

  const customerId = typeof body.customerId === 'string' ? body.customerId : ''
  const items = Array.isArray(body.items) ? body.items : null

  if (!customerId) {
    return NextResponse.json({ error: 'Choose a customer.' }, { status: 400 })
  }
  if (!items) {
    return NextResponse.json({ error: 'An invoice needs line items.' }, { status: 400 })
  }

  try {
    const invoice = await createInvoice(guard.businessId, guard.userId, {
      customerId,
      issueDate: typeof body.issueDate === 'string' ? body.issueDate : undefined,
      dueDate: typeof body.dueDate === 'string' && body.dueDate !== '' ? body.dueDate : null,
      notes: typeof body.notes === 'string' && body.notes !== '' ? body.notes : null,
      terms: typeof body.terms === 'string' && body.terms !== '' ? body.terms : null,
      discountKobo: typeof body.discountKobo === 'number' ? body.discountKobo : undefined,
      taxBasisPoints: typeof body.taxBasisPoints === 'number' ? body.taxBasisPoints : undefined,
      items: items.map((item: unknown) => {
        const line = (item ?? {}) as Record<string, unknown>
        return {
          description: typeof line.description === 'string' ? line.description : '',
          quantity:
            typeof line.quantity === 'string' || typeof line.quantity === 'number'
              ? line.quantity
              : '1',
          unitPrice: typeof line.unitPrice === 'number' ? line.unitPrice : Number.NaN,
        }
      }),
    })

    return NextResponse.json(
      { invoice },
      { status: 201, headers: { 'cache-control': 'no-store' } },
    )
  } catch (error) {
    if (error instanceof InvoiceError) {
      const status =
        error.code === 'unknown_customer' ? 400 : error.code === 'not_found' ? 404 : 400
      return NextResponse.json({ error: error.message, code: error.code }, { status })
    }
    throw error
  }
}
