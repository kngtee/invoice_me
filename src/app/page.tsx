import Link from 'next/link'
import { headers } from 'next/headers'
import { sessionFromHeaders } from '@/auth/session'
import SignOutButton from './sign-out-button'

export const dynamic = 'force-dynamic'

const endpoints = [
  { path: '/api/health', note: 'app role, Database' },
  { path: '/api/auth/session', note: 'cookie or bearer → identity' },
  { path: '/api/tenants/{businessId}/customers', note: 'session → membership → RLS' },
]

export default async function Home() {
  // Read on the server: the session cookie is HttpOnly, so the client could not
  // read it even if it wanted to.
  const session = await sessionFromHeaders(await headers())

  return (
    <main>
      <h1>Invoice Tracker</h1>
      <p>
        Multitenant invoice and expense tracking. Sign-in is wired to Neon Auth; tenant routes run
        under row-level security.
      </p>

      {session ? (
        <section>
          <p>
            Signed in as <strong>{session.email ?? session.userId}</strong>
            <br />
            <code>{session.userId}</code>
          </p>
          <SignOutButton />
        </section>
      ) : (
        <p>
          Not signed in. <Link href="/sign-in">Sign in</Link> to get a session cookie.
        </p>
      )}

      <ul>
        {endpoints.map(({ path, note }) => (
          <li key={path}>
            <code>{path}</code>
            <span>{note}</span>
          </li>
        ))}
      </ul>

      <p style={{ marginTop: '1.5rem' }}>
        Tenant routes accept the session cookie or a Neon Auth bearer token. The cookie is the
        browser path; the bearer token is for scripts and API clients.
      </p>
    </main>
  )
}
