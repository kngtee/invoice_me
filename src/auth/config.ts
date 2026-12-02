import { loadEnvFile } from '../db/env'

/**
 * Neon Auth (Managed Better Auth) configuration.
 *
 * The service is provisioned by `neon deploy` (see `neon.ts`), which exports two
 * variables into `.env.local`:
 *
 *   NEON_AUTH_BASE_URL  the Better Auth endpoint — sign-in, sessions, callbacks
 *   NEON_AUTH_JWKS_URL  the JWK set used to verify a session token's signature
 *
 * Separated from the database config on purpose: auth is the only part of this
 * system that is allowed to touch `users` without a tenant context, and it is
 * the first place a mistaken import of the raw database client would do real
 * damage.
 */
export interface NeonAuthConfig {
  /** Base URL of the auth service. Every auth request is relative to this. */
  baseUrl: string
  /** JWKS endpoint. Verify tokens against this; never trust an unverified claim. */
  jwksUrl: string
}

function requireHttpsUrl(name: string, value: string | undefined): string {
  if (!value || value.trim() === '') {
    throw new Error(
      `Missing ${name}. Run \`neon deploy\` to pull it into .env.local, or copy .env.example to .env.`,
    )
  }

  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error(`${name} is not a valid URL.`)
  }

  // Session tokens are sent to this host, and verification keys are fetched from
  // it. Plain http would make both forgeable on any shared network.
  if (url.protocol !== 'https:' && !isLocalhost(url.hostname)) {
    throw new Error(`${name} must use https (got ${url.protocol}).`)
  }

  return url.toString().replace(/\/$/, '')
}

function isLocalhost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]'
}

export function neonAuthConfig(): NeonAuthConfig {
  loadEnvFile()
  return {
    baseUrl: requireHttpsUrl('NEON_AUTH_BASE_URL', process.env.NEON_AUTH_BASE_URL),
    jwksUrl: requireHttpsUrl('NEON_AUTH_JWKS_URL', process.env.NEON_AUTH_JWKS_URL),
  }
}
