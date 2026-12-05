import { loadEnvFile } from '../db/env'

/**
 * The Neon *Management* API — a different surface from the Neon Auth runtime.
 *
 * The runtime (`NEON_AUTH_BASE_URL`) is what the app talks to for sign-in and
 * sessions. This one is authenticated with a project-scoped API key and is the only
 * place that can create or delete an account outright, or change the auth
 * configuration. It has no bearing on the browser and must stay server-side.
 *
 * Every shape below was read off the live API on 2026-12-05, not from docs, and the
 * probes are worth recording because they decide what the invitation flow can and
 * cannot do:
 *
 *   GET   /projects/{p}/branches/{b}/auth/email_and_password
 *     → 200 {enabled, email_verification_method, require_email_verification,
 *            auto_sign_in_after_verification, send_verification_email_on_sign_up,
 *            send_verification_email_on_sign_in, disable_sign_up,
 *            revoke_sessions_on_password_reset}
 *     FLAT, not nested under `email_and_password`.
 *
 *   PATCH .../email_and_password   body {disable_sign_up: bool}
 *     → 200, same flat shape. Other keys are ignored, so this is the only knob it
 *       will move.
 *
 *   POST  .../auth/users   body {email, name}
 *     → 201 {"id": "<uuid>"}
 *     duplicate email → 400 {"message": "request failed"}
 *
 *   DELETE .../auth/users/{id}
 *     → 204
 *
 *   GET/PATCH .../auth/users/{id} → 405
 *   POST/PUT  .../auth/users/{id}/password → 404
 *   GET       .../auth/users → 405
 *
 * The consequences are load-bearing:
 *
 *   - `POST /auth/users` creates an account with no credential. A `password` field
 *     is *ignored* — a one-character password and a made-up field both return 201 —
 *     and there is no endpoint anywhere to set one afterwards. An account created
 *     this way can never sign in.
 *   - So `disable_sign_up` cannot be used yet. The only password an invitee can ever
 *     have is one set through the auth service's own sign-up, and turning that off
 *     would leave every new invitee permanently locked out. `setSignUpDisabled` is
 *     here so the switch is documented and reachable the day a password path exists,
 *     not as a step to run today.
 *   - Accounts cannot be listed, so stray ones cannot be swept either.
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

export interface NeonManagementConfig {
  apiKey: string
  projectId: string
  branchId: string
}

/** Reads the three values. `neon deploy` writes the ids; the key is ours to hold. */
export function neonManagementConfig(): NeonManagementConfig {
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

function authPath(config: NeonManagementConfig, suffix: string): string {
  // Built from configuration, never from a request, so no caller can steer the URL;
  // encodeURIComponent is belt and braces.
  return `${API_ROOT}/projects/${encodeURIComponent(config.projectId)}/branches/${encodeURIComponent(config.branchId)}/auth/${suffix}`
}

async function call(
  config: NeonManagementConfig,
  path: string,
  init: { method: string; body?: unknown },
): Promise<Response> {
  try {
    return await fetch(path, {
      method: init.method,
      headers: {
        authorization: `Bearer ${config.apiKey}`,
        accept: 'application/json',
        ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: 'error',
      cache: 'no-store',
    })
  } catch (error) {
    // The URL is identical for every call and the key must never appear beside
    // anything that gets logged, so only the transport failure is reported.
    throw new NeonManagementError(`Neon API unreachable: ${(error as Error).message}`, 0)
  }
}

/**
 * Creates an account with no credential.
 *
 * Deliberately not wired into the invitation flow. This account cannot sign in and
 * cannot be given a password, so pointing an invitation at it would produce a dead
 * end. It exists for the e2e script and for provisioning fixtures; invitations keep
 * using the auth service's own sign-up, which is the only path that yields a working
 * password.
 *
 * If the address already has an account this throws with status 400.
 */
export async function createAuthUser(
  input: { email: string; name: string },
  config: NeonManagementConfig = neonManagementConfig(),
): Promise<string> {
  const response = await call(config, authPath(config, 'users'), {
    method: 'POST',
    body: { email: input.email, name: input.name },
  })

  if (!response.ok) {
    // Truncated so a failed call cannot drag an unbounded response echo into logs.
    const detail = (await response.text()).slice(0, 500)
    throw new NeonManagementError(
      response.status === 400
        ? 'That email already has an account.'
        : 'The Neon API refused to create the user.',
      response.status,
      detail,
    )
  }

  const body = (await response.json()) as { id?: unknown }
  if (typeof body.id !== 'string') {
    throw new NeonManagementError('The Neon API returned no user id.', 502)
  }
  return body.id
}

/** Deletes an account. Used by the e2e script to leave nothing behind. */
export async function deleteAuthUser(
  userId: string,
  config: NeonManagementConfig = neonManagementConfig(),
): Promise<void> {
  const response = await call(config, authPath(config, `users/${encodeURIComponent(userId)}`), {
    method: 'DELETE',
  })
  // 404 means it is already gone, which is the desired end state.
  if (!response.ok && response.status !== 404) {
    const detail = (await response.text()).slice(0, 500)
    throw new NeonManagementError(
      'The Neon API refused to delete the user.',
      response.status,
      detail,
    )
  }
}

export interface SignUpPolicy {
  enabled: boolean
  disableSignUp: boolean
  disableSignIn: boolean
  emailVerificationMethod: string | null
  requireEmailVerification: boolean
}

/**
 * Reads the auth service's email-and-password policy.
 *
 * The response is flat. Parsing it as `{email_and_password: {...}}` yields every
 * field as `false`, which reads as "sign-up is open" no matter what — so the flat
 * shape is asserted rather than assumed.
 */
export async function readSignUpPolicy(
  config: NeonManagementConfig = neonManagementConfig(),
): Promise<SignUpPolicy> {
  const response = await call(config, authPath(config, 'email_and_password'), { method: 'GET' })
  if (!response.ok) {
    throw new NeonManagementError('Could not read the sign-up policy.', response.status)
  }
  return policyFrom(await response.json())
}

/**
 * Opens or closes public sign-up at the auth service.
 *
 * Read the consequences above before calling it with `disabled = true`: the only
 * accounts that can ever hold a password are the ones made through the sign-up
 * endpoint, so closing it locks out every invitee who has not signed up yet.
 */
export async function setSignUpDisabled(
  disabled: boolean,
  config: NeonManagementConfig = neonManagementConfig(),
): Promise<SignUpPolicy> {
  const response = await call(config, authPath(config, 'email_and_password'), {
    method: 'PATCH',
    body: { disable_sign_up: disabled },
  })

  if (!response.ok) {
    const detail = (await response.text()).slice(0, 500)
    throw new NeonManagementError(
      'The Neon API refused the sign-up setting.',
      response.status,
      detail,
    )
  }

  return policyFrom(await response.json())
}

function policyFrom(body: unknown): SignUpPolicy {
  const fields = (body ?? {}) as Record<string, unknown>
  return {
    enabled: fields.enabled === true,
    disableSignUp: fields.disable_sign_up === true,
    disableSignIn: fields.disable_sign_in === true,
    emailVerificationMethod:
      typeof fields.email_verification_method === 'string' ? fields.email_verification_method : null,
    requireEmailVerification: fields.require_email_verification === true,
  }
}
