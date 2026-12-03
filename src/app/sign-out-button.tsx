'use client'

import { useRouter } from 'next/navigation'
import { useState } from 'react'

/**
 * Sign-out button.
 *
 * A client component rather than a plain form post so a failed revocation can be
 * shown. The cookie is cleared either way; `revoked: false` means the auth
 * service did not confirm it, which is worth telling the user plainly instead of
 * pretending the session is gone.
 */
export default function SignOutButton() {
  const router = useRouter()
  const [pending, setPending] = useState(false)
  const [warning, setWarning] = useState<string | null>(null)

  async function onClick() {
    setPending(true)
    setWarning(null)

    try {
      const response = await fetch('/api/auth/sign-out', {
        method: 'POST',
        credentials: 'same-origin',
      })
      const body = (await response.json().catch(() => null)) as {
        revoked?: unknown
        warning?: unknown
      } | null

      if (body?.revoked === false) {
        setWarning(typeof body.warning === 'string' ? body.warning : 'Revocation unconfirmed.')
      }

      router.refresh()
    } catch {
      setWarning('Could not reach the server. The cookie may still be set.')
    } finally {
      setPending(false)
    }
  }

  return (
    <>
      <button type="button" onClick={onClick} disabled={pending}>
        {pending ? 'Signing out…' : 'Sign out'}
      </button>
      {warning ? (
        <p className="error" role="alert">
          {warning}
        </p>
      ) : null}
    </>
  )
}
