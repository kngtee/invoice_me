'use client'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { formatKobo, invoiceTotals, lineTotal } from '@/invoices/totals'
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
                </div>
              </li>
            ))}
          </ul>
        ) : null}
      </section>
    </div>
  )
}
