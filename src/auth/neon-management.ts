import { loadEnvFile } from '../db/env'

/**
 * The one Management API call this project needs: deleting an auth account.
 *
 * The auth service's own `POST /delete-user` answers 404 on Managed Better Auth, so
 * `auth:e2e` had no way to clean up the account it creates — the branch accumulated
 * test users with no route to remove them. `DELETE /projects/{p}/branches/{b}/auth/users/{id}`
 * does, and was verified live on 2026-12-05 (204; 404 for an account already gone).
 *
 * Two neighbouring endpoints were probed and left out on purpose, because building
 * around them would be dead code:
 *
 *   POST  .../auth/users {email, name}   → 201, but the account has no credential and
 *                                          cannot be given one (405 for GET/PATCH on a
 *                                          user, 404 for any /password route).
 *   PATCH .../email_and_password {disable_sign_up} → 200, and unusable for the same
 *                                          reason: sign-up is the only thing that
 *                                          gives an invitee a password.
 *
 * The key is project-scoped and can delete accounts, so it stays server-side: nothing
 * under src/app may import this.
 */

const API_ROOT = 'https://console.neon.tech/api/v2'
const TIMEOUT_MS = 15_000

export class NeonManagementError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly detail: string | null = null,
  ) {
    super(message)
    this.name = 'NeonManagementError'
  }
}

interface Config {
  apiKey: string
  projectId: string
  branchId: string
}

function config(): Config {
  loadEnvFile()
  const apiKey = process.env.NEON_API_KEY?.trim()
  const projectId = process.env.NEON_PROJECT_ID?.trim()
  const branchId = process.env.NEON_BRANCH_ID?.trim()

  const missing = [
    !apiKey && 'NEON_API_KEY',
    !projectId && 'NEON_PROJECT_ID',
    !branchId && 'NEON_BRANCH_ID',
  ].filter(Boolean)

  if (missing.length > 0) {
    throw new NeonManagementError(
      `Neon management API is not configured: ${missing.join(', ')} missing.`,
      0,
    )
  }
  return { apiKey: apiKey as string, projectId: projectId as string, branchId: branchId as string }
}

/** Deletes an account. Resolves when it is gone; 404 counts as gone. */
export async function deleteAuthUser(
  userId: string,
  settings: Config = config(),
): Promise<void> {
  // Built from configuration, never from a request, so no caller can steer the URL.
  const path = `${API_ROOT}/projects/${encodeURIComponent(settings.projectId)}/branches/${encodeURIComponent(settings.branchId)}/auth/users/${encodeURIComponent(userId)}`

  let response: Response
  try {
    response = await fetch(path, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${settings.apiKey}`, accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: 'error',
      cache: 'no-store',
    })
  } catch (error) {
    // The URL is identical for every call and the key must never sit beside anything
    // that gets logged, so only the transport failure is reported.
    throw new NeonManagementError(`Neon API unreachable: ${(error as Error).message}`, 0)
  }

  if (!response.ok && response.status !== 404) {
    const detail = (await response.text()).slice(0, 500)
    throw new NeonManagementError(
      'The Neon API refused to delete the user.',
      response.status,
      detail,
    )
  }
}
