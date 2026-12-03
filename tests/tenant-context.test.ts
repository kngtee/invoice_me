import { describe, expect, it } from 'vitest'
import { assertTenantId, assertUserId, TenantContextError } from '../src/db/tenant/client'

describe('assertTenantId', () => {
  const valid = '3f2a9c1e-8b4d-4c6a-9e1f-2b3c4d5e6f70'

  it('accepts a uuid', () => {
    expect(assertTenantId(valid)).toBe(valid)
    expect(assertTenantId(valid.toUpperCase())).toBe(valid.toUpperCase())
  })

  it.each([
    ['empty', ''],
    ['not a uuid', 'tenant-a'],
    ['partial', '3f2a9c1e'],
    ['sql', "' or 1=1 --"],
    ['number', 42],
    ['null', null],
    ['undefined', undefined],
    ['object', { id: valid }],
  ])('rejects %s', (_label, value) => {
    expect(() => assertTenantId(value)).toThrow(TenantContextError)
  })

  it('throws a distinguishable error type', () => {
    try {
      assertTenantId('nope')
      expect.unreachable()
    } catch (error) {
      expect(error).toBeInstanceOf(TenantContextError)
      expect((error as Error).name).toBe('TenantContextError')
    }
  })
})

describe('assertUserId', () => {
  const valid = '3f2a9c1e-8b4d-4c6a-9e1f-2b3c4d5e6f70'

  it('accepts a uuid', () => {
    expect(assertUserId(valid)).toBe(valid)
  })

  it.each([
    ['empty', ''],
    ['not a uuid', 'user-a'],
    ['partial', '3f2a9c1e'],
    ['sql', "' or 1=1 --"],
    ['number', 42],
    ['null', null],
    ['undefined', undefined],
    ['object', { id: valid }],
  ])('rejects %s', (_label, value) => {
    expect(() => assertUserId(value)).toThrow(TenantContextError)
  })

  it('names the user id, not the tenant id, in its error', () => {
    // The two settings fail for different reasons; a shared message would hide
    // which context is missing.
    expect(() => assertUserId('nope')).toThrow(/Invalid user id/)
    expect(() => assertTenantId('nope')).toThrow(/Invalid tenant id/)
  })
})
