import { sql } from 'drizzle-orm'
import {
  foreignKey,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core'
import { platformAdmins } from './admin'
import { notificationType, planTier, subscriptionStatus } from './enums'
import { invoices } from './invoices'
import { businesses, users } from './tenancy'

export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    recipientUserId: uuid('recipient_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    type: notificationType('type').notNull(),
    invoiceId: uuid('invoice_id'),
    readAt: timestamp('read_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // The invoice, when present, must belong to the same tenant. With
    // invoice_id NULL the composite key is skipped by MATCH SIMPLE, which is
    // what we want — a business-level notification has no invoice.
    foreignKey({
      name: 'notifications_invoice_tenant_fk',
      columns: [t.invoiceId, t.businessId],
      foreignColumns: [invoices.id, invoices.businessId],
    }).onDelete('cascade'),
    index('notifications_business_recipient_idx').on(t.businessId, t.recipientUserId, t.createdAt),
    index('notifications_unread_idx')
      .on(t.businessId, t.recipientUserId)
      .where(sql`${t.readAt} is null`),
  ],
)

/** Platform's own billing — scoped to the tenant, never to the user. */
export const subscriptions = pgTable(
  'subscriptions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    plan: planTier('plan').notNull().default('free'),
    status: subscriptionStatus('status').notNull().default('active'),
    currentPeriodEnd: timestamp('current_period_end', { withTimezone: true }),
    paystackSubscriptionCode: varchar('paystack_subscription_code', { length: 64 }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('subscriptions_paystack_code_uq').on(t.paystackSubscriptionCode),
    // A tenant has at most one subscription that can be billed.
    uniqueIndex('subscriptions_one_billable_uq')
      .on(t.businessId)
      .where(sql`${t.status} in ('trialing', 'active', 'past_due')`),
    index('subscriptions_business_idx').on(t.businessId),
  ],
)

/**
 * GLOBAL, not tenant-scoped. Logs raw provider events including ones whose
 * tenant cannot be resolved (unknown reference), which is exactly the case an
 * operator needs to debug. Read only through the platform role. Listed in
 * NON_TENANT_BUSINESS_SCOPED so the registry check does not flag it.
 */
export const webhookEvents = pgTable(
  'webhook_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    provider: varchar('provider', { length: 32 }).notNull().default('paystack'),
    eventId: varchar('event_id', { length: 128 }).notNull(),
    type: varchar('type', { length: 64 }).notNull(),
    businessId: uuid('business_id').references(() => businesses.id, { onDelete: 'set null' }),
    payload: jsonb('payload').notNull(),
    /**
     * The exact bytes Paystack signed. JSONB normalises key order and drops duplicate
     * keys, so a parsed payload can never be re-verified — this column is what makes
     * "was this event really from Paystack?" answerable after the request is gone.
     */
    rawBody: text('raw_body'),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
    processedAt: timestamp('processed_at', { withTimezone: true }),
    error: text('error'),
  },
  (t) => [
    unique('webhook_events_provider_event_uq').on(t.provider, t.eventId),
    index('webhook_events_received_idx').on(t.receivedAt),
    index('webhook_events_unprocessed_idx')
      .on(t.provider, t.receivedAt)
      .where(sql`${t.processedAt} is null`),
  ],
)

/**
 * Tenant-scoped audit trail. Written on bank changes, voids, role changes and
 * every platform access. `actorUserId` and `actorAdminId` are mutually exclusive
 * in practice — a human is one or the other, never both.
 */
export const auditLogs = pgTable(
  'audit_logs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    actorAdminId: uuid('actor_admin_id').references(() => platformAdmins.id, { onDelete: 'set null' }),
    action: varchar('action', { length: 64 }).notNull(),
    entity: varchar('entity', { length: 64 }).notNull(),
    entityId: uuid('entity_id'),
    before: jsonb('before'),
    after: jsonb('after'),
    ip: varchar('ip', { length: 45 }),
    userAgent: text('user_agent'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('audit_logs_business_created_idx').on(t.businessId, t.createdAt),
    index('audit_logs_entity_idx').on(t.businessId, t.entity, t.entityId),
  ],
)
