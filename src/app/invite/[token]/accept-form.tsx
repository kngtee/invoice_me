'use client'

import { useMutation, useQuery } from '@tanstack/react-query'
import { useRouter } from 'next/navigation'
import { useState, type FormEvent } from 'react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { apiGet, apiPost } from '@/lib/api'

/**
 * The invitation form.
 *
 * The preview query is what makes the copy honest: the visitor sees which business
 * invited them and which address it went to before typing a password. It is also the
 * cheapest place to catch an expired or already-used link — the POST would refuse it
 * too, but a link that is known-bad should not look like a password problem.
 *
 * On success the route has already set the session cookie, so the only thing left is
 * to leave: `replace` keeps the token out of history for the next person on the
 * machine.
 */

interface InvitationPreview {
  businessName: string
  email: string
  role: string
  expiresAt: string
  validForMs: number
}

interface AcceptResult {
  businessId: string
  outcome: 'joined' | 'activated'
}

function daysLeft(validForMs: number): string {
  const days = Math.floor(validForMs / (24 * 60 * 60 * 1000))
  if (days >= 1) return `${days} day${days === 1 ? '' : 's'}`
  const hours = Math.max(1, Math.floor(validForMs / (60 * 60 * 1000)))
  return `${hours} hour${hours === 1 ? '' : 's'}`
}

export default function AcceptInvitationForm({ token }: { token: string }) {
  const router = useRouter()
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')

  const preview = useQuery<InvitationPreview>({
    queryKey: ['invitation', token],
    queryFn: () => apiGet<InvitationPreview>(`/api/invitations/${token}`),
    // A used or expired link will not become valid by retrying.
    retry: false,
  })

  const accept = useMutation<AcceptResult, Error, { name: string; password: string }>({
    mutationFn: (input) => apiPost<AcceptResult>(`/api/invitations/${token}`, input),
    onSuccess: () => {
      router.replace('/')
      router.refresh()
    },
    onError: () => {
      // Never re-post a password the service already rejected.
      setPassword('')
    },
  })

  if (preview.isPending) {
    return <p className="text-sm text-muted-foreground">Checking the invitation…</p>
  }

  if (preview.isError) {
    return (
      <Alert variant="destructive">
        <AlertTitle>This invitation cannot be used</AlertTitle>
        <AlertDescription>{preview.error.message}</AlertDescription>
      </Alert>
    )
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    accept.mutate({ name, password })
  }

  return (
    <div className="flex flex-col gap-5">
      <dl className="flex flex-col gap-1 text-sm">
        <div className="flex justify-between gap-4">
          <dt className="text-muted-foreground">Business</dt>
          <dd className="font-medium">{preview.data.businessName}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-muted-foreground">Invited</dt>
          <dd className="font-medium">{preview.data.email}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-muted-foreground">Role</dt>
          <dd className="font-medium capitalize">{preview.data.role}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-muted-foreground">Expires in</dt>
          <dd className="font-medium">{daysLeft(preview.data.validForMs)}</dd>
        </div>
      </dl>

      <form onSubmit={onSubmit} className="flex flex-col gap-5" noValidate>
        <div className="flex flex-col gap-2">
          <Label htmlFor="name">Your name</Label>
          <Input
            id="name"
            name="name"
            autoComplete="name"
            required
            value={name}
            onChange={(event) => setName(event.target.value)}
            disabled={accept.isPending}
          />
        </div>

        <div className="flex flex-col gap-2">
          <Label htmlFor="password">Choose a password</Label>
          <Input
            id="password"
            name="password"
            type="password"
            autoComplete="new-password"
            required
            minLength={8}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            disabled={accept.isPending}
            aria-invalid={accept.isError}
          />
          <p className="text-xs text-muted-foreground">At least 8 characters.</p>
        </div>

        {accept.isError ? (
          <Alert variant="destructive">
            <AlertTitle>Could not accept the invitation</AlertTitle>
            <AlertDescription>{accept.error.message}</AlertDescription>
          </Alert>
        ) : null}

        <div>
          <Button type="submit" disabled={accept.isPending}>
            {accept.isPending ? 'Setting up…' : 'Accept and continue'}
          </Button>
        </div>
      </form>

      <p className="text-xs text-muted-foreground">
        Already have an account for {preview.data.email}? Enter that account&apos;s password —
        this link will sign you in and add you to the workspace.
      </p>
    </div>
  )
}
