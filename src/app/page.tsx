import type { ReactNode } from 'react'

const endpoints = [
  { path: '/api/health', note: 'app role, Database' },
  { path: '/api/tenants/{businessId}/customers', note: 'session → membership → RLS' },
]

export default function Home() {
  return (
    <main>
      <h1>Invoice Tracker</h1>
      <p>
        Multitenant invoice and expense tracking. The database layer is wired to Neon; this page
        exists so the app has a route to render.
      </p>

      <ul>
        {endpoints.map(({ path, note }) => (
          <li key={path}>
            <code>{path}</code>
            <span>{note}</span>
          </li>
        ))}
      </ul>

      <p style={{ marginTop: '1.5rem' }}>
        Tenant routes require a Neon Auth bearer token. Nothing is signed in yet — that is the next
        piece of work.
      </p>
    </main>
  )
}
