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

Then, before pushing:

```bash
npm run lint       # no raw client outside src/db/ (see Enforcement below)
npm run typecheck  # tsc --noEmit
npm test           # vitest, no database or network needed
```

| Route | What it demonstrates |
|---|---|
| `/` | Renders; shows the signed-in identity when there is one |
| `/sign-in` | The sign-in form (server-rendered, redirects if already signed in) |
| `/api/auth/sign-in` | Password → auth service → session cookie on this origin |
| `/api/auth/sign-out` | Revokes at the auth service, then clears the cookie |
| `/api/auth/session` | Who the current credential belongs to |
| `/api/health` | Pool and app-role credentials work (`select 1`, no tenant table) |
| `/dashboard` | The workspace: invoice list and the draft form |
| `/api/me/workspace` | Which business this person works in (the tenant id every other call needs) |
| `/api/tenants/{businessId}/customers` | session → membership → `withTenant()` → RLS |
| `/api/tenants/{businessId}/members` | `GET` the member list, `POST` invite a colleague into the tenant (owner/admin only) |
| `/api/tenants/{businessId}/invoices` | `GET` the list, `POST` a draft (owner/admin/accountant) |
| `/api/tenants/{businessId}/invoices/{invoiceId}` | one invoice with its lines |
| `/admin` | Platform console: tenant list, invite form, suspend/activate |
| `/api/admin/businesses` | `GET` list + audit strip, `POST` create a tenant by invitation |
| `/api/admin/businesses/{businessId}` | `PATCH` status; always writes `admin_access_log` |
| `/invite/{token}` | Public accept page (the link is the credential; `noindex`) |
| `/api/invitations/{token}` | `GET` preview, `POST` create the account and claim the tenant |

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

### The admin console

There is no public sign-up. A tenant exists only because a platform admin created it,
and the only way in is an invitation emailed to its owner.

| Request to `/api/admin/*` | Response |
|---|---|
| no session | `401` |
| session, no `platform_admins` grant | `404` (not `403`: a customer should not learn the console exists) |
| cross-origin `POST`/`PATCH` | `403` |
| admin | the action, plus an `admin_access_log` row |

The guard (`guardAdminRoute`) answers "who you are" by reading the caller's own
`platform_admins` row through `withUser` — the `user_self` policy permits exactly that
one row and nothing else, so checking admin-ness never needs a cross-tenant read. What
the query is then allowed to *do* is a separate question, answered by the audited
functions in `src/db/tenant/admin.ts`, which are the only place in the app that imports
`withPlatform` for request handling. Every write there is paired with its
`admin_access_log` row in one transaction, and cannot be separated from it.

Creating a tenant is one transaction (business row, owner invitation, audit row) with
the email sent *after* it. If the send fails the response says
`emailDelivered: false` and the tenant stays in `pending_invitation`: a resend is a new
invitation, never a rollback. That status is not settable from the console — only an
invitation leads out of it.

### Claiming an invitation

`/invite/{token}` is the one unauthenticated write in the product. Only the SHA-256
hash of the token is stored, so a database dump contains nothing redeemable, and the
raw token never comes back from any API — it exists in the email and nowhere else.

The claim runs in two halves with different authority: a narrow platform-role lookup
resolves the hash to a tenant id (the caller cannot name one yet), then everything that
changes — `accepted_at`, the `owner` membership, the flip from `pending_invitation` to
`active` — happens inside `withTenant`. The acceptance update is conditional on
`accepted_at is null`, so two clicks on the same link cannot both win.

The auth account is created *before* the claim (identity belongs to the auth service and
cannot be rolled back by our transaction). An address that already has an account is not
re-signed-up: the route signs that account in with the password just typed and claims
with it, so reopening the link is the recovery path. The invited address must match —
the link decides who is admitted, not the form.

### Adding your own staff

