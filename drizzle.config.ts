import { defineConfig } from 'drizzle-kit'
import { connectionString } from './src/db/config'

export default defineConfig({
  dialect: 'postgresql',
  // Explicit file list: index.ts only re-exports, and globbing it alongside
  // its sources makes drizzle-kit see each table twice.
  schema: [
    './src/db/schema/enums.ts',
    './src/db/schema/tenancy.ts',
    './src/db/schema/banking.ts',
    './src/db/schema/admin.ts',
    './src/db/schema/storage.ts',
    './src/db/schema/customers.ts',
    './src/db/schema/invoices.ts',
    './src/db/schema/expenses.ts',
    './src/db/schema/ops.ts',
  ],
  out: './drizzle',
  verbose: true,
  dbCredentials: {
    // The owner role, resolved the same way the runtime resolves it: Neon's URL
    // with the per-role credentials swapped in.
    url: connectionString('owner'),
  },
})
