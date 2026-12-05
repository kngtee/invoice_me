import { NextResponse } from 'next/server'
import { markWebhookEventProcessed, recordWebhookEvent } from '@/db/webhook-events'
import { paystackConfig } from '@/payments/config'
import { verifyWebhookSignature } from '@/payments/paystack'
import { settleWebhookTransaction } from '@/payments/settle'

/**
 * Paystack calls this after a transaction. Nothing about the request is trusted until
 * the signature verifies, and nothing in it is *believed* after that either — the
 * reference is re-checked against Paystack's own verify endpoint before money is
 * recorded. See `settle.ts` for the three checks and why each exists.
 *
 * The route is deliberately boring about responses:
 *
 *   - **200** for anything we have handled, including events we choose to ignore. A
 *     non-2xx makes Paystack retry, and retrying an event we will ignore forever is a
 *     slow queue of noise.
 *   - **401** for a bad or missing signature, with nothing written.
 *   - **500** only when our own side failed and a retry might genuinely help.
 *
 * Delivery is at-least-once, so every path below is safe to repeat.
 */

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/** Enough for a Paystack event; a body past this is not a real one. */
const MAX_BODY_BYTES = 256 * 1024

interface PaystackEvent {
  event?: unknown
  data?: { reference?: unknown; id?: unknown }
}

export async function POST(request: Request): Promise<NextResponse> {
  const { secretKey, baseUrl } = paystackConfig()

  // Read raw: the signature is over the exact bytes sent. Parsing first and
  // re-serialising would change whitespace and key order, and every signature would
  // stop matching.
  const rawBody = await request.text()
  if (rawBody.length > MAX_BODY_BYTES) {
    return NextResponse.json({ error: 'payload too large' }, { status: 413 })
  }

  const signature = request.headers.get('x-paystack-signature')
  if (!verifyWebhookSignature(rawBody, signature, secretKey)) {
    // Not recorded: an unsigned request is someone else's traffic, and writing it
    // would let strangers fill the audit table.
    return NextResponse.json({ error: 'invalid signature' }, { status: 401 })
  }

  let event: PaystackEvent
  try {
    event = JSON.parse(rawBody) as PaystackEvent
  } catch {
    // Signed but unreadable — Paystack would not send this, so answer as a bad
    // request rather than invite a retry of something that can never parse.
    return NextResponse.json({ error: 'malformed payload' }, { status: 400 })
  }

  const type = typeof event.event === 'string' ? event.event.slice(0, 64) : 'unknown'
  const reference = typeof event.data?.reference === 'string' ? event.data.reference : null

  // The audit row comes first, so an event we fail to process still exists somewhere
  // an operator can find it. The table is global (not tenant-scoped) on purpose: it
  // has to be writable before the tenant is known, including for events whose tenant
  // cannot be resolved at all.
  const eventId = eventIdFor(type, reference, event)
  const recorded = await recordWebhookEvent({
    provider: 'paystack',
    eventId,
    type,
    payload: event as Record<string, unknown>,
    rawBody,
  })

  if (!recorded) {
    // Already seen: Paystack is retrying something this app has. A 200 stops the
    // retry; the payment path is idempotent anyway if two deliveries raced here.
    return NextResponse.json({ received: true, duplicate: true })
  }

  // The only event type this app acts on is a successful charge. Everything else —
  // transfers, customer updates, disputes — is recorded above and left alone; the
  // reconciliation job is what makes sure no settled money went unrecorded.
  if (type !== 'charge.success' || !reference) {
    await markWebhookEventProcessed('paystack', eventId, {
      businessId: null,
      error: `ignored: ${type}`,
    })
    return NextResponse.json({ received: true, ignored: true })
  }

  try {
    const result = await settleWebhookTransaction(reference, {
      secretKey,
      paystackBaseUrl: baseUrl ?? undefined,
    })
    const settled = result.outcome === 'credited' || result.outcome === 'duplicate'
    // `credited` and `duplicate` are done. Anything else keeps a reason next to the
    // event, because "we were paid and did not record it" is the failure that matters.
    await markWebhookEventProcessed('paystack', eventId, {
      businessId: result.businessId ?? null,
      error: settled ? null : (result.reason ?? result.outcome),
    })
    return NextResponse.json({ received: true, outcome: result.outcome })
  } catch (error) {
    // Our failure, not Paystack's: return 5xx and let the retry come.
    await markWebhookEventProcessed('paystack', eventId, {
      businessId: null,
      error: (error as Error).message.slice(0, 500),
    })
    return NextResponse.json({ error: 'could not process event' }, { status: 500 })
  }
}

/**
 * One stable id per delivery of one event, so a retry collides on the unique index and
 * a *different* event never does. Paystack's `data.id` is per transaction and per
 * transfer alike, so the type prefix keeps those namespaces apart.
 */
function eventIdFor(type: string, reference: string | null, event: PaystackEvent): string {
  const dataId = event.data?.id
  if (typeof dataId === 'string' || typeof dataId === 'number') {
    return `${type}:${dataId}`.slice(0, 128)
  }
  return `${type}:${reference ?? 'unknown'}`.slice(0, 128)
}
