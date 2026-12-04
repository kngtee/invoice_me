import { describe, expect, it } from 'vitest'
import {
  createInvitationToken,
  hashInvitationToken,
  INVITATION_TTL_MS,
  invitationExpiry,
  invitationTokenMatches,
  isPlausibleInvitationToken,
} from '../src/invitations/token'
import { escapeHtml, invitationEmail } from '../src/email/sender'
import { slugFor } from '../src/invitations/slug'

describe('invitation tokens', () => {
  it('are url-safe, long enough, and unique per call', () => {
    const tokens = Array.from({ length: 50 }, createInvitationToken)
    for (const token of tokens) {
      expect(token).toMatch(/^[A-Za-z0-9_-]+$/)
      expect(token.length).toBeGreaterThanOrEqual(43)
    }
    expect(new Set(tokens).size).toBe(tokens.length)
  })

  it('hash to 64 hex characters, deterministically', () => {
    const token = createInvitationToken()
    const hash = hashInvitationToken(token)
    expect(hash).toMatch(/^[0-9a-f]{64}$/)
    expect(hashInvitationToken(token)).toBe(hash)
    expect(hashInvitationToken(`${token}x`)).not.toBe(hash)
  })

  it('never store the raw token', () => {
    const token = createInvitationToken()
    // The column is 64 chars; a raw token is not even the right shape.
    expect(token).not.toBe(hashInvitationToken(token))
    expect(hashInvitationToken(token)).not.toContain(token)
  })

  it('match their own hash and nothing else', () => {
    const token = createInvitationToken()
    const hash = hashInvitationToken(token)
    expect(invitationTokenMatches(token, hash)).toBe(true)
    expect(invitationTokenMatches(createInvitationToken(), hash)).toBe(false)
    expect(invitationTokenMatches(token, 'not-hex')).toBe(false)
    expect(invitationTokenMatches(token, hash.slice(0, 60))).toBe(false)
  })

  it('reject anything that is not one of ours before hashing', () => {
    expect(isPlausibleInvitationToken(createInvitationToken())).toBe(true)
    expect(isPlausibleInvitationToken('short')).toBe(false)
    expect(isPlausibleInvitationToken("' or 1=1 --")).toBe(false)
    expect(isPlausibleInvitationToken(undefined)).toBe(false)
    expect(isPlausibleInvitationToken(123)).toBe(false)
  })

  it('expire in a week', () => {
    const now = new Date('2026-01-01T00:00:00Z')
    expect(invitationExpiry(now).getTime() - now.getTime()).toBe(INVITATION_TTL_MS)
  })
})

describe('invitation email', () => {
  const message = invitationEmail({
    businessName: 'Ada & Sons',
    invitedByName: 'Chidi',
    acceptUrl: 'https://app.example.com/invite/token123',
    expiresOn: new Date('2026-01-08T00:00:00Z'),
  })

  it('carries the accept link and the tenant name, and leaves the recipient to the caller', () => {
    expect(message.text).toContain('https://app.example.com/invite/token123')
    expect(message.text).toContain('Ada & Sons')
    expect(message.subject).toContain('Ada & Sons')
    expect(message.to).toBe('')
  })

  it('says when it expires and that nothing exists until it is opened', () => {
    expect(message.text).toContain('2026-01-08')
    expect(message.text.toLowerCase()).toContain('nothing is created until the link is opened')
  })

  it('escapes a tenant name that came from a form', () => {
    const hostile = invitationEmail({
      businessName: '<script>alert(1)</script>',
      invitedByName: null,
      acceptUrl: 'https://app.example.com/invite/t',
      expiresOn: new Date('2026-01-08T00:00:00Z'),
    })
    expect(hostile.html).not.toContain('<script>')
    expect(hostile.html).toContain('&lt;script&gt;')
    // The plain-text part needs no escaping and keeps the literal name.
    expect(hostile.text).toContain('<script>alert(1)</script>')
  })

  it('omits the inviter when there is none', () => {
    const anonymous = invitationEmail({
      businessName: 'Ada & Sons',
      invitedByName: null,
      acceptUrl: 'https://app.example.com/invite/t',
      expiresOn: new Date('2026-01-08T00:00:00Z'),
    })
    expect(anonymous.text.startsWith('You have been invited')).toBe(true)
    expect(anonymous.text).not.toContain('null')
  })
})

describe('escapeHtml', () => {
  it('neutralises the characters that matter in an attribute and a text node', () => {
    expect(escapeHtml(`<>&"'`)).toBe('&lt;&gt;&amp;&quot;&#39;')
    expect(escapeHtml('plain')).toBe('plain')
  })
})

describe('slugFor', () => {
  it('is url-safe, lower-case, and always suffixed', () => {
    expect(slugFor('Ada & Sons Ltd', 'ab12cd')).toBe('ada-sons-ltd-ab12cd')
    expect(slugFor('  Café  ', 'x1y2z3')).toBe('cafe-x1y2z3')
  })

  it('still produces a slug from a name with nothing usable in it', () => {
    expect(slugFor('!!!', 'zzzzzz')).toBe('business-zzzzzz')
    expect(slugFor('', 'zzzzzz')).toBe('business-zzzzzz')
  })

  it('never emits the same slug twice for the same name', () => {
    expect(slugFor('Acme', 'aaaaaa')).not.toBe(slugFor('Acme', 'bbbbbb'))
  })

  it('stays inside the 63-character column', () => {
    const long = 'A'.repeat(200)
    expect(slugFor(long, 'abcdef').length).toBeLessThanOrEqual(63)
  })
})
