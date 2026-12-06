'use client'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { formatKobo } from '@/invoices/totals'
import { apiGet, apiPost } from '@/lib/api'

/**
 * Recording what the business spent.
 *
 * The amount is typed in naira and converted to kobo once, here, on submit — the same
 * rule the invoice form follows. What the browser sends is kobo, because a server that
 * converted would have to decide how to round, and two places rounding the same ₦19.99
 * differently is two ledgers.
 *
 * Categories are offered as they exist and created inline when they do not. A business
 * opening this for the first time has no categories, and an empty dropdown over an
 * expense form is a dead end — the same reason the invoice form opens its customer
 * panel unprompted when there is nobody to bill.
 */

interface Category {
  id: string
  name: string
  isDefault: boolean
}

interface ExpenseEntry {
  id: string
  categoryId: string
  categoryName: string
  amount: number
  currency: string
  spentOn: string
  vendor: string | null
  method: string
  notes: string | null
}

interface ExpenseSummary {
  currency: string
  spent: number
  thisMonth: string
  months: Array<{ month: string; currency: string; spent: number; entries: number }>
  byCategory: Array<{ categoryId: string; name: string; currency: string; spent: number }>
}

const METHODS = [
  { value: 'cash', label: 'Cash' },
  { value: 'transfer', label: 'Bank transfer' },
  { value: 'card', label: 'Card' },
  { value: 'other', label: 'Other' },
]

/** Naira as typed, to kobo. Mirrors the invoice form's conversion. */
function nairaToKobo(value: string): number {
  const naira = Number(value)
  return Number.isFinite(naira) && naira >= 0 ? Math.round(naira * 100) : 0
}

