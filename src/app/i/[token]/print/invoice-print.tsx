import type { PrintInvoice } from '@/invoices/print'
import { longDate, methodLabel, safeColor } from '@/invoices/print-format'
import { formatKobo } from '@/invoices/totals'
import PrintButton from './print-button'

/**
 * The invoice as a document.
 *
 * A server component, deliberately: there is nothing to interact with on the sheet
 * itself, and a client bundle here would be shipped to a printer. The only control is
 * the Print button in the toolbar, which is a plain `window.print()` and is stripped
 * from the page by `@media print`.
 *
 * The layout is written for paper first and screen second. Widths are in `mm` so a
 * page break lands where the columns do, `table` rows carry `break-inside: avoid` so a
 * line item is never split across two sheets, and the totals block is kept with the
 * table it belongs to. Everything else — the app's shell, the toolbar, the shadows —
 * is decoration the printer does not need.
 */

export default function InvoicePrint({
  invoice,
  token,
  origin,
}: {
  invoice: PrintInvoice
  token: string
  origin: string
}) {
  const accent =
    invoice.template === 'classic' ? safeColor(invoice.business.brandColor) : null
  const outstanding = Math.max(invoice.total - invoice.amountPaid, 0)
  const payUrl = `${origin}/i/${token}`

  return (
    <div className="invoice-doc">
      <div className="invoice-toolbar">
        <p className="text-small text-ink-muted">
          Use your browser&rsquo;s <strong>Save as PDF</strong> destination to keep this as a
          file. A4, one page per invoice.
        </p>
        <PrintButton />
      </div>

      <article className="invoice-sheet" data-template={invoice.template}>
        {invoice.status === 'draft' || invoice.status === 'void' ? (
          <p className="invoice-stamp">
            {invoice.status === 'draft' ? 'Draft — not yet issued' : 'Void — do not pay'}
          </p>
        ) : null}

        <header className="invoice-head">
          <div>
            <h1 className="invoice-title" style={accent ? { color: accent } : undefined}>
              {invoice.business.name}
            </h1>
            <p className="invoice-kicker">Invoice</p>
          </div>
          <dl className="invoice-meta">
            <div>
              <dt>Number</dt>
              <dd className="font-mono">{invoice.number}</dd>
            </div>
            <div>
              <dt>Issued</dt>
              <dd>{longDate(invoice.issueDate)}</dd>
            </div>
            {invoice.dueDate ? (
              <div>
                <dt>Due</dt>
                <dd>{longDate(invoice.dueDate)}</dd>
              </div>
            ) : null}
            <div>
              <dt>Status</dt>
              <dd>{invoice.status.replace('_', ' ')}</dd>
            </div>
          </dl>
        </header>

        <section className="invoice-billto">
          <h2>Bill to</h2>
          <p className="invoice-strong">{invoice.customer.name}</p>
          {invoice.customer.address ? <p>{invoice.customer.address}</p> : null}
          {invoice.customer.email ? <p>{invoice.customer.email}</p> : null}
          {invoice.customer.phone ? <p>{invoice.customer.phone}</p> : null}
        </section>

        <table className="invoice-table">
          <thead>
            <tr>
              <th>Description</th>
              <th className="num">Qty</th>
              <th className="num">Unit price</th>
              <th className="num">Amount</th>
            </tr>
          </thead>
          <tbody>
            {invoice.items.map((item, index) => (
              <tr key={index}>
                <td>{item.description}</td>
                <td className="num font-mono">{Number(item.quantity)}</td>
                <td className="num font-mono">
                  {formatKobo(item.unitPrice, invoice.currency)}
                </td>
                <td className="num font-mono">
                  {formatKobo(item.lineTotal, invoice.currency)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        <section className="invoice-totals">
          <dl>
            <div>
              <dt>Subtotal</dt>
              <dd className="font-mono">{formatKobo(invoice.subtotal, invoice.currency)}</dd>
            </div>
            {invoice.discount > 0 ? (
              <div>
                <dt>Discount</dt>
                <dd className="font-mono">
                  −{formatKobo(invoice.discount, invoice.currency)}
                </dd>
              </div>
            ) : null}
            {invoice.tax > 0 ? (
              <div>
                <dt>VAT</dt>
                <dd className="font-mono">{formatKobo(invoice.tax, invoice.currency)}</dd>
              </div>
            ) : null}
            {invoice.amountPaid > 0 ? (
              <div>
                <dt>Paid so far</dt>
                <dd className="font-mono">
                  −{formatKobo(invoice.amountPaid, invoice.currency)}
                </dd>
              </div>
            ) : null}
            <div className="invoice-balance">
              <dt>{invoice.amountPaid > 0 ? 'Balance due' : 'Total due'}</dt>
              <dd className="font-mono">{formatKobo(outstanding, invoice.currency)}</dd>
            </div>
          </dl>
        </section>

        {invoice.payments.length > 0 ? (
          <section className="invoice-payments">
            <h2>Payments received</h2>
            <ul>
              {invoice.payments.map((payment, index) => (
                <li key={index}>
                  <span>{longDate(payment.paidAt.slice(0, 10))}</span>
                  <span>{methodLabel(payment.method)}</span>
                  <span className="font-mono">
                    {formatKobo(payment.amount, invoice.currency)}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {invoice.terms || invoice.notes ? (
          <footer className="invoice-terms">
            {invoice.terms ? (
              <section>
                <h2>Terms</h2>
                <p>{invoice.terms}</p>
              </section>
            ) : null}
            {invoice.notes ? (
              <section>
                <h2>Notes</h2>
                <p>{invoice.notes}</p>
              </section>
            ) : null}
          </footer>
        ) : null}

        {outstanding > 0 && invoice.status !== 'draft' && invoice.status !== 'void' ? (
          <p className="invoice-pay-line">
            Pay online: <span className="font-mono">{payUrl}</span>
          </p>
        ) : null}
      </article>
    </div>
  )
}