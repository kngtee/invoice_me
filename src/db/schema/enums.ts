import { pgEnum } from 'drizzle-orm/pg-core'

/**
 * Enum values are stored in Postgres, so changing one is a migration.
 * Adding a value at the END of a list is cheap; reordering is not.
 */

export const businessStatus = pgEnum('business_status', [
  'active',
  'suspended_billing',
  'suspended_compliance',
  'deleted',
  /**
   * A tenant that exists because an invitation was sent, and has not been claimed
   * yet. It is real — the row, the owner invitation and the slug all exist — so a
   * failed send never has to be undone: resending is just another invitation.
   * Appended last: order in this list is migration order, so new values go at the end.
   */
  'pending_invitation',
])

export const membershipRole = pgEnum('membership_role', [
  'owner',
  'admin',
  'accountant',
  'member',
  'viewer',
])

export const invoiceStatus = pgEnum('invoice_status', [
  'draft',
  'sent',
  'viewed',
  'partially_paid',
  'paid',
  'overdue',
  'void',
])

export const invoiceTemplate = pgEnum('invoice_template', ['minimal', 'classic'])

export const paymentMethod = pgEnum('payment_method', ['link', 'cash', 'transfer'])

export const paymentStatus = pgEnum('payment_status', [
  'pending',
  'succeeded',
  'failed',
  'refunded',
])

export const paymentIntentStatus = pgEnum('payment_intent_status', [
  'pending',
  'succeeded',
  'failed',
  'abandoned',
  'expired',
])

export const planTier = pgEnum('plan_tier', ['free', 'pro', 'business'])

export const subscriptionStatus = pgEnum('subscription_status', [
  'trialing',
  'active',
  'past_due',
  'canceled',
  'suspended',
])

export const adminRole = pgEnum('admin_role', ['support', 'finance', 'engineer'])

export const notificationType = pgEnum('notification_type', [
  'invoice_viewed',
  'invoice_paid',
  'invoice_overdue',
  'payment_flagged',
])

export const fileKind = pgEnum('file_kind', ['logo', 'receipt', 'invoice_pdf'])

export const expenseMethod = pgEnum('expense_method', ['cash', 'transfer', 'card', 'other'])
