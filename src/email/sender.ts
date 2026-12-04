/**
 * Outbound email, via Resend.
 *
 * A plain `fetch` rather than the SDK: one endpoint, no dependency, and the request
 * is small enough to read. What the app gets is an interface, so tests inject a
 * recorder and the invitation flow never needs a network or an API key.
 *
 * Resend is also configured as the email provider *inside Neon Auth* (console →
 * Auth → Email provider), which is what sends verification and password-reset mail.
 * Two senders, one domain: ours carries invitations, theirs carries anything tied to
 * the identity service. The app deliberately has no template for the latter — it
 * does not know those tokens, and should not.
 */

export interface EmailMessage {
  to: string
  subject: string
  /** Plain text is the fallback every client can render, so it is not optional. */
  text: string
  html?: string
}

export interface EmailSender {
  send(message: EmailMessage): Promise<void>
}

/**
 * Just the shape of an environment, so a test can pass `{}` without pretending to be
 * a whole `process.env` (which requires `NODE_ENV`).
 */
export type EnvLike = Record<string, string | undefined>

export class EmailError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message)
    this.name = 'EmailError'
  }
}

const RESEND_ENDPOINT = 'https://api.resend.com/emails'

/**
 * A sender backed by Resend's HTTP API.
 *
 * Failures throw, and callers must not roll back on them: an invitation that could
 * not be emailed is still a real invitation, and resending is the recovery. See
 * src/invitations/service.ts.
 */
export function resendSender(options: { apiKey: string; from: string }): EmailSender {
  const { apiKey, from } = options

  return {
    async send(message) {
      const response = await fetch(RESEND_ENDPOINT, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${apiKey}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          from,
          to: [message.to],
          subject: message.subject,
          text: message.text,
          ...(message.html ? { html: message.html } : {}),
        }),
      })

      if (!response.ok) {
        // The body carries Resend's reason (unverified domain, bad key, suppressed
        // recipient). Truncated because it is going into a log line, not a screen.
        const body = (await response.text()).slice(0, 500)
        throw new EmailError(`Resend rejected the message (HTTP ${response.status}): ${body}`, response.status)
      }
    },
  }
}

/** Reads the two variables Resend needs. Both are required — there is no default From. */
export function emailSenderFromEnv(env: EnvLike = process.env): EmailSender {
  const apiKey = env.RESEND_API_KEY?.trim()
  const from = env.INVITATION_FROM_EMAIL?.trim()

  if (!apiKey) throw new EmailError('RESEND_API_KEY is not set; cannot send email.')
  if (!from) throw new EmailError('INVITATION_FROM_EMAIL is not set; there is no sender address.')

  return resendSender({ apiKey, from })
}

/**
 * The same sender, resolved at send time instead of at construction.
 *
 * Request handlers must not be able to fail *before* a tenant is created just because
 * the mail provider is unconfigured or down. With this, a missing `RESEND_API_KEY`
 * surfaces as one failed send — which `inviteNewTenant` already reports as
 * `emailDelivered: false` — rather than as a 500 that leaves no tenant behind.
 */
export function lazyEmailSenderFromEnv(env: EnvLike = process.env): EmailSender {
  return {
    async send(message) {
      return emailSenderFromEnv(env).send(message)
    },
  }
}

/**
 * The invitation email. Kept as a pure function so its content is testable without
 * a browser or a mail service.
 */
export function invitationEmail(input: {
  businessName: string
  invitedByName: string | null
  acceptUrl: string
  expiresOn: Date
}): EmailMessage {
  const { businessName, invitedByName, acceptUrl, expiresOn } = input
  const who = invitedByName ? `${invitedByName} invited you` : 'You have been invited'
  const expires = expiresOn.toISOString().slice(0, 10)

  const text = [
    `${who} to set up ${businessName} on Invoice Tracker.`,
    '',
    'Open this link to choose your password and claim the account:',
    acceptUrl,
    '',
    `The link works once, and expires on ${expires}.`,
    'If you were not expecting this, ignore it — nothing is created until the link is opened.',
  ].join('\n')

  const html = `<!doctype html>
<html>
  <body style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;line-height:1.5;color:#111">
    <p>${escapeHtml(who)} to set up <strong>${escapeHtml(businessName)}</strong> on Invoice Tracker.</p>
    <p><a href="${escapeHtml(acceptUrl)}">Choose your password and claim the account</a></p>
    <p style="color:#555">The link works once, and expires on ${expires}.</p>
    <p style="color:#555">If you were not expecting this, ignore it — nothing is created until the link is opened.</p>
  </body>
</html>`

  return { to: '', subject: `Set up ${businessName} on Invoice Tracker`, text, html }
}

/** Anything interpolated into the HTML above came from a form, so it is escaped. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}
