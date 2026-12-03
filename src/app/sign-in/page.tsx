import type { Metadata } from 'next'
import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { sessionFromHeaders } from '@/auth/session'
import SignInForm from './sign-in-form'

export const metadata: Metadata = {
  title: 'Sign in · Invoice Tracker',
}

/**
 * Sign-in page.
 *
 * Server-rendered so an already-signed-in visitor is redirected before the form
 * is ever drawn, and so nothing here needs the session cookie in client JS — the
 * cookie is HttpOnly and stays that way.
 */

export const dynamic = 'force-dynamic'

export default async function SignInPage() {
  const session = await sessionFromHeaders(await headers())
  if (session) redirect('/')

  return (
    <main>
      <h1>Sign in</h1>
      <p>Accounts are managed by the auth service; this page only exchanges credentials for a session.</p>

      <SignInForm />
    </main>
  )
}
