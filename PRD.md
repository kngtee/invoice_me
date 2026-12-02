# PRD: Invoice & Expense Tracker SaaS

**Version 2 — Multitenant architecture**
Nov 16, 2026 · @TeeY · revised Dec 2, 2026

---

## What changed in this revision

| Area | Change |
|---|---|
| **New §5 Multitenancy architecture** | Tenant model, isolation strategy, enforcement layers, resolution, lifecycle, noisy-neighbour controls, multitenant test harness |
| Data model | `business_id` on every tenant table; `memberships` + `invitations` replace `businesses.owner_id`; composite FKs prevent cross-tenant references; `payment_intents` replaces the single `invoices.paystack_reference`; adds `files`, `audit_logs`, `platform_admins` |
| Accounts (§6.1) | Signup provisions a **tenant** in one transaction, not just a user |
| Payments (§7) | Webhook must verify the transaction's **subaccount belongs to the invoice's tenant** before marking paid |
| Security (§9) | Tenant isolation promoted to the top requirement, with the concrete enforcement layers and a CI gate |
| Tech stack (§10) | Drizzle over Prisma (RLS needs `SET LOCAL` inside the transaction); adds PgBouncer, Redis, tenant-aware job wrapper |
| Roadmap (§12) | Tenancy spine is a Phase 1 deliverable that gates all feature work |
| Open questions (§13) | Subdomain-per-tenant timing, multi-business per user, deletion retention |

---

## 1. Overview

A SaaS that lets Nigerian small businesses and freelancers send branded invoices with a built-in payment link, and see invoices marked paid automatically the moment the customer pays. Expense tracking sits alongside so owners see income, spend and profit in one place.

**Problem.** Small businesses chase payments over WhatsApp and bank transfer, then check bank alerts by hand to see who paid. Existing tools such as FedaCash offer free branded invoices and a paid/pending dashboard, but the invoice tool mainly feeds their lending and cooperative products, and payment status is not reconciled automatically.

**Opportunity.** Close the loop: invoice, pay, reconcile and receipt with no manual step. The platform earns from subscriptions and a small fee on every payment collected, so revenue grows with customer volume.

**Working name:** TBD.

**Architecture in one line.** One pooled Postgres database holds every tenant's rows, every row carries a `business_id`, and Postgres Row-Level Security — not application code alone — decides which rows a request can see. Each business is a tenant with its own Paystack subaccount, its own branding, its own storage prefix and its own plan.

---

## 2. Goals, non-goals and success metrics

The MVP succeeds if real businesses collect money through it and stop reconciling payments by hand.

### Goals
- Create and send a branded invoice in under 2 minutes.
- Mark invoices paid automatically via payment webhooks, with zero manual reconciliation for link payments.
- Settle funds directly to the merchant's bank through Paystack subaccounts; the platform never holds merchant money.
- Give owners a simple monthly view of income, expenses and profit.
- **Keep tenants provably isolated: any cross-tenant read or write is a Sev-1 defect, not a bug.**

### Non-goals (v1)
- Lending, invoice discounting or savings products.
- Full double-entry accounting, payroll or tax filing.
- Holding balances or acting as a wallet.
- Native mobile apps (responsive web/PWA first).
- **Dedicated infrastructure per tenant** (schema-per-tenant, database-per-tenant, single-tenant deployments). The schema is shaped to allow this later; it is not built now.

### Success metrics (first 6 months after launch)

Targets are starting assumptions to revisit after the pilot.

| Metric | Target |
|---|---|
| Businesses that send at least one invoice | 300 |
| Invoices paid via payment link | 40% of sent invoices |
| Median time from send to paid | Lower than baseline reported by pilot users |
| Free-to-paid conversion | 5% |
| Webhook-to-status accuracy | 100% (no paid invoice left unmarked) |
| **Tenant tables covered by RLS policy** | **100%, enforced in CI** |
| **Confirmed cross-tenant data incidents** | **0** |

---

## 3. Target users and personas

Primary market is Nigerian nano, micro and small businesses and freelancers who bill customers directly and get paid by transfer or card.

The payer never signs up; their experience is the public invoice page.

| Persona | Who they are | Main pain | What wins them |
|---|---|---|---|
| Service SME owner | Runs a bakery, events, cleaning or logistics business with 2–10 staff | Chasing payments and checking bank alerts by hand | Auto-marked payments and reminders |
| Freelancer | Designer, developer or consultant billing local and foreign clients | Looking professional, getting paid on time | Branded invoices, multi-currency, receipts |
| Retail / social seller | Sells on Instagram or WhatsApp | Confirming who paid for which order | Shareable WhatsApp payment links |
| Customer (payer) | Receives the invoice; no account | Unclear how to pay | One-tap pay page with card, transfer, USSD |
| **Team member** | Staff or bookkeeper added to a business | Doing the admin for the owner | Limited-access invite, no shared passwords |

---

## 4. User stories

Stories marked MVP define launch scope.

