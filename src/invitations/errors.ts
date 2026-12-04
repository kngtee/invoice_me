/**
 * Invitation failures, as codes rather than sentences.
 *
 * The route decides the wording and the status code; the service says what went
 * wrong. That split is why the same error can become a 400 in the admin form and a
 * generic "this link is not valid" on the public accept page without the service
 * knowing either exists.
 */
export type InvitationErrorCode =
  | 'invalid_email'
  | 'create_failed'
  | 'not_found'
  | 'expired'
  | 'already_accepted'
  | 'taken'

export class InvitationError extends Error {
  constructor(
    readonly code: InvitationErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'InvitationError'
  }
}
