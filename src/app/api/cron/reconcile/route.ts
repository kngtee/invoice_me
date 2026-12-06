import { NextResponse } from 'next/server'
import { paystackConfig } from '@/payments/config'
import { reconcilePayments } from '@/payments/reconcile'

/**
 * Triggered by an external scheduler (brewkeg-pro Cron, GitHub Actions, etc.) on a
 * schedule — typically once a day. No browser session required; the request is
 * authenticated by a shared secret in the Authorization header so that only the
 * scheduler can call it.
 *
 * Set CRON_SECRET in your environment and configure your scheduler to send:
 *   Authorization: Bearer <CRON_SECRET>
 *
 * The endpoint returns 200 with a JSON summary on success, or 503 if the reconcile
 * run failed — so the scheduler knows whether to alert.
 */

export const runtime = 'nodejs'

function isAuthorised(request: Request): boolean {
  const secret = process.env.CRON_SECRET
  if (!secret) return false
  const header = request.headers.get('authorization')
  return header === `Bearer ${secret}`
}

export async function GET(request: Request): Promise<NextResponse> {
  if (!isAuthorised(request)) {
    return NextResponse.json({ error: 'unauthorised' }, { status: 401 })
  }

  try {
    const summary = await reconcilePayments({ secretKey: paystackConfig().secretKey })
    const status = summary.failed > 0 ? 503 : 200
    return NextResponse.json(summary, { status })
  } catch (err) {
    console.error('cron reconcile error', err)
    return NextResponse.json({ error: 'reconcile_failed' }, { status: 503 })
  }
}