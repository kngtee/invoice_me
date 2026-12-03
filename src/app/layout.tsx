import type { Metadata } from 'next'
import Link from 'next/link'
import type { ReactNode } from 'react'
import { Providers } from './providers'
import './globals.css'

export const metadata: Metadata = {
  title: 'Invoice Tracker',
  description: 'Multitenant invoice and expense tracking',
}

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-dvh bg-background font-sans text-foreground antialiased">
        <Providers>
          <header className="border-b">
            <div className="mx-auto flex h-14 max-w-3xl items-center justify-between gap-4 px-5">
              <Link href="/" className="font-semibold tracking-tight">
                Invoice Tracker
              </Link>
              <Link href="/sign-in" className="text-sm text-muted-foreground hover:text-foreground">
                Sign in
              </Link>
            </div>
          </header>
          <main className="mx-auto max-w-3xl px-5 py-12">{children}</main>
        </Providers>
      </body>
    </html>
  )
}
