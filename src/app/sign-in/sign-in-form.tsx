'use client'

import { useRouter } from 'next/navigation'
import { useState, type FormEvent } from 'react'

/**
 * The sign-in form.
 *
 * Posts to this app's own route, never to the auth service: the session cookie
 * has to land on this origin, and only a same-origin response can set one here.
 *
 * The password is held in component state for the length of one submit and
 * nowhere else — no storage, no URL, no logging.
 */
export default function SignInForm() {
  const router = useRouter()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setPending(true)
    setError(null)

    try {
      const response = await fetch('/api/auth/sign-in', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password }),
        // Explicit: the cookie this route sets is the whole point.
        credentials: 'same-origin',
      })

      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { error?: unknown } | null
        setError(typeof body?.error === 'string' ? body.error : 'Sign-in failed.')
        // Keep the email, drop the password: a retry should not re-send a
        // credential the user may have mistyped.
        setPassword('')
        return
      }

      // Replace, not push: the sign-in page should not sit in history for a
      // signed-in user to land back on.
      router.replace('/')
      router.refresh()
    } catch {
      setError('Could not reach the server. Check your connection.')
    } finally {
      setPending(false)
    }
  }

  return (
    <form onSubmit={onSubmit} className="stack" noValidate>
      <label>
        <span>Email</span>
        <input
          type="email"
          name="email"
          autoComplete="username"
          required
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          disabled={pending}
        />
      </label>

      <label>
        <span>Password</span>
        <input
          type="password"
          name="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          disabled={pending}
        />
      </label>

      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}

      <button type="submit" disabled={pending}>
        {pending ? 'Signing in…' : 'Sign in'}
      </button>
    </form>
  )
}
