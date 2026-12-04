import { randomUUID } from 'node:crypto'
import { eq, inArray } from 'drizzle-orm'
import { closeDbPools, getAppDb } from '../src/db/client'
import { connectionString, redactUrl } from '../src/db/config'
import { loadEnvFile } from '../src/db/env'
import {
  businesses,
  customers,
  invoices,
  memberships,
  paymentIntents,
  platformAdmins,
  users,
  webhookEvents,
} from '../src/db/schema'
import {
  resolveBusinessIdByPaymentReference,
  withPlatform,
  withTenant,
  withUser,
} from '../src/db/tenant/client'

/**
 * End-to-end isolation proof against a live database.
 *
 * `db:check:live` verifies that the policies and role flags exist. This script
 * verifies that they actually behave: two real tenants are provisioned, given
 * data through the app role, and then attacked from each other's context.
 *
 * Everything it creates is deleted again, so it is safe to run on a development
 * branch (and deliberately NOT on production — the purge is unscoped).
 */

loadEnvFile()

const failures: string[] = []

function ok(message: string): void {
  console.log(`  ok    ${message}`)
}
function fail(message: string): void {
  console.log(`  FAIL  ${message}`)
  failures.push(message)
}
function expectEqual(label: string, actual: unknown, expected: unknown): void {
  if (actual === expected) ok(`${label}: ${JSON.stringify(actual)}`)
  else fail(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
}

/**
 * Drizzle wraps driver errors: `error.message` is only "Failed query: …" and the
 * Postgres detail hangs off `cause`. Flatten the whole chain before matching on
 * it, or every assertion about *why* a query failed silently passes/fails for
 * the wrong reason.
 */
function errorText(error: unknown): string {
  const parts: string[] = []
  let current: unknown = error
  for (let depth = 0; current && depth < 5; depth += 1) {
    const message = (current as Error).message
    if (message) parts.push(message)
    current = (current as { cause?: unknown }).cause
  }
  return parts.join(' | ')
}

console.log('POOLED END-TO-END ISOLATION PROOF')
console.log('  connections')
console.log(`  app role      : ${decodeURIComponent(new URL(connectionString('app')).username)}`)
console.log(
  `  platform role : ${decodeURIComponent(new URL(connectionString('platform')).username)}`,
)
console.log(`  host          : ${new URL(redactUrl(connectionString('app'))).hostname}`)

const suffix = randomUUID().replace(/-/g, '').slice(0, 10)
let tenantA: string | null = null
let tenantB: string | null = null
const createdUsers: string[] = []

try {
  // 1. Provisioning runs through the platform role: the app role cannot INSERT
  //    a business at all, which is the point.
  const created = await withPlatform((tx) =>
    tx
      .insert(businesses)
      .values([
        { slug: `proof-a-${suffix}`, name: 'Proof Tenant A' },
        { slug: `proof-b-${suffix}`, name: 'Proof Tenant B' },
      ])
      .returning({ id: businesses.id }),
  )
  tenantA = created[0]!.id
  tenantB = created[1]!.id
  console.log('\n  tenants')
  ok(`provisioned two tenants as the platform role`)

  // 2. Seed a realistic chain entirely under the app role and tenant context:
  //    customer → invoice (composite tenant FK) → payment intent.
  const seed = async (businessId: string, tag: string) =>
    withTenant(businessId, async (tx) => {
      const [customer] = await tx
        .insert(customers)
        .values({ businessId, name: `${tag} customer` })
        .returning({ id: customers.id })

      const [invoice] = await tx
        .insert(invoices)
        .values({
          businessId,
          customerId: customer!.id,
          number: `${tag}-0001`,
          issueDate: '2026-12-03',
          total: 500_000,
          publicToken: `proof-${tag}-${suffix}`,
        })
        .returning({ id: invoices.id })

      await tx.insert(paymentIntents).values({
        businessId,
        invoiceId: invoice!.id,
        reference: `ref-${tag}-${suffix}`,
        amount: 500_000,
        currency: 'NGN',
      })

      return { customerId: customer!.id }
    })

  console.log('\n  writes through the app role')
  await seed(tenantA, 'A')
  await seed(tenantB, 'B')
  ok('customer → invoice → payment intent committed for both tenants under RLS')

  // 3. Reads are scoped to the tenant in context.
  console.log('\n  reads through the app role')
  const seenByA = await withTenant(tenantA, (tx) => tx.select().from(customers))
  expectEqual('tenant A sees its own customer count', seenByA.length, 1)
  expectEqual('tenant A sees its own customer', seenByA[0]?.name, 'A customer')

  // 4. The attack: ask for the other tenant's rows explicitly. The WHERE clause
  //    is correct and the rows still do not exist as far as this role can see.
  const stolenCustomers = await withTenant(tenantA, (tx) =>
    tx.select().from(customers).where(eq(customers.businessId, tenantB!)),
  )
  expectEqual("tenant A asking for tenant B's customers by id", stolenCustomers.length, 0)

  const stolenInvoices = await withTenant(tenantB, (tx) =>
    tx.select().from(invoices).where(eq(invoices.businessId, tenantA!)),
  )
  expectEqual("tenant B asking for tenant A's invoices by id", stolenInvoices.length, 0)

  // The tenant root itself is subject to RLS too, so enumeration is not possible.
  const stolenTenants = await withTenant(tenantA, (tx) =>
    tx.select().from(businesses).where(eq(businesses.id, tenantB!)),
  )
  expectEqual("tenant A asking for tenant B's business row", stolenTenants.length, 0)

  const ownTenant = await withTenant(tenantA, (tx) =>
    tx.select().from(businesses).where(eq(businesses.id, tenantA!)),
  )
  expectEqual('tenant A can still read its own business row', ownTenant.length, 1)

  // 5. A write into another tenant is refused by the policy's WITH CHECK, not
  //    merely hidden afterwards.
  console.log('\n  writes aimed at another tenant')
  let writeError = ''
  try {
    await withTenant(tenantA, (tx) =>
      tx.insert(customers).values({ businessId: tenantB!, name: 'smuggled customer' }),
    )
  } catch (error) {
    writeError = errorText(error)
  }
  if (/row-level security|violates row level/i.test(writeError)) {
    ok('writing a row owned by tenant B from tenant A was refused by WITH CHECK')
  } else if (writeError) {
    fail(`cross-tenant write failed for the wrong reason: ${writeError}`)
  } else {
    fail('writing a row owned by tenant B from tenant A was ALLOWED')
  }

  // 6. No tenant context at all must be a loud failure, never an empty result
  //    that hides the missing context.
  console.log('\n  missing tenant context')
  const app = getAppDb()
  let contextError = ''
  try {
    await app.select().from(customers)
  } catch (error) {
    contextError = errorText(error)
  }
  // PostgreSQL leaves a custom GUC as an empty string once a backend has touched
  // it, so the failure is usually the ::uuid cast rather than an unset-variable
  // error. Either way it raises — which is the property being asserted.
  if (/invalid input syntax for type uuid|unrecognized configuration parameter/i.test(contextError)) {
    ok('a query with no tenant context fails loudly instead of returning rows')
  } else if (contextError) {
    fail(`a query with no tenant context failed for the wrong reason: ${contextError}`)
  } else {
    fail('a query with no tenant context returned rows instead of failing')
  }

  // 7. The platform role is the one path that spans tenants, by design.
  console.log('\n  platform role')
  const both = await withPlatform((tx) =>
    tx.select().from(customers).where(inArray(customers.businessId, [tenantA!, tenantB!])),
  )
  expectEqual('platform role sees both tenants', both.length, 2)

  // 8. The webhook path: an unauthenticated event resolves its tenant from a
  //    globally unique payment reference, reading one column across tenants.
  console.log('\n  webhook tenant resolution')
  const resolvedA = await resolveBusinessIdByPaymentReference(`ref-A-${suffix}`)
  expectEqual('reference for tenant A resolves to tenant A', resolvedA, tenantA)
  const resolvedB = await resolveBusinessIdByPaymentReference(`ref-B-${suffix}`)
  expectEqual('reference for tenant B resolves to tenant B', resolvedB, tenantB)
  const unknown = await resolveBusinessIdByPaymentReference(`ref-missing-${suffix}`)
  expectEqual('unknown reference resolves to nothing', unknown, null)

  // 9. Identity rows. These are global — no business_id to test — so the policy
  //    is keyed on the acting person instead. Same leak, one level up: without
  //    it the app role reads every user and every platform admin.
  console.log('\n  identity rows (users, platform_admins)')
  const userA = randomUUID()
  const userB = randomUUID()
  await withPlatform((tx) =>
    tx.insert(users).values([
      { id: userA, email: `proof-a-${suffix}@example.test`, name: 'Proof User A' },
      { id: userB, email: `proof-b-${suffix}@example.test`, name: 'Proof User B' },
    ]),
  )
  createdUsers.push(userA, userB)

  const ownRow = await withUser(userA, (tx) => tx.select().from(users))
  expectEqual('a signed-in user sees exactly one users row', ownRow.length, 1)
  expectEqual('…and it is their own', ownRow[0]?.id, userA)

  const otherRow = await withUser(userA, (tx) =>
    tx.select().from(users).where(eq(users.id, userB)),
  )
  expectEqual("asking for another person's users row by id", otherRow.length, 0)

  // The same query inside a tenant context sees the caller's own row and no one
  // else's — tenant membership does not widen identity access.
  const inTenant = await withTenant(tenantA, (tx) => tx.select().from(users), { userId: userA })
  expectEqual('a tenant context set alongside app.user_id sees only that user', inTenant.length, 1)

  // Writing somebody else's row is refused by WITH CHECK, not merely filtered.
  let identityWriteError = ''
  try {
    await withUser(userA, (tx) =>
      tx.insert(users).values({ id: userB, email: `x-${suffix}@example.test`, name: 'Impostor' }),
    )
  } catch (error) {
    identityWriteError = errorText(error)
  }
  if (/row-level security|violates row level/i.test(identityWriteError)) {
    ok('inserting a users row that is not the acting user was refused by WITH CHECK')
  } else if (identityWriteError) {
    fail(`cross-user insert failed for the wrong reason: ${identityWriteError}`)
  } else {
    fail('inserting another person’s users row was ALLOWED')
  }

  const updatedOthers = await withUser(userA, (tx) =>
    tx
      .update(users)
      .set({ name: 'Renamed by someone else' })
      .where(eq(users.id, userB))
      .returning({ id: users.id }),
  )
  expectEqual("updating another person's row", updatedOthers.length, 0)
  const updatedOwn = await withUser(userA, (tx) =>
    tx
      .update(users)
      .set({ name: 'Proof User A (renamed)' })
      .where(eq(users.id, userA))
      .returning({ id: users.id }),
  )
  expectEqual('updating your own row', updatedOwn.length, 1)

  // platform_admins is keyed on user_id, not on its own primary key: the policy
  // has to hold for a table shaped differently from `users`.
  await withPlatform((tx) =>
    tx.insert(platformAdmins).values({ userId: userA, role: 'support' }),
  )
  const adminSeenByA = await withUser(userA, (tx) => tx.select().from(platformAdmins))
  expectEqual('a platform admin can read their own admin row', adminSeenByA.length, 1)
  const adminSeenByB = await withUser(userB, (tx) => tx.select().from(platformAdmins))
  expectEqual("a non-admin sees no admin rows at all", adminSeenByB.length, 0)

  // No user context at all must raise, never return rows.
  let noUserError = ''
  try {
    await app.select().from(users)
  } catch (error) {
    noUserError = errorText(error)
  }
  if (/invalid input syntax for type uuid|unrecognized configuration parameter/i.test(noUserError)) {
    ok('a users query with no user context fails loudly instead of returning rows')
  } else if (noUserError) {
    fail(`a users query with no user context failed for the wrong reason: ${noUserError}`)
  } else {
    fail('a users query with no user context returned rows')
  }

  // 9b. The sign-in gate's premise: an account that was never invited owns nothing.
  //
  //     Neon Auth creates accounts for anyone who posts to its sign-up endpoint and
  //     has no switch to stop it, so the app refuses a *session* instead (see
  //     src/db/tenant/access.ts). That refusal is only honest if the account really
  //     can reach nothing — which is what this asserts, from the inside.
  console.log('\n  uninvited account')
  const strangerId = randomUUID()
  createdUsers.push(strangerId)
  await withPlatform((tx) =>
    tx
      .insert(users)
      .values({ id: strangerId, email: `proof-stranger-${suffix}@example.test`, name: 'Uninvited' }),
  )
  const strangerMemberships = await withPlatform((tx) =>
    tx.select().from(memberships).where(eq(memberships.userId, strangerId)),
  )
  expectEqual('an uninvited account belongs to no workspace', strangerMemberships.length, 0)

  // 10. The global tables have no predicate, so the app role holds no privilege.
  console.log('\n  global tables')
  let globalReadError = ''
  try {
    await withUser(userA, (tx) => tx.select().from(webhookEvents))
  } catch (error) {
    globalReadError = errorText(error)
  }
  if (/permission denied/i.test(globalReadError)) {
    ok('the app role is denied on webhook_events (privilege, not policy)')
  } else if (globalReadError) {
    fail(`webhook_events failed for the wrong reason: ${globalReadError}`)
  } else {
    fail('the app role could read webhook_events')
  }
} finally {
  // 11. Clean up. The purge is cross-tenant, so it uses the platform role.
  if (createdUsers.length > 0) {
    try {
      await withPlatform((tx) => tx.delete(users).where(inArray(users.id, createdUsers)))
      console.log('\n  cleanup')
      ok('proof users deleted (cascades remove their platform_admin rows)')
    } catch (error) {
      fail(`user cleanup failed: ${(error as Error).message}`)
    }
  }

  if (tenantA && tenantB) {
    try {
      await withPlatform((tx) =>
        tx.delete(businesses).where(inArray(businesses.id, [tenantA!, tenantB!])),
      )
      console.log('\n  cleanup')
      ok('proof tenants deleted (cascades remove their customers, invoices and intents)')
    } catch (error) {
      fail(`cleanup failed: ${(error as Error).message}`)
    }
  }
  await closeDbPools()
}

console.log('')
if (failures.length > 0) {
  console.error(`${failures.length} check(s) failed.`)
  process.exit(1)
}
console.log('all checks passed — tenant isolation holds on a live database')