The same `/invite/{token}` link serves a second, smaller path: an owner or admin of an
existing tenant inviting a colleague into it. `POST /api/tenants/{businessId}/members`
takes `{ email, role }` and runs `inviteToTenant`, which writes the invitation inside
`withTenant` — no platform role, no new tenant, no audit row. The caller's authority is
their membership, and the role they may grant is capped below `owner`: changing owners is
a transfer, and `memberships_one_owner_uq` would refuse a second one anyway.

| Who calls it | Result |
|---|---|
| owner or admin | `201`, invitation emailed; the claim is the same one described above |
| accountant, member, viewer | `403` — the role is checked before the service runs |
| a non-member | `403`, from the same membership lookup the customers route uses |
| role `owner` | `400` |
| an address already invited to this tenant | `409` (`invitations_open_uq`), so a resend is a decision, not a double-send |

The member list is built from `memberships` only. `users` is an identity table scoped by
`user_self`, so a join to it inside a tenant context resolves the caller and nobody else —
every other member's name would come back null. The full roster with names is the
platform console's job, which reads across tenants deliberately.

### Sign-up is closed at the session, not at the auth service

Neon Auth accepts `POST /sign-up/email` from anyone. There is no switch in the console
or the docs, but the Management API does have one — `disable_sign_up`. It cannot be
used, and the reason is worth knowing before someone reaches for it:

| Probe against the live API (2026-12-05) | Result |
|---|---|
| `POST /auth/users` `{email, name}` | `201` — an account with no credential |
| the same call with a one-character `password`, and with a made-up field | `201` both times — the body is not validated beyond `email`, so `password` is ignored |
| `GET`/`PATCH /auth/users/{id}` | `405` |
| `POST`/`PUT /auth/users/{id}/password` | `404` |
| `GET /auth/users` | `405` — accounts cannot be listed, so stray ones cannot be swept |

The auth service's own sign-up is therefore the only thing that ever gives an invitee a
password. Turning it off locks out every future invitee permanently, and the accounts
the management API creates can never sign in. The switch is not a fix to apply, and no
code is built around it — the probes above are recorded here so the next attempt starts
from evidence rather than another console tour.

So accounts can be created without an invitation — and they are useless:

| Attempt with an uninvited account | Result |
|---|---|
| `POST /api/auth/sign-in` | `403` — no membership and no platform grant, so no session is issued (the auth-service session is revoked) |
| any `/api/tenants/{id}/*` route | no session to present |
| `/admin` | does not exist for them |

That is the whole enforcement, and it is honest because nothing else can mint a
membership: only `/api/invitations/{token}` writes one, and it signs the invitee in
itself. The residual risk is account rows at the auth service, not access to data —
`npm run db:prove` asserts an uninvited account owns zero memberships. The one real
consequence is squatting: an uninvited account holding an address you later invite
makes the invitee's first visit fail on the password, so they sign in rather than
sign up. An invitation to an address that already has an account is handled, not
refused.

## Invoices

The first real feature, and the one the rest of the product hangs off.

| Rule | Where it lives |
|---|---|
| Amounts are integer **kobo**, never floats | `src/invoices/totals.ts` (`bigint` columns, `numeric` only for quantity) |
| `quantity × unitPrice` is rounded **once**, per line | `lineTotal()` — refuses `''`, `2,5`, negatives, > 3 decimals |
| Tax applies to the **discounted** subtotal | `invoiceTotals()`, as a basis-point integer — no float reaches a total |
| The invoice number never repeats | `UPDATE businesses SET next_invoice_no = … + 1 RETURNING`, inside the tenant transaction |
| An invoice cannot be filed against another tenant's customer | composite FK `(customer_id, business_id)` → reported as a `400`, not a `500` |
| The public page is unguessable | `public_token` = 24 random bytes, base64url, unique index |

The number is the part worth reading twice. `SELECT max(number) + 1` hands the same
number to two invoices created in the same second; incrementing the tenant's own
counter with `RETURNING` makes the read and the write one statement, under RLS, so the
second transaction waits rather than colliding.

