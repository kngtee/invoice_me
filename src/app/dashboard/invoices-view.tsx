'use client'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { formatKobo, invoiceTotals, lineTotal } from '@/invoices/totals'
import ExpensesPanel from './expenses-panel'
import LedgerSummary from './ledger-summary'
import { apiGet, apiPost } from '@/lib/api'

/**
 * The workspace's invoices: the list, and the form that starts a draft.
 *
 * Three queries, and the dependency between them is the point. `workspace` resolves
 * which tenant this person works in — it is the only call that does not already take
 * a tenant id — and the other two are keyed on the id it returns, so neither runs
 * until there is a tenant to run against. Nothing here holds a tenant id in state:
 * a stale id in the browser is a stale id on the wire, and the routes would answer
 * 403 for a tenant the person no longer belongs to.
 */

interface Workspace {
  businessId: string
  name: string
  role: 'owner' | 'admin' | 'accountant' | 'member' | 'viewer'
  currency: string
  status: string
}

interface InvoiceRow {
  id: string
  number: string
  status: string
  customerName: string
  issueDate: string
  dueDate: string | null
  currency: string
  total: number
  amountPaid: number
}

interface Customer {
  id: string
  name: string
  email: string | null
}

/** The detail the expanded row shows. Mirrors `InvoiceDetail` on the server. */
interface InvoiceDetail extends InvoiceRow {
  subtotal: number
  discount: number
  tax: number
  notes: string | null
  terms: string | null
  /** The only key to `/i/{token}`. Shown to the business, never to the customer. */
  publicToken: string
  items: Array<{ id: string; description: string; quantity: string; unitPrice: number; lineTotal: number }>
}

interface InvoicePayment {
  id: string
  amount: number
  currency: string
  method: string
  status: string
  providerReference: string | null
  paidAt: string
}

/** What the income panel shows. Mirrors `IncomeSummary` in `src/income/service.ts`. */
interface IncomeSummary {
 thisMonth: string
 currency: string
 timezone: string
 byCurrency: Array<{ currency: string; collected: number; outstanding: number }>
 months: Array<{ month: string; currency: string; collected: number; payments: number }>
 lines: Array<{
 id: string
 invoiceNumber: string
 customerName: string
 amount: number
 currency: string
 method: string
 paidAt: string
 }>
}

interface DraftLine {
  description: string
  quantity: string
  /** Naira as typed. Converted to kobo once, on submit. */
  unitPrice: string
}

/** Which roles may create an invoice — mirrors `canWriteInvoices` on the server. */
const WRITING_ROLES = new Set(['owner', 'admin', 'accountant'])

function nairaToKobo(value: string): number {
  const naira = Number(value)
  return Number.isFinite(naira) && naira >= 0 ? Math.round(naira * 100) : 0
}

/** A draft's total, for the running figure beside the form. Never sent as-is. */
function previewTotal(lines: DraftLine[]): number | null {
  try {
    const totals = lines.map((line) => lineTotal(line.quantity || '0', nairaToKobo(line.unitPrice)))
    return invoiceTotals({ lineTotals: totals }).total
  } catch {
    // A line that is mid-typing is not an error worth showing; the server is the
    // authority on what an invoice costs.
    return null
  }
}