| ID | As a… | I want to… | So that… | Release |
|---|---|---|---|---|
| US-01 | Business owner | sign up and add my verified bank account | I can receive payments straight to my bank | MVP |
| US-02 | Business owner | add my logo, colours and pick a template | invoices look like my brand | MVP |
| US-03 | Business owner | create an invoice with items, tax and discount | I can bill accurately | MVP |
| US-04 | Business owner | send the invoice by email, WhatsApp or copied link | my customer gets it where they are | MVP |
| US-05 | Customer | open the invoice and pay by card, transfer or USSD | paying is easy | MVP |
| US-06 | Business owner | see the invoice flip to Paid automatically | I don't check bank alerts | MVP |
| US-07 | Business owner | get notified when an invoice is viewed or paid | I know where things stand | MVP |
| US-08 | Customer | get a receipt automatically after paying | I have proof of payment | MVP |
| US-09 | Business owner | record a manual payment (cash, direct transfer) | all payments live in one place | MVP |
| US-10 | Business owner | log and categorise expenses | I know where money goes | v1.1 |
| US-11 | Business owner | see income vs expenses for the month | I know if I'm profitable | v1.1 |
| US-12 | Business owner | have reminders sent before and after due dates | I chase less | v1.1 |
| US-13 | Business owner | accept partial payments or deposits | I can bill in instalments | v1.1 |
| US-14 | Business owner | set up recurring invoices | retainers bill themselves | v1.2 |
| US-15 | Business owner | snap a receipt and have the expense filled in | logging takes seconds | v1.2 |
| US-16 | Business owner | invite a team member with limited access | my staff can help | v1.2 |
| **US-17** | **Freelancer with two ventures** | **switch between my businesses without a second login** | **I keep one account** | **v1.1** |
| **US-18** | **Platform operator** | **see exactly which tenant a support action touched** | **support is auditable** | **MVP (internal)** |

---

## 5. Multitenancy architecture

