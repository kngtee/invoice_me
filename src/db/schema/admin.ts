import { index, pgTable, text, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core'
import { adminRole } from './enums'
import { businesses, users } from './tenancy'

/**
 * Platform staff. NOT tenants, NOT memberships — a platform admin must never
 * appear inside a tenant's member list, and must not inherit tenant roles.
 */

export const platformAdmins = pgTable(
  'platform_admins',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: adminRole('role').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('platform_admins_user_uq').on(t.userId), index('platform_admins_role_idx').on(t.role)],
)

/**
 * Append-only audit trail for privileged access. Every read that crosses a
 * tenant boundary writes here; rows without a support reference raise an alert.
 * Global (not tenant-scoped) because support acts on a tenant from outside it.
 */
export const adminAccessLog = pgTable(
  'admin_access_log',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    adminId: uuid('admin_id')
      .notNull()
      .references(() => platformAdmins.id, { onDelete: 'restrict' }),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    action: varchar('action', { length: 64 }).notNull(),
    reference: varchar('reference', { length: 120 }),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('admin_access_log_business_idx').on(t.businessId, t.createdAt),
    index('admin_access_log_admin_idx').on(t.adminId, t.createdAt),
    index('admin_access_log_reference_idx').on(t.reference),
  ],
)
