import { describe, expect, it } from 'vitest'
import { ADMIN_SETTABLE_STATUSES, isAdminSettableStatus } from '../src/db/tenant/admin'
import { EmailError, emailSenderFromEnv, lazyEmailSenderFromEnv } from '../src/email/sender'
import { InvitationError } from '../src/invitations/errors'
import { isPlausibleInvitationToken } from '../src/invitations/token'

/**
 * The one property the admin invite route depends on: a missing mail configuration
 * must fail *at send time*, not at construction. If it failed on construction, the
 * route would 500 before `inviteNewTenant` ever ran and no tenant would be created —
 * the opposite of the `pending_invitation` promise.
 */
describe('lazy email sender', () => {
  const message = { to: 'owner@example.com', subject: 'x', text: 'y' }

  it('throws on construction when misconfigured, which is what we avoid', () => {
    expect(() => emailSenderFromEnv({})).toThrow(EmailError)
  })

  it('constructs without configuration and fails only when sending', async () => {
    const sender = lazyEmailSenderFromEnv({})
    await expect(sender.send(message)).rejects.toBeInstanceOf(EmailError)
  })

  it('surfaces which variable is missing', async () => {
    await expect(lazyEmailSenderFromEnv({}).send(message)).rejects.toThrow(/RESEND_API_KEY/)
    await expect(
      lazyEmailSenderFromEnv({ RESEND_API_KEY: 'k' }).send(message),
    ).rejects.toThrow(/INVITATION_FROM_EMAIL/)
  })
})

/**
 * The console's write surface, tested as a closed set.
 *
 * `pending_invitation` is the value that must *not* be settable: it exists so an
 * invitation can create a tenant before anyone has claimed it, and only a fresh
 * invitation leads out of it. Letting the console PATCH a live tenant into that state
 * would strand it — no invitation, no route back. The first assertion below is the
 * one that would fail if someone added it "for symmetry".
 */
describe('admin-settable tenant statuses', () => {
  it('accepts every status the console offers', () => {
    for (const status of ADMIN_SETTABLE_STATUSES) {
      expect(isAdminSettableStatus(status)).toBe(true)
    }
  })

  it('never includes pending_invitation', () => {
    expect(ADMIN_SETTABLE_STATUSES as readonly string[]).not.toContain('pending_invitation')
    expect(isAdminSettableStatus('pending_invitation')).toBe(false)
  })

  it.each([
    ['unknown value', 'archived'],
    ['different case', 'ACTIVE'],
    ['empty', ''],
    ['whitespace', ' active'],
    ['number', 1],
    ['null', null],
    ['undefined', undefined],
    ['object', { status: 'active' }],
  ])('rejects %s', (_label, value) => {
    expect(isAdminSettableStatus(value)).toBe(false)
  })
})

/**
 * The accept route trusts `token` from the URL, so the shape gate is the first thing
 * between a stranger and a hash lookup. These are the cases that must never reach
 * the database.
 */
describe('invitation token shape gate', () => {
  it('accepts a token the generator would produce', () => {
    // 32 random bytes, base64url: 43 characters.
    expect(isPlausibleInvitationToken('a'.repeat(43))).toBe(true)
    expect(isPlausibleInvitationToken('A-_9'.repeat(10))).toBe(true)
  })

  it.each([
    ['empty', ''],
    ['too short', 'abc'],
    ['too long', 'a'.repeat(65)],
    ['path traversal', '../etc/passwd'],
    ['sql', "' or 1=1 --"],
    ['uuid instead of token', '3f2a9c1e-8b4d-4c6a-9e1f-2b3c4d5e6f70'],
    ['null', null],
    ['array', ['a'.repeat(43)]],
  ])('rejects %s', (_label, value) => {
    expect(isPlausibleInvitationToken(value)).toBe(false)
  })
})

/**
 * The route maps codes to statuses rather than parsing messages, so the codes
 * themselves are the contract. A used link and a bad link must be distinguishable
 * from an expired one: "ask for a new invitation" only makes sense in the last case.
 */
describe('invitation error codes', () => {
  it('carries its code rather than only a sentence', () => {
    const error = new InvitationError('expired', 'gone')
    expect(error.code).toBe('expired')
    expect(error.name).toBe('InvitationError')
    expect(error).toBeInstanceOf(Error)
  })
})
