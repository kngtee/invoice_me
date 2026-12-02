import { index, pgTable, text, timestamp, unique, uuid, varchar } from 'drizzle-orm/pg-core'
import { businesses } from './tenancy'

/**
 * A customer belongs to exactly one tenant. The same human buying from two
 * merchants is two rows — intentional: it stops one merchant from enumerating
 * another's customer list, and it keeps the RLS predicate trivial.
 */
export const customers = pgTable(
  'customers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 200 }).notNull(),
    email: varchar('email', { length: 320 }),
    phone: varchar('phone', { length: 32 }),
    address: text('address'),
    notes: text('notes'),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Required by Postgres for the composite FK from invoices(customer_id, business_id):
    // a foreign key must reference a UNIQUE CONSTRAINT, not merely a unique index.
    unique('customers_id_business_uq').on(t.id, t.businessId),
    index('customers_business_active_idx').on(t.businessId, t.archivedAt),
    index('customers_business_name_idx').on(t.businessId, t.name),
  ],
)
