'use client'

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useRouter } from 'next/navigation'
import { useState, type FormEvent } from 'react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { apiPost } from '@/lib/api'

/**
 * The sign-in form.
 *
 * Posts to this app's own route, never to the auth service: the session cookie has
 * to land on this origin, and only a same-origin response can set one here.
 *
 * The mutation is TanStack Query's because sign-in is a one-shot request with a
 * success side effect — which is exactly what `useMutation` models. The password
 * lives in component state for the length of a submit and nowhere else.
 */
export default function SignInForm() {
  const router = useRouter()
  const queryClient = useQueryClient()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')

  const signIn = useMutation<unknown, Error, { email: string; password: string }>({
    mutationFn: (credentials) => apiPost('/api/auth/sign-in', credentials),
    onSuccess: () => {
      // Any cached answer from before this session is stale by definition.
      queryClient.clear()
      // Replace, not push: the sign-in page should not sit in history for a
      // signed-in user to land back on.
      router.replace('/')
      router.refresh()
    },
    onError: () => {
      // A retry should not re-send a credential the user may have mistyped.
      setPassword('')
    },
  })

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    signIn.mutate({ email, password })
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-5" noValidate>
      <div className="flex flex-col gap-2">
        <Label htmlFor="email">Email</Label>
        <Input
          id="email"
          name="email"
          type="email"
          autoComplete="username"
          required
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          disabled={signIn.isPending}
          aria-invalid={signIn.isError}
        />
      </div>

      <div className="flex flex-col gap-2">
        <Label htmlFor="password">Password</Label>
        <Input
          id="password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          disabled={signIn.isPending}
          aria-invalid={signIn.isError}
        />
      </div>

      {signIn.isError ? (
        <Alert variant="destructive">
          <AlertTitle>Could not sign in</AlertTitle>
          <AlertDescription>{signIn.error.message}</AlertDescription>
        </Alert>
      ) : null}

      <div>
        <Button type="submit" disabled={signIn.isPending}>
          {signIn.isPending ? 'Signing in…' : 'Sign in'}
        </Button>
      </div>
    </form>
  )
}