This is the spine of the system. Tenancy is not a field added at the end; it is the first structural decision, and it gates payments (which are the product's correctness core).

### 5.1 Tenant definition

**A tenant is a `businesses` row.** Everything a merchant can see or change hangs off it: invoices, customers, payments, expenses, branding, bank account, Paystack subaccount, plan, storage prefix.

- `users` are **global** — one identity, many possible tenants.
- `memberships` join users to tenants with a role. This table exists at MVP even though MVP only ever creates one membership per signup. Team access (US-16) then becomes a UI feature, not a schema migration.
- The platform operator is **not** a tenant and **not** a membership. Platform staff live in `platform_admins` and reach tenant data only through an audited path (§5.10).

```
users ──< memberships >── businesses (TENANT ROOT)
                            ├── bank_accounts
                            ├── customers ──< invoices ──< invoice_items
                            │                    ├──< payment_intents
                            │                    └──< payments
                            ├── expense_categories ──< expenses
                            ├── notifications
                            ├── files
                            ├── audit_logs
                            └── subscriptions
```

### 5.2 Isolation strategy

| Model | Tenants supported | Isolation | Ops cost | Fit |
|---|---|---|---|---|
| **Pooled: one DB, one schema, `business_id` + RLS** | tens of thousands | Logical, enforced by the database engine | Lowest | **Chosen** |
| Schema per tenant | hundreds | Schema boundary, migrations run N times | Medium | Only if a customer contractually demands it |
| Database per tenant | tens | Physical | High | Enterprise / regulated, v3 at the earliest |
| Instance per tenant | — | Total | Highest | Never for this product |

**Decision: pooled.** Reasoning:
- Target of 300 active businesses in 6 months does not justify per-tenant infrastructure.
- Cross-tenant reporting (platform revenue, fee totals, plan usage) is a single query instead of an N-tenant fan-out.
- One set of migrations, one backup, one connection pool, one place to watch.
- RLS gives database-level enforcement, so a missed `WHERE business_id = ?` in application code fails closed instead of leaking.

**The escape hatch is a schema property, not a hope.** Because (a) every tenant row carries its own `business_id`, (b) no foreign key crosses a tenant boundary, and (c) all tenant data access goes through one repository layer, lifting a single tenant into its own schema or database later is a data move plus a connection router — no application redesign. Preserve those three properties in code review; they are the reason pooled is safe to start with.

### 5.3 Enforcement layers (defence in depth)

Isolation is enforced at six layers. Any single layer failing must not produce a leak.

**Layer 1 — Request.** Tenant context is resolved per request (§5.4) and written into a request-scoped object. `businessId` is **never** read from a form field, query string or request body as the authorization source. A tenant id from the client is only ever an *assertion* to be checked against membership, never a grant.

**Layer 2 — Application.** Feature code does not touch the database client. It imports from a tenant repository:

```ts
// src/db/tenant/client.ts
export async function withTenant<T>(
  businessId: string,
  fn: (tx: TenantTx) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    // transaction-local; safe under PgBouncer transaction pooling
    await tx.execute(sql`select set_config('app.business_id', ${businessId}, true)`);
    return fn(tx);
  });
}
```

Enforced with a lint rule: importing `@/db/client` outside `src/db/**` is an ESLint error. This is the cheapest control against a future contributor (or a future me) writing `db.select().from(invoices)` with no tenant filter.

**Layer 3 — Database (RLS).** Every tenant table:

```sql
ALTER TABLE invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoices FORCE ROW LEVEL SECURITY;   -- owner is subject too

CREATE POLICY tenant_isolation ON invoices
  USING      (business_id = current_setting('app.business_id')::uuid)
  WITH CHECK (business_id = current_setting('app.business_id')::uuid);
```

- `current_setting(...)` with no second argument **raises** when unset. Fail closed and loud: a missing tenant context is an error, not "return everything".
- `WITH CHECK` covers `INSERT`/`UPDATE` — a tenant cannot write a row stamped with another tenant's id even if the application is tricked into trying.
- The application connects as a role that is **not** the table owner, **not** superuser and **not** `BYPASSRLS`. Migrations run as a separate owner role.
- Policies are generated by a helper from a single `TENANT_TABLES` registry so a new table cannot be added without its policy. A CI test asserts, by querying `pg_class`/`pg_policies`, that every table in the registry has RLS enabled, forced, and exactly one isolation policy. Tables missing from the registry are themselves a test failure.

**Layer 4 — Object storage.** Keys are server-generated as `businesses/{business_id}/{kind}/{uuid}.{ext}`. Uploads use presigned PUTs whose key the server chooses, with content-type and size limits. A client-supplied key is rejected — otherwise tenant A could write into tenant B's prefix. Downloads are presigned, short-lived, and issued only after a tenant check on the owning record.

**Layer 5 — Async work.** Every job payload carries `businessId`. The worker wrapper opens a tenant transaction before invoking the handler and rejects any job without one. Jobs are keyed `{type}:{businessId}:{entityId}` for de-duplication.

**Layer 6 — Unauthenticated surfaces.** The public invoice page and the Paystack webhook have no session. They resolve the tenant from the token or the provider reference, then enter a tenant transaction. They never run a query that could return more than one tenant's records.

### 5.4 Tenant resolution

Resolution runs before any handler body executes, in this order:

1. **Session** — `active_business_id` on the session, validated against a live `memberships` row on **every** request. A stale or revoked membership fails here, not later.
2. **Route assertion** — if a route carries `/b/{businessId}/…` or a `businessId` parameter, it must equal the resolved session tenant. Mismatch is a 404, never a redirect-with-data.
3. **Public token** — `/i/{token}` looks up `invoices.public_token`, and the tenant is that invoice's `business_id`.
4. **Provider reference** — the webhook resolves `payment_intents.reference` → invoice → business, after signature verification.
5. **Slug** — `businesses.slug` for subdomain/host routing (v1.1, see below).

Failures return **404, not 403**. A 403 confirms that a tenant with that id exists; 404 does not.

**Host routing.** MVP runs on a single origin. Dashboard at `/app`, public invoices at `/i/{token}`. v1.1 introduces `{slug}.app.com` for the dashboard only — **public invoice links stay on the canonical `/i/{token}` host forever**, because those URLs are emailed, pasted into WhatsApp and printed on PDFs, and must not break when routing changes. `resolveTenant()` is the only place that knows the difference, so this is a config change.

### 5.5 Data model conventions

Non-negotiable rules, applied to every tenant table:

1. `business_id uuid not null references businesses(id)`.
2. Every index that supports a feature query **leads with `business_id`** — `(business_id, status, due_date)` — so RLS predicates are index-supported and plans stay sane as the table grows across all tenants.
3. Uniqueness within a tenant is `unique (business_id, …)`: invoice numbers, customer handles, expense category names.
4. Uniqueness across the platform stays global: `users.email`, `businesses.slug`, `invoices.public_token`, `payments.provider_reference`, `payment_intents.reference`, `webhook_events (provider, event_id)`.
5. **No foreign key may cross a tenant boundary.** Enforced with composite keys, not convention:

```sql
ALTER TABLE customers ADD CONSTRAINT customers_id_business_uq UNIQUE (id, business_id);
ALTER TABLE invoices  ADD CONSTRAINT invoices_customer_tenant_fk
  FOREIGN KEY (customer_id, business_id) REFERENCES customers (id, business_id);
```

This is what stops the classic multitenant bug: an invoice in tenant A with `customer_id` pointing at tenant B's customer. Application code cannot produce that row; the database refuses it.

6. Invoice numbering is a **per-tenant atomic increment**, not a global sequence:

```sql
UPDATE businesses SET next_invoice_no = next_invoice_no + 1
 WHERE id = $1
 RETURNING next_invoice_no - 1 AS number;
```

Row locking serializes numbering within one tenant only. Gaps (from voided drafts) are acceptable and documented; merchants care that numbers are unique and monotonic, not gapless.

### 5.6 Roles and permissions (per tenant)

| Role | Invoices | Payments | Bank details | Settings/branding | Expenses | Team | Reports |
|---|---|---|---|---|---|---|---|
| `owner` | full | full | full | full | full | full | full |
| `admin` | full | full | view | full | full | invite only | full |
| `accountant` (v1.2) | view | record | view | — | full | — | full |
| `member` (v1.2) | create/send | view | — | — | create | — | view |
| `viewer` (v1.2) | view | view | — | — | view | — | view |

- Exactly one `owner` per business, enforced by a partial unique index plus a transfer-ownership transaction.
- Every mutation calls one `can(actor, action, tenant)` function inside the server action. Middleware is used for redirects only — **never as the sole authorization check**, because a server action invoked directly must still be checked.
- Changing the payout bank account is owner-only, and writes an `audit_logs` entry with before/after.

### 5.7 Tenant lifecycle

| Stage | What happens |
|---|---|
| **Provision** | One transaction: create `businesses` (slug allocated, `status='active'`), `memberships` (owner), seed default expense categories, default template, Free `subscriptions` row, onboarding checklist. Partial failure rolls back — no half-provisioned tenant. |
| **Suspend (billing)** | Dashboard writes blocked; **public invoice pages stay live and payable.** Blocking a merchant's customers from paying would punish the wrong party and the money settles to the merchant's own subaccount anyway. |
| **Suspend (compliance/fraud)** | Dashboard blocked **and** payment links disabled with a neutral "temporarily unavailable" page — never a message that implies the customer is at fault. |
| **Export** | Full tenant JSON + CSV (invoices, payments, customers, expenses) — satisfies NDPA portability. |
| **Delete** | Soft delete (`deleted_at`), 30-day grace, then a purge job: S3 prefix, tenant rows. Payment ledger retained in anonymised form for the statutory period (§13). Slug stays reserved for the grace period to prevent impersonation. |
| **Rename slug** | Old slug 301s to new for 12 months. |

Provisioning, suspension and purge all run inside `withTenant()` like any other tenant operation, except purge, which uses the audited platform path.

### 5.8 Async, cache, email, PDF — all tenant-aware

- **Queue (BullMQ).** One queue per job type, payload `{ businessId, … }`. Fair-share concurrency: no tenant may occupy more than N worker slots, so one merchant's 500-invoice blast cannot starve everyone else's webhooks.
- **Cache.** Any cached value includes the tenant in the key: `tenant:{businessId}:invoice:{id}`. In Next.js that means cache tags like `business:{id}:invoices` and `revalidateTag` per tenant — never a blanket revalidation that serves tenant A's stale invoice to tenant B. **No tenant page may be statically generated or CDN-cached**; anything tenant-derived renders per request (`Cache-Control: private, no-store` on authenticated responses; short `s-maxage` keyed by token on public invoice pages).
- **Storage.** As §5.3 layer 4.
- **Email.** From-address is the platform domain; display name and reply-to come from the tenant. Tenant-supplied values are escaped and never interpolated into headers (header injection).
- **PDF.** Rendered from the tenant's own row set inside a tenant transaction. The public download is served by token, with the same rate limits as the invoice page.
- **Paystack.** One subaccount per tenant, stored on `bank_accounts` and mirrored to `businesses` for fast webhook matching. Never share a subaccount across tenants.

### 5.9 Noisy neighbour and performance

| Concern | Control |
|---|---|
| One tenant's traffic degrading others | Rate limits keyed on `(tenant, ip)` for authenticated routes and `(token, ip)` for public pages; per-tenant worker concurrency caps |
| One tenant's email volume harming sender reputation | Per-tenant send caps per plan; separate platform sending subdomain for transactional vs bulk later |
| Large tenant slowing queries | `business_id`-leading indexes; composite indexes sized for the top queries (outstanding/overdue, dashboard totals) |
| Connection churn | PgBouncer in **transaction** pooling mode; `set_config(..., true)` is transaction-local and therefore pool-safe. Session-level `SET` would be a bug here. |
| Dashboard report queries | Per-tenant aggregate queries with covering indexes; a read replica is the escape hatch if reports lag writes |
| Public page speed (<2s on 3G) | Minimal server-rendered HTML, no client JS required to see the amount and Pay button, logo served through a resized derivative rather than the original upload |

### 5.10 Platform (internal) access

Staff must be able to debug a merchant's problem without that becoming a hole.

- `platform_admins` table with roles `support`, `finance`, `engineer`. Not a membership, not a tenant.
- Support/engineering access is **read-only by default** and reaches tenant data through a dedicated, audited service that opens a tenant transaction, writes `admin_access_log` (actor, tenant, entity, reason/reference), then reads. Writes on behalf of a tenant require `engineer` plus a second approver.
- The elevated DB role with `BYPASSRLS` exists only for that service and the purge/backup jobs. It is never imported by request handlers.
- An alert fires on any `admin_access_log` row with no matching support reference.

### 5.11 Multitenant testing

| Test | What it proves |
|---|---|
| **Cross-tenant access suite (CI, blocking)** | For every route handler and server action that takes an id: create tenants A and B; actor in A requests B's `invoice`, `customer`, `payment`, `expense`, `file`, `job`; assert 404/403 and that no body content leaks |
| **RLS coverage test** | Every table in `TENANT_TABLES` has RLS enabled, forced, and an isolation policy; no tenant table is missing from the registry |
| **RLS bypass attempt test** | Queries run with no tenant context raise; queries with a forged `business_id` in the payload insert nothing |
| **Tenant-switch session test** | Switching `active_business_id` drops prior tenant cache entries and cannot read the previous tenant's data |
| **Storage test** | Presigned URL for tenant A's object cannot be minted by a tenant B session; client-supplied object keys are rejected |
| **Webhook tenant test** | A validly signed transaction whose subaccount belongs to another tenant does not mark this tenant's invoice paid |
| **Job isolation test** | A job with no `businessId` is refused; a job for tenant A cannot mutate tenant B |
| **Provisioning test** | Signup creates a complete tenant atomically (categories seeded, Free subscription, checklist) and a failure mid-way leaves nothing behind |

The cross-tenant suite is generated from a route manifest where possible: adding an endpoint without adding it to the manifest fails CI. Manual enumeration of endpoints stops happening by week three.

### 5.12 Seeding and fixtures

All seeds, demos and load tests run through `withTenant()`. A seed script that writes with the raw client is a tenant-isolation risk in disguise and is rejected in review.

---

## 6. Functional requirements

Seven modules; the first five make up the MVP. Each one is tenant-scoped by definition; only deltas from v1 are noted.

### 6.1 Accounts, tenancy and onboarding (MVP)
- Email/password and Google sign-in; email verification.
- **Signup provisions a tenant in a single transaction** (§5.7): business, owner membership, seeded categories, default template, Free subscription. A user always lands in exactly one tenant at MVP; the schema supports more.
- Business profile: name, address, phone, logo, brand colours, default currency (NGN), invoice number prefix, **slug** (used for the future subdomain; reserved on provisioning).
- Bank account entry with account-name resolution shown back for confirmation before saving.
- Paystack subaccount created on confirmation; store the subaccount code **on the tenant** and mirror it to `businesses.paystack_subaccount_code` for webhook matching.
- Onboarding checklist: profile, bank, first customer, first invoice.
- **Session carries `active_business_id`; validated against live membership on every request.**
- **Team members (v1.2):** invite by email with role, token expiry, accept → `memberships` row. Covered by the same permission function from day one.

### 6.2 Customers (MVP)
- Create, edit, archive customers: name, email, phone, address.
- Customer page lists their invoices, total billed, total paid, outstanding balance.
- Tenant-scoped: a customer belongs to exactly one business. The same human as a customer of two merchants is two rows — intentional, and it keeps one merchant from learning another's customer list.

### 6.3 Invoices (MVP)
- Line items with quantity, unit price, optional tax (e.g. 7.5% VAT) and discount per invoice.
- Auto-numbering with prefix, per-tenant atomic increment.
- Issue date, due date, notes, payment terms.
- Templates: Minimal and Classic at launch, using the business's logo and colours.
- Statuses: Draft, Sent, Viewed, Partially paid, Paid, Overdue, Void.
- PDF download and a public hosted invoice page at a non-guessable URL.
- Duplicate invoice; void with reason (voided invoices cannot be paid).

### 6.4 Payment links and reconciliation (MVP)
- On send, create a payment link against the invoice reference and the **merchant's own subaccount**.
- Public page shows a Pay button; a new reference is issued if the old one expires or the amount changes. Old references remain resolvable (§7.4).
- Webhook marks the invoice paid, records the payment and triggers notifications and receipt — **after confirming the subaccount belongs to the invoice's tenant**.
- Manual payment recording for cash or direct transfer, with method and date.
- Overdue status set by a daily job that iterates tenants.

### 6.5 Sending and notifications (MVP)
- Send invoice by email (with PDF), WhatsApp share link, or copy link.
- Owner notifications (email and in-app) for viewed, paid, overdue — scoped to the tenant, delivered to members with the right permission.
- Auto receipt email to the customer on payment.
- Per-tenant send caps on the Free plan.

### 6.6 Expenses (v1.1)
- Record expense: amount, date, category, vendor, payment method, notes, receipt image.
- Default categories (rent, supplies, transport, salaries, utilities, marketing) plus custom ones — seeded per tenant at provisioning.
- Receipt OCR to pre-fill fields (v1.2).

### 6.7 Dashboard and reports (v1.1)
- Outstanding, overdue and paid totals; income vs expenses by month; top customers; expenses by category.
- CSV export of invoices, payments and expenses.
- All aggregates are per-tenant; a platform-level rollup (revenue, fee totals) is a separate, explicitly authorised query.

### Later
Automated reminders, partial payments and deposits (v1.1). Recurring invoices, team members and roles, multi-currency (v1.2). Dedicated virtual accounts so direct transfers auto-reconcile; public API (v2).

---

## 7. Payments architecture

Each merchant gets a Paystack subaccount, and every invoice payment is split so the merchant's share settles to their bank and the platform fee to the platform. The app never holds merchant funds; it only listens for the webhook and updates the invoice.

### 7.1 Onboarding
Resolve the bank account name, then create the subaccount and store its code on the tenant. One subaccount per tenant, created once; a bank change creates a new subaccount and retires the old one (never edit in place, so old links stay attributable).

### 7.2 Link creation
Initialize a transaction with amount, customer email, reference, the merchant's subaccount, and the platform fee. Record a `payment_intents` row (`invoice_id`, `business_id`, `reference`, `amount`, `status`, `expires_at`).

### 7.3 Hosted page
Links point to the app's own invoice page (`/i/{token}`), which tracks views and calls Paystack checkout. The browser never chooses the tenant — `/i/{token}` resolves it from the token.

### 7.4 Webhook

Order is fixed:

1. Read the **raw body**, verify `x-paystack-signature` (HMAC SHA512). Reject 401 on failure. Parse only after verification.
2. Upsert `webhook_events` on `(provider, event_id)`; if already present, return 200 immediately (idempotent).
3. Resolve tenant: `app_metadata.reference` → `payment_intents` → invoice → `business_id`. Unknown reference: log, alert, do **not** create anything.
4. Re-verify the transaction with Paystack's API.
5. **Verify the transaction's subaccount code equals this tenant's `paystack_subaccount_code`.** If not, flag and stop. This is the check that stops a tampered or misaddressed reference from crediting the wrong merchant.
6. Compare amount and currency against the intent/invoice. Mismatch: mark `flagged`, notify, do not mark paid.
7. Inside a tenant transaction: insert `payments` with `on conflict (provider_reference) do nothing`, recalculate `amount_paid`, derive status, set `processed_at` on the event: all in one transaction.

### 7.5 Finalising a payment
One function, used by the webhook and by manual recording, recalculates `amount_paid = sum(payments where status = 'succeeded')` and derives status (`paid` when `amount_paid >= total`, `partially_paid` when `> 0`, otherwise unchanged). Status follows from the numbers; nothing sets `status` by hand.

### 7.6 Safety nets
Verify-on-view for pending invoices; a daily reconciliation job that iterates tenants (fair-shared, resumable) against recent Paystack transactions and alerts on gaps; replayable `webhook_events`.

---

## 8. Data model

Every record is scoped to a business; money is stored as integers in the minor unit (kobo). "T" marks a tenant table that **must** carry `business_id`, an RLS policy and `business_id`-leading indexes.

| Table | T | Key fields | Notes |
|---|---|---|---|
| `users` | | id, email, name, auth fields | Global identity. Managed by Better Auth. |
| `businesses` | root | id, slug, name, logo_url, brand_color, currency, invoice_prefix, next_invoice_no, paystack_subaccount_code, plan, status, settings, deleted_at | **The tenant root.** Slug globally unique. `status` ∈ active \| suspended_billing \| suspended_compliance \| deleted. |
| `memberships` | T | id, business_id, user_id, role, invited_by, accepted_at | Unique `(user_id, business_id)`. Partial unique `(business_id) where role='owner'`. Source of truth for access — replaces `businesses.owner_id`. |
| `invitations` | T | id, business_id, email, role, token_hash, expires_at, accepted_at | v1.2 UI; table defined at MVP. |
| `bank_accounts` | T | id, business_id, bank_code, account_number_enc, account_name, paystack_subaccount_code, verified_at, retired_at | Account number encrypted at rest with a per-tenant data key (§9). |
| `customers` | T | id, business_id, name, email, phone, address, archived_at | Unique `(id, business_id)` to anchor composite FKs. |
| `invoices` | T | id, business_id, customer_id, number, status, issue_date, due_date, subtotal, tax, discount, total, amount_paid, currency, public_token, viewed_at, sent_at, voided_at | Unique `(business_id, number)`; unique `public_token` (32+ bytes, unguessable). Composite FK `(customer_id, business_id)`. |
| `invoice_items` | T | id, business_id, invoice_id, description, quantity, unit_price, line_total, position | Composite FK `(invoice_id, business_id)`. `business_id` denormalised so RLS stays a single predicate. |
| `payment_intents` | T | id, business_id, invoice_id, reference, amount, status, expires_at, created_at | **Replaces `invoices.paystack_reference`.** Unique `reference` globally. Old references stay resolvable after the link regenerates — otherwise a customer paying a stale link never reconciles. |
| `payments` | T | id, business_id, invoice_id, amount, method (link \| cash \| transfer), provider_reference, fees, platform_fee, status, paid_at, raw_payload | Unique `provider_reference` makes webhooks idempotent. |
| `expenses` | T | id, business_id, category_id, amount, date, vendor, method, notes, receipt_file_id | Composite FK to `expense_categories (id, business_id)`. |
| `expense_categories` | T | id, business_id, name | Unique `(business_id, name)`. Seeded at provisioning. |
| `files` | T | id, business_id, kind (logo \| receipt_scanned), s3_key, content_type, bytes, uploaded_by | Server-generated `s3_key`; the only way to reach an object. |
| `notifications` | T | id, business_id, recipient_user_id, type, invoice_id, read_at | In-app feed. |
| `audit_logs` | T | id, business_id, actor_user_id \| admin_id, action, entity, entity_id, before, after, ip, ua, created_at | Written on bank changes, voids, role changes, platform access. |
| `subscriptions` | T | id, business_id, plan, status, current_period_end, paystack_subscription_code | Platform's own billing, per tenant. |
| `webhook_events` | | id, provider, event_id, type, business_id (nullable), payload, processed_at, error | Global log for replay. Unique `(provider, event_id)`. `business_id` filled once resolved. |
| `platform_admins` | | id, user_id, role (support \| finance \| engineer) | Global. Never a membership. |
| `admin_access_log` | | id, admin_id, business_id, action, reference, created_at | Append-only. Any row without a support reference alerts. |

`invoices.amount_paid` is derived from `payments` and recalculated on every payment, so status follows from the numbers rather than being set by hand.

---

## 9. Non-functional requirements

Payment correctness and tenant isolation outrank every other requirement. **A cross-tenant leak is a Sev-1 incident; a wrong payment state is a Sev-1 incident.**

### Security

**Tenant isolation**
- RLS on every tenant table, forced, with `WITH CHECK` (§5.3). Application role cannot bypass.
- No client-supplied `business_id` is ever trusted for authorization; membership is checked per request.
- No cross-tenant foreign keys (§5.5).
- No cross-tenant cache keys, storage keys, job payloads or emails (§5.8).
- 404 rather than 403 on foreign ids.
- Cross-tenant suite blocks CI (§5.11).
- Lint rule bans the raw DB client outside `src/db/**`.

**Payments**
- Verify every webhook's `x-paystack-signature` (HMAC SHA512 of the raw body) and re-verify the transaction by reference before marking paid.
- Verify the transaction's **subaccount belongs to the invoice's tenant**.
- Check the paid amount and currency match the invoice; flag mismatches instead of marking paid.
- Encrypt bank account numbers at rest using envelope encryption with a per-tenant data key, so one leaked key does not expose every merchant's account number. Never store card data.
- Public invoice URLs use long random tokens; rate-limit public pages and auth endpoints per tenant and per IP.

### Compliance
- Operate as a registered business (CAC) with a live Paystack account approved for this platform use case.
- Merchant KYC at onboarding: verified bank account name, verified email and phone; BVN or CAC number if Paystack requires it.
- Platform never holds merchant funds; settlement goes from Paystack to the merchant's bank.
- Terms of service and privacy policy aligned with the Nigeria Data Protection Act.
- **Data residency:** hosting region and any cross-border transfer basis documented; NDPA obligations apply per tenant record, not per user.

### Reliability
- Webhook processing is idempotent and logged; failed events can be replayed.
- Daily reconciliation job compares recent Paystack transactions with recorded payments and alerts on gaps.
- Daily database backups with tested restore.
- **Backups are whole-database in the pooled model: per-tenant restore is not possible without a full restore. Record this as an accepted trade-off; it is the price of pooling and the reason the schema escape hatch matters for any future enterprise tier.**
- **Tenant purge is a tracked job with a completion record**, so a deletion request is provable.

### Performance and UX
- Public invoice page loads in under 2 seconds on a 3G connection; mobile-first layout.
- Invoice PDF generated in under 3 seconds.
- Status visible to the owner within 1 minute of payment.
- **Dashboard p95 under 1s at 300 tenants / ~1M invoices; query plans reviewed with `business_id`-leading indexes before launch.**

---

## 10. Tech stack

A single Next.js app keeps the MVP fast to build and cheap to run.

| Layer | Choice | Why |
|---|---|---|
| App and API | Next.js (App Router, server actions, route handlers) | One codebase for dashboard, public pages and webhooks |
| Database | PostgreSQL | Relational data, transactions for payments, **Row-Level Security for tenancy** |
| ORM | **Drizzle** | RLS needs `SET LOCAL`/`set_config` inside the same transaction as the query; Drizzle keeps that explicit and its SQL is inspectable. Prisma is viable via `$transaction` + `set_config` + a client extension, but it is easier to accidentally reach the un-scoped client — if used, the lint rule matters more, not less |
| Pooling | **PgBouncer (transaction mode)** | Pool-safe because tenant context is transaction-local |
| Auth | Better Auth | Email and Google sign-in, sessions. **Organization plugin maps to our model: `organization` = `businesses`, `member` = `memberships`, `invitation` = `invitations`, session `activeOrganizationId` = `active_business_id`.** Aliasing the tables is config, not a fork |
| Payments | Paystack (transactions, subaccounts, split, webhooks, subscriptions) | Strong Nigerian coverage: card, transfer, USSD |
| Background jobs | BullMQ on Redis, with a tenant-aware worker wrapper | Overdue checks, reminders, reconciliation, recurring invoices, purge. Fair-share concurrency per tenant |
| Email | Transactional provider (Resend or Postmark) | Invoices, receipts, notifications. Per-tenant display name and reply-to |
| PDFs | React-PDF or headless Chromium | Invoice and receipt PDFs from the same templates |
| File storage | S3-compatible bucket, tenant-prefixed keys | Logos and receipt images |
| Secrets/KMS | Managed KMS or a sealed key file with per-tenant DEKs | Bank account encryption |
| UI | Tailwind CSS and shadcn/ui | Fast, consistent components |
| Hosting | VPS with PM2 and NGINX, or a managed platform | Control and low cost vs less ops work. Single region; pooled DB |
| Monitoring | Sentry plus uptime checks, **plus a tenancy alert set** | Webhook/payment errors, RLS context errors, `admin_access_log` anomalies, cross-tenant 404 spikes (a spike is a scan in progress) |

**Deliberately deferred:** read replicas, schema-per-tenant, multi-region. Each has a trigger condition documented in §5.2/§5.9.

---

## 11. Pricing and monetization

Revenue comes from monthly subscriptions plus a platform fee on each payment collected through a link.

| Plan | Price | Includes | Platform fee per link payment |
|---|---|---|---|
| Free | ₦0 | 10 invoices/month, 1 template, platform branding on invoices, payment links, basic expense log | Higher fee (TBD) |
| Pro | TBD (monthly) | Unlimited invoices, all templates, no platform branding, reminders, partial payments, reports, receipt OCR | Lower fee (TBD) |
| Business | TBD (monthly) | Pro plus team members and roles, recurring invoices, multi-currency, priority support | Lowest or none |

**Plans are per tenant, not per user.** A user may own one Free and one Pro business. Limits are enforced at the tenant repository layer (invoice count, member count, template access, branding suppression, send caps) so a plan check cannot be skipped by calling a route directly.

The platform fee is taken automatically through Paystack split payments; it stacks on Paystack's own fees, so set numbers only after checking Paystack's current fee schedule. Merchants choose whether they absorb fees or pass them to the customer (split bearer setting). Annual billing at a discount once monthly plans prove out.

---

## 12. Release plan and milestones

Four phases take the product from validation to public launch in about 20 weeks; nothing in payments is built until Paystack confirms the platform model. **The tenancy spine is built first, in Phase 1, and gates every feature after it** — retrofitting RLS onto live payment data is the single most expensive mistake available to this project.

Week counts are estimates for a solo developer and should be reset once Phase 1 is done; the tenancy work adds roughly one week.

| Phase | Weeks | Delivers | Gate |
|---|---|---|---|
| 0 — Validation | 1–2 | Paystack conversation on the subaccount/platform model; 5 pilot merchants interviewed | Paystack confirms the model (or the fallback in §13 is chosen) |
| 1 — Tenancy spine + accounts | 3–6 | Drizzle schema with `businesses`/`memberships`; RLS on all tenant tables; `withTenant()` + lint rule; Better Auth with org plugin; tenant provisioning; cross-tenant test harness and route manifest; branding, templates; bank account + subaccount creation | **Gate: cross-tenant suite green, RLS coverage 100%, provisioning atomic** |
| 2 — Invoices | 7–11 | Customers, invoices, line items, numbering, statuses, PDF, public token page | Invoice created and sent end to end |
| 3 — Payments | 12–16 | Payment intents, Paystack checkout, split + fee, webhook with signature + subaccount + amount checks, idempotency, `webhook_events`, verify-on-view, daily reconciliation, manual payments | **Gate: 100 webhook replays produce one payment; mismatches flag not pay** |
| 4 — Sending, notifications, launch | 17–20 | Email/WhatsApp/link sending, owner + customer notifications, receipts, onboarding checklist, Free plan limits, monitoring and tenancy alerts | **Gate: pilot merchants collect real money for two weeks with zero manual reconciliation** |

v1.1 (expenses, dashboard, reminders, partial payments, tenant switching) follows launch. v1.2 adds recurring invoices, team invitations, multi-currency and receipt OCR — all schema-ready from Phase 1. v2 adds virtual accounts and a public API; a public API needs per-tenant API keys and per-tenant rate limits, both of which the tenancy layer already supports.

---

## 13. Risks and open questions

The biggest risk is Paystack approval of the platform model; confirm it before building payments.

| Risk | Impact | Mitigation |
|---|---|---|
| Paystack declines or limits the subaccount/platform use case | Core feature blocked | Talk to Paystack early (Phase 0); fallback to merchants connecting their own Paystack keys — note this fallback weakens automatic reconciliation and the platform fee, so it is a business decision, not just a technical one |
| Customers pay by direct transfer outside the link | Invoices stay unpaid in the app | Manual payment recording now; dedicated virtual accounts in v2 |
| Webhook missed or delayed | Paid invoice shown unpaid | Verify-on-view, daily reconciliation job, replayable event log |
| Fraudulent merchants using the platform | Chargebacks, account risk | KYC at onboarding, payout review on first transactions, usage limits on Free |
| Low willingness to pay | Weak revenue | Transaction fee earns on Free users; validate price with pilot users |
| Competition from free tools | Slow adoption | Lead with auto-reconciliation and WhatsApp-first sending |
| **RLS not applied to a new table** | Silent cross-tenant leak | `TENANT_TABLES` registry + CI coverage test; the policy helper makes the correct path the easy one |
| **A support/debug path reads across tenants** | Leak, and a trust incident | Separate `platform_admins`, audited read-only service, no `BYPASSRLS` import outside it |
| **Migration runs against the app role and silences RLS** | Isolation lost silently | Migrations use the owner role; CI asserts `FORCE ROW LEVEL SECURITY` on every tenant table |
| **Paystack subaccount not matched to tenant on webhook** | Wrong merchant credited | Subaccount-code check in the webhook (§7.4 step 5), blocked from merge without a test |
| **Cache or CDN serves one tenant's data to another** | Visible leak, hard to reproduce | Tenant in every cache key and tag; no static generation of tenant pages; response headers asserted in tests |
| **Backups are all-or-nothing** | Cannot restore one tenant | Accepted trade-off of pooling; documented; escape hatch preserves the option |

### Open questions
- Product name and domain.
- Exact platform fee and subscription prices.
- Does Paystack require BVN or CAC verification for each merchant subaccount?
- Should the Free plan include payment links, or reserve them for paid plans?
- Managed hosting vs own VPS for launch.
- **Subdomain-per-tenant (`{slug}.app.com`) at launch or v1.1? Recommendation: v1.1 for the dashboard only; public invoice URLs stay on the canonical `/i/{token}` host permanently.**
- **One business per user at launch? Recommendation: yes in the UI, no in the schema — `memberships` exists from day one so US-17 is a screen, not a migration.**
- **Retention period for anonymised payment ledger after tenant deletion, and the hosting region/transfer basis under NDPA. Both need a lawyer, not an engineer.**
- **Is there an enterprise customer in the first year who will demand schema or database isolation? If yes, price it explicitly rather than absorbing the ops cost.**

---

## 14. Decision log

| # | Decision | Alternatives rejected | Revisit when |
|---|---|---|---|
| D1 | Pooled database, shared schema, `business_id` + RLS | Schema-per-tenant, DB-per-tenant | A customer contractually requires physical isolation, or a single tenant exceeds ~20% of database write load |
| D2 | `businesses` is the tenant root; `memberships` is the access source of truth | `businesses.owner_id` only | Never — team access is already planned (US-16) |
| D3 | Drizzle | Prisma | If the team's Prisma knowledge outweighs the RLS ergonomics, keep Prisma **and** the lint rule |
| D4 | Single origin at MVP; `/i/{token}` canonical forever | Subdomain-per-tenant at launch | v1.1 for dashboard subdomains |
| D5 | Tenant resolved server-side only; client ids are assertions, not grants | Trusting `businessId` in payloads | Never |
| D6 | 404 on foreign ids | 403 | Never — 403 enumerates tenants |
| D7 | Public pages stay payable when billing-suspended | Blocking all access | Never for billing; compliance suspension differs (§5.7) |
| D8 | `payment_intents` instead of one reference per invoice | Single `invoices.paystack_reference` | Never — regenerated links must stay reconcilable |
