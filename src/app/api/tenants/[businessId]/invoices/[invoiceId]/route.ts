import { NextResponse } from 'next/server'
import { guardTenantRoute } from '@/auth/tenant-guard'
import { listInvoicePayments } from '@/invoices/payments-view'
import { getInvoice } from '@/invoices/service'

/**
 * One invoice, with its lines and the payments taken against it.
 *
 * The invoice id comes from the URL and is never trusted on its own: the query runs
 * under `withTenant`, so another tenant's invoice is simply not there. The 404 is
 * therefore truthful rather than an oracle — a member of this tenant asking for an id
 * that belongs elsewhere gets the same answer as one that never existed.
 */

export const dynamic = 'force-dynamic'

export async function GET(
  request: Request,
  { params }: { params: Promise<{ businessId: string; invoiceId: string }> },
): Promise<NextResponse> {
  const guard = await guardTenantRoute(request, params)
  if (!guard.ok) return guard.response

  const { invoiceId } = await params
  const invoice = await getInvoice(guard.businessId, invoiceId)

  if (!invoice) {
    return NextResponse.json({ error: 'No such invoice.' }, { status: 404 })
  }

  const payments = await listInvoicePayments(guard.businessId, invoiceId)

  return NextResponse.json(
    { invoice, payments },
    { headers: { 'cache-control': 'no-store' } },
  )
}