Every tenant route now starts with `guardTenantRoute` (`src/auth/tenant-guard.ts`), which
answers the three questions they all ask — session (`401`), uuid (`400`), membership
(`403`). The membership check runs under `withTenant`, so a non-member cannot tell "not
mine" from "does not exist", and there is deliberately no `404` for an unknown tenant.

## Look and feel

The UI uses the **Owlcrest Style** preset (Tailwind v4), kept as published in
`src/app/globals.css` — tokens, `@theme` utilities (`bg-yellow`, `text-ink`,
`shadow-hard`), and the `.oc-*` components (`oc-btn`, `oc-chip`, `oc-stat`).

Two things were added around it, both at the bottom of that file:

- **A bridge** re-pointing shadcn's semantic variables at Owlcrest's tokens, so the
  components in `src/components/ui` needed no edits and `bg-background` is Owlcrest paper.
- **A `prefers-color-scheme` block**, because the preset's dark theme is class-driven and
  this app has no toggle yet. `data-theme="light"` opts out.

Fonts are Inter, Inter Tight and JetBrains Mono, self-hosted by `next/font` and wired into
the preset's `--font-sans`, `--font-display` and `--font-mono`.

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
- **Written in the user's own context.** `users` carries a `user_self` policy keyed on
  `app.user_id`, so `ensureUserRow` runs inside `withUser(identity.userId)`. The row
  being written *is* the id in the setting, which is exactly what `WITH CHECK` allows;
  a transaction with no user context cannot touch the table at all. The table is written
  by the app role and never by the platform role — provisioning is the user's own
  business, not a cross-tenant administrative act.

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

### How shadcn is actually installed here

The CLI changed under us. The components were first scaffolded by hand from the
registry because the CLI version in use exited without writing anything; they have
since been re-installed from the registry with the current CLI, and that is now the
only supported route:

```bash
npx shadcn@latest add <component> --overwrite -y   # refresh a component
npx shadcn@latest add <component> --dry-run        # preview what it will write
```

Two consequences of the current (v3) CLI that matter when reading `src/components/ui`:

- **`cn` is an npm package now.** Components import `{ cn } from "cn"` — a compiled
  drop-in for `clsx` + `tailwind-merge` — not `@/lib/utils`. The local helper was
  deleted along with those two dependencies, so there is one implementation, not two.
- **Radix is one package.** Components import from `radix-ui` (`Slot.Root`,
  `Label.Root`), not `@radix-ui/react-*`.

`npx shadcn@latest init` is the project-level command, and it is *not* what this repo
runs day to day: in an existing project it prompts to overwrite `components.json`,
re-install the UI components and pick a **preset** (Nova, Vega, Maia, …), each of which
is a complete visual identity — fonts, colours, radii. That is a design decision, not
an install step, so the preset was declined and the tokens in `globals.css` stand.
If it is ever wanted: `npx shadcn@latest init -t next -b radix -y -f --reinstall`, then
pick a preset at the prompt.

TanStack Query is wired at the root in `providers.tsx` and used where it earns its
place — sign-in and sign-out as `useMutation`, and the account card's `useSession`
seeded with `initialData` from the server render, so the client does not refetch what
the page already knew. Server components still read the session directly; the cookie
is HttpOnly and never reaches client JS.



## The tenancy contract

Three files hold everything. They are the whole architecture:

- `src/db/tenant/tables.ts` — the four registries (tables, tenant root, identity, global).
- `src/db/tenant/rls.ts` — generates policy SQL from the registries.
- `src/db/tenant/client.ts` — `withTenant()` / `withUser()`, the only sanctioned way to query.

### Adding a table

