import type { Metadata } from 'next'
import { headers } from 'next/headers'
import { printInvoice } from '@/invoices/print'
import InvoicePrint from './invoice-print'

/**
 * `/i/{token}/print` — the invoice as a document the browser can save as a PDF.
 *
 * Keyed on the same token as the customer's page, so there is one document and no
 * second renderer to keep in step. It is a separate route rather than a `?print=1`
 * flag on the existing page because that page is a client component with a payment
 * form, session-less state and a hydration contract; a printer does not want any of
 * it, and the two have genuinely different jobs.
 *
 * `noindex` for the same reason the invoice page carries it: this URL is a credential,
 * and a forwarded or crawled link should not become how anyone finds it.
 */

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Invoice — print',
  robots: { index: false, follow: false, nocache: true },
}

export default async function InvoicePrintPage({
  params,
}: {
  params: Promise<{ token: string }>
}) {
  const { token } = await params
  const view = await printInvoice(token)

  if (!view) {
    return (
      <div className="flex flex-col gap-4 p-8">
        <h1 className="font-display text-heading-1 font-extrabold">Invoice not found</h1>
        <p className="max-w-prose text-body text-ink-muted">
          This link is not valid, or the invoice it pointed to is no longer available. Ask
          whoever sent it to share a fresh link.
        </p>
      </div>
    )
  }

  const host = (await headers()).get('host')
  const forwardedProto = (await headers()).get('x-forwarded-proto')
  const origin = `${forwardedProto ?? 'https'}://${host ?? 'localhost:3000'}`

  return <InvoicePrint invoice={view.invoice} token={token} origin={origin} />
}