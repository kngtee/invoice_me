'use client'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'

/**
 * TanStack Query, mounted once per browser session.
 *
 * The client is created inside `useState` rather than at module scope on purpose:
 * a module-level client is shared across requests on the server, which would leak
 * one visitor's cached session into another's render.
 *
 * Defaults worth stating: `retry: 1` so a transient blip does not become a
 * spinner forever, `refetchOnWindowFocus: false` because these queries are cheap
 * and the flash of refetching is worse than a stale email address, and a 30s
 * `staleTime` matching the session hook.
 */
export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 30_000,
            retry: 1,
            refetchOnWindowFocus: false,
          },
        },
      }),
  )

  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
}
