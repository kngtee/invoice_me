import { sql } from 'drizzle-orm'
import { NextResponse } from 'next/server'
import { getAppDb } from '@/db/client'

/**
 * Liveness for the deployment, not for the tenant.
 *
 * Runs `select 1` as the app role: if the pool, the TLS settings or the role
 * password are wrong, this fails. It touches no tenant table, so it needs no
 * tenant context and leaks nothing.
 */

export const dynamic = 'force-dynamic'

export async function GET() {
  const startedAt = Date.now()

  try {
    await getAppDb().execute(sql`select 1`)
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
