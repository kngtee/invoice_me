import { loadEnvFile } from '../db/env'

/**
 * Paystack's two keys, and the one thing this app must not do with them.
 *
 * `PAYSTACK_SECRET_KEY` is server-only: it can create and verify transactions and,
 * with a subaccount, move money. Nothing under `src/app/**` may import this module
 * from a client component, and no route echoes it. The public key exists only so the
 * browser could take the `inline` path later; nothing uses it yet, so it is read but
 * not required.
 */

export interface PaystackConfig {
  secretKey: string
  publicKey: string | null
  /** Override for tests and for Paystack's sandbox host. */
  baseUrl: string | null
}

export function paystackConfig(): PaystackConfig {
  loadEnvFile()
  return {
    secretKey: process.env.PAYSTACK_SECRET_KEY?.trim() ?? '',
    publicKey: process.env.PAYSTACK_PUBLIC_KEY?.trim() ?? null,
    baseUrl: process.env.PAYSTACK_BASE_URL?.trim() || null,
  }
}

export function paystackSecretKey(): string {
  return paystackConfig().secretKey
}

/** Whether payments can be taken at all — reported by `/api/health`, never guessed in a page. */
export function paystackConfigured(): boolean {
  return paystackSecretKey() !== ''
}
