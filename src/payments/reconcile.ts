import { listUnprocessedWebhookEvents, markWebhookEventProcessed } from '../db/webhook-events'
import { settleWebhookTransaction } from './settle'

/**
 * The safety net under the webhook.
 *
 * Paystack delivers at least once, but nothing guarantees it delivers successfully. If
 * our route 500s — or the process dies mid-request — the event row survives with
 * `processed_at` null, and nothing else ever looks at it again. That is a customer who
 * paid and an invoice that still says unpaid: the worst failure this system can have,
 * because the business chases someone who has already paid.
 *
 * So reconciliation is deliberately dumb: take the events we recorded but never
 * finished, and run them through the *same* settle path the webhook uses. It re-verifies
 * each reference against Paystack rather than trusting the stored payload, which means a
 * replayed event gets the same three checks as the original delivery and cannot record
 * anything the webhook would have refused.
 *
 * Every outcome is written back to the event row, so a second run does not retry what
 * has already been decided. It is safe to run as often as you like.
 */

export interface ReconcileSummary {
  examined: number
  /** Money recorded on this run. */
  credited: number
  /** Already recorded by the time this ran — the common case for a late retry. */
  duplicate: number
  /** Reference we cannot place, or a transaction Paystack no longer has. */
  unresolved: number
  /** Settled, but not for the right tenant, or not for the amount we asked. */
  mismatch: number
  /** Non-charge events, recorded and closed. */
  ignored: number
  /** Our own failures this run; the event stays unprocessed for the next run. */
  failed: number
  /** Event rows that were resolved and written back with a note. */
  details: Array<{ eventId: string; type: string; outcome: string; reason?: string }>
}

export interface ReconcileOptions {
  secretKey: string
  paystackBaseUrl?: string
  /** How many unprocessed events to take in one run. */
  limit?: number
}

export async function reconcilePayments(options: ReconcileOptions): Promise<ReconcileSummary> {
  const events = await listUnprocessedWebhookEvents(options.limit ?? 100)

  const summary: ReconcileSummary = {
    examined: events.length,
    credited: 0,
    duplicate: 0,
    unresolved: 0,
    mismatch: 0,
    ignored: 0,
    failed: 0,
    details: [],
  }

  for (const event of events) {
    const reference =
      typeof event.payload?.data === 'object' &&
      event.payload.data !== null &&
      typeof (event.payload.data as { reference?: unknown }).reference === 'string'
        ? ((event.payload.data as { reference: string }).reference ?? null)
        : null

    if (event.type !== 'charge.success' || !reference) {
      await markWebhookEventProcessed('paystack', event.eventId, {
        businessId: null,
        error: `ignored: ${event.type}`,
      })
      summary.ignored += 1
      summary.details.push({ eventId: event.eventId, type: event.type, outcome: 'ignored' })
      continue
    }

    try {
      const result = await settleWebhookTransaction(reference, {
        secretKey: options.secretKey,
        paystackBaseUrl: options.paystackBaseUrl,
      })

      const settled = result.outcome === 'credited' || result.outcome === 'duplicate'
      await markWebhookEventProcessed('paystack', event.eventId, {
        businessId: result.businessId ?? null,
        error: settled ? null : (result.reason ?? result.outcome),
      })

      if (result.outcome === 'credited') summary.credited += 1
      else if (result.outcome === 'duplicate') summary.duplicate += 1
      else if (result.outcome === 'mismatch') summary.mismatch += 1
      else summary.unresolved += 1

      summary.details.push({
        eventId: event.eventId,
        type: event.type,
        outcome: result.outcome,
        reason: result.reason,
      })
    } catch (error) {
      // Left unprocessed on purpose: a transient failure should be retried on the next
      // run, not written off. The row is the queue.
      summary.failed += 1
      summary.details.push({
        eventId: event.eventId,
        type: event.type,
        outcome: 'failed',
        reason: (error as Error).message,
      })
    }
  }

  return summary
}
