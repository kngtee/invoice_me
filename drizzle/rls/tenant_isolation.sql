-- ============================================================================
-- Tenant isolation policies
--
-- GENERATED FILE. Do not edit by hand.
--   source : src/db/tenant/tables.ts (TENANT_TABLES)
--   builder: src/db/tenant/rls.ts
--   command: npm run db:rls          (regenerate)
--            npm run db:rls:apply    (apply with the owner role)
--
-- Applied by the owner role, NOT by drizzle-kit: drizzle-kit has no way to
-- express FORCE ROW LEVEL SECURITY or the role grants. Run after migrations.
-- Safe to re-run: every statement is idempotent.
-- ============================================================================

-- 1. Privileges -------------------------------------------------------------
-- Object privileges and row visibility are separate concerns. RLS decides
-- WHICH ROWS; GRANT decides whether the role may touch the table at all.

GRANT USAGE ON SCHEMA "public" TO "invoice_app", "invoice_platform";
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "public" TO "invoice_app";
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "public" TO "invoice_platform";
ALTER DEFAULT PRIVILEGES IN SCHEMA "public"
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO "invoice_app", "invoice_platform";

-- 2. Row-level security -----------------------------------------------------
-- FORCE matters: without it the table owner bypasses every policy, and the
-- owner is the role that connects during migrations and maintenance.
--
-- A missing tenant context must fail loudly, never return an empty set that
-- hides the bug. Hence no missing_ok fallback, and a direct ::uuid cast:
-- whether the GUC is untouched (unrecognized configuration parameter) or
-- left as an empty string by a reused backend (invalid input syntax for
-- uuid), the statement raises instead of matching zero rows. Verified
-- against a live database by `npm run db:prove`.

-- memberships
ALTER TABLE "memberships" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "memberships" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "memberships";
CREATE POLICY tenant_isolation ON "memberships"
  AS PERMISSIVE
  FOR ALL
  TO "invoice_app"
  USING (business_id = current_setting('app.business_id')::uuid)
  WITH CHECK (business_id = current_setting('app.business_id')::uuid);

-- invitations
ALTER TABLE "invitations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "invitations" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "invitations";
CREATE POLICY tenant_isolation ON "invitations"
  AS PERMISSIVE
  FOR ALL
  TO "invoice_app"
  USING (business_id = current_setting('app.business_id')::uuid)
  WITH CHECK (business_id = current_setting('app.business_id')::uuid);

-- bank_accounts
ALTER TABLE "bank_accounts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "bank_accounts" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "bank_accounts";
CREATE POLICY tenant_isolation ON "bank_accounts"
  AS PERMISSIVE
  FOR ALL
  TO "invoice_app"
  USING (business_id = current_setting('app.business_id')::uuid)
  WITH CHECK (business_id = current_setting('app.business_id')::uuid);

-- customers
ALTER TABLE "customers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "customers" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "customers";
CREATE POLICY tenant_isolation ON "customers"
  AS PERMISSIVE
  FOR ALL
  TO "invoice_app"
  USING (business_id = current_setting('app.business_id')::uuid)
  WITH CHECK (business_id = current_setting('app.business_id')::uuid);

-- invoices
ALTER TABLE "invoices" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "invoices" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "invoices";
CREATE POLICY tenant_isolation ON "invoices"
  AS PERMISSIVE
  FOR ALL
  TO "invoice_app"
  USING (business_id = current_setting('app.business_id')::uuid)
  WITH CHECK (business_id = current_setting('app.business_id')::uuid);

-- invoice_items
ALTER TABLE "invoice_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "invoice_items" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "invoice_items";
CREATE POLICY tenant_isolation ON "invoice_items"
  AS PERMISSIVE
  FOR ALL
  TO "invoice_app"
  USING (business_id = current_setting('app.business_id')::uuid)
  WITH CHECK (business_id = current_setting('app.business_id')::uuid);

-- payment_intents
ALTER TABLE "payment_intents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payment_intents" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "payment_intents";
CREATE POLICY tenant_isolation ON "payment_intents"
  AS PERMISSIVE
  FOR ALL
  TO "invoice_app"
  USING (business_id = current_setting('app.business_id')::uuid)
  WITH CHECK (business_id = current_setting('app.business_id')::uuid);

-- payments
ALTER TABLE "payments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payments" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "payments";
CREATE POLICY tenant_isolation ON "payments"
  AS PERMISSIVE
  FOR ALL
  TO "invoice_app"
  USING (business_id = current_setting('app.business_id')::uuid)
  WITH CHECK (business_id = current_setting('app.business_id')::uuid);

-- expense_categories
ALTER TABLE "expense_categories" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "expense_categories" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "expense_categories";
CREATE POLICY tenant_isolation ON "expense_categories"
  AS PERMISSIVE
  FOR ALL
  TO "invoice_app"
  USING (business_id = current_setting('app.business_id')::uuid)
  WITH CHECK (business_id = current_setting('app.business_id')::uuid);

-- expenses
ALTER TABLE "expenses" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "expenses" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "expenses";
CREATE POLICY tenant_isolation ON "expenses"
  AS PERMISSIVE
  FOR ALL
  TO "invoice_app"
  USING (business_id = current_setting('app.business_id')::uuid)
  WITH CHECK (business_id = current_setting('app.business_id')::uuid);

-- files
ALTER TABLE "files" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "files" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "files";
CREATE POLICY tenant_isolation ON "files"
  AS PERMISSIVE
  FOR ALL
  TO "invoice_app"
  USING (business_id = current_setting('app.business_id')::uuid)
  WITH CHECK (business_id = current_setting('app.business_id')::uuid);

-- notifications
ALTER TABLE "notifications" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "notifications" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "notifications";
CREATE POLICY tenant_isolation ON "notifications"
  AS PERMISSIVE
  FOR ALL
  TO "invoice_app"
  USING (business_id = current_setting('app.business_id')::uuid)
  WITH CHECK (business_id = current_setting('app.business_id')::uuid);

-- audit_logs
ALTER TABLE "audit_logs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "audit_logs" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "audit_logs";
CREATE POLICY tenant_isolation ON "audit_logs"
  AS PERMISSIVE
  FOR ALL
  TO "invoice_app"
  USING (business_id = current_setting('app.business_id')::uuid)
  WITH CHECK (business_id = current_setting('app.business_id')::uuid);

-- subscriptions
ALTER TABLE "subscriptions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "subscriptions" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "subscriptions";
CREATE POLICY tenant_isolation ON "subscriptions"
  AS PERMISSIVE
  FOR ALL
  TO "invoice_app"
  USING (business_id = current_setting('app.business_id')::uuid)
  WITH CHECK (business_id = current_setting('app.business_id')::uuid);

-- Tenant root: a tenant may see exactly its own row -------------------------
-- Note: INSERT is refused for the app role here, by design.
-- Provisioning runs through the platform role.

-- businesses
ALTER TABLE "businesses" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "businesses" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_self ON "businesses";
CREATE POLICY tenant_self ON "businesses"
  AS PERMISSIVE
  FOR ALL
  TO "invoice_app"
  USING ("id" = current_setting('app.business_id')::uuid)
  WITH CHECK ("id" = current_setting('app.business_id')::uuid);

-- 3. Sanity ----------------------------------------------------------------
-- Verify after applying:
--   npm run db:check:live
--
-- That check asserts, for every registry table, relrowsecurity = true,
-- relforcerowsecurity = true and one tenant_isolation policy; and that the
-- app role is neither superuser nor BYPASSRLS. Either of those would make
-- every policy above decorative.
