import type { Metadata } from 'next'
import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { sessionFromHeaders } from '@/auth/session'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import SignInForm from './sign-in-form'

export const metadata: Metadata = {
  title: 'Sign in · Invoice Tracker',
}

/**
 * Sign-in page.
 *
 * Server-rendered so an already-signed-in visitor is redirected before the form is
 * ever drawn, and so nothing here needs the session cookie in client JS — the
 * cookie is HttpOnly and stays that way.
 */

export const dynamic = 'force-dynamic'

export default async function SignInPage() {
  const session = await sessionFromHeaders(await headers())
  if (session) redirect('/')

  return (
    <div className="mx-auto flex w-full max-w-sm flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>Sign in</CardTitle>
          <CardDescription>
            Accounts live at the auth service; this form only exchanges credentials for a session.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <SignInForm />
        </CardContent>
      </Card>
    </div>
  )
}
