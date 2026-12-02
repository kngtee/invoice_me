import { sql } from 'drizzle-orm'
import {
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core'
import { businesses } from './tenancy'

/**
 * Payout destination for a tenant. One active account at a time; a bank change
 * retires the old row and creates a new Paystack subaccount rather than editing
 * in place, so payments already routed to the old subaccount stay attributable.
 *
 * account_number_enc is ciphertext from envelope encryption with a per-tenant
 * data key: the stored value is {keyId}:{iv}:{ciphertext}:{tag}. Never plaintext,
 * never a shared key across tenants. account_number_last4 exists so the UI can
 * show "•••• 1234" without decrypting.
 */
export const bankAccounts = pgTable(
  'bank_accounts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    bankCode: varchar('bank_code', { length: 10 }).notNull(),
    accountName: varchar('account_name', { length: 200 }).notNull(),
    accountNumberEnc: text('account_number_enc').notNull(),
    accountNumberLast4: varchar('account_number_last4', { length: 4 }).notNull(),
    paystackSubaccountCode: varchar('paystack_subaccount_code', { length: 64 }),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    retiredAt: timestamp('retired_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('bank_accounts_subaccount_uq').on(t.paystackSubaccountCode),
    uniqueIndex('bank_accounts_one_active_uq').on(t.businessId).where(sql`${t.retiredAt} is null`),
    index('bank_accounts_business_idx').on(t.businessId, t.retiredAt),
  ],
)
