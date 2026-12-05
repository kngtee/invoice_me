import { NextResponse } from 'next/server'
import { isSameOriginRequest, readJsonBody, requestOrigin } from '@/auth/request'
import { paystackConfig } from '@/payments/config'
import { CheckoutError, startCheckout } from '@/payments/checkout'

/**
 * "Pay" on the public invoice page.
 *
 * The body carries a public token and, at most, an email. The amount, the currency,
 * the tenant and the subaccount are all decided in `startCheckout` from the invoice
 * itself — a browser cannot influence any of them, which is the point of this route
 * existing at all rather than the page calling Paystack with a public key.
 *
 * There is no session here and there is deliberately no rate-limit state in the
 * process: the token is 24 random bytes, and the only cost of a crafted request is a
 * Paystack initialise that our own live-intent reuse absorbs.
 */

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,64}$/

export async function POST(
  request: Request,
  { params }: { params: Promise<{ token: string }> },
): Promise<NextResponse> {
  // Same-origin only: this creates a payment intent and a provider transaction, and a
  // cross-site POST is the classic way to make a visitor's browser do that for someone
  // else. Paystack's own callback is a GET, so it is unaffected.
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: 'cross-origin request refused' }, { status: 403 })
  }

  const { token } = await params
  if (!TOKEN_PATTERN.test(token)) {
    return NextResponse.json({ error: 'This invoice link is not valid.' }, { status: 404 })
  }

  const { secretKey, baseUrl } = paystackConfig()
  if (!secretKey) {
    return NextResponse.json(
      { error: 'Payments are not available on this deployment.' },
      { status: 503 },
    )
  }

  let email: string | null = null
  const contentType = request.headers.get('content-type') ?? ''
  if (contentType.includes('application/json')) {
    const body = await readJsonBody(request)
    if (body && typeof body.email === 'string') email = body.email
  }

  const origin = requestOrigin(request)

  try {
    const checkout = await startCheckout({
      token,
      email,
      secretKey,
      paystackBaseUrl: baseUrl ?? undefined,
      // Back to the invoice. Paystack appends `?trxref=…&reference=…` itself, so the
      // page can say "we are confirming your payment" instead of pretending the
      // webhook has already landed — it usually has not, by the time the browser
      // returns.
      callbackUrl: `${origin}/i/${token}`,
    })

    return NextResponse.json(
      { authorizationUrl: checkout.authorizationUrl, reference: checkout.reference },
      { headers: { 'cache-control': 'no-store' } },
    )
  } catch (error) {
    if (error instanceof CheckoutError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.status, headers: { 'cache-control': 'no-store' } },
      )
    }
    throw error
  }
}
