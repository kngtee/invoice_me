import Link from 'next/link'
import { headers } from 'next/headers'
import { sessionFromHeaders } from '@/auth/session'
import AccountCard from './account-card'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'

export const dynamic = 'force-dynamic'

const endpoints = [
  { path: '/api/health', note: 'app role, Database' },
  { path: '/api/auth/session', note: 'cookie or bearer → identity' },
  { path: '/api/me/workspace', note: 'the business this person works in' },
  { path: '/api/tenants/{businessId}/customers', note: 'session → membership → RLS' },
  { path: '/api/tenants/{businessId}/invoices', note: 'GET list, POST a draft' },
  { path: '/api/tenants/{businessId}/invoices/{invoiceId}', note: 'one invoice, its lines and payments' },
  { path: '/api/tenants/{businessId}/invoices/{invoiceId}/send', note: 'issue a draft: draft → sent' },
  { path: '/api/tenants/{businessId}/invoices/{invoiceId}/payments', note: 'GET payments, POST cash/transfer' },
  { path: '/api/tenants/{businessId}/customers', note: 'GET list, POST a customer' },
  { path: '/api/public/invoices/{token}/pay', note: 'start a Paystack checkout' },
  { path: '/api/webhooks/paystack', note: 'signature → verify → settle' },
]

/**
 * The session plus when it was read.
 *
 * Kept out of the component body on purpose: the timestamp is what makes the
 * client-side seed honest (`initialDataUpdatedAt`), and reading the clock during
 * render is impure. Here it happens once, in a plain async function, at the
 * moment the server actually resolved the session.
 */
async function readSessionForSeed() {
  const session = await sessionFromHeaders(await headers())
  return { session, readAt: Date.now() }
}

export default async function Home() {
  // Read on the server: the session cookie is HttpOnly, so the client could not
  // read it even if it wanted to. The result seeds the client cache below.
  const { session, readAt } = await readSessionForSeed()

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">Invoice Tracker</h1>
        <p className="max-w-prose text-sm text-muted-foreground">
          Multitenant invoice and expense tracking. Sign-in is wired to Neon Auth; tenant routes
          run under row-level security.
        </p>
      </div>

      {session ? (
        <AccountCard
          initialSession={{
            userId: session.userId,
            email: session.email,
            expiresAt: session.expiresAt?.toISOString() ?? null,
          }}
          initialSessionAt={readAt}
        />
      ) : (
        <p className="text-sm text-muted-foreground">
          Not signed in.{' '}
          <Link href="/sign-in" className="font-medium text-primary underline-offset-4 hover:underline">
            Sign in
          </Link>{' '}
          to get a session cookie.
        </p>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Routes</CardTitle>
          <CardDescription>
            Tenant routes accept the session cookie or a Neon Auth bearer token.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ul className="divide-y text-sm">
            {endpoints.map(({ path, note }) => (
              <li key={path} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">{path}</code>
                <span className="text-muted-foreground">{note}</span>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
    </div>
  )
}
