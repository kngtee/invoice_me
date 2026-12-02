# invoice_me — database layer

Multitenant schema, tenant-scoped access and RLS tooling for the Invoice & Expense Tracker
(see `PRD.md` §5). This is the tenancy spine only: no Next.js app, no Paystack integration.

## Quick start

On Neon (managed Postgres + Auth):

```bash
npm i -g neon@latest
neon login
neon init -y --org-id <org-id> --project-id <project-id> --branch production \
  --services postgres,auth
neon deploy                   # provisions services, writes .env.local
npm install
# put three generated passwords in .env (see .env.example), then:
npm run db:setup              # roles → migrations → RLS policies
npm run db:check:live         # verify isolation is actually switched on
npm run db:prove              # provision two tenants and attack them from each other
```

Against local Docker instead: `cp .env.example .env`, uncomment the four URLs in
it, `docker compose up -d`, then run `npm run db:setup && npm run db:check:live`.

Three roles, three identities. `db:setup` runs them in order, and the order
matters: roles exist before migrations, and policies are applied after tables
exist.

| Command | Connects as | What it does |
|---|---|---|
| `npm run db:roles` | provider admin (`neondb_owner`) | Creates `invoice_owner`, `invoice_app`, `invoice_platform` and their attributes |
| `npm run db:generate` | — | `drizzle-kit generate` → `drizzle/0000_*.sql` (structure only) |
| `npm run db:migrate` | owner | Applies migrations |
| `npm run db:rls` | — | Regenerates `drizzle/rls/tenant_isolation.sql` |
| `npm run db:rls:apply` | owner | Applies the policies (idempotent) |
| `npm run db:check` | — | Static: schema ↔ registry. No database needed. CI-safe. |
| `npm run db:check:live` | owner | Live: `pg_class`, `pg_policies`, role flags |
| `npm run db:prove` | app + platform | Live: provisions two tenants, proves cross-tenant reads return nothing |

### How the connection strings resolve

Neon issues exactly two URLs, both authenticating as `neondb_owner` — a role
that carries `BYPASSRLS`. Connecting application traffic as it would make every
policy in this repository decorative. So `src/db/config.ts` treats the Neon URL
as the *address* of the database and swaps in per-role credentials:

| Key | Endpoint | Identity |
|---|---|---|
| `bootstrap` | direct | `neondb_owner` — role creation only |
| `owner` | direct | `invoice_owner` — migrations and RLS DDL |
| `app` | pooled | `invoice_app` — every tenant request |
| `platform` | pooled | `invoice_platform` — BYPASSRLS, audited jobs only |

An explicit `DATABASE_MIGRATION_URL` / `INVOICE_APP_DATABASE_URL` /
`DATABASE_PLATFORM_URL` always wins, which is how the local stack keeps working.
The app and platform pools additionally refuse to open if the URL does not
authenticate as the expected role (`assertConnectsAs`), because the expensive
failure here is not a broken connection — it is a working one as the wrong role.

## Running the app

```bash
npm run dev      # http://localhost:3000
npm run build    # production build
npm run start
```

| Route | What it demonstrates |
|---|---|
| `/` | Renders |
| `/api/health` | Pool and app-role credentials work (`select 1`, no tenant table) |
| `/api/tenants/{businessId}/customers` | session → membership → `withTenant()` → RLS |

The tenant route takes the tenant id from the URL but never trusts it. It requires a
Neon Auth bearer token, verified against `NEON_AUTH_JWKS_URL` in
`src/auth/session.ts` — an unverified `sub` would just be a string the caller chose.
It then checks membership *inside* the tenant transaction, so the membership check is
itself under RLS: a non-member sees zero rows either way and cannot tell tenants apart
by status code.

| Request | Response |
|---|---|
| no token | `401` |
| forged or expired token | `401` |
| valid token, not a member | `403` |
| valid token, member | that tenant's customers only |

Not built yet: a sign-in page, and cookie-based sessions. `sessionFromRequest` reads
the `Authorization` header only, because the cookie name and its encryption belong to
the auth service and should be read from it rather than guessed.

## The tenancy contract

Three files hold everything. They are the whole architecture:

- `src/db/tenant/tables.ts` — `TENANT_TABLES`, the registry.
- `src/db/tenant/rls.ts` — generates policy SQL from the registry.
- `src/db/tenant/client.ts` — `withTenant()`, the only sanctioned way to query.

### Adding a tenant-scoped table

1. Define it in `src/db/schema/`, with `businessId` referencing `businesses.id`.
2. Add it to `TENANT_TABLES`. The registry throws at import if the column is missing or
   named anything other than `business_id`.
3. `npm run db:generate && npm run db:migrate && npm run db:rls:apply`.

Skip step 2 and `npm run db:check` fails: it scans every exported table for a
`business_id` column and refuses any table that is neither registered nor on the
short, documented allowlist (`NON_TENANT_BUSINESS_SCOPED`). Skip the policy step
and `db:check:live` fails. There is no silent path to an unprotected table.

### The two registry concepts

| | Tables | Predicate |
|---|---|---|
| `TENANT_TABLES` | 14 tables with `business_id` | `business_id = current_setting('app.business_id')::uuid` |
| `TENANT_ROOT_TABLES` | `businesses` | `id = current_setting('app.business_id')::uuid` |

`businesses` is the tenant root, so it has no `business_id` of its own — its primary
key *is* the tenant id. Without that second policy the app role could read every
merchant's row; that is the kind of gap this file exists to prevent.

## Why three roles