1. Define it in `src/db/schema/`.
2. Register it in exactly one of the four registries:
   - carries `businessId` → `TENANT_TABLES`
   - is a tenant itself (its PK *is* the tenant id) → `TENANT_ROOT_TABLES`
   - is a global row owned by one person (has a column pointing at `users.id`) →
     `IDENTITY_TABLES`, naming that column
   - has neither, and no predicate could be correct → `GLOBAL_TABLES`, with a reason.
     It is revoked from the app role.
3. `npm run db:generate && npm run db:migrate && npm run db:rls:apply`.

Skip step 2 and `npm run db:check` fails — the static check requires *every* exported
table to be in a registry, so an unclassified table is a build failure rather than an
unprotected table someone notices later. `db:check:live` catches the mirror-image case:
a table that exists in the database but in no registry. There is no silent path to an
unprotected table.

### The four registry concepts

| | Tables | Predicate |
|---|---|---|
| `TENANT_TABLES` | 14 tables with `business_id` | `business_id = current_setting('app.business_id')::uuid` |
| `TENANT_ROOT_TABLES` | `businesses` | `id = current_setting('app.business_id')::uuid` |
| `IDENTITY_TABLES` | `users` (`id`), `platform_admins` (`user_id`) | `<self column> = current_setting('app.user_id')::uuid` |
| `GLOBAL_TABLES` | `webhook_events`, `admin_access_log` | none — `REVOKE ALL … FROM invoice_app` |

`businesses` is the tenant root, so it has no `business_id` of its own — its primary
key *is* the tenant id. `users` is global too, but scoped to a *person*: the companion
setting `app.user_id` answers "on whose behalf", where `app.business_id` answers "which
tenant". `platform_admins` proves the predicate is not assumed: it has a surrogate
primary key and points at a person through `user_id`, so each identity entry names its
own column.

