import { sql } from 'drizzle-orm'
import {
  bigint,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core'
import { customers } from './customers'
import { invoiceStatus, invoiceTemplate, paymentIntentStatus, paymentMethod, paymentStatus } from './enums'
import { businesses, users } from './tenancy'

/**
 * Note on FK actions below: composite tenant FKs use NO ACTION (the default),
 * not RESTRICT. NO ACTION is checked at end of statement, so deleting a
 * business still cascades cleanly through customers → invoices → children,
 * while an ordinary "delete this customer" with invoices present is refused.
 * RESTRICT would check immediately and break tenant purge.
 */

export const invoices = pgTable(
  'invoices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    customerId: uuid('customer_id').notNull(),
    /** Unique within the tenant only: (business_id, number). */
    number: varchar('number', { length: 32 }).notNull(),
    status: invoiceStatus('status').notNull().default('draft'),
    issueDate: date('issue_date', { mode: 'string' }).notNull(),
    dueDate: date('due_date', { mode: 'string' }),
    notes: text('notes'),
    terms: text('terms'),
    template: invoiceTemplate('template').notNull().default('minimal'),
    currency: varchar('currency', { length: 3 }).notNull().default('NGN'),
    /** All money in minor units (kobo) as integers. */
    subtotal: bigint('subtotal', { mode: 'number' }).notNull().default(0),
    tax: bigint('tax', { mode: 'number' }).notNull().default(0),
    discount: bigint('discount', { mode: 'number' }).notNull().default(0),
    total: bigint('total', { mode: 'number' }).notNull().default(0),
    /** Derived from payments on every payment. Never set by hand. */
    amountPaid: bigint('amount_paid', { mode: 'number' }).notNull().default(0),
    /** Unguessable, globally unique. The only key to the public page. */
    publicToken: varchar('public_token', { length: 64 }).notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    viewedAt: timestamp('viewed_at', { withTimezone: true }),
    voidedAt: timestamp('voided_at', { withTimezone: true }),
    voidReason: text('void_reason'),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('invoices_public_token_uq').on(t.publicToken),
    unique('invoices_business_number_uq').on(t.businessId, t.number),
    // Anchor for composite FKs from invoice_items, payment_intents, payments, notifications.
    unique('invoices_id_business_uq').on(t.id, t.businessId),
    // The cross-tenant guard: an invoice in tenant A cannot reference tenant B's customer.
    foreignKey({
      name: 'invoices_customer_tenant_fk',
      columns: [t.customerId, t.businessId],
      foreignColumns: [customers.id, customers.businessId],
    }),
    check('invoices_total_nonneg', sql`${t.total} >= 0`),
    check('invoices_amount_paid_nonneg', sql`${t.amountPaid} >= 0`),
    check('invoices_discount_nonneg', sql`${t.discount} >= 0`),
    check('invoices_number_nonempty', sql`length(${t.number}) > 0`),
    // business_id leads every feature index so RLS predicates stay index-supported.
    index('invoices_business_status_due_idx').on(t.businessId, t.status, t.dueDate),
    index('invoices_business_customer_idx').on(t.businessId, t.customerId),
    index('invoices_business_issue_idx').on(t.businessId, t.issueDate),
  ],
)

export const invoiceItems = pgTable(
  'invoice_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    invoiceId: uuid('invoice_id').notNull(),
    description: varchar('description', { length: 500 }).notNull(),
    /** numeric, not integer: 2.5 hours of work is a real line item. */
    quantity: numeric('quantity', { precision: 12, scale: 3 }).notNull().default('1'),
    unitPrice: bigint('unit_price', { mode: 'number' }).notNull(),
    lineTotal: bigint('line_total', { mode: 'number' }).notNull(),
    position: integer('position').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'invoice_items_invoice_tenant_fk',
      columns: [t.invoiceId, t.businessId],
      foreignColumns: [invoices.id, invoices.businessId],
    }).onDelete('cascade'),
    check('invoice_items_line_total_nonneg', sql`${t.lineTotal} >= 0`),
    check('invoice_items_quantity_positive', sql`${t.quantity} > 0`),
    index('invoice_items_business_invoice_idx').on(t.businessId, t.invoiceId, t.position),
  ],
)

/**
 * Replaces a single invoices.paystack_reference. Links are regenerated when they
 * expire or the amount changes; without this table, a customer paying the OLD
 * link would never reconcile. Every reference ever issued stays resolvable.
 */
export const paymentIntents = pgTable(
  'payment_intents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    invoiceId: uuid('invoice_id').notNull(),
    /** Globally unique: the webhook resolves tenant from this. */
    reference: varchar('reference', { length: 128 }).notNull(),
    amount: bigint('amount', { mode: 'number' }).notNull(),
    currency: varchar('currency', { length: 3 }).notNull(),
    status: paymentIntentStatus('status').notNull().default('pending'),
    authorizationUrl: text('authorization_url'),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    supersededAt: timestamp('superseded_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('payment_intents_reference_uq').on(t.reference),
    foreignKey({
      name: 'payment_intents_invoice_tenant_fk',
      columns: [t.invoiceId, t.businessId],
      foreignColumns: [invoices.id, invoices.businessId],
    }),
    check('payment_intents_amount_positive', sql`${t.amount} > 0`),
    // At most one live intent per invoice: a second Pay click must reuse or
    // supersede, not race the first.
    uniqueIndex('payment_intents_one_live_uq')
      .on(t.businessId, t.invoiceId)
      .where(sql`${t.status} = 'pending' and ${t.supersededAt} is null`),
    index('payment_intents_business_status_idx').on(t.businessId, t.status),
    index('payment_intents_invoice_idx').on(t.invoiceId),
  ],
)

export const payments = pgTable(
  'payments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    invoiceId: uuid('invoice_id').notNull(),
    amount: bigint('amount', { mode: 'number' }).notNull(),
    currency: varchar('currency', { length: 3 }).notNull(),
    method: paymentMethod('method').notNull(),
    status: paymentStatus('status').notNull().default('succeeded'),
    /** Null for cash; unique when present — this is what makes webhooks idempotent. */
    providerReference: varchar('provider_reference', { length: 128 }),
    fees: bigint('fees', { mode: 'number' }).notNull().default(0),
    platformFee: bigint('platform_fee', { mode: 'number' }).notNull().default(0),
    paidAt: timestamp('paid_at', { withTimezone: true }).notNull().defaultNow(),
    recordedByUserId: uuid('recorded_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    rawPayload: jsonb('raw_payload'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('payments_provider_reference_uq')
      .on(t.providerReference)
      .where(sql`${t.providerReference} is not null`),
    foreignKey({
      name: 'payments_invoice_tenant_fk',
      columns: [t.invoiceId, t.businessId],
      foreignColumns: [invoices.id, invoices.businessId],
    }),
    check('payments_amount_positive', sql`${t.amount} > 0`),
    // A link payment without a provider reference can never be reconciled.
    check(
      'payments_link_requires_reference',
      sql`${t.method} <> 'link' or ${t.providerReference} is not null`,
    ),
    index('payments_business_paid_at_idx').on(t.businessId, t.paidAt),
    index('payments_business_invoice_idx').on(t.businessId, t.invoiceId),
  ],
)
