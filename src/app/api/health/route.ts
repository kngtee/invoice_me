import { NextResponse } from 'next/server'
import { pingDatabase } from '@/db/health'

/**
 * Liveness for the deployment, not for the tenant.
 *
 * Runs `select 1` as the app role: if the pool, the TLS settings or the role
 * password are wrong, this fails. It touches no tenant table, so it needs no
 * tenant context and leaks nothing. The query itself lives in src/db, because
 * app code is not allowed to reach for the raw client — see eslint.config.mjs.
 */

export const dynamic = 'force-dynamic'

export async function GET() {
  const startedAt = Date.now()

  try {
    await pingDatabase()
    return NextResponse.json({
      status: 'ok',
      database: { connected: true, latencyMs: Date.now() - startedAt },
    })
  } catch (error) {
    return NextResponse.json(
      {
        status: 'error',
        database: {
          connected: false,
          latencyMs: Date.now() - startedAt,
          error: (error as Error).message,
        },
      },
      { status: 503 },
    )
  }
}
