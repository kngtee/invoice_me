import { sql } from 'drizzle-orm'
import {
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core'
import { businessStatus, membershipRole } from './enums'

/**
 * Tenancy root. `businesses` IS the tenant: every tenant-scoped table carries
 * business_id, and `memberships` is the source of truth for who may reach it.
 * There is deliberately no `businesses.owner_id` — see memberships_one_owner_uq.
 */

export type BusinessSettings = {
  timezone?: string
  defaultTemplate?: 'minimal' | 'classic'
  invoiceNumberReset?: 'never' | 'yearly'
  platformBranding?: boolean
  absorbPaystackFees?: boolean
}

/** Global identity. Mirrors the fields Better Auth expects; not tenant-scoped. */
export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    email: varchar('email', { length: 320 }).notNull(),
    emailVerifiedAt: timestamp('email_verified_at', { withTimezone: true }),
    name: varchar('name', { length: 200 }).notNull(),
    imageUrl: text('image_url'),
    passwordHash: text('password_hash'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Case-insensitive uniqueness: Emeka@x.com and emeka@x.com are one person.
    // Always query with lower(email) = lower($1) so this index is used.
    uniqueIndex('users_email_lower_uq').on(sql`lower(${t.email})`),
  ],
)

export const businesses = pgTable(
  'businesses',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Reserved for {slug}.app.com routing (v1.1). Global, so also tenant impersonation surface. */
    slug: varchar('slug', { length: 63 }).notNull(),
    name: varchar('name', { length: 200 }).notNull(),
    status: businessStatus('status').notNull().default('active'),
    currency: varchar('currency', { length: 3 }).notNull().default('NGN'),
    invoicePrefix: varchar('invoice_prefix', { length: 16 }).notNull().default('INV'),
    /** Atomic per-tenant counter. Increment with UPDATE ... RETURNING, never a global sequence. */
    nextInvoiceNo: integer('next_invoice_no').notNull().default(1),
    brandColor: varchar('brand_color', { length: 7 }),
    /**
     * Deliberately not a foreign key: files.business_id references businesses.id,
     * so a real FK here is a cycle. Validated in the app layer; a logo file must
     * always belong to this tenant and be of kind 'logo'.
     */
    logoFileId: uuid('logo_file_id'),
    settings: jsonb('settings').$type<BusinessSettings>().notNull().default(sql`'{}'::jsonb`),
    /** Mirror of bank_accounts.paystack_subaccount_code for fast webhook matching. */
    paystackSubaccountCode: varchar('paystack_subaccount_code', { length: 64 }),
    trialEndsAt: timestamp('trial_ends_at', { withTimezone: true }),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('businesses_slug_uq').on(t.slug),
    uniqueIndex('businesses_paystack_subaccount_uq').on(t.paystackSubaccountCode),
    index('businesses_status_idx').on(t.status),
  ],
)

export const memberships = pgTable(
  'memberships',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: membershipRole('role').notNull().default('member'),
    invitedByUserId: uuid('invited_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('memberships_business_user_uq').on(t.businessId, t.userId),
    // At most one owner per tenant. "At least one" is enforced by the
    // transfer-ownership transaction; the database cannot express it.
    uniqueIndex('memberships_one_owner_uq').on(t.businessId).where(sql`${t.role} = 'owner'`),
    index('memberships_user_idx').on(t.userId),
  ],
)

export const invitations = pgTable(
  'invitations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    email: varchar('email', { length: 320 }).notNull(),
    role: membershipRole('role').notNull().default('member'),
    /** Only the hash is stored; the raw token lives in the email only. */
    tokenHash: varchar('token_hash', { length: 64 }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    invitedByUserId: uuid('invited_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('invitations_token_hash_uq').on(t.tokenHash),
    // One open invitation per email per tenant.
    uniqueIndex('invitations_open_uq')
      .on(t.businessId, sql`lower(${t.email})`)
      .where(sql`${t.acceptedAt} is null`),
    index('invitations_business_idx').on(t.businessId, t.createdAt),
  ],
)
