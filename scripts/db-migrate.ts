import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { getMigrationDb, closeDbPools } from '../src/db/client'
import { loadEnvFile } from '../src/db/env'

loadEnvFile()

/**
 * Structure only. RLS policies are not drizzle-kit's business — they need
 * FORCE ROW LEVEL SECURITY and role grants that drizzle-kit cannot express, so
 * they live in scripts/db-rls.ts and run immediately after this.
 *
 * Full setup: npm run db:setup
 */
try {
  await migrate(getMigrationDb(), { migrationsFolder: './drizzle' })
  console.log('migrations applied')
  console.log('next: npm run db:rls:apply   (tenant isolation policies)')
} finally {
  await closeDbPools()
}
