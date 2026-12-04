import type { Metadata } from 'next'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import AcceptInvitationForm from './accept-form'

/**
 * The public accept page.
 *
 * No session is required — the link is the credential. Deliberately server-rendered
 * but data-light: the page itself fetches nothing, and the preview (business name,
 * masked address) is fetched by the client form so a bad link fails in one place
 * with one message rather than during render.
 *
 * `noindex` matters: an invitation URL in a search index is a bearer token in a
 * search index.
 */

export const metadata: Metadata = {
  title: 'Accept invitation · Invoice Tracker',
  robots: { index: false, follow: false },
}

export const dynamic = 'force-dynamic'

export default async function AcceptInvitationPage({
  params,
}: {
  params: Promise<{ token: string }>
}) {
  const { token } = await params

  return (
    <div className="mx-auto flex w-full max-w-sm flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>Accept your invitation</CardTitle>
          <CardDescription>
            Set a password to open the account this invitation was sent to.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <AcceptInvitationForm token={token} />
        </CardContent>
      </Card>
    </div>
  )
}