export default function InvoicesView() {
  const queryClient = useQueryClient()

  /**
   * Which invoice is expanded. Held as an id here and nowhere else: the detail query
   * below is the only thing that reads it, and it is fetched only once, on demand.
   */
  const [openInvoiceId, setOpenInvoiceId] = useState<string | null>(null)

  /** The "New customer" panel under the customer picker. */
  const [addingCustomer, setAddingCustomer] = useState(false)

  const workspace = useQuery<{ workspace: Workspace | null }>({
    queryKey: ['workspace'],
    queryFn: () => apiGet('/api/me/workspace'),
  })

  const businessId = workspace.data?.workspace?.businessId ?? null

  const invoices = useQuery<{ invoices: InvoiceRow[] }>({
    queryKey: ['invoices', businessId],
    queryFn: () => apiGet(`/api/tenants/${businessId}/invoices`),
    enabled: businessId !== null,
  })

  const customers = useQuery<{ customers: Customer[] }>({
    queryKey: ['customers', businessId],
    queryFn: () => apiGet(`/api/tenants/${businessId}/customers`),
    enabled: businessId !== null,
  })

  // Income is its own query rather than a reduction over `invoices`, because it is
 // answered from `payments`: money received is dated by when it arrived, not by when
 // the invoice was raised. Invalidated by anything that records a payment.
 const income = useQuery<{ income: IncomeSummary }>({
 queryKey: ['income', businessId],
 queryFn: () => apiGet(`/api/tenants/${businessId}/income`),
 enabled: businessId !== null,
 staleTime: 0,
 })

 const detail = useQuery<{ invoice: InvoiceDetail; payments: InvoicePayment[] }>({
    queryKey: ['invoice', businessId, openInvoiceId],
    queryFn: () => apiGet(`/api/tenants/${businessId}/invoices/${openInvoiceId}`),
    enabled: businessId !== null && openInvoiceId !== null,
    // The expanded row is a receipt: once a payment lands it should say so, and the
    // list it is sitting in has just been invalidated anyway.
    staleTime: 0,
  })

  const [customerId, setCustomerId] = useState('')
  const [dueDate, setDueDate] = useState('')
  const [lines, setLines] = useState<DraftLine[]>([
    { description: '', quantity: '1', unitPrice: '' },
  ])

  const create = useMutation({
    mutationFn: () =>
      apiPost(`/api/tenants/${businessId}/invoices`, {
        customerId,
        dueDate: dueDate || null,
        items: lines.map((line) => ({
          description: line.description,
          quantity: line.quantity,
          unitPrice: nairaToKobo(line.unitPrice),
        })),
      }),
    onSuccess: () => {
      setLines([{ description: '', quantity: '1', unitPrice: '' }])
      setDueDate('')
      setCustomerId('')
      return queryClient.invalidateQueries({ queryKey: ['invoices', businessId] })
    },
  })

  if (workspace.isPending) {
    return <p className="text-small text-ink-muted">Loading your workspace…</p>
  }
  if (workspace.isError) {
    return (
      <Alert variant="destructive">
        <AlertTitle>Could not load your workspace</AlertTitle>
        <AlertDescription>{workspace.error.message}</AlertDescription>
      </Alert>
    )
  }
  if (!workspace.data.workspace) {
    return (
      <p className="text-body text-ink-muted">
        You are not a member of a business yet. Open the invitation link that was emailed to
        you to join one.
      </p>
    )
  }

  const current = workspace.data.workspace
  const canWrite = WRITING_ROLES.has(current.role)
  const total = previewTotal(lines)
  // Open the form unprompted when there is nothing to pick from: an empty dropdown with
  // no form is a dead end, and that is the state every new business starts in.
  const showCustomerForm = addingCustomer || (customers.data?.customers.length ?? 0) === 0

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    create.mutate()
  }

  function updateLine(index: number, patch: Partial<DraftLine>) {
    setLines((previous) =>
      previous.map((line, position) => (position === index ? { ...line, ...patch } : line)),
    )
  }

  return (
    <div className="flex flex-col gap-10">
      <header className="flex flex-col gap-3">
        <span className="oc-chip oc-chip--eyebrow">
          <span className="oc-chip__dot" />
          {current.role}
        </span>
        <h1 className="font-display text-heading-1 font-extrabold">{current.name}</h1>
        <p className="max-w-prose text-body text-ink-muted">
          Invoices for this business. Amounts are stored in kobo and never as a float.
        </p>
      </header>

    <LedgerSummary businessId={current.businessId} />

      {canWrite ? (
        <form
          onSubmit={onSubmit}
          className="flex flex-col gap-5 border-2 border-hairline bg-surface p-6 shadow-hard-sm"
        >
          <h2 className="font-display text-heading-2 font-bold">New invoice</h2>

          <div className="grid gap-4 sm:grid-cols-2">
            <label className="flex flex-col gap-2">
              <span className="text-eyebrow text-ink-muted uppercase">Customer</span>
              <select
                required
                value={customerId}
                onChange={(event) => setCustomerId(event.target.value)}
                className="border-2 border-hairline bg-paper px-3 py-2 font-sans text-body focus:outline-2 focus:outline-focus"
              >
                <option value="">Choose a customer…</option>
                {customers.data?.customers.map((customer) => (
                  <option key={customer.id} value={customer.id}>
                    {customer.name}
                  </option>
                ))}
              </select>
              {customers.data?.customers.length === 0 ? (
                <span className="text-time text-ink-muted">
                  No customers yet — add one below to start invoicing.
                </span>
              ) : null}
            </label>

            <label className="flex flex-col gap-2">
              <span className="text-eyebrow text-ink-muted uppercase">Due date</span>
              <input
                type="date"
                value={dueDate}
                onChange={(event) => setDueDate(event.target.value)}
                className="border-2 border-hairline bg-paper px-3 py-2 font-mono text-small focus:outline-2 focus:outline-focus"
              />
            </label>
          </div>

          {showCustomerForm ? (
            <NewCustomerForm
              businessId={businessId ?? ''}
              onCreated={(customer) => {
                setCustomerId(customer.id)
                setAddingCustomer(false)
                return queryClient.invalidateQueries({ queryKey: ['customers', businessId] })
              }}
            />
          ) : (
            <div>
              <button
                type="button"
                className="oc-btn oc-btn--outline"
                onClick={() => setAddingCustomer(true)}
              >
                New customer
              </button>
            </div>
          )}

          <div className="flex flex-col gap-3">
            {lines.map((line, index) => (
              <div key={index} className="grid gap-3 sm:grid-cols-[1fr_6rem_8rem]">
                <input
                  required
                  placeholder="What is being billed"
                  value={line.description}
                  onChange={(event) => updateLine(index, { description: event.target.value })}
                  className="border-2 border-hairline bg-paper px-3 py-2 text-body focus:outline-2 focus:outline-focus"
                />
                <input
                  required
                  inputMode="decimal"
                  placeholder="Qty"
                  value={line.quantity}
                  onChange={(event) => updateLine(index, { quantity: event.target.value })}
                  className="border-2 border-hairline bg-paper px-3 py-2 font-mono text-small focus:outline-2 focus:outline-focus"
                />
                <input
                  required
                  inputMode="decimal"
                  placeholder="Unit price (₦)"
                  value={line.unitPrice}
                  onChange={(event) => updateLine(index, { unitPrice: event.target.value })}
                  className="border-2 border-hairline bg-paper px-3 py-2 font-mono text-small focus:outline-2 focus:outline-focus"
                />
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              className="oc-btn oc-btn--outline"
              onClick={() =>
                setLines((previous) => [...previous, { description: '', quantity: '1', unitPrice: '' }])
              }
            >
              Add line
            </button>
            {lines.length > 1 ? (
              <button
                type="button"
                className="oc-btn oc-btn--outline"
                onClick={() => setLines((previous) => previous.slice(0, -1))}
              >
                Remove last
              </button>
            ) : null}
            {total !== null ? (
              <span className="oc-stat">
                <span className="oc-stat__mark" />
                {formatKobo(total, current.currency)}
              </span>
            ) : null}
          </div>

          {create.isError ? (
            <Alert variant="destructive">
              <AlertTitle>Could not create the invoice</AlertTitle>
              <AlertDescription>{create.error.message}</AlertDescription>
            </Alert>
          ) : null}

          <div>
            <button type="submit" className="oc-btn" disabled={create.isPending}>
              {create.isPending ? 'Creating…' : 'Create draft'}
            </button>
          </div>
        </form>
      ) : (
        <p className="text-small text-ink-muted">
          Your role can read invoices but not create them.
        </p>
      )}

      <section className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 className="font-display text-heading-2 font-bold">Income</h2>
        <p className="max-w-prose text-small text-ink-muted">
          Money actually received, dated by the month it arrived. An invoice is a promise
          and only counts here once it is paid — an unpaid invoice is not income.
        </p>
      </div>

      {income.isPending ? <p className="text-small text-ink-muted">Loading…</p> : null}
      {income.isError ? (
        <Alert variant="destructive">
          <AlertTitle>Could not load income</AlertTitle>
          <AlertDescription>{income.error.message}</AlertDescription>
        </Alert>
      ) : null}

      {income.data ? (
        <div className="grid gap-4 sm:grid-cols-2">
          {income.data.income.byCurrency.map((row) => (
            <div
              key={row.currency}
              className="flex flex-col gap-1 border-2 border-hairline bg-surface p-4 shadow-hard-sm"
            >
              <span className="text-eyebrow uppercase text-ink-muted">Collected</span>
              <span className="font-mono text-heading-2 font-bold">
                {formatKobo(row.collected, row.currency)}
              </span>
              <span className="text-time text-ink-muted">
                {row.outstanding > 0
                  ? `${formatKobo(row.outstanding, row.currency)} still owed`
                  : 'Nothing outstanding'}
              </span>
            </div>
          ))}
        </div>
      ) : null}

      {income.data && income.data.income.months.length > 0 ? (
        <ul className="flex flex-col divide-y-2 divide-hairline border-2 border-hairline bg-surface">
          {income.data.income.months.map((month) => (
            <li
              key={`${month.month}-${month.currency}`}
              className="grid grid-cols-[1fr_auto_auto] items-center gap-3 px-4 py-2"
            >
              <span className="font-mono text-small">{month.month}</span>
              <span className="text-time text-ink-muted">
                {month.payments} {month.payments === 1 ? 'payment' : 'payments'}
              </span>
              <span className="font-mono text-small font-bold">
                {formatKobo(month.collected, month.currency)}
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      {income.data && income.data.income.lines.length > 0 ? (
        <details className="flex flex-col gap-2">
          <summary className="text-eyebrow uppercase text-ink-muted">
            Recent payments
          </summary>
          <ul className="flex flex-col divide-y-2 divide-hairline border-2 border-hairline bg-surface">
            {income.data.income.lines.map((line) => (
              <li
                key={line.id}
                className="grid grid-cols-[1fr_auto] items-center gap-3 px-4 py-2"
              >
                <div className="flex min-w-0 flex-col">
                  <span className="font-display text-small font-bold">{line.customerName}</span>
                  <span className="font-mono text-time text-ink-muted">
                    {line.invoiceNumber} · {line.method} ·{' '}
                    {new Date(line.paidAt).toLocaleDateString()}
                  </span>
                </div>
                <span className="font-mono text-small font-bold">
                  {formatKobo(line.amount, line.currency)}
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>

    <ExpensesPanel businessId={current.businessId} canRecord={canWrite} />

    <section className="flex flex-col gap-3">
        <h2 className="font-display text-heading-2 font-bold">Invoices</h2>

        {invoices.isPending ? <p className="text-small text-ink-muted">Loading…</p> : null}
        {invoices.isError ? (
          <Alert variant="destructive">
            <AlertTitle>Could not load invoices</AlertTitle>
            <AlertDescription>{invoices.error.message}</AlertDescription>
          </Alert>
        ) : null}
        {invoices.data?.invoices.length === 0 ? (
          <p className="text-small text-ink-muted">No invoices yet.</p>
        ) : null}

        {invoices.data && invoices.data.invoices.length > 0 ? (
          <ul className="flex flex-col gap-0 divide-y-2 divide-hairline border-2 border-hairline bg-surface">
            {invoices.data.invoices.map((invoice) => (
              <li
                key={invoice.id}
                className="grid grid-cols-[1fr_auto] items-center gap-3 px-4 py-3"
              >
                <div className="flex min-w-0 flex-col">
                  <span className="font-display text-small font-bold">{invoice.customerName}</span>
                  <span className="font-mono text-time text-ink-muted">
                    {invoice.number} · {invoice.issueDate}
                    {invoice.dueDate ? ` · due ${invoice.dueDate}` : ''}
                  </span>
                </div>
                <div className="flex items-center gap-3">
                  <span className="oc-chip">{invoice.status}</span>
                  <span className="font-mono text-small font-bold">
                    {formatKobo(invoice.total, invoice.currency)}
                  </span>
                  <button
                    type="button"
                    className="oc-btn oc-btn--outline"
                    aria-expanded={openInvoiceId === invoice.id}
                    onClick={() =>
                      setOpenInvoiceId((current) => (current === invoice.id ? null : invoice.id))
                    }
                  >
                    {openInvoiceId === invoice.id ? 'Close' : 'Details'}
                  </button>
                </div>
                {openInvoiceId === invoice.id ? (
                  <div className="col-span-2">
                    <InvoicePanel
                      detail={detail.data?.invoice ?? null}
                      payments={detail.data?.payments ?? []}
                      isPending={detail.isPending}
                      error={detail.error instanceof Error ? detail.error.message : null}
                      canRecordPayment={canWrite}
                      businessId={current.businessId}
                      onRecorded={() => {
                        void queryClient.invalidateQueries({
                          queryKey: ['invoice', businessId, invoice.id],
                        })
                        void queryClient.invalidateQueries({ queryKey: ['invoices', businessId] })
            // A payment is income the moment it is recorded, so the panel moves with it.
            void queryClient.invalidateQueries({ queryKey: ['income', businessId] })
                      }}
                    />
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
      </section>
    </div>
  )
}

/**
 * "Send this invoice" — the one action standing between a draft and a payment.
 *
 * A draft is not payable on purpose: its numbers may still be wrong. Until it is sent,
 * the link on this panel opens a page that refuses to take money, which reads as a bug
 * to whoever tries it. The button says so plainly rather than leaving them to guess.
 */
function SendInvoice({
  businessId,
  invoiceId,
  onSent,
}: {
  businessId: string
  invoiceId: string
  onSent: () => void
}) {
  const send = useMutation({
    mutationFn: () =>
      apiPost(`/api/tenants/${businessId}/invoices/${invoiceId}/send`, {}),
    onSuccess: () => onSent(),
  })

  return (
    <div className="flex flex-wrap items-center gap-2 border-2 border-hairline bg-paper px-3 py-2">
      <span className="text-small">
        This is a <strong>draft</strong> — the link cannot be paid until you send it.
      </span>
      <button
        type="button"
        className="oc-btn"
        disabled={send.isPending}
        onClick={() => send.mutate()}
      >
        {send.isPending ? 'Sending…' : 'Send invoice'}
      </button>
      {send.isError ? (
        <span className="text-time text-ink-muted">{send.error.message}</span>
      ) : null}
    </div>
  )
}

/**
 * Adding the person an invoice is addressed to, inline.
 *
 * A modal or a separate page would be the usual shape, but a business's first invoice is
 * blocked on this: it should not cost a navigation. The new customer is selected
 * straight away, because the only reason to add one while the invoice form is open is
 * to bill them.
 */
function NewCustomerForm({
  businessId,
  onCreated,
}: {
  businessId: string
  onCreated: (customer: Customer) => Promise<unknown>
}) {
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')

  const create = useMutation({
    mutationFn: () =>
      apiPost<{ customer: Customer }>(`/api/tenants/${businessId}/customers`, {
        name,
        email: email.trim() === '' ? null : email.trim(),
        phone: phone.trim() === '' ? null : phone.trim(),
      }),
    onSuccess: (response) => {
      setName('')
      setEmail('')
      setPhone('')
      return onCreated(response.customer)
    },
  })

  return (
    // A div, not a form: this panel renders inside the invoice form, and HTML forbids a
    // form inside a form — the browser would reparent it and hydration would fail. Enter
    // is handled on the fields instead, so the keyboard flow is unchanged.
    <div
      className="flex flex-col gap-3 border-2 border-hairline bg-paper p-4"
      onKeyDown={(event) => {
        if (event.key === 'Enter' && !create.isPending) {
          event.preventDefault()
          create.mutate()
        }
      }}
    >
      <span className="text-eyebrow uppercase text-ink-muted">New customer</span>

      <div className="grid gap-3 sm:grid-cols-3">
        <label className="flex flex-col gap-1">
          <span className="text-time text-ink-muted">Name</span>
          <input
            required
            maxLength={200}
            autoFocus
            placeholder="Ada Obi"
            value={name}
            onChange={(event) => setName(event.target.value)}
            className="border-2 border-hairline bg-surface px-2 py-2 text-small focus:outline-2 focus:outline-focus"
          />
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-time text-ink-muted">Email (optional)</span>
          <input
            type="email"
            maxLength={320}
            placeholder="ada@example.com"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            className="border-2 border-hairline bg-surface px-2 py-2 text-small focus:outline-2 focus:outline-focus"
          />
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-time text-ink-muted">Phone (optional)</span>
          <input
            maxLength={32}
            placeholder="0803 000 0000"
            value={phone}
            onChange={(event) => setPhone(event.target.value)}
            className="border-2 border-hairline bg-surface px-2 py-2 text-small focus:outline-2 focus:outline-focus"
          />
        </label>
      </div>

      <span className="text-time text-ink-muted">
        An email is what lets them pay by card: Paystack sends the receipt to it.
      </span>

      {create.isError ? (
        <Alert variant="destructive">
          <AlertTitle>Could not add the customer</AlertTitle>
          <AlertDescription>{create.error.message}</AlertDescription>
        </Alert>
      ) : null}

      <div>
        <button
          type="button"
          className="oc-btn oc-btn--outline"
          disabled={create.isPending}
          onClick={() => create.mutate()}
        >
          {create.isPending ? 'Adding…' : 'Add customer'}
        </button>
      </div>
    </div>
  )
}

/**
 * The expanded row: the share link, the lines, and the money that has arrived.
 *
 * The link is the whole reason this panel exists. It is the invoice's `publicToken`
 * built into a URL on the current origin, so copying it in development shares a
 * localhost link rather than a guessed production one.
 */
function InvoicePanel({
  detail,
  payments,
  isPending,
  error,
  canRecordPayment,
  businessId,
  onRecorded,
}: {
  detail: InvoiceDetail | null
  payments: InvoicePayment[]
  isPending: boolean
  error: string | null
  canRecordPayment: boolean
  businessId: string
  onRecorded: () => void
}) {
  const [copied, setCopied] = useState(false)

  if (isPending) return <p className="text-small text-ink-muted">Loading…</p>
  if (error) return <p className="text-small text-ink-muted">{error}</p>
  if (!detail) return null

  return (
    <InvoicePanelBody
      detail={detail}
      payments={payments}
      copied={copied}
      setCopied={setCopied}
      canRecordPayment={canRecordPayment}
      businessId={businessId}
      onRecorded={onRecorded}
    />
  )
}

/**
 * The body, split off the loading/error branches above so the link is computed in one
 * place after `detail` is known to exist. Not a micro-optimisation: it keeps the hooks
 * in the component that returns early, and the link in the one that cannot.
 */
function InvoicePanelBody({
  detail,
  payments,
  copied,
  setCopied,
  canRecordPayment,
  businessId,
  onRecorded,
}: {
  detail: InvoiceDetail
  payments: InvoicePayment[]
  copied: boolean
  setCopied: (value: boolean) => void
  canRecordPayment: boolean
  businessId: string
  onRecorded: () => void
}) {
  const link = `${window.location.origin}/i/${detail.publicToken}`
  const outstanding = Math.max(detail.total - detail.amountPaid, 0)

  async function copy() {
    try {
      await navigator.clipboard.writeText(link)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
    } catch {
      // Clipboard access can be refused; the link is on screen either way.
      setCopied(false)
    }
  }

  return (
    <div className="flex flex-col gap-5 py-2">
      <div className="flex flex-col gap-2">
        <span className="text-eyebrow uppercase text-ink-muted">Payment link</span>
        {detail.status === 'draft' ? (
          <SendInvoice
            businessId={businessId}
            invoiceId={detail.id}
            onSent={onRecorded}
          />
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <code className="min-w-0 flex-1 truncate border-2 border-hairline bg-paper px-3 py-2 font-mono text-time">
            {link}
          </code>
          <button type="button" className="oc-btn oc-btn--outline" onClick={copy}>
            {copied ? 'Copied' : 'Copy link'}
          </button>
          <a
          href={`${link}/print`}
          target="_blank"
          rel="noreferrer"
          className="oc-btn oc-btn--outline"
        >
          PDF
        </a>
        <a href={link} target="_blank" rel="noreferrer" className="oc-btn oc-btn--outline">
            Open
          </a>
        </div>
        <span className="text-time text-ink-muted">
          Anyone with this link can see the invoice and pay it. It does not expire.
        </span>
      </div>

      <ul className="flex flex-col divide-y-2 divide-hairline border-2 border-hairline">
        {detail.items.map((item) => (
          <li key={item.id} className="flex items-center justify-between gap-3 px-3 py-2">
            <span className="min-w-0 truncate text-small">
              {item.description}
              <span className="ml-2 font-mono text-time text-ink-muted">
                {Number(item.quantity)} × {formatKobo(item.unitPrice, detail.currency)}
              </span>
            </span>
            <span className="font-mono text-small font-bold">
              {formatKobo(item.lineTotal, detail.currency)}
            </span>
          </li>
        ))}
      </ul>

      <div className="flex flex-wrap items-center gap-4">
        <span className="text-small text-ink-muted">
          Paid {formatKobo(detail.amountPaid, detail.currency)} of{' '}
          {formatKobo(detail.total, detail.currency)}
        </span>
        <span className="oc-stat">
          <span className="oc-stat__mark" />
          {formatKobo(outstanding, detail.currency)} outstanding
        </span>
      </div>

      <div className="flex flex-col gap-2">
        <span className="text-eyebrow uppercase text-ink-muted">Payments</span>
        {payments.length === 0 ? (
          <p className="text-small text-ink-muted">Nothing has been paid against this invoice.</p>
        ) : (
          <ul className="flex flex-col divide-y-2 divide-hairline border-2 border-hairline">
            {payments.map((payment) => (
              <li key={payment.id} className="flex items-center justify-between gap-3 px-3 py-2">
                <span className="font-mono text-time text-ink-muted">
                  {new Date(payment.paidAt).toLocaleString()} · {payment.method}
                  {payment.providerReference ? ` · ${payment.providerReference}` : ''}
                </span>
                <span className="font-mono text-small font-bold">
                  {formatKobo(payment.amount, payment.currency)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {canRecordPayment && outstanding > 0 ? (
        <ManualPaymentForm
          businessId={businessId}
          invoiceId={detail.id}
          currency={detail.currency}
          outstanding={outstanding}
          onRecorded={onRecorded}
        />
      ) : null}
    </div>
  )
}

/**
 * The form for money that did not come through Paystack: cash at the counter, or a
 * transfer the customer made straight to the business's account.
 *
 * The amount is typed in naira and sent in kobo, and the server refuses anything above
 * the outstanding balance — so the number here is a convenience, not the check.
 */
function ManualPaymentForm({
  businessId,
  invoiceId,
  currency,
  outstanding,
  onRecorded,
}: {
  businessId: string
  invoiceId: string
  currency: string
  outstanding: number
  onRecorded: () => void
}) {
  const [method, setMethod] = useState<'cash' | 'transfer'>('transfer')
  const [amount, setAmount] = useState('')
  const [note, setNote] = useState('')

  const record = useMutation({
    mutationFn: () =>
      apiPost(`/api/tenants/${businessId}/invoices/${invoiceId}/payments`, {
        method,
        amountKobo: nairaToKobo(amount),
        note: note.trim() === '' ? null : note.trim(),
      }),
    onSuccess: () => {
      setAmount('')
      setNote('')
      onRecorded()
    },
  })

  return (
    <form
      className="flex flex-col gap-3 border-2 border-hairline p-4"
      onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault()
        record.mutate()
      }}
    >
      <span className="text-eyebrow uppercase text-ink-muted">Record a payment</span>

      <div className="grid gap-3 sm:grid-cols-[8rem_10rem_1fr]">
        <label className="flex flex-col gap-1">
          <span className="text-time text-ink-muted">Method</span>
          <select
            value={method}
            onChange={(event) => setMethod(event.target.value === 'cash' ? 'cash' : 'transfer')}
            className="border-2 border-hairline bg-paper px-2 py-2 text-small focus:outline-2 focus:outline-focus"
          >
            <option value="transfer">Transfer</option>
            <option value="cash">Cash</option>
          </select>
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-time text-ink-muted">Amount ({currency})</span>
          <input
            required
            inputMode="decimal"
            placeholder={(outstanding / 100).toFixed(2)}
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
            className="border-2 border-hairline bg-paper px-2 py-2 font-mono text-small focus:outline-2 focus:outline-focus"
          />
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-time text-ink-muted">Note (optional)</span>
          <input
            value={note}
            maxLength={200}
            placeholder="Teller slip 4471"
            onChange={(event) => setNote(event.target.value)}
            className="border-2 border-hairline bg-paper px-2 py-2 text-small focus:outline-2 focus:outline-focus"
          />
        </label>
      </div>

      {record.isError ? (
        <Alert variant="destructive">
          <AlertTitle>Could not record the payment</AlertTitle>
          <AlertDescription>{record.error.message}</AlertDescription>
        </Alert>
      ) : null}

      <div className="flex items-center gap-3">
        <button type="submit" className="oc-btn oc-btn--outline" disabled={record.isPending}>
          {record.isPending ? 'Recording…' : 'Record payment'}
        </button>
        <button
          type="button"
          className="oc-btn oc-btn--outline"
          onClick={() => setAmount((outstanding / 100).toFixed(2))}
        >
          Fill balance
        </button>
      </div>
    </form>
  )
}
