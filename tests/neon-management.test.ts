import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  NeonManagementError,
  createAuthUser,
  deleteAuthUser,
  readSignUpPolicy,
  setSignUpDisabled,
  type NeonManagementConfig,
} from '../src/auth/neon-management'

/**
 * The Management API is a second, undocumented-by-us surface, and the rest of the
 * app's sign-up reasoning rests on it. Its response shape is the fragile part:
 * inspect it as `{email_and_password: {...}}` and every flag reads as `false`, which
 * silently reports "sign-up is open" regardless of the truth. The live API returns
 * the fields flat, so these tests pin both the shape and the parsing.
 */

const config: NeonManagementConfig = {
  apiKey: 'test-key',
  projectId: 'test-project',
  branchId: 'test-branch',
}

/** The real payload, copied from a live GET on 2026-12-05. */
const LIVE_POLICY = {
  enabled: true,
  email_verification_method: 'otp',
  require_email_verification: false,
  auto_sign_in_after_verification: true,
  send_verification_email_on_sign_up: false,
  send_verification_email_on_sign_in: false,
  disable_sign_up: false,
  revoke_sessions_on_password_reset: false,
}

function stubFetch(status: number, body: unknown): ReturnType<typeof vi.fn> {
  const response = {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
    json: async () => body,
  }
  const spy = vi.fn(async () => response as unknown as Response)
  vi.stubGlobal('fetch', spy)
  return spy
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('readSignUpPolicy', () => {
  it('parses the flat response shape the live API actually returns', async () => {
    stubFetch(200, LIVE_POLICY)
    const policy = await readSignUpPolicy(config)

    expect(policy.enabled).toBe(true)
    expect(policy.disableSignUp).toBe(false)
    expect(policy.disableSignIn).toBe(false)
    expect(policy.emailVerificationMethod).toBe('otp')
    expect(policy.requireEmailVerification).toBe(false)
  })

  it('reports a closed sign-up as closed', async () => {
    stubFetch(200, { ...LIVE_POLICY, disable_sign_up: true })
    const policy = await readSignUpPolicy(config)

    expect(policy.disableSignUp).toBe(true)
  })

  it('cannot be fooled into reading "open" from an unknown body', async () => {
    // A shape change must not look like a permissive default.
    stubFetch(200, {})
    const policy = await readSignUpPolicy(config)

    expect(policy.enabled).toBe(false)
    expect(policy.emailVerificationMethod).toBe(null)
  })

  it('addresses the project and branch in the path', async () => {
    const spy = stubFetch(200, LIVE_POLICY)
    await readSignUpPolicy(config)

    const url = String(spy.mock.calls[0]?.[0])
    expect(url).toContain('/projects/test-project/branches/test-branch/auth/email_and_password')
    expect(url.startsWith('https://console.neon.tech/')).toBe(true)
  })

  it('raises rather than guessing when the call fails', async () => {
    stubFetch(403, { message: 'nope' })
    await expect(readSignUpPolicy(config)).rejects.toBeInstanceOf(NeonManagementError)
  })
})

describe('setSignUpDisabled', () => {
  it('sends disable_sign_up and returns the resulting policy', async () => {
    const spy = stubFetch(200, { ...LIVE_POLICY, disable_sign_up: true })
    const policy = await setSignUpDisabled(true, config)

    expect(policy.disableSignUp).toBe(true)
    const body = JSON.parse(String((spy.mock.calls[0]?.[1] as RequestInit).body))
    expect(body).toEqual({ disable_sign_up: true })
  })
})

describe('createAuthUser', () => {
  it('returns the id and sends only email and name', async () => {
    const spy = stubFetch(201, { id: 'user-1' })
    const id = await createAuthUser({ email: 'a@example.test', name: 'A' }, config)

    expect(id).toBe('user-1')
    const body = JSON.parse(String((spy.mock.calls[0]?.[1] as RequestInit).body))
    // No password: the endpoint ignores it, so sending one would be a lie.
    expect(body).toEqual({ email: 'a@example.test', name: 'A' })
  })

  it('turns a duplicate address into a readable conflict', async () => {
    stubFetch(400, { message: 'request failed' })
    await expect(createAuthUser({ email: 'a@example.test', name: 'A' }, config)).rejects.toThrow(
      /already has an account/,
    )
  })

  it('refuses a response with no id', async () => {
    stubFetch(201, {})
    await expect(createAuthUser({ email: 'a@example.test', name: 'A' }, config)).rejects.toThrow(
      NeonManagementError,
    )
  })
})

describe('deleteAuthUser', () => {
  it('treats an already-missing account as done', async () => {
    stubFetch(404, { message: 'not found' })
    await expect(deleteAuthUser('user-1', config)).resolves.toBeUndefined()
  })

  it('raises on a refusal', async () => {
    stubFetch(500, { message: 'boom' })
    await expect(deleteAuthUser('user-1', config)).rejects.toBeInstanceOf(NeonManagementError)
  })
})
