import type { Metadata } from 'next'
import { headers } from 'next/headers'
import { notFound, redirect } from 'next/navigation'
import { platformAdminFromSession } from '@/auth/platform-admin'
import { sessionFromHeaders } from '@/auth/session'
import AdminConsole from './admin-console'

/**
 * The platform admin console, at a path that is only reachable by admins.
 *
 * The gate runs here, on the server, before the component is ever serialised: a
 * signed-in non-admin gets `notFound()`, so the console does not appear in their
 * HTML and the route answers 404 like any unknown path. Rendering it and hiding it
 * with CSS would ship the tenant names to whoever opened it.
 *
 * The check is not a cache either — the API routes repeat it on every request. A
 * page rendered while you were an admin proves nothing about your next PATCH.
 */

export const metadata: Metadata = {
  title: 'Tenants · Admin',
}

export const dynamic = 'force-dynamic'

export default async function AdminPage() {
  const session = await sessionFromHeaders(await headers())
  if (!session) redirect('/sign-in')

  const admin = await platformAdminFromSession(session)
  if (!admin) notFound()

  return (
    <div className="mx-auto w-full max-w-5xl">
      <AdminConsole adminRole={admin.role} />
    </div>
  )
}
