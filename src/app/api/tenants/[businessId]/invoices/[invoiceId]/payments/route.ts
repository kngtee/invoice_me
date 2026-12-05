import { NextResponse } from 'next/server'
import { isSameOriginRequest, readJsonBody } from '@/auth/request'
import { guardTenantRoute } from '@/auth/tenant-guard'
import { canWriteInvoices } from '@/db/tenant/membership'
import { listInvoicePayments } from '@/invoices/payments-view'
import { ManualPaymentError, recordManualPayment } from '@/payments/manual'

/**
 * Money recorded by hand — cash at the counter, a transfer the customer made directly.
 *
 * The role check is the same as creating an invoice: an accountant may record a payment
 * (that is the job) but a member or viewer may not, because this writes to the ledger
 * with no third party to corroborate it. Reading the payment list is open to every
 * member, since a payment list is exactly what a customer will phone about.
 */

export const dynamic = 'force-dynamic'

export async function GET(
  request: Request,
  { params }: { params: Promise<{ businessId: string; invoiceId: string }> },
): Promise<NextResponse> {
  const guard = await guardTenantRoute(request, params)
  if (!guard.ok) return guard.response

  const { invoiceId } = await params
  const rows = await listInvoicePayments(guard.businessId, invoiceId)
  return NextResponse.json({ payments: rows }, { headers: { 'cache-control': 'no-store' } })
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ businessId: string; invoiceId: string }> },
): Promise<NextResponse> {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: 'cross-origin request refused' }, { status: 403 })
  }

  const guard = await guardTenantRoute(request, params)
  if (!guard.ok) return guard.response

  if (!canWriteInvoices(guard.role)) {
    return NextResponse.json({ error: 'Your role cannot record payments.' }, { status: 403 })
  }

  const body = await readJsonBody(request)
  if (!body) return NextResponse.json({ error: 'Expected a JSON body.' }, { status: 400 })

  const method = body.method === 'transfer' ? 'transfer' : body.method === 'cash' ? 'cash' : null
  if (!method) {
    return NextResponse.json({ error: 'Say whether this was cash or a transfer.' }, { status: 400 })
  }

  const amountKobo = typeof body.amountKobo === 'number' ? body.amountKobo : Number.NaN
  const paidAt =
    typeof body.paidAt === 'string' && body.paidAt !== '' ? new Date(body.paidAt) : null

  const { invoiceId } = await params

  try {
    const result = await recordManualPayment(guard.businessId, guard.userId, invoiceId, {
      method,
      amountKobo,
      paidAt,
      note: typeof body.note === 'string' && body.note.trim() !== '' ? body.note : null,
    })
    return NextResponse.json(result, { headers: { 'cache-control': 'no-store' } })
  } catch (error) {
    if (error instanceof ManualPaymentError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status })
    }
    throw error
  }
}
