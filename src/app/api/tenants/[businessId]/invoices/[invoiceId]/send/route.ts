import { NextResponse } from 'next/server'
import { isSameOriginRequest } from '@/auth/request'
import { guardTenantRoute } from '@/auth/tenant-guard'
import { canWriteInvoices } from '@/db/tenant/membership'
import { SendError, getInvoice, markInvoiceSent } from '@/invoices/service'

/**
 * Issues a draft: `draft` → `sent`, after which the public link can be paid.
 *
 * Separate from a PATCH of the invoice because it is a decision, not an edit: the
 * numbers are final, and the customer is now expected to pay them. The response returns
 * the refreshed invoice so the caller does not have to guess the new status.
 */

export const dynamic = 'force-dynamic'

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
    return NextResponse.json({ error: 'Your role cannot send invoices.' }, { status: 403 })
  }

  const { invoiceId } = await params

  try {
    await markInvoiceSent(guard.businessId, invoiceId)
  } catch (error) {
    if (error instanceof SendError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status })
    }
    throw error
  }

  const invoice = await getInvoice(guard.businessId, invoiceId)
  return NextResponse.json({ invoice }, { headers: { 'cache-control': 'no-store' } })
}
