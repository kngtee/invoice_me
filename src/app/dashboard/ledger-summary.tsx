'use client'

import { useQuery } from '@tanstack/react-query'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { formatKobo } from '@/invoices/totals'
import { apiGet } from '@/lib/api'

/**
 * One line: what this business made last month's-worth of time, minus what it spent.
 *
 * It reads two endpoints rather than a third one that joins them, because income is
 * dated by when money arrived and expenses by a date the business typed. A server-side
 * join of those two would have to decide which calendar they share, and each already
 * answers with the `YYYY-MM` it means by "this month" in the business's own timezone.
 * Matching on that label is the whole reconciliation.
 *
 * Currencies are never mixed: a naira income and a dollar expense stay two figures.
 */

interface IncomeShape {
  currency: string
  thisMonth: string
  months: Array<{ month: string; currency: string; collected: number }>
}

interface ExpenseShape {
  currency: string
  thisMonth: string
  months: Array<{ month: string; currency: string; spent: number }>
}

interface Profit {
  month: string
  currency: string
  collected: number
  spent: number
  profit: number
}

export default function LedgerSummary({ businessId }: { businessId: string }) {
  const income = useQuery<{ income: IncomeShape }>({
    queryKey: ['income', businessId],
    queryFn: () => apiGet(`/api/tenants/${businessId}/income`),
    enabled: businessId !== '',
    staleTime: 0,
  })

  const expenses = useQuery<{ summary: ExpenseShape }>({
    queryKey: ['expense-summary', businessId],
    queryFn: () => apiGet(`/api/tenants/${businessId}/expenses/summary`),
    enabled: businessId !== '',
    staleTime: 0,
  })

  if (income.isPending || expenses.isPending) {
    return <p className="text-small text-ink-muted">Working out this month…</p>
  }
  if (income.isError || expenses.isError) {
    const error = income.error ?? expenses.error
    return (
      <Alert variant="destructive">
        <AlertTitle>Could not work out this month</AlertTitle>
        <AlertDescription>
          {error instanceof Error ? error.message : 'Unknown error.'}
        </AlertDescription>
      </Alert>
    )
  }
  if (!income.data || !expenses.data) return null

  const earned = income.data.income
  const spent = expenses.data.summary

  // One row per currency either side mentions this month, ordered so the business's
  // own currency leads and the rest follow alphabetically.
  const currencies = new Set([
    ...earned.months.filter((row) => row.month === earned.thisMonth).map((row) => row.currency),
    ...spent.months.filter((row) => row.month === spent.thisMonth).map((row) => row.currency),
  ])

  const rows: Profit[] = [...currencies]
    .map((code) => {
      const collected = earned.months
        .filter((row) => row.month === earned.thisMonth && row.currency === code)
        .reduce((sum, row) => sum + row.collected, 0)
      const out = spent.months
        .filter((row) => row.month === spent.thisMonth && row.currency === code)
        .reduce((sum, row) => sum + row.spent, 0)
      return { month: earned.thisMonth, currency: code, collected, spent: out, profit: collected - out }
    })
    .sort((a, b) =>
      a.currency === earned.currency
        ? -1
        : b.currency === earned.currency
          ? 1
          : a.currency.localeCompare(b.currency),
    )

  if (rows.length === 0) {
    return (
      <p className="text-small text-ink-muted">
        Nothing recorded in {earned.thisMonth} yet — no payments in, no expenses out.
      </p>
    )
  }

  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {rows.map((row) => (
        <div
          key={row.currency}
          className="flex flex-col gap-1 border-2 border-hairline bg-surface p-4 shadow-hard-sm"
        >
          <span className="text-eyebrow uppercase text-ink-muted">
            {row.month} · profit
          </span>
          <span
            className={
              row.profit < 0
                ? 'font-mono text-heading-2 font-bold text-destructive'
                : 'font-mono text-heading-2 font-bold'
            }
          >
            {formatKobo(row.profit, row.currency)}
          </span>
          <span className="text-time text-ink-muted">
            {formatKobo(row.collected, row.currency)} in · {formatKobo(row.spent, row.currency)} out
          </span>
        </div>
      ))}
    </div>
  )
}