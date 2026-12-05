import { closeDbPools } from '../src/db/client'
import { loadEnvFile } from '../src/db/env'
import { paystackConfig } from '../src/payments/config'
import { reconcilePayments } from '../src/payments/reconcile'

loadEnvFile()

/**
 * Replays webhook events that were recorded but never finished processing.
 *
 * Run it on a schedule (a cron on the deployment, or `npm run payments:reconcile` from a
 * job runner) and after any incident that dropped requests. It re-verifies each
 * reference with Paystack, so it records only what the webhook would have recorded, and
 * it writes its outcome back to the event row — running it twice is harmless.
 *
 * Exit code 1 when anything failed, so a CI or cron wrapper notices.
 */

const { secretKey, baseUrl } = paystackConfig()
if (!secretKey) {
  console.error('PAYSTACK_SECRET_KEY is not set; nothing to reconcile against.')
  process.exitCode = 1
} else {
  try {
    const limitArg = process.argv.find((arg) => arg.startsWith('--limit='))
    const limit = limitArg ? Number(limitArg.split('=')[1]) : undefined

    const summary = await reconcilePayments({
      secretKey,
      paystackBaseUrl: baseUrl ?? undefined,
      limit: Number.isFinite(limit) && limit && limit > 0 ? limit : undefined,
    })

    for (const detail of summary.details) {
      console.log(
        `  ${detail.eventId}  ${detail.type}  ${detail.outcome}${detail.reason ? `  (${detail.reason})` : ''}`,
      )
    }

    console.log(
      `examined ${summary.examined}: credited ${summary.credited}, duplicate ${summary.duplicate}, ` +
        `unresolved ${summary.unresolved}, mismatch ${summary.mismatch}, ignored ${summary.ignored}, ` +
        `failed ${summary.failed}`,
    )

    if (summary.failed > 0) process.exitCode = 1
  } catch (error) {
    console.error('reconciliation failed:', (error as Error).message)
    process.exitCode = 1
  } finally {
    await closeDbPools()
  }
}
