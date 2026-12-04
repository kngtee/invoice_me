import { defineConfig, globalIgnores } from 'eslint/config'
import nextVitals from 'eslint-config-next/core-web-vitals'
import nextTs from 'eslint-config-next/typescript'

/**
 * The one rule this file exists for is the last block: raw database access is
 * banned outside src/db.
 *
 * Tenant isolation is enforced by RLS, and RLS only applies inside a transaction
 * whose settings have been set by withTenant/withUser. A query through the raw
 * client has no tenant context, so it either raises or — worse, on a backend
 * that still holds a stale setting from a previous request — reads whatever that
 * setting pointed at. That is the shape of a cross-tenant leak, and it is the
 * one mistake in this codebase that is not caught by tests, types or review.
 */

/**
 * Where the raw client may be reached from.
 *
 * scripts/** is exempt on purpose: the operational scripts span all three roles
 * by design (db-migrate needs the migration role, db-proof must drive the app and
 * platform roles directly to prove the policies behave). They run on an operator's
 * machine, not in a request, and they are the tools that verify the rule holds.
 */
const RAW_CLIENT_ALLOWED = ['src/db/**', 'scripts/**']

export default defineConfig([
  ...nextVitals,
  ...nextTs,

  globalIgnores([
    '.next/**',
    'out/**',
    'build/**',
    'next-env.d.ts',
    // Generated: policies are produced from the registries by `npm run db:rls`.
    'drizzle/**',
  ]),

  {
    files: ['**/*.{ts,tsx,mjs}'],
    ignores: RAW_CLIENT_ALLOWED,
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@/db/client',
              message:
                'Raw database access is banned outside src/db. Use withTenant(businessId, fn) or withUser(userId, fn) from @/db/tenant/client: those set the transaction-local settings RLS keys on, and a query without them has no tenant context.',
            },
            {
              name: '@/db/tenant/client',
              importNames: ['withPlatform'],
              message:
                'withPlatform bypasses RLS. It is reserved for audited cross-tenant paths (the webhook resolution in that same module, and operational scripts). Request handlers must use withTenant.',
            },
          ],
          patterns: [
            {
              // Catches relative escapes as well as the alias: ../db/client,
              // ../../src/db/client. Note it does not match @/db/tenant/client.
              group: ['**/db/client'],
              message:
                'Raw database access is banned outside src/db. Use withTenant(businessId, fn) or withUser(userId, fn) from @/db/tenant/client so RLS applies.',
            },
          ],
        },
      ],
    },
  },
])
