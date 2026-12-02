import { bigint, index, pgTable, text, timestamp, unique, uuid, varchar } from 'drizzle-orm/pg-core'
import { fileKind } from './enums'
import { businesses, users } from './tenancy'

/**
 * Every stored object. s3_key is generated server-side as
 * businesses/{business_id}/{kind}/{uuid}.{ext} — a client-supplied key is never
 * accepted, or tenant A could write into tenant B's prefix.
 */
export const files = pgTable(
  'files',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    kind: fileKind('kind').notNull(),
    s3Key: text('s3_key').notNull(),
    contentType: varchar('content_type', { length: 128 }).notNull(),
    bytes: bigint('bytes', { mode: 'number' }).notNull(),
    uploadedByUserId: uuid('uploaded_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('files_s3_key_uq').on(t.s3Key),
    // Anchor for composite FKs from other tenant tables (expenses.receipt_file_id).
    unique('files_id_business_uq').on(t.id, t.businessId),
    index('files_business_kind_idx').on(t.businessId, t.kind),
  ],
)
