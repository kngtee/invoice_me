/**
 * The browser's side of this app's JSON API.
 *
 * One place decides three things that are otherwise re-decided per component:
 * cookies are sent (`same-origin`), a failure is an exception rather than a
 * silently-falsy response, and the error message the route chose is the message
 * the user sees.
 *
 * Deliberately no base URL: these routes are same-origin, and an absolute URL
 * would invite a configurable host into a place where a mistake is a credential
 * leak.
 */

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

async function parseError(response: Response): Promise<ApiError> {
  // Routes answer `{ error: "..." }`; anything else is unreadable, not empty.
  const body = (await response.json().catch(() => null)) as { error?: unknown } | null
  const message =
    typeof body?.error === 'string' && body.error.trim() !== ''
      ? body.error
      : `Request failed (${response.status})`
  return new ApiError(message, response.status)
}

export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  headers.set('accept', 'application/json')
  if (init.body !== undefined && !headers.has('content-type')) {
    headers.set('content-type', 'application/json')
  }

  const response = await fetch(path, {
    ...init,
    headers,
    // The session cookie is HttpOnly; this is what makes it travel at all.
    credentials: 'same-origin',
  })

  if (!response.ok) throw await parseError(response)

  // A route may answer 204, or 200 with no body.
  if (response.status === 204) return undefined as T
  return (await response.json()) as T
}

export function apiGet<T>(path: string): Promise<T> {
  return apiFetch<T>(path, { method: 'GET' })
}

export function apiPost<T>(path: string, body?: unknown): Promise<T> {
  return apiFetch<T>(path, {
    method: 'POST',
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

/** For partial updates, where the payload names only what changes. */
export function apiPatch<T>(path: string, body?: unknown): Promise<T> {
  return apiFetch<T>(path, {
    method: 'PATCH',
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}
