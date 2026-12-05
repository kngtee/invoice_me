import { afterEach, describe, expect, it, vi } from 'vitest'
import { NeonManagementError, deleteAuthUser } from '../src/auth/neon-management'

/**
 * One call, and the half of it that matters is how a failure reads: `auth:e2e` runs
 * this in a `finally`, so it must never mistake "already gone" for an error and must
 * never swallow a real refusal.
 */

const config = { apiKey: 'test-key', projectId: 'test-project', branchId: 'test-branch' }

function stubFetch(status: number): ReturnType<typeof vi.fn> {
  const response = {
    ok: status >= 200 && status < 300,
    status,
    text: async () => '{"message":"detail"}',
  }
  const spy = vi.fn(async () => response as unknown as Response)
  vi.stubGlobal('fetch', spy)
  return spy
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('deleteAuthUser', () => {
  it('addresses the project, branch and user', async () => {
    const spy = stubFetch(204)
    await deleteAuthUser('user 1', config)

    expect(String(spy.mock.calls[0]?.[0])).toBe(
      'https://console.neon.tech/api/v2/projects/test-project/branches/test-branch/auth/users/user%201',
    )
    expect((spy.mock.calls[0]?.[1] as RequestInit).method).toBe('DELETE')
  })

  it('treats an already-missing account as done', async () => {
    stubFetch(404)
    await expect(deleteAuthUser('user-1', config)).resolves.toBeUndefined()
  })

  it('raises on a refusal, carrying the status', async () => {
    stubFetch(403)
    const error = await deleteAuthUser('user-1', config).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(NeonManagementError)
    expect((error as NeonManagementError).status).toBe(403)
  })

  it('reports an unreachable API without leaking the key', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new Error('ECONNREFUSED'))))
    const error = await deleteAuthUser('user-1', config).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(NeonManagementError)
    expect((error as Error).message).not.toContain('test-key')
  })
})
