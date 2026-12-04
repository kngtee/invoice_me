'use client'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRouter } from 'next/navigation'
import { ApiError, apiGet, apiPost } from '@/lib/api'

/**
 * Session and sign-out, as client state.
 *
 * The page shell still reads the session on the server — the cookie is HttpOnly
 * and `headers()` is the cheapest place to look. These hooks exist for the cases
 * the server cannot cover: updating the UI after a mutation, and keeping the
 * identity fresh if it changes elsewhere.
 *
 * `initialData` is how the two meet. Without it the account card would render
 * "loading" for the first round trip after a page that already knew the answer.
 */

export interface SessionView {
  userId: string | null
  email: string | null
  expiresAt: string | null
}

interface SessionResponse {
  authenticated: boolean
  userId?: string | null
  email?: string | null
  expiresAt?: string | null
}

export const sessionQueryKey = ['session'] as const

/**
 * The current session, or null when signed out.
 *
 * A 401 is an answer, not a failure: it is what "signed out" looks like over HTTP,
 * so it is converted to null here and never reaches an error boundary.
 *
 * `initialSessionAt` is when the *server* read the session, and it is not
 * optional decoration: `initialDataUpdatedAt` decides how stale the seeded value
 * already is. Computing it here with Date.now() would mean reading the clock
 * during render — impure, and wrong under React's concurrency rules, since two
 * renders of the same tree could disagree. The server already knows the moment;
 * it passes it down.
 */
export function useSession(initialSession?: SessionView | null, initialSessionAt?: number) {
  return useQuery<SessionView | null>({
    queryKey: sessionQueryKey,
    queryFn: async () => {
      try {
        const body = await apiGet<SessionResponse>('/api/auth/session')
        if (!body.authenticated) return null
        return {
          userId: body.userId ?? null,
          email: body.email ?? null,
          expiresAt: body.expiresAt ?? null,
        }
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) return null
        throw error
      }
    },
    // Only pass initialData when the server actually had an answer, so an SSR'd
    // page does not pin a wrong "signed out" state into the cache.
    ...(initialSession === undefined
      ? {}
      : { initialData: initialSession, initialDataUpdatedAt: initialSessionAt }),
    staleTime: 30_000,
  })
}

interface SignOutResponse {
  signedOut: boolean
  revoked: boolean
  warning: string | null
}

export function useSignOut() {
  const queryClient = useQueryClient()
  const router = useRouter()

  return useMutation<SignOutResponse, Error>({
    mutationFn: () => apiPost<SignOutResponse>('/api/auth/sign-out'),
    onSettled: () => {
      // Everything cached under a session is now someone else's question.
      queryClient.clear()
      // Re-render the server component, which reads the (now cleared) cookie.
      router.refresh()
    },
  })
}
