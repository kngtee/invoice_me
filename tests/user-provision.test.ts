import { describe, expect, it } from 'vitest'
import { UserProvisionError, ensureUserRow } from '../src/auth/provision'

/**
 * The checks that run before any database work.
 *
 * `ensureUserRow` is exercised end to end by `npm run auth:e2e`; what is worth
 * pinning here is the fail-closed behaviour, which must hold even when the database
 * is unreachable — a bad identity is rejected on its own merits, not by accident of
 * a failed query.
 */

const VALID_ID = '3f2a9c1e-8b4d-4c6a-9e1f-2b3c4d5e6f70'

describe('ensureUserRow validation', () => {
  it('rejects a subject that is not a uuid', async () => {
    await expect(
      ensureUserRow({ userId: 'user_123', email: 'a@b.co', name: 'A', emailVerified: false }),
    ).rejects.toBeInstanceOf(UserProvisionError)
  })

  it('rejects a missing email rather than inventing one', async () => {
    // users.email is NOT NULL; a placeholder would be an identity nobody chose.
    await expect(
      ensureUserRow({ userId: VALID_ID, email: null, name: 'A', emailVerified: false }),
    ).rejects.toBeInstanceOf(UserProvisionError)
  })

  it('rejects a blank or malformed email', async () => {
    for (const email of ['', '   ', 'not-an-email']) {
      await expect(
        ensureUserRow({ userId: VALID_ID, email, name: 'A', emailVerified: false }),
      ).rejects.toBeInstanceOf(UserProvisionError)
    }
  })
})
