import { users } from '../db/schema'
import { withUser } from '../db/tenant/client'

/**
 * Just-in-time provisioning of the `users` row.
 *
 * The auth service owns identity: it creates the account, checks the password and
 * issues the session. Our `users` table is the local mirror that memberships and
 * invitations point at, because a foreign key cannot reference another service. So
 * the row has to be created the first time somebody signs in, and kept in step
 * afterwards.
 *
 * Two deliberate choices:
 *
 * - **Signed in, not signed up.** Any path that yields a verified session
 *   provisions, so a user created in the Neon console — or by an invitation flow
 *   that never calls our sign-up — is treated the same as one who registered here.
 *
 * - **The app role, in the user's own context.** `users` is protected by a
 *   `user_self` policy keyed on `app.user_id`, so provisioning runs inside
 *   `withUser(identity.userId)`: the row being written is the id in the setting,
 *   which is exactly what WITH CHECK allows. A transaction with no user context
 *   cannot touch this table at all — the row would be unverifiable, not merely
 *   unauthorized. It must never run as the platform role either: creating your own
 *   mirror row belongs to your session, not to a cross-tenant administrative path.
 *
 * `users.password_hash` stays null on purpose. This app never verifies a password;
 * if it ever does, that is the moment to revisit who owns this table.
 */

export class UserProvisionError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UserProvisionError'
  }
}

export interface AuthIdentity {
  /** Neon Auth user id — becomes users.id. */
  userId: string
  email: string | null
  name: string | null
  emailVerified: boolean
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

/** Postgres error code, dug out of however the driver nested it. */
function pgCode(error: unknown): string | null {
  let current: unknown = error
  for (let depth = 0; current && depth < 5; depth += 1) {
    const code = (current as { code?: unknown }).code
    if (typeof code === 'string') return code
    current = (current as { cause?: unknown }).cause
  }
  return null
}

/**
 * Creates or refreshes the local row for a signed-in identity. Returns its id.
 *
 * Upsert, not insert: signing in again is the normal case, and it is also how the
 * row follows a rename or a newly verified email at the auth service. Concurrent
 * sign-ins race harmlessly — `ON CONFLICT (id)` makes the second one an update.
 */
export async function ensureUserRow(identity: AuthIdentity): Promise<string> {
  if (!UUID_RE.test(identity.userId)) {
    throw new UserProvisionError('Auth user id is not a uuid.')
  }

  const email = identity.email?.trim()
  if (!email || !email.includes('@')) {
    // `users.email` is NOT NULL, and guessing one would mean inventing an identity.
    throw new UserProvisionError('Auth user has no email address; cannot create the users row.')
  }

  const localPart = email.split('@')[0]?.slice(0, 200) ?? ''
  const name = identity.name?.trim() || localPart || 'User'

  try {
    const [row] = await withUser(identity.userId, (tx) =>
      tx
        .insert(users)
        .values({
          id: identity.userId,
          email,
          name,
          emailVerifiedAt: identity.emailVerified ? new Date() : null,
        })
        .onConflictDoUpdate({
          target: users.id,
          set: {
            email,
            name,
            updatedAt: new Date(),
            // Only ever set, never cleared: losing the verified timestamp because a
            // later response omitted the flag would revoke a fact we already knew.
            ...(identity.emailVerified ? { emailVerifiedAt: new Date() } : {}),
          },
        })
        .returning({ id: users.id }),
    )

    if (!row) throw new UserProvisionError('Upsert returned no row.')
    return row.id
  } catch (error) {
    if (error instanceof UserProvisionError) throw error

    // A unique violation on `lower(email)` is not a race: it means another
    // identity already owns this address, which the auth service should have
    // prevented. Adopting that row would hand one account's tenants to another,
    // so this fails closed and loudly.
    if (pgCode(error) === '23505') {
      throw new UserProvisionError(
        'This email address already belongs to a different local user row.',
      )
    }

    throw error
  }
}
