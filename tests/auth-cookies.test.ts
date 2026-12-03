import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AUTH_SESSION_COOKIE_NAME,
  SESSION_COOKIE,
  clearedSessionCookieHeader,
  findSessionCookie,
  getSessionCookieName,
  looksLikeSessionToken,
  noteSessionCookieName,
  readCookie,
  resetSessionCookieName,
  sessionCookieHeader,
} from '../src/auth/cookies'

/**
 * These are the assertions that stand between "the auth service changed
 * something" and "every session silently stopped working", so they use the real
 * header text observed from the service rather than a tidied-up version.
 */

const REAL_SET_COOKIE =
  '__Secure-neon-auth.session_token=lvkh42pTredZg1sxcG8lc3SEhjAv6jj8.vlmjMLiGMDYz6JN1RLSr0U77Ta7rmcdTEGE3%2BnFJ%2FmU%3D; Max-Age=604800; Path=/; HttpOnly; Secure; SameSite=None; Partitioned'

afterEach(() => {
  resetSessionCookieName()
  vi.restoreAllMocks()
})

describe('findSessionCookie', () => {
  it('reads the name and value the service actually sends', () => {
    expect(findSessionCookie([REAL_SET_COOKIE])).toEqual({
      name: '__Secure-neon-auth.session_token',
      // Verbatim, still url-encoded: it is sent back as-is in a Cookie header.
      value: 'lvkh42pTredZg1sxcG8lc3SEhjAv6jj8.vlmjMLiGMDYz6JN1RLSr0U77Ta7rmcdTEGE3%2BnFJ%2FmU%3D',
    })
  })

  it('ignores cookies that are not the session cookie', () => {
    const headers = [
      'theme=dark; Path=/',
      'neon-auth.csrf=abc123; Path=/',
      REAL_SET_COOKIE,
    ]
    expect(findSessionCookie(headers)?.name).toBe(AUTH_SESSION_COOKIE_NAME)
  })

  it('prefers the __Secure- variant when the service sets both', () => {
    const unsafe = 'neon-auth.session_token=plain.valsig; Path=/; HttpOnly'
    expect(findSessionCookie([unsafe, REAL_SET_COOKIE])?.name).toBe(AUTH_SESSION_COOKIE_NAME)
    expect(findSessionCookie([REAL_SET_COOKIE, unsafe])?.name).toBe(AUTH_SESSION_COOKIE_NAME)
  })

  it('follows a service-side rename instead of losing every session', () => {
    // Renamed brand: the suffix rule still finds it, which is the whole point of
    // matching on `.session_token` rather than the full name.
    const renamed = '__Secure-neon-invoice.session_token=abc.def; Path=/; HttpOnly'
    expect(findSessionCookie([renamed])).toEqual({
      name: '__Secure-neon-invoice.session_token',
      value: 'abc.def',
    })
  })

  it('returns null when nothing matches', () => {
    expect(findSessionCookie([])).toBeNull()
    expect(findSessionCookie(['theme=dark; Path=/'])).toBeNull()
    // A deleted cookie: empty value is not a usable token.
    expect(findSessionCookie(['__Secure-neon-auth.session_token=; Max-Age=0'])).toBeNull()
    expect(findSessionCookie(['=orphan; Path=/'])).toBeNull()
  })
})

describe('readCookie', () => {
  it('finds our cookie among others', () => {
    const header = `theme=dark; ${SESSION_COOKIE}=tok.sig; other=1`
    expect(readCookie(header, SESSION_COOKIE)).toBe('tok.sig')
  })

  it('matches the name exactly, never as a prefix', () => {
    // A cookie planted at another path with a longer name must not stand in for
    // ours.
    const header = 'invoice_session_old=attacker.tok'
    expect(readCookie(header, SESSION_COOKIE)).toBeNull()
  })

  it('treats an empty value as absent', () => {
    expect(readCookie('invoice_session=; theme=dark', SESSION_COOKIE)).toBeNull()
    expect(readCookie('invoice_session=', SESSION_COOKIE)).toBeNull()
  })

  it('handles no header at all', () => {
    expect(readCookie(null, SESSION_COOKIE)).toBeNull()
    expect(readCookie(undefined, SESSION_COOKIE)).toBeNull()
    expect(readCookie('', SESSION_COOKIE)).toBeNull()
  })

  it('keeps url-encoded values intact', () => {
    const value = 'tok.vlmjMLiG%2BnFJ%2FmU%3D'
    expect(readCookie(`invoice_session=${value}`, SESSION_COOKIE)).toBe(value)
  })
})

describe('looksLikeSessionToken', () => {
  it('accepts the observed shape', () => {
    expect(looksLikeSessionToken('lvkh42pTredZg1sxcG8lc3SEhjAv6jj8.vlmjML%2BnmU%3D')).toBe(true)
  })

  it('rejects what the service would reject anyway', () => {
    // No dot: this is the bare body token, which the session endpoint refuses.
    expect(looksLikeSessionToken('lvkh42pTredZg1sxcG8lc3SEhjAv6jj8')).toBe(false)
    expect(looksLikeSessionToken('short.a')).toBe(false)
    expect(looksLikeSessionToken('')).toBe(false)
    expect(looksLikeSessionToken(null)).toBe(false)
  })

  it('rejects a value carrying whitespace or header syntax', () => {
    expect(looksLikeSessionToken('tok.sig; Path=/')).toBe(false)
    expect(looksLikeSessionToken('tok.sig\r\nSet-Cookie: x=y')).toBe(false)
  })
})

describe('the Set-Cookie we issue', () => {
  it('is HttpOnly, SameSite=Lax, and scoped to the site', () => {
    const header = sessionCookieHeader('tok.sig', { maxAge: 604800, secure: true })
    expect(header).toContain(`${SESSION_COOKIE}=tok.sig`)
    expect(header).toContain('HttpOnly')
    expect(header).toContain('SameSite=Lax')
    expect(header).toContain('Path=/')
    expect(header).toContain('Max-Age=604800')
    expect(header).toContain('Secure')
  })

  it('drops Secure on loopback so local sign-in works', () => {
    expect(sessionCookieHeader('tok.sig', { maxAge: 60, secure: false })).not.toContain('Secure')
  })

  it('clears with both an empty value and Max-Age=0', () => {
    const header = clearedSessionCookieHeader({ secure: true })
    // Either alone is ignored by some clients, so both are sent.
    expect(header).toContain(`${SESSION_COOKIE}=;`)
    expect(header).toContain('Max-Age=0')
  })
})

describe('the cookie name learnt from the service', () => {
  it('starts at the observed default', () => {
    expect(getSessionCookieName()).toBe(AUTH_SESSION_COOKIE_NAME)
  })

  it('adapts, loudly, when the service renames it', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    noteSessionCookieName('__Secure-neon-invoice.session_token')
    expect(getSessionCookieName()).toBe('__Secure-neon-invoice.session_token')
    expect(warn).toHaveBeenCalledOnce()

    // Repeating the same name is not news.
    noteSessionCookieName('__Secure-neon-invoice.session_token')
    expect(warn).toHaveBeenCalledOnce()
  })

  it('says nothing when the name is unchanged', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    noteSessionCookieName(AUTH_SESSION_COOKIE_NAME)
    expect(warn).not.toHaveBeenCalled()
  })
})
