import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { newPaymentReference, verifyWebhookSignature } from '../src/payments/paystack'

/**
 * The webhook's only credential is the signature, so this is the one check in the
 * payment path that has to be exactly right: it is what tells a real delivery from a
 * stranger with a curl command. It is also the one that is easy to get subtly wrong —
 * sign the raw bytes, not a re-serialisation, and compare without leaking the answer
 * through timing.
 */

const SECRET = 'sk_test_webhook_secret'

function sign(body: string, secret = SECRET): string {
  return createHmac('sha512', secret).update(body, 'utf8').digest('hex')
}

const BODY = JSON.stringify({
  event: 'charge.success',
  data: { id: 302961, reference: 'inv_abc_def', amount: 450000, currency: 'NGN', status: 'success' },
})

describe('verifyWebhookSignature', () => {
  it('accepts a signature over the exact body', () => {
    expect(verifyWebhookSignature(BODY, sign(BODY), SECRET)).toBe(true)
  })

  it('accepts the signature in either case — hex is hex', () => {
    expect(verifyWebhookSignature(BODY, sign(BODY).toUpperCase(), SECRET)).toBe(true)
  })

  it('rejects a body that was re-serialised', () => {
    // The classic mistake: JSON.parse → JSON.stringify changes key order or
    // whitespace, and the signature no longer covers what was signed.
    const reserialised = JSON.stringify(JSON.parse(BODY), null, 2)
    expect(reserialised).not.toBe(BODY)
    expect(verifyWebhookSignature(reserialised, sign(BODY), SECRET)).toBe(false)
  })

  it('rejects a signature made with a different secret', () => {
    expect(verifyWebhookSignature(BODY, sign(BODY, 'sk_test_someone_else'), SECRET)).toBe(false)
  })

  it('rejects a missing signature and a missing secret', () => {
    expect(verifyWebhookSignature(BODY, null, SECRET)).toBe(false)
    expect(verifyWebhookSignature(BODY, '', SECRET)).toBe(false)
    expect(verifyWebhookSignature(BODY, sign(BODY), '')).toBe(false)
  })

  it('rejects a signature of the wrong length without throwing', () => {
    // timingSafeEqual throws on unequal buffer lengths, so the length check must
    // come first — otherwise a short signature means a 500 instead of a 401.
    expect(verifyWebhookSignature(BODY, 'deadbeef', SECRET)).toBe(false)
  })

  it('rejects a valid signature over a mutated body', () => {
    const tampered = BODY.replace('450000', '4500')
    expect(verifyWebhookSignature(tampered, sign(BODY), SECRET)).toBe(false)
  })
})

describe('newPaymentReference', () => {
  it('is accepted by the platform resolver’s pattern', () => {
    // `resolveBusinessIdByPaymentReference` rejects anything outside this set, and a
    // reference it rejects is a payment that can never be found by the webhook.
    expect(newPaymentReference()).toMatch(/^[A-Za-z0-9_.:-]{1,128}$/)
  })

  it('does not repeat', () => {
    const seen = new Set(Array.from({ length: 500 }, () => newPaymentReference()))
    expect(seen.size).toBe(500)
  })
})