export default function ExpensesPanel({
  businessId,
  canRecord,
}: {
  businessId: string
  canRecord: boolean
}) {
  const queryClient = useQueryClient()

  const [categoryId, setCategoryId] = useState('')
  const [amount, setAmount] = useState('')
  const [spentOn, setSpentOn] = useState('')
  const [vendor, setVendor] = useState('')
  const [method, setMethod] = useState('cash')
  const [notes, setNotes] = useState('')
  const [addingCategory, setAddingCategory] = useState(false)
  const [newCategory, setNewCategory] = useState('')

  const categories = useQuery<{ categories: Category[] }>({
    queryKey: ['expense-categories', businessId],
    queryFn: () => apiGet(`/api/tenants/${businessId}/expense-categories`),
    enabled: businessId !== '',
  })

  const entries = useQuery<{ expenses: ExpenseEntry[] }>({
    queryKey: ['expenses', businessId],
    queryFn: () => apiGet(`/api/tenants/${businessId}/expenses`),
    enabled: businessId !== '',
  })

  const summary = useQuery<{ summary: ExpenseSummary }>({
    queryKey: ['expense-summary', businessId],
    queryFn: () => apiGet(`/api/tenants/${businessId}/expenses/summary`),
    enabled: businessId !== '',
    staleTime: 0,
  })

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['expenses', businessId] })
    void queryClient.invalidateQueries({ queryKey: ['expense-summary', businessId] })
    // Recording an expense moves the profit line too: it reads the same summary key.
    void queryClient.invalidateQueries({ queryKey: ['income', businessId] })
  }

  const create = useMutation({
    mutationFn: () =>
      apiPost(`/api/tenants/${businessId}/expenses`, {
        categoryId,
        amountKobo: nairaToKobo(amount),
        spentOn: spentOn || null,
        vendor: vendor.trim() === '' ? null : vendor.trim(),
        method,
        notes: notes.trim() === '' ? null : notes.trim(),
      }),
    onSuccess: () => {
      setAmount('')
      setSpentOn('')
      setVendor('')
      setNotes('')
      refresh()
    },
  })

  const addCategory = useMutation({
    mutationFn: () =>
      apiPost<{ category: Category }>(`/api/tenants/${businessId}/expense-categories`, {
        name: newCategory,
      }),
    onSuccess: (response) => {
      setNewCategory('')
      setAddingCategory(false)
      setCategoryId(response.category.id)
      void queryClient.invalidateQueries({ queryKey: ['expense-categories', businessId] })
    },
  })

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    create.mutate()
  }

  const total = summary.data?.summary

  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 className="font-display text-heading-2 font-bold">Expenses</h2>
        <p className="max-w-prose text-small text-ink-muted">
          Money the business spent, on the day it was spent. Filed against a category, so
          the total can say where it went and not only how much.
        </p>
      </div>

      {summary.isError || entries.isError || categories.isError ? (
        <Alert variant="destructive">
          <AlertTitle>Could not load expenses</AlertTitle>
          <AlertDescription>
            {(summary.error ?? entries.error ?? categories.error)?.message ?? 'Unknown error.'}
          </AlertDescription>
        </Alert>
      ) : null}

      {total ? (
        <div className="flex flex-wrap gap-6">
          <div className="flex flex-col gap-1">
            <span className="text-eyebrow uppercase text-ink-muted">
              Spent in {total.thisMonth}
            </span>
            <span className="font-mono text-heading-2 font-bold">
              {formatKobo(
                total.months
                  .filter((row) => row.month === total.thisMonth)
                  .reduce((sum, row) => sum + row.spent, 0),
                total.currency,
              )}
            </span>
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-eyebrow uppercase text-ink-muted">All time</span>
            <span className="font-mono text-heading-2 font-bold">
              {formatKobo(total.spent, total.currency)}
            </span>
          </div>
        </div>
      ) : null}

      {total && total.byCategory.length > 0 ? (
        <ul className="flex flex-col divide-y-2 divide-hairline border-2 border-hairline bg-surface">
          {total.byCategory.map((row) => (
            <li
              key={row.categoryId}
              className="flex items-center justify-between gap-3 px-4 py-2"
            >
              <span className="font-display text-small font-bold">{row.name}</span>
              <span className="font-mono text-small">
                {formatKobo(row.spent, row.currency)}
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      {canRecord ? (
        <form
          onSubmit={onSubmit}
          className="flex flex-col gap-4 border-2 border-hairline bg-surface p-6 shadow-hard-sm"
        >
          <h3 className="font-display text-heading-2 font-bold">Record an expense</h3>

          <div className="grid gap-4 sm:grid-cols-2">
            <label className="flex flex-col gap-2">
              <span className="text-eyebrow text-ink-muted uppercase">Category</span>
              <select
                required
                value={categoryId}
                onChange={(event) => setCategoryId(event.target.value)}
                className="border-2 border-hairline bg-paper px-3 py-2 font-sans text-body focus:outline-2 focus:outline-focus"
              >
                <option value="">Choose a category…</option>
                {categories.data?.categories.map((category) => (
                  <option key={category.id} value={category.id}>
                    {category.name}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex flex-col gap-2">
              <span className="text-eyebrow text-ink-muted uppercase">Amount (₦)</span>
              <input
                required
                inputMode="decimal"
                placeholder="4500"
                value={amount}
                onChange={(event) => setAmount(event.target.value)}
                className="border-2 border-hairline bg-paper px-3 py-2 font-mono text-small focus:outline-2 focus:outline-focus"
              />
            </label>

            <label className="flex flex-col gap-2">
              <span className="text-eyebrow text-ink-muted uppercase">Spent on</span>
              <input
                type="date"
                value={spentOn}
                onChange={(event) => setSpentOn(event.target.value)}
                className="border-2 border-hairline bg-paper px-3 py-2 font-mono text-small focus:outline-2 focus:outline-focus"
              />
              <span className="text-time text-ink-muted">Leave blank for today.</span>
            </label>

            <label className="flex flex-col gap-2">
              <span className="text-eyebrow text-ink-muted uppercase">Method</span>
              <select
                value={method}
                onChange={(event) => setMethod(event.target.value)}
                className="border-2 border-hairline bg-paper px-3 py-2 font-sans text-body focus:outline-2 focus:outline-focus"
              >
                {METHODS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex flex-col gap-2 sm:col-span-2">
              <span className="text-eyebrow text-ink-muted uppercase">Vendor (optional)</span>
              <input
                maxLength={200}
                placeholder="Who was paid"
                value={vendor}
                onChange={(event) => setVendor(event.target.value)}
                className="border-2 border-hairline bg-paper px-3 py-2 text-body focus:outline-2 focus:outline-focus"
              />
            </label>
          </div>

          {addingCategory ? (
            <div className="flex flex-col gap-2 border-2 border-hairline bg-paper p-4">
              <label className="flex flex-col gap-1">
                <span className="text-time text-ink-muted">New category</span>
                <input
                  required
                  maxLength={80}
                  autoFocus
                  placeholder="Transport"
                  value={newCategory}
                  onChange={(event) => setNewCategory(event.target.value)}
                  className="border-2 border-hairline bg-surface px-2 py-2 text-small focus:outline-2 focus:outline-focus"
                />
              </label>
              {addCategory.isError ? (
                <span className="text-time text-ink-muted">{addCategory.error.message}</span>
              ) : null}
              <div className="flex gap-2">
                <button
                  type="button"
                  className="oc-btn oc-btn--outline"
                  disabled={addCategory.isPending}
                  onClick={() => addCategory.mutate()}
                >
                  {addCategory.isPending ? 'Adding…' : 'Add category'}
                </button>
                <button
                  type="button"
                  className="oc-btn oc-btn--outline"
                  onClick={() => setAddingCategory(false)}
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <div>
              <button
                type="button"
                className="oc-btn oc-btn--outline"
                onClick={() => setAddingCategory(true)}
              >
                New category
              </button>
            </div>
          )}

          {create.isError ? (
            <Alert variant="destructive">
              <AlertTitle>Could not record the expense</AlertTitle>
              <AlertDescription>{create.error.message}</AlertDescription>
            </Alert>
          ) : null}

          <div>
            <button type="submit" className="oc-btn" disabled={create.isPending}>
              {create.isPending ? 'Recording…' : 'Record expense'}
            </button>
          </div>
        </form>
      ) : (
        <p className="text-small text-ink-muted">
          Your role can read expenses but not record them.
        </p>
      )}

      <div className="flex flex-col gap-2">
        <h3 className="text-eyebrow uppercase text-ink-muted">Recent</h3>
        {entries.data && entries.data.expenses.length > 0 ? (
          <ul className="flex flex-col divide-y-2 divide-hairline border-2 border-hairline bg-surface">
            {entries.data.expenses.map((entry) => (
              <li
                key={entry.id}
                className="grid grid-cols-[1fr_auto] items-center gap-3 px-4 py-2"
              >
                <div className="flex min-w-0 flex-col">
                  <span className="font-display text-small font-bold">{entry.categoryName}</span>
                  <span className="font-mono text-time text-ink-muted">
                    {entry.spentOn} · {entry.method}
                    {entry.vendor ? ` · ${entry.vendor}` : ''}
                  </span>
                </div>
                <span className="font-mono text-small font-bold">
                  {formatKobo(entry.amount, entry.currency)}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-small text-ink-muted">No expenses recorded yet.</p>
        )}
      </div>
    </section>
  )
}