import { afterEach, describe, expect, it } from 'vitest'
import { neonAuthConfig } from '../src/auth/config'

const saved = {
  base: process.env.NEON_AUTH_BASE_URL,
  jwks: process.env.NEON_AUTH_JWKS_URL,
}

function setEnv(base: string | undefined, jwks: string | undefined): void {
  if (base === undefined) delete process.env.NEON_AUTH_BASE_URL
  else process.env.NEON_AUTH_BASE_URL = base
  if (jwks === undefined) delete process.env.NEON_AUTH_JWKS_URL
  else process.env.NEON_AUTH_JWKS_URL = jwks
}

afterEach(() => {
  setEnv(saved.base, saved.jwks)
})

describe('neonAuthConfig', () => {
  it('returns both endpoints, without a trailing slash', () => {
    setEnv('https://auth.example.neon.tech/', 'https://auth.example.neon.tech/.well-known/jwks.json')
    expect(neonAuthConfig()).toEqual({
      baseUrl: 'https://auth.example.neon.tech',
      jwksUrl: 'https://auth.example.neon.tech/.well-known/jwks.json',
    })
  })

  it('refuses to start without the auth service configured', () => {
    setEnv(undefined, 'https://auth.example.neon.tech/.well-known/jwks.json')
    expect(() => neonAuthConfig()).toThrow(/NEON_AUTH_BASE_URL/)
  })

  it('refuses plain http anywhere but localhost', () => {
    // Tokens are sent to this host and keys fetched from it; http makes both
    // forgeable on a shared network.
    setEnv('http://auth.example.neon.tech', 'https://auth.example.neon.tech/.well-known/jwks.json')
    expect(() => neonAuthConfig()).toThrow(/https/)
  })

  it('allows http on localhost for local development', () => {
    setEnv('http://localhost:5431', 'http://localhost:5431/.well-known/jwks.json')
    expect(neonAuthConfig().baseUrl).toBe('http://localhost:5431')
  })

  it('rejects a value that is not a URL', () => {
    setEnv('not-a-url', 'https://auth.example.neon.tech/.well-known/jwks.json')
    expect(() => neonAuthConfig()).toThrow(/not a valid URL/)
  })
})
