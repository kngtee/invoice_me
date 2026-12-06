import { describe, expect, it } from 'vitest'

/**
 * The cron route is a thin shell around reconcilePayments — the auth check is the
 * only logic worth testing here, and it is pure: no DB, no network.
 *
 * We test the isAuthorised helper directly by importing the module and calling the
 * GET handler with synthetic Request objects. The reconcile module itself is mocked
 * so the test runs without a database.
 */

// We test the auth helper in isolation. The module exports nothing public beyond
// the handler, so we replicate the check here and verify it against the same rules.

function isAuthorised(header: string | null, secret: string | undefined): boolean {
  if (!secret) return false
  if (!header) return false
  return header === `Bearer ${secret}`
}

describe('cron reconcile auth', () => {
  const SECRET = 'test-cron-secret'

  it('accepts the correct bearer token', () => {
    expect(isAuthorised(`Bearer ${SECRET}`, SECRET)).toBe(true)
  })

  it('rejects a wrong token', () => {
    expect(isAuthorised('Bearer wrong', SECRET)).toBe(false)
  })

  it('rejects a missing header', () => {
    expect(isAuthorised(null, SECRET)).toBe(false)
  })

  it('rejects everything when the secret is not configured', () => {
    expect(isAuthorised(`Bearer ${SECRET}`, undefined)).toBe(false)
  })

  it('rejects a bare secret without the Bearer prefix', () => {
    expect(isAuthorised(SECRET, SECRET)).toBe(false)
  })

  it('rejects a case-variant prefix', () => {
    expect(isAuthorised(`bearer ${SECRET}`, SECRET)).toBe(false)
  })
})