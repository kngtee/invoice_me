import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

/**
 * Paystack, as this app uses it.
 *
 * Split in two on purpose, because two different things reach this file:
 *
 *   The **webhook** is unauthenticated and its only credential is a signature. The
 *   checks below run before anything is trusted, and none of them need the network.
 *   `verifyTransaction` is the one outbound call, and it is deliberately a second
 *   opinion: a valid signature proves the request came from Paystack, not that the
 *   transaction it describes was settled, or for the right merchant.
 *
 *   The **page** (`/i/{token}`) never talks to Paystack directly. It asks our own
 *   route to initialise a transaction, so the secret key stays on the server and the
 *   browser never chooses the tenant, the amount, or the subaccount.
 *
 * Every function takes its secret and base URL as arguments rather than reading
 * process.env: the webhook tests sign payloads and check results without a network
 * or a configured key.
 */

export const PAYSTACK_API = 'https://api.paystack.co'

export class PaystackError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly detail: string | null = null,
  ) {
    super(message)
    this.name = 'PaystackError'
  }
}

/**
 * `x-paystack-signature` is an HMAC-SHA512 of the **raw** body.
 *
 * Raw, not re-serialised: `JSON.stringify(JSON.parse(body))` reorders keys and
 * changes whitespace, and the signature would never match again. That is why the
 * webhook route reads `request.text()` and only then parses.
 *
 * The comparison is constant-time because a byte-by-byte early exit is a timing
 * oracle on the secret. A length mismatch is rejected first — `timingSafeEqual`
 * throws on unequal buffers.
 */
export function verifyWebhookSignature(rawBody: string, signature: string | null, secret: string): boolean {
  if (!signature || !secret) return false

  const expected = createHmac('sha512', secret).update(rawBody, 'utf8').digest('hex')
  const given = signature.trim().toLowerCase()

  if (given.length !== expected.length) return false
  return timingSafeEqual(Buffer.from(expected, 'utf8'), Buffer.from(given, 'utf8'))
}

/**
 * A reference for one payment attempt: `inv_<16 hex>_<10 hex>`.
 *
 * ASCII and underscores only, because `resolveBusinessIdByPaymentReference` accepts
 * `[A-Za-z0-9_.:-]` and the webhook handler hard-rejects anything else. Unique per
 * attempt, so a regenerated link is a new reference and the old one stays resolvable
 * — `payment_intents` is what makes that true.
 */
export function newPaymentReference(): string {
  return `inv_${randomBytes(8).toString('hex')}_${randomBytes(5).toString('hex')}`
}

export interface InitTransactionInput {
  secretKey: string
  baseUrl?: string
  email: string
  /** Minor units. Paystack's `amount` for NGN is kobo, the same unit we store. */
  amountKobo: number
  reference: string
  callbackUrl: string
  /** Paid into this subaccount, which is how merchant money never touches us. */
  subaccountCode?: string | null
  /** Optional per-tenant split override, in percent of the transaction. */
  platformSharePercent?: number | null
  metadata?: Record<string, unknown>
}

export interface InitTransactionResult {
  authorizationUrl: string
  accessCode: string
  reference: string
}

/**
 * Creates a transaction and returns the URL to send the customer to.
 *
 * The request body is assembled field by field from checked values; the caller
 * cannot pass through an arbitrary payload, so no request body from a browser can
 * reach Paystack intact.
 */
