import { quoteIdent, quoteLiteral } from './tenant/rls'
import type { RoleNames } from './config'

export interface RolePasswords {
  owner: string
  app: string
  platform: string
}

/**
 * Role bootstrap. Runs as a role that can manage roles and already has
 * BYPASSRLS — on Neon that is `neondb_owner`, which is not a superuser but does
 * hold both attributes. The whole point is that the three roles are genuinely
 * different: collapse them into one privileged identity and every RLS policy in
 * the database becomes decorative.
 *
 *   owner    — owns the tables, runs migrations and the RLS DDL.
 *              NOBYPASSRLS, so FORCE ROW LEVEL SECURITY applies to it too.
 *   app      — serves tenant traffic. NOBYPASSRLS. Never runs DDL.
 *   platform — BYPASSRLS. Audited internal jobs only (purge, backup,
 *              cross-tenant reconciliation, support reads).
 *
 * NOSUPERUSER is deliberately absent from the ALTER statements: PostgreSQL only
 * lets a superuser set it, so a non-superuser bootstrap role (every managed
 * provider) fails the entire script on it. CREATE ROLE already defaults to
 * NOSUPERUSER, and `db:check` asserts no role is a superuser rather than
 * silently "correcting" one.
 */
export function buildBootstrapRolesSql(names: RoleNames, passwords: RolePasswords): string {
  const owner = quoteIdent(names.owner)
  const app = quoteIdent(names.app)
  const platform = quoteIdent(names.platform)

  return [
    '-- ============================================================================',
    '-- Database roles',
    '--',
    '-- GENERATED FILE. Do not edit by hand. Source: src/db/roles.ts',
    '-- Run as a superuser: npm run db:roles',
    '-- Safe to re-run.',
    '-- ============================================================================',
    '',
    'DO $$',
    'BEGIN',
    `  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = ${quoteLiteral(names.owner)}) THEN`,
    `    CREATE ROLE ${owner} NOLOGIN;`,
    '  END IF;',
    `  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = ${quoteLiteral(names.app)}) THEN`,
    `    CREATE ROLE ${app} NOLOGIN;`,
    '  END IF;',
    `  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = ${quoteLiteral(names.platform)}) THEN`,
    `    CREATE ROLE ${platform} NOLOGIN;`,
    '  END IF;',
    'END $$;',
    '',
    '-- Attributes are re-asserted on every run, so a role created by hand with',
    '-- the wrong flags is corrected rather than trusted. NOSUPERUSER is not',
    '-- listed: only a superuser may set it, and a managed provider does not',
    '-- give you one. See db:check for the assertion that replaces it.',
    `ALTER ROLE ${owner} WITH LOGIN NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD ${quoteLiteral(passwords.owner)};`,
    `ALTER ROLE ${app} WITH LOGIN NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD ${quoteLiteral(passwords.app)};`,
    `ALTER ROLE ${platform} WITH LOGIN BYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD ${quoteLiteral(passwords.platform)};`,
    '',
    '-- Server-side safety nets. A tenant leaked into a long-lived transaction,',
    '-- or a query that forgot its tenant filter, dies here instead of holding a',
    '-- connection open.',
    `ALTER ROLE ${app} SET statement_timeout = '30s';`,
    `ALTER ROLE ${app} SET lock_timeout = '5s';`,
    `ALTER ROLE ${app} SET idle_in_transaction_session_timeout = '15s';`,
    `ALTER ROLE ${platform} SET statement_timeout = '300s';`,
    `ALTER ROLE ${platform} SET idle_in_transaction_session_timeout = '60s';`,
    '',
    '-- The owner needs CREATE to run migrations; the others only need USAGE.',
    `GRANT USAGE, CREATE ON SCHEMA public TO ${owner};`,
    `GRANT USAGE ON SCHEMA public TO ${app}, ${platform};`,
    '',
    '-- Drizzle creates its own bookkeeping schema on first migrate. Without this,',
    '-- the migration role fails on a fresh database before it runs a single',
    '-- migration. current_database() keeps this script portable.',
    'DO $$',
    'BEGIN',
    `  EXECUTE format('GRANT CREATE ON DATABASE %I TO %I', current_database(), ${quoteLiteral(names.owner)});`,
    'END $$;',
    '',
    '-- Object privileges for everything that already exists. The RLS step also',
    '-- sets default privileges so tables created by later migrations are covered.',
    `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${app};`,
    `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${platform};`,
    '',
  ].join('\n')
}
