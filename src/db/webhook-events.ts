import { and, asc, eq, isNull } from 'drizzle-orm'
import { getPlatformDb } from './client'
import { webhookEvents } from './schema'

/**
 * The `webhook_events` audit trail — the one table the request path touches without a
 * tenant, and therefore the one table that belongs behind this file.
 *
 * `webhook_events` is registered in GLOBAL_TABLES: no RLS predicate can be written for
 * it, because the whole point of the row is that it may exist *before* the tenant is
 * known, and may never resolve to one at all (an unknown reference is exactly the case
 * an operator needs to see). The app role is revoked from it; only the platform role
 * reads and writes here.
 *
 * The lint rule that bans `@/db/client` outside `src/db/**` is what keeps this narrow.
 * The route above cannot reach the platform connection directly, so every unauthenticated
 * write it can perform is one of the three functions below.
 */

export interface WebhookEventInput {
  provider: string
  eventId: string
  type: string
  payload: Record<string, unknown>
  /** The exact bytes the provider signed; JSONB cannot prove a signature. */
  rawBody: string
}

/**
 * Records the delivery, or reports it as already seen.
 *
 * `(provider, event_id)` is unique, so a provider's retry collides rather than
 * duplicating, and an empty result is how the caller learns it has already handled
 * this event.
 */
export async function recordWebhookEvent(input: WebhookEventInput): Promise<boolean> {
  const inserted = await getPlatformDb()
    .insert(webhookEvents)
    .values({
      provider: input.provider,
      eventId: input.eventId,
      type: input.type,
      payload: input.payload,
      rawBody: input.rawBody,
    })
    .onConflictDoNothing({ target: webhookEvents.eventId })
    .returning({ id: webhookEvents.id })

  return inserted.length > 0
}

/**
 * Events that were recorded but never finished processing, oldest first.
 *
 * A row is left unprocessed when our side failed — the provider's verify call timed out,
 * the database refused the update. Those are the events that may describe money we have
 * not recorded, which is the only failure in this system that costs a customer a
 * payment. Reconciliation reads them (see `src/payments/reconcile.ts`) and replays them
 * through the same settle path the webhook uses, so a fix is retried rather than re-made
 * by hand.
 *
 * The partial index `webhook_events_unprocessed_idx` is what this query rides on.
 */
export async function listUnprocessedWebhookEvents(
  limit = 100,
): Promise<Array<{ eventId: string; type: string; payload: Record<string, unknown>; receivedAt: Date }>> {
  const rows = await getPlatformDb()
    .select({
      eventId: webhookEvents.eventId,
      type: webhookEvents.type,
      payload: webhookEvents.payload,
      receivedAt: webhookEvents.receivedAt,
    })
    .from(webhookEvents)
    .where(and(eq(webhookEvents.provider, 'paystack'), isNull(webhookEvents.processedAt)))
    .orderBy(asc(webhookEvents.receivedAt))
    .limit(limit)

  return rows.map((row) => ({ ...row, payload: row.payload as Record<string, unknown> }))
}

/**
 * Marks an event processed, with the tenant it belonged to if one was found, and the
 * reason if it was not credited.
 *
 * Never throws: by the time this runs the money is already recorded, and failing the
 * request over a bookkeeping write would make the provider redeliver a payment that has
 * been settled. An event left unprocessed is picked up by reconciliation, which reads
 * `received_at`.
 */
export async function markWebhookEventProcessed(
  provider: string,
  eventId: string,
  outcome: { businessId: string | null; error: string | null },
): Promise<void> {
  try {
    await getPlatformDb()
      .update(webhookEvents)
      .set({
        businessId: outcome.businessId,
        processedAt: new Date(),
        error: outcome.error,
      })
      .where(and(eq(webhookEvents.provider, provider), eq(webhookEvents.eventId, eventId)))
  } catch {
    // Deliberately swallowed; see the doc comment.
  }
}
