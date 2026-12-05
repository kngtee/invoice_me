import type { Metadata } from 'next'
import Link from 'next/link'
import { Inter, Inter_Tight, JetBrains_Mono } from 'next/font/google'
import type { ReactNode } from 'react'
import { Providers } from './providers'
import './globals.css'

/**
 * The three Owlcrest families, self-hosted by Next so there is no render-blocking
 * Google Fonts request and no layout shift. Each is exposed as a CSS variable and
 * globals.css points Owlcrest's `--font-display` / `--font-sans` / `--font-mono`
 * at it, so the preset's own typography (display weights, letter-spacing) applies
 * unchanged.
 */
const inter = Inter({ subsets: ['latin'], variable: '--font-inter', display: 'swap' })
const interTight = Inter_Tight({ subsets: ['latin'], variable: '--font-inter-tight', display: 'swap' })
const jetbrains = JetBrains_Mono({
  subsets: ['latin'],
  variable: '--font-jetbrains-mono',
  display: 'swap',
})

export const metadata: Metadata = {
  title: 'Invoice Tracker',
  description: 'Multitenant invoice and expense tracking',
}

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} ${interTight.variable} ${jetbrains.variable}`}>
      <body className="min-h-dvh bg-paper font-sans text-ink antialiased">
        <Providers>
          <header className="border-b-2 border-hairline">
            <div className="mx-auto flex h-16 max-w-5xl items-center justify-between gap-4 px-5">
              <Link
                href="/"
                className="font-display text-nav font-bold tracking-[-0.01em] underline-offset-4 hover:underline"
              >
                Invoice Tracker
              </Link>
              <nav className="flex items-center gap-2">
                <Link href="/dashboard" className="oc-btn oc-btn--outline">
                  Dashboard
                </Link>
                <Link href="/sign-in" className="oc-btn oc-btn--ink">
                  Sign in
                </Link>
              </nav>
            </div>
          </header>
          <main className="mx-auto max-w-5xl px-5 py-12">{children}</main>
        </Providers>
      </body>
    </html>
  )
}