export async function initializeTransaction(
  input: InitTransactionInput,
): Promise<InitTransactionResult> {
  if (!Number.isSafeInteger(input.amountKobo) || input.amountKobo <= 0) {
    throw new PaystackError('Amount must be a positive number of kobo.', 0)
  }

  const body: Record<string, unknown> = {
    email: input.email,
    amount: input.amountKobo,
    reference: input.reference,
    callback_url: input.callbackUrl,
    metadata: input.metadata ?? {},
  }

  if (input.subaccountCode) {
    body.subaccount = input.subaccountCode
    // Paystack only accepts a number of acceptable types here; a percentage is the
    // one the PRD's fee model assumes.
    if (input.platformSharePercent != null) {
      body.transaction_charge = `${input.platformSharePercent}%`
    }
  }

  const response = await paystackFetch(input.secretKey, input.baseUrl, '/transaction/initialize', {
    method: 'POST',
    body,
  })

  const data = response as { authorization_url?: unknown; access_code?: unknown; reference?: unknown }
  if (
    typeof data.authorization_url !== 'string' ||
    typeof data.access_code !== 'string' ||
    typeof data.reference !== 'string'
  ) {
    throw new PaystackError('Paystack returned an unreadable transaction.', 502)
  }

  return {
    authorizationUrl: data.authorization_url,
    accessCode: data.access_code,
    reference: data.reference,
  }
}

export interface VerifiedTransaction {
  reference: string
  status: string
  amountKobo: number
  currency: string
  subaccountCode: string | null
  paidAt: string | null
  /** The transaction's own id — what `payments.provider_reference` is keyed on. */
  transactionId: string | null
  raw: unknown
}

/**
 * Asks Paystack what the transaction really is, by reference.
 *
 * The webhook's claim is only a claim until this returns. A forged event fails the
 * signature check already, but a *replayed* one does not, and neither does a
 * transaction that was created and then abandoned.
 */
export async function verifyTransaction(
  secretKey: string,
  reference: string,
  baseUrl?: string,
): Promise<VerifiedTransaction | null> {
  let response: unknown
  try {
    response = await paystackFetch(
      secretKey,
      baseUrl,
      `/transaction/verify/${encodeURIComponent(reference)}`,
      { method: 'GET' },
    )
  } catch (error) {
    // A 404 is "no such transaction", which is an answer, not an outage.
    if (error instanceof PaystackError && error.status === 404) return null
    throw error
  }

  const data = response as Record<string, unknown>
  const amount = typeof data.amount === 'number' ? data.amount : null
  const status = typeof data.status === 'string' ? data.status : null
  const reference2 = typeof data.reference === 'string' ? data.reference : null

  if (amount === null || status === null || reference2 === null) {
    throw new PaystackError('Paystack returned an unreadable transaction.', 502)
  }

  return {
    reference: reference2,
    status,
    amountKobo: amount,
    currency: typeof data.currency === 'string' ? data.currency : 'NGN',
    subaccountCode:
      typeof data.subaccount === 'object' && data.subaccount !== null
        ? ((data.subaccount as { subaccount_code?: unknown }).subaccount_code as string | null) ??
          null
        : null,
    paidAt: typeof data.paid_at === 'string' ? data.paid_at : null,
    transactionId: data.id != null ? String(data.id) : null,
    raw: data,
  }
}

/** One shape for every call: `{status, message, data}` in, `data` out. */
async function paystackFetch(
  secretKey: string,
  baseUrl: string | undefined,
  path: string,
  init: { method: 'GET' | 'POST'; body?: unknown },
): Promise<unknown> {
  if (!secretKey) {
    throw new PaystackError('Paystack is not configured.', 503)
  }

  let response: Response
  try {
    response = await fetch(`${baseUrl ?? PAYSTACK_API}${path}`, {
      method: init.method,
      headers: {
        authorization: `Bearer ${secretKey}`,
        accept: 'application/json',
        ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(15_000),
      redirect: 'error',
      cache: 'no-store',
    })
  } catch (error) {
    throw new PaystackError(`Paystack unreachable: ${(error as Error).message}`, 0)
  }

  if (!response.ok) {
    const detail = (await response.text()).slice(0, 500)
    throw new PaystackError('Paystack refused the request.', response.status, detail)
  }

  const body = (await response.json().catch(() => null)) as { status?: unknown; data?: unknown } | null
  if (!body || body.status !== true) {
    throw new PaystackError('Paystack returned a failed response.', 502)
  }
  return body.data
}
