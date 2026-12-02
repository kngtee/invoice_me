import { sql } from 'drizzle-orm'
import {
  bigint,
  boolean,
  check,
  date,
  foreignKey,
  index,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core'
import { expenseMethod } from './enums'
import { files } from './storage'
import { businesses, users } from './tenancy'

export const expenseCategories = pgTable(
  'expense_categories',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 80 }).notNull(),
    /** Seeded at tenant provisioning (rent, supplies, transport, …). */
    isDefault: boolean('is_default').notNull().default(false),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('expense_categories_business_name_uq').on(t.businessId, t.name),
    unique('expense_categories_id_business_uq').on(t.id, t.businessId),
    index('expense_categories_business_idx').on(t.businessId, t.archivedAt),
  ],
)

export const expenses = pgTable(
  'expenses',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    categoryId: uuid('category_id').notNull(),
    amount: bigint('amount', { mode: 'number' }).notNull(),
    currency: varchar('currency', { length: 3 }).notNull().default('NGN'),
    spentOn: date('spent_on', { mode: 'string' }).notNull(),
    vendor: varchar('vendor', { length: 200 }),
    method: expenseMethod('method').notNull().default('cash'),
    notes: text('notes'),
    /** Composite FK below: the receipt image must belong to the same tenant. */
    receiptFileId: uuid('receipt_file_id'),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'expenses_category_tenant_fk',
      columns: [t.categoryId, t.businessId],
      foreignColumns: [expenseCategories.id, expenseCategories.businessId],
    }),
    foreignKey({
      name: 'expenses_receipt_tenant_fk',
      columns: [t.receiptFileId, t.businessId],
      foreignColumns: [files.id, files.businessId],
    }),
    check('expenses_amount_positive', sql`${t.amount} > 0`),
    index('expenses_business_date_idx').on(t.businessId, t.spentOn),
    index('expenses_business_category_idx').on(t.businessId, t.categoryId),
  ],
)
