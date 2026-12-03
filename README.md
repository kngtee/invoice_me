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
| `/` | Renders; shows the signed-in identity when there is one |
| `/sign-in` | The sign-in form (server-rendered, redirects if already signed in) |
| `/api/auth/sign-in` | Password → auth service → session cookie on this origin |
| `/api/auth/sign-out` | Revokes at the auth service, then clears the cookie |
| `/api/auth/session` | Who the current credential belongs to |
| `/api/health` | Pool and app-role credentials work (`select 1`, no tenant table) |
| `/api/tenants/{businessId}/customers` | session → membership → `withTenant()` → RLS |

The tenant route takes the tenant id from the URL but never trusts it. It accepts either
credential (see [Auth and sessions](#auth-and-sessions)) and then checks membership
*inside* the tenant transaction, so the membership check is itself under RLS: a
non-member sees zero rows either way and cannot tell tenants apart by status code.

| Request | Response |
|---|---|
| no credential | `401` |
| forged, expired or signed-out credential | `401` |
| valid credential, not a member | `403` |
| valid credential, member | that tenant's customers only |
| malformed tenant id | `400` |

## Auth and sessions

Two credentials, verified two different ways. Both end at the same `Session`.

| Credential | Who uses it | How it is verified |
|---|---|---|
| `Authorization: Bearer <jwt>` | scripts, API clients | locally, against `NEON_AUTH_JWKS_URL` (`verifySessionToken`) |
| Cookie `invoice_session` | the browser | by asking the auth service `GET /get-session` (`sessionFromSessionToken`) |

The cookie is *not* verified locally because its value is not a JWT. That was
established by reading the service's own `Set-Cookie` header, not by assumption:

```
set-cookie: __Secure-neon-auth.session_token=<token>.<sig>;
            Max-Age=604800; Path=/; HttpOnly; Secure; SameSite=None; Partitioned
```

The value is an opaque token plus an HMAC the auth service owns, so only the service
can judge it. `GET /get-session` is how you ask: it returns the session, and an invalid
token answers **200 with a `null` body** — which is why `response.ok` alone is not a
validity check.

Three consequences shape the code:

1. **Sign-in is server-side.** The service scopes its cookie to its own origin; a
   browser calling it directly would leave the cookie somewhere this app can never
   read it. `POST /api/auth/sign-in` calls the service, then re-issues the token on our
   origin as `invoice_session` with our attributes (`HttpOnly`, `SameSite=Lax`,
   `Path=/`, 7 days, `Secure` everywhere except loopback).
2. **The cookie name is read, not guessed.** `findSessionCookie` parses the service's
   `Set-Cookie` on every sign-in and adapts (loudly) if the name ever changes.
3. **Nothing is cached.** Every cookie-authenticated request asks the service. That hop
   buys immediate revocation: a signed-out or stolen cookie fails on its next use
   instead of surviving until a JWT expires. If that latency ever matters, cache the
   minted JWT for well under a minute — never past its `exp`.

Sign-in details that are requirements rather than niceties:

- The service rejects a sign-in with **no `Origin`** (`403 MISSING_OR_NULL_ORIGIN`), so
  the route forwards its own origin. Behind a proxy that strips the forwarded headers,
  set `APP_ORIGIN`; otherwise the value is the request's own origin.
- `Origin`/`Sec-Fetch-Site` must be same-origin, and the body must be
  `application/json` under 4 KB — a cross-site page cannot drive a login or a logout.
- Only a `401` from the service becomes "Invalid email or password". An origin refusal
  would otherwise read as a wrong password and send users chasing a password that was
  never wrong; it is logged and surfaced as unavailable.
- Sign-out **revokes first, then clears**. If revocation fails the cookie is still
  cleared and the response says `revoked: false`, because refusing to sign someone out
  is worse than an unconfirmed revocation.

```bash
npm run auth:e2e      # needs the app running, and a development database
```

`auth:e2e` creates a real auth account and two tenants, then proves the whole chain —
sign-in sets a correctly-attributed cookie, the cookie identifies that user, the
member tenant answers `200`, the non-member tenant answers `403`, and the cookie from
*before* sign-out is dead afterwards — and removes everything it created.

One limit worth knowing: managed Neon Auth has **no `delete-user` endpoint** (it answers
`404`), so the test account itself survives the run. The script prints the address;
remove it in the Neon console → Auth → Users. Everything in Postgres is cleaned up.

### Provisioning the `users` row

The auth service owns identity; this app's `users` table is the local mirror that
memberships and invitations point at, because a foreign key cannot reference another
service. So the row is created on first sign-in (`ensureUserRow`, called from the
sign-in route once the service has verified the password).

- **Signed in, not signed up.** Anything that yields a verified session provisions, so
  a user created in the Neon console is treated the same as one who registered here.
- **Upsert, not insert.** Signing in again refreshes the local name and email from the
  service rather than duplicating the row, and concurrent sign-ins race harmlessly.
- **Before the cookie.** If the row cannot be written, no cookie is issued and the
  session just created is revoked — a cookie from this route always belongs to a user
  this app can resolve.
- **`password_hash` stays null.** This app never verifies a password. If it ever does,
  that is the moment to revisit who owns the table.
- **An email already owned by a different local row fails closed** rather than being
  adopted: two identities sharing an address means one account's tenants would be
  handed to another.

## Frontend

Three libraries, by request, and what each is for:

| Library | Where | What it decides |
|---|---|---|
| [Tailwind](https://tailwindcss.com) v4 | `src/app/globals.css`, utility classes | all styling; there is no `tailwind.config.js` in v4 |
| [shadcn/ui](https://ui.shadcn.com) | `src/components/ui/*` | the components themselves, as source you own |
| [TanStack Query](https://tanstack.com/query) | `src/app/providers.tsx`, `src/hooks/use-auth.ts` | client-side server state and mutations |

`components.json` is committed, so `npx shadcn@latest add <component>` writes into
`src/components/ui` with the same aliases. The two style decisions worth stating:
design tokens live in `globals.css` (`--primary`, `--muted`, …) and are mapped into
Tailwind's colour utilities in an `@theme inline` block, so components say
`bg-primary` and never a hex value; dark mode follows the OS rather than a `.dark`
class, because there is no theme toggle yet.

TanStack Query is wired at the root in `providers.tsx` and used where it earns its
place — sign-in and sign-out as `useMutation`, and the account card's `useSession`
seeded with `initialData` from the server render, so the client does not refetch what
the page already knew. Server components still read the session directly; the cookie
is HttpOnly and never reaches client JS.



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
  missing filter could list every user. The row is now written by this app (see
  *Provisioning the `users` row*), so the table is ours to protect. Fix: an
  `id = current_setting('app.user_id', true)::uuid` policy — which needs `app.user_id`
  set alongside `app.business_id`, the same setting the tenant switcher needs.
- **No sign-up, password reset, or email verification UI.** Sign-in only. Accounts are
  created by the auth service (`POST /sign-up/email`) or in the Neon console; on a
  development branch sign-up is open, which is how `auth:e2e` gets an account.
- **Session revocation is only as immediate as the next request.** Deliberate: no
  cache. See [Auth and sessions](#auth-and-sessions).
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