The last row is the interesting one. RLS cannot protect a table with no tenant and no
acting user to key on: any policy would either be a tautology or hide rows an operator
needs. So those two get the opposite of a policy — no privilege for the app role, and
the platform role (`BYPASSRLS`, audited) as the only route. Both are verified live by
`npm run db:check:live` and `npm run db:prove`.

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
}, { userId })   // optional, but set it whenever you have it
```

`withTenant` opens a transaction and sets `app.business_id` with
`set_config(name, value, true)`. `true` is transaction-local, which is what makes
this correct behind PgBouncer in transaction mode: a session-level `SET` would leak
the tenant into the next request that borrows the connection.

The `userId` option sets `app.user_id` in the same statement. It is not required for
tenant data, but without it any statement in that transaction touching `users` or
`platform_admins` raises — a missing context is never a quiet empty result.

Identity-only work uses `withUser(userId, …)` instead: it sets `app.user_id` and no
tenant, and grants no access to tenant data. Sign-in provisioning runs there.

The tenant id must come from a trusted resolution step — session membership, public
invoice token, webhook reference. Never from a form field or request body, and never
from a `businessId` URL parameter without checking it against a live membership.

`withTenant` and `withUser` reject non-UUID input before it reaches Postgres. That is
hygiene, not authorization.

### Enforcement: the lint rule

The discipline above is a rule, not a convention. `npm run lint` fails on any import
of the raw client outside `src/db/`:

```js
'no-restricted-imports': ['error', {
  paths: [
    { name: '@/db/client', … },
    { name: '@/db/tenant/client', importNames: ['withPlatform'], … },
  ],
  patterns: [{ group: ['**/db/client'], … }],
}]
```

- `**/db/client` catches relative escapes as well as the alias (`../db/client`), and
  deliberately does not match `@/db/tenant/client`.
- `withPlatform` is banned separately from the module it lives in: bypassing RLS is a
  distinct act from bypassing the helpers, and only audited cross-tenant paths (the
  webhook resolution, and `scripts/`) may do either.
- `scripts/**` is exempt: those tools span all three roles by design, and they are the
  things that verify the rule holds. `src/db/**` is exempt because it is the
  implementation.
- The health check is the one query the app makes without a tenant. It lives in
  `src/db/health.ts` rather than in the route, so the rule has no exceptions in
  `src/app/`.

ESLint is configured per Next 16's own docs (`eslint-config-next` core-web-vitals +
typescript, flat config). It also runs the React compiler rules, which is how
`useSession`'s `initialDataUpdatedAt: Date.now()` got caught — reading the clock during
render. The timestamp now comes from the server, where it is the moment the session was
actually read.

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

**Lint (`npm run lint`)** — an import of the raw client (`getAppDb`, `getPlatformDb`)
outside `src/db/`; a use of `withPlatform` outside the audited paths. Both are the
mistake that silently disables tenant isolation, so both are build failures rather than
review comments. It also runs `next/no-img-element`, `next/no-html-link-for-pages`, the
hooks rules and the React compiler rules over `src/`.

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
- **`users` and `platform_admins` are global, but not unprotected.** They carry no
  `business_id`, so they sit in `IDENTITY_TABLES` and are scoped by `app.user_id`: a
  signed-in person sees exactly their own row. `app.user_id` is the same setting the
  tenant switcher will need.

## Known gaps

Deliberate, and each has a defined next step:

- **No sign-up, password reset, or email verification UI.** Sign-in only. Accounts are
  created by the auth service (`POST /sign-up/email`) or from an invitation; on a
  development branch sign-up is open, which is how `auth:e2e` gets an account and how
  `npm run auth:policy` reports it.
- **Session revocation is only as immediate as the next request.** Deliberate: no
  cache. See [Auth and sessions](#auth-and-sessions).
- **Listing a user's businesses** (US-17, tenant switcher) needs the membership lookup
  to run under the user's own context. `app.user_id` now exists (`withUser`), so what
  remains is a membership-read policy clause and the UI. MVP is one business per user.
- **No platform-side billing.** `plan_tier`, `subscriptions` and `businesses.trial_ends_at`
  exist in the schema, and `suspended_billing` is settable from the console, but nothing
  computes a charge or calls an issuer. The console's suspend/activate is the whole
  control surface today.
- **No tenant members UI.** `POST /api/tenants/{businessId}/members` works, but nothing
  in the app calls it yet.
- **No public invoice page and no payments.** `public_token` is minted on create, but
  nothing serves `/i/{token}` and no Paystack call exists, so `amount_paid` stays zero.
- **No invoice editing.** A draft is created and read; changing it, voiding it, and
  marking it sent are the next slice.
- **No tenant-scoped restore.** Backups are whole-database. Accepted trade-off of
  pooling (PRD §13).
- **`businesses.logo_file_id` has no FK** — it would be circular with `files`.

## Environment notes

- Node 24. `.env` then `.env.local` are loaded by `src/db/env.ts`, which applies
  `.env.local` last (Neon owns that file) and never overrides a real environment
  variable. `process.loadEnvFile` was not usable here: it has no defined
  precedence between two files.
- Neon Auth is provisioned; `src/auth/config.ts` validates its URLs and
  `src/auth/session.ts` verifies tokens against its JWKS.
- **Manual step, not code**: Neon Auth sends its own verification and password-reset
  mail. To send it through Resend instead of Neon's default, point the provider at
  Resend in the Neon console (Auth → Email provider). The app's own invitation mail is
  separate and already Resend-direct: it needs `RESEND_API_KEY` and
  `INVITATION_FROM_EMAIL` in `.env` (`src/email/sender.ts`). Without them,
  `inviteNewTenant` still creates the tenant and reports `emailDelivered: false`.
- Tests run via `npm test`. On this machine the Git Bash `./node_modules/.bin/vitest`
  shim fails with a module-state error; `npm test` (and PowerShell) works. Not a
  project issue.
- Vitest is pinned to 4.x: 5.1.2 fails to collect any test file in this environment,
  including a trivial one.
