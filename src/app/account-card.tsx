'use client'

import { type SessionView, useSession, useSignOut } from '@/hooks/use-auth'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'

/**
 * Who is signed in, and the way out.
 *
 * The server already knows the answer — it rendered this page with the session —
 * so it passes `initialSession` and the moment it read it. TanStack Query then
 * keeps it honest: the same cache entry the sign-out mutation clears, and a place
 * to refetch from if the identity changes without a navigation.
 */
export default function AccountCard({
  initialSession,
  initialSessionAt,
}: {
  initialSession: SessionView | null
  initialSessionAt: number
}) {
  const session = useSession(initialSession, initialSessionAt)
  const signOut = useSignOut()

  if (!session.data) return null

  return (
    <Card>
      <CardHeader>
        <CardTitle>Signed in</CardTitle>
        <CardDescription>
          {session.data.email ?? 'No email on this session'}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <p className="font-mono text-xs text-muted-foreground">{session.data.userId}</p>

        {signOut.data?.revoked === false ? (
          <Alert variant="destructive">
            <AlertTitle>Sign-out was not confirmed</AlertTitle>
            <AlertDescription>
              {signOut.data.warning ?? 'The auth service did not confirm revocation.'}
            </AlertDescription>
          </Alert>
        ) : null}

        {signOut.isError ? (
          <Alert variant="destructive">
            <AlertTitle>Could not sign out</AlertTitle>
            <AlertDescription>{signOut.error.message}</AlertDescription>
          </Alert>
        ) : null}

        <div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => signOut.mutate()}
            disabled={signOut.isPending}
          >
            {signOut.isPending ? 'Signing out…' : 'Sign out'}
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}
