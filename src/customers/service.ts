import { and, asc, eq, isNull } from 'drizzle-orm'
import { customers } from '../db/schema'
import { withTenant } from '../db/tenant/client'

/**
 * Customers: the people an invoice is addressed to.
 *
 * There is no unique email per tenant, deliberately. In Nigeria a small business
 * frequently bills the same person at one address for two different trading names, and
 * an invoice is a document, not a contact record — so two rows is the honest model. What
 * is enforced is that a row has a name, because an invoice with no customer cannot be
 * rendered on the public page.
 */

export interface CustomerSummary {
  id: string
  name: string
  email: string | null
  phone: string | null
  createdAt: string
}

export class CustomerError extends Error {
  constructor(
    readonly code: 'invalid',
    message: string,
  ) {
    super(message)
    this.name = 'CustomerError'
  }
}

const MAX_NAME = 200
const MAX_EMAIL = 320
const MAX_PHONE = 32

export async function listCustomers(businessId: string): Promise<CustomerSummary[]> {
  const rows = await withTenant(businessId, (tx) =>
    tx
      .select({
        id: customers.id,
        name: customers.name,
        email: customers.email,
        phone: customers.phone,
        createdAt: customers.createdAt,
      })
      .from(customers)
      .where(and(eq(customers.businessId, businessId), isNull(customers.archivedAt)))
      .orderBy(asc(customers.name))
      .limit(200),
  )

  return rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() }))
}

export interface CreateCustomerInput {
  name: string
  email?: string | null
  phone?: string | null
  address?: string | null
}

export async function createCustomer(
  businessId: string,
  input: CreateCustomerInput,
): Promise<CustomerSummary> {
  const name = input.name.trim()
  if (name === '') throw new CustomerError('invalid', 'A customer needs a name.')
  if (name.length > MAX_NAME) {
    throw new CustomerError('invalid', `Keep the name under ${MAX_NAME} characters.`)
  }

  // Empty string and null both mean "not given", and are stored as null: an empty
  // string would render as a blank line on the invoice and compare unequal to null.
  const email = input.email?.trim().toLowerCase() || null
  if (email && (email.length > MAX_EMAIL || !email.includes('@') || email.startsWith('@'))) {
    throw new CustomerError('invalid', 'That does not look like an email address.')
  }

  const phone = input.phone?.trim() || null
  if (phone && phone.length > MAX_PHONE) {
    throw new CustomerError('invalid', `Keep the phone number under ${MAX_PHONE} characters.`)
  }

  const [row] = await withTenant(businessId, (tx) =>
    tx
      .insert(customers)
      .values({
        businessId,
        name,
        email,
        phone,
        address: input.address?.trim() || null,
      })
      .returning({
        id: customers.id,
        name: customers.name,
        email: customers.email,
        phone: customers.phone,
        createdAt: customers.createdAt,
      }),
  )

  if (!row) throw new CustomerError('invalid', 'Could not create that customer.')

  return { ...row, createdAt: row.createdAt.toISOString() }
}