Row-level security is only real if the role serving traffic cannot bypass it. A
superuser — and any role with `BYPASSRLS` — ignores every policy.

| Role | Attributes | Used by |
|---|---|---|
| `invoice_owner` | `NOBYPASSRLS`, owns tables | migrations, RLS DDL |
| `invoice_app` | `NOBYPASSRLS`, `NOSUPERUSER` | every tenant request |
| `invoice_platform` | `BYPASSRLS` | purge, backup, reconciliation, audited support |

Both `ENABLE` and `FORCE ROW LEVEL SECURITY` are set. `FORCE` is the one people
forget: without it, the *table owner* skips its own policies, so the migrations role
and any maintenance query see everything.

## How a request gets its tenant

```ts
import { withTenant } from '@/db/tenant/client'

await withTenant(businessId, async (tx) => {
  const [invoice] = await tx.select().from(invoices).where(eq(invoices.id, id))
  // no business_id in this WHERE — RLS supplies it
})
```

`withTenant` opens a transaction and sets `app.business_id` with
`set_config(name, value, true)`. `true` is transaction-local, which is what makes
this correct behind PgBouncer in transaction mode: a session-level `SET` would leak
the tenant into the next request that borrows the connection.

The tenant id must come from a trusted resolution step — session membership, public
invoice token, webhook reference. Never from a form field or request body, and never
from a `businessId` URL parameter without checking it against a live membership.

`withTenant` rejects non-UUID input before it reaches Postgres. That is hygiene, not
authorization.

## The two legitimate cross-tenant paths

Everything else must be tenant-scoped. These two cannot be, and both are narrow:

1. **Webhook resolution** — `resolveBusinessIdByPaymentReference()`. A provider event
   arrives with no session; the only way to know the tenant is to look it up by the
   globally unique reference. One indexed hit, one column returned, then the caller
   re-enters `withTenant()`. Do not add fields to this function.
2. **Tenant provisioning** — creating a business row under `tenant_self` is
   impossible by design (the new row is not the current tenant). Provisioning runs
   through `withPlatform()` with an `audit_logs` entry.

Both use the platform role. If you find yourself reaching for `getPlatformDb()` in a
request handler, the design is wrong somewhere else.

## What the checks catch

**Static (`db:check`)** — a schema table with `business_id` that is not registered;
a registry entry with no `business_id` column; a stale allowlist entry; a duplicate
registry entry.

**Live (`db:check:live`)** — RLS disabled or not forced on any protected table; a
missing or wrongly shaped policy; `WITH CHECK` absent (an insert-only leak); the app
role being superuser or `BYPASSRLS`; the platform role missing `BYPASSRLS`; a live
table carrying `business_id` that nothing knows about.

## Schema notes worth knowing

- **Composite tenant FKs.** `invoices(customer_id, business_id)` references
  `customers(id, business_id)`. An invoice cannot point at another tenant's customer,
  because the row is unrepresentable — not merely discouraged. Same for invoice items,
  payments, expenses and notifications.
- **`NO ACTION` rather than `RESTRICT`** on those FKs. Postgres checks `NO ACTION` at
  end of statement, so a tenant purge (cascade from `businesses`) still succeeds,
  while deleting a customer that still has invoices is refused.
- **`payment_intents`**, not a column on `invoices`. Links are regenerated when they
  expire or the amount changes; without the intent table, a customer paying an old
  link never reconciles.
- **Per-tenant invoice numbering** is `UPDATE businesses SET next_invoice_no =
  next_invoice_no + 1 … RETURNING` inside the tenant transaction. Never a global
  sequence.
- **Money is `bigint` in kobo**, not `integer` — ₦21.4M in kobo overflows int32.
- **`users` and `platform_admins` are global.** They are not under tenant RLS, because
  identity and platform staff are not tenant data. See gaps below.

## Known gaps

Deliberate, and each has a defined next step:

- **`users` is readable by the app role.** Auth tables are global by design, but a
  missing filter could list every user. Fix: give Better Auth its own role (or a
  `SECURITY DEFINER` lookup) and put a `id = current_setting('app.user_id')` policy on
  `users`. Do this when auth is wired, not before — a policy here would break
  sign-in-by-email silently.
- **No lint rule yet.** The PRD calls for banning the raw client outside `src/db/`.
  Until then, the discipline is by convention. It is a one-line ESLint
  `no-restricted-imports` once ESLint exists:
  `{ "paths": [{ "name": "@/db/client", "importNames": ["getAppDb", "getPlatformDb"] }] }`.
- **Listing a user's businesses** (US-17, tenant switcher) needs an `app.user_id`
  setting and a membership policy clause. MVP is one business per user, so it is not
  built.
- **No tenant-scoped restore.** Backups are whole-database. Accepted trade-off of
  pooling (PRD §13).
- **`businesses.logo_file_id` has no FK** — it would be circular with `files`.

## Environment notes

- Node 24. `.env` then `.env.local` are loaded by `src/db/env.ts`, which applies
  `.env.local` last (Neon owns that file) and never overrides a real environment
  variable. `process.loadEnvFile` was not usable here: it has no defined
  precedence between two files.
- Neon Auth is provisioned; `src/auth/config.ts` validates its URLs and
  `src/auth/session.ts` verifies tokens against its JWKS. Sign-in is not built.
- Tests run via `npm test`. On this machine the Git Bash `./node_modules/.bin/vitest`
  shim fails with a module-state error; `npm test` (and PowerShell) works. Not a
  project issue.
- Vitest is pinned to 4.x: 5.1.2 fails to collect any test file in this environment,
  including a trivial one.
