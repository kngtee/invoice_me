import type { Metadata } from 'next'
import { markInvoiceViewed, viewPublicInvoice } from '@/invoices/public'
import PublicInvoiceView from './public-invoice-view'

/**
 * The invoice a customer opens from an email. No session, no tenant in the URL, and
 * no way in except the token.
 *
 * Read and view-record are kept apart from the rendering: this file decides what
 * exists, the client component decides what the visitor can do with it. `markViewed`
 * runs on the server on first load — `noindex` below is what keeps a link that was
 * forwarded or crawled from being the way anyone else finds it.
 */

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Invoice',
  robots: { index: false, follow: false, nocache: true },
}

export default async function PublicInvoicePage({
  params,
}: {
  params: Promise<{ token: string }>
}) {
  const { token } = await params
  const view = await viewPublicInvoice(token)

  if (!view) {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="font-display text-heading-1 font-extrabold">Invoice not found</h1>
        <p className="max-w-prose text-body text-ink-muted">
          This link is not valid, or the invoice it pointed to is no longer available. Ask
          whoever sent it to share a fresh link.
        </p>
      </div>
    )
  }

  // Best-effort: failing to record a view must never stop the customer seeing the
  // invoice they were sent.
  await markInvoiceViewed(view.businessId, token).catch(() => undefined)

  return <PublicInvoiceView invoice={view.invoice} token={token} />
}
