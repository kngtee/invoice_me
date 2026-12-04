import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

/**
 * Invitation tokens: what goes in the email, and what goes in the database.
 *
 * The raw token is a bearer credential — whoever holds it can claim a tenant — so
 * the database never sees it. Only its SHA-256 hash is stored, exactly as with a
 * password: a leaked database dump then contains nothing that can be redeemed.
 *
 * SHA-256 rather than a slow hash (bcrypt/argon2) is deliberate and is not a
 * shortcut: those exist to make *guessing* expensive, and a token with 256 bits of
 * entropy is not guessable. What matters here is that a compromise of the table
 * yields nothing usable, which a keyed one-way function already gives.
 */

/** Bytes of entropy in the token. 32 bytes → 43 url-safe characters. */
const TOKEN_BYTES = 32

/** How long an invitation stays claimable. Short enough to matter, long enough to act on. */
export const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000

/** A fresh raw token. URL-safe, because it travels in a link. */
export function createInvitationToken(): string {
  return randomBytes(TOKEN_BYTES).toString('base64url')
}

/** The stored form. Hex, 64 characters — matches `invitations.token_hash`. */
export function hashInvitationToken(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex')
}

/**
 * Constant-time comparison for a hash that came back from the database.
 *
 * The lookup is by hash, so this is belt-and-braces; it costs nothing and means a
 * future refactor that switches to a scan does not silently introduce a timing
 * oracle.
 */
export function invitationTokenMatches(raw: string, storedHash: string): boolean {
  const computed = Buffer.from(hashInvitationToken(raw), 'hex')
  let stored: Buffer
  try {
    stored = Buffer.from(storedHash, 'hex')
  } catch {
    return false
  }
  return computed.length === stored.length && timingSafeEqual(computed, stored)
}

/**
 * Rejects anything that could not be one of our tokens before it is hashed or
 * put in a query. Invitations arrive from a URL, so they are attacker-controlled
 * input like any other.
 */
export function isPlausibleInvitationToken(raw: unknown): raw is string {
  return typeof raw === 'string' && /^[A-Za-z0-9_-]{40,64}$/.test(raw)
}

export function invitationExpiry(now: Date = new Date()): Date {
  return new Date(now.getTime() + INVITATION_TTL_MS)
}
