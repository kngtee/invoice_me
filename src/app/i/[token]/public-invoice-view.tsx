'use client'

import { useMutation } from '@tanstack/react-query'
import { useEffect, useState, type FormEvent } from 'react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import type { PublicInvoice } from '@/invoices/public'
import { formatKobo } from '@/invoices/totals'
import { apiPost } from '@/lib/api'

/**
 * The customer's side of an invoice.
 *
 * The one thing this page can *do* is start a payment, and the amount is never
 * mentioned in the request: the browser posts a token and, at most, an email, and the
 * server decides the rest. A page that sent an amount to the provider would be a page
 * anyone could edit before paying a smaller one.
 */

interface Props {
  invoice: PublicInvoice
  token: string
  /**
   * Paystack sends the browser back with `?reference=`, and the webhook may still be in
   * flight — hence the "confirming" notice.
   *
   * Read on the *server* from `searchParams` and passed down. Reading it from `window`
   * during render gives empty HTML on the server and populated HTML on the client — a
   * hydration mismatch — and reading it in an effect is a setState in an effect. A prop
   * is neither.
   */
  returnedReference: string | null
}

/** Statuses where money can still be taken. Mirrors `CLOSED` in the checkout service. */
function isPayable(invoice: PublicInvoice): boolean {
  if (invoice.status === 'draft' || invoice.status === 'void') return false
  return invoice.total - invoice.amountPaid > 0
}

