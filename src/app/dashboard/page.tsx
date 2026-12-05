import Link from 'next/link'
import { headers } from 'next/headers'
import { sessionFromHeaders } from '@/auth/session'
import InvoicesView from './invoices-view'

export const dynamic = 'force-dynamic'

/**
 * The signed-in workspace.
 *
 * The session is read here only to decide whether to render the app at all — the
 * tenant itself is resolved by `/api/me/workspace`, on the client, because which
 * business a person works in is a query, not a cookie.
 */
export default async function DashboardPage() {
  const session = await sessionFromHeaders(await headers())

  if (!session) {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="font-display text-heading-1 font-extrabold">Dashboard</h1>
        <p className="text-body text-ink-muted">
          <Link href="/sign-in" className="oc-mark font-bold">
            Sign in
          </Link>{' '}
          to see your invoices.
        </p>
      </div>
    )
  }

  return <InvoicesView />
}