export default function PublicInvoiceView({ invoice, token, returnedReference }: Props) {
  const [email, setEmail] = useState('')
  const [needsEmail, setNeedsEmail] = useState(false)

  const pay = useMutation({
    mutationFn: () =>
      apiPost<{ authorizationUrl: string; reference: string }>(
        `/api/public/invoices/${token}/pay`,
        // Sending the token in the body as well as the path is redundant on purpose:
        // the service reads the body's copy, so the path is only routing.
        { token, email: email.trim() === '' ? null : email.trim() },
      ),
    onSuccess: (response) => {
      window.location.assign(response.authorizationUrl)
    },
    onError: (error) => {
      // The server's `no_email` answer is the one case a visitor can fix themselves.
      if (error.message.toLowerCase().includes('email')) setNeedsEmail(true)
    },
  })

  const payable = isPayable(invoice)
  const outstanding = Math.max(invoice.total - invoice.amountPaid, 0)

  // When returning from Paystack with a reference, reload the page after a short delay
  // to let the webhook settle. Paystack usually calls back within 2-3 seconds; we give
  // it 5 seconds then reload once. If the invoice is still unpaid, the user can reload
  // manually or wait for the cron reconciliation.
  useEffect(() => {
    if (!returnedReference || !payable) return

    const timeout = setTimeout(() => {
      window.location.reload()
    }, 5000)

    return () => clearTimeout(timeout)
  }, [returnedReference, payable])

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    pay.mutate()
  }

  return (
    <div className="flex flex-col gap-8">
      <header className="flex flex-col gap-3">
        <span className="oc-chip oc-chip--eyebrow">
          <span className="oc-chip__dot" />
          {invoice.status}
        </span>
        <h1 className="font-display text-heading-1 font-extrabold">{invoice.business.name}</h1>
        <p className="text-body text-ink-muted">
          Invoice <span className="font-mono">{invoice.number}</span> for {invoice.customer.name}
        </p>
      </header>

      {returnedReference && outstanding > 0 ? (
        <Alert>
          <AlertTitle>Confirming your payment</AlertTitle>
          <AlertDescription>
            We are waiting for Paystack to confirm reference{' '}
            <span className="font-mono">{returnedReference}</span>. This page will refresh automatically
            in a few seconds — you do not need to pay again.
          </AlertDescription>
        </Alert>
      ) : null}

      <section className="border-2 border-hairline bg-surface shadow-hard-sm">
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="border-b-2 border-hairline">
              <th className="px-4 py-2 text-eyebrow uppercase text-ink-muted">Description</th>
              <th className="px-4 py-2 text-eyebrow uppercase text-ink-muted">Qty</th>
              <th className="px-4 py-2 text-right text-eyebrow uppercase text-ink-muted">Price</th>
              <th className="px-4 py-2 text-right text-eyebrow uppercase text-ink-muted">Amount</th>
            </tr>
          </thead>
          <tbody className="divide-y-2 divide-hairline">
            {invoice.items.map((item, index) => (
              <tr key={index}>
                <td className="px-4 py-3 text-body">{item.description}</td>
                <td className="px-4 py-3 font-mono text-small">{Number(item.quantity)}</td>
                <td className="px-4 py-3 text-right font-mono text-small">
                  {formatKobo(item.unitPrice, invoice.currency)}
                </td>
                <td className="px-4 py-3 text-right font-mono text-small font-bold">
                  {formatKobo(item.lineTotal, invoice.currency)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        <dl className="flex flex-col gap-2 border-t-2 border-hairline px-4 py-4">
          <div className="flex items-center justify-between">
            <dt className="text-small text-ink-muted">Subtotal</dt>
            <dd className="font-mono text-small">{formatKobo(invoice.subtotal, invoice.currency)}</dd>
          </div>
          {invoice.discount > 0 ? (
            <div className="flex items-center justify-between">
              <dt className="text-small text-ink-muted">Discount</dt>
              <dd className="font-mono text-small">
                −{formatKobo(invoice.discount, invoice.currency)}
              </dd>
            </div>
          ) : null}
          {invoice.tax > 0 ? (
            <div className="flex items-center justify-between">
              <dt className="text-small text-ink-muted">VAT</dt>
              <dd className="font-mono text-small">−{formatKobo(invoice.tax, invoice.currency)}</dd>
            </div>
          ) : null}
          {invoice.amountPaid > 0 ? (
            <div className="flex items-center justify-between">
              <dt className="text-small text-ink-muted">Paid so far</dt>
              <dd className="font-mono text-small">
                −{formatKobo(invoice.amountPaid, invoice.currency)}
              </dd>
            </div>
          ) : null}
          <div className="mt-2 flex items-center justify-between border-t-2 border-hairline pt-3">
            <dt className="font-display text-heading-2 font-bold">
              {invoice.amountPaid > 0 ? 'Balance due' : 'Total'}
            </dt>
            <dd className="font-mono text-heading-2 font-bold">
              {formatKobo(outstanding, invoice.currency)}
            </dd>
          </div>
        </dl>
      </section>

      <div className="grid gap-6 sm:grid-cols-2">
        <p className="text-small text-ink-muted">
          Issued {invoice.issueDate}
          {invoice.dueDate ? ` · due ${invoice.dueDate}` : ''}
        </p>
        {invoice.terms ? (
          <p className="text-small text-ink-muted sm:text-right">{invoice.terms}</p>
        ) : null}
      </div>

      {invoice.notes ? (
        <p className="max-w-prose text-body text-ink-muted">{invoice.notes}</p>
      ) : null}

      {payable ? (
        <form onSubmit={onSubmit} className="flex flex-col gap-3 border-2 border-hairline bg-surface p-6">
          <h2 className="font-display text-heading-2 font-bold">
            Pay {formatKobo(outstanding, invoice.currency)}
          </h2>
          <p className="max-w-prose text-small text-ink-muted">
            You will be taken to Paystack to pay by card, bank transfer or USSD. The invoice
            updates once Paystack confirms the payment.
          </p>

          {needsEmail ? (
            <label className="flex flex-col gap-2">
              <span className="text-eyebrow text-ink-muted uppercase">Your email</span>
              <input
                type="email"
                required
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="you@example.com"
                className="border-2 border-hairline bg-paper px-3 py-2 text-body focus:outline-2 focus:outline-focus"
              />
              <span className="text-time text-ink-muted">
                Paystack needs this to send your receipt.
              </span>
            </label>
          ) : null}

          {pay.isError ? (
            <Alert variant="destructive">
              <AlertTitle>Could not start the payment</AlertTitle>
              <AlertDescription>{pay.error.message}</AlertDescription>
            </Alert>
          ) : null}

          <div>
            <button type="submit" className="oc-btn" disabled={pay.isPending}>
              {pay.isPending ? 'Opening Paystack…' : 'Pay now'}
            </button>
          </div>
        </form>
      ) : (
        <p className="text-body text-ink-muted">
          {invoice.total - invoice.amountPaid <= 0
            ? 'This invoice is paid in full. Thank you.'
            : invoice.status === 'void'
              ? 'This invoice was cancelled and cannot be paid.'
              : // A draft is the business's own working copy — it has not been issued, so
                // taking money for it would charge someone for numbers that may still
                // change. Say whose move it is rather than implying the link is broken.
                'This invoice has not been issued yet, so it cannot be paid. The business needs to send it first.'}
        </p>
      )}
    </div>
  )
}