import { readSignUpPolicy, setSignUpDisabled } from '../src/auth/neon-management'

/**
 * Reports — and optionally changes — whether the auth service accepts public sign-up.
 *
 * The app's own gate is already in place: no session is issued to an account that
 * belongs to no workspace (src/app/api/auth/sign-in/route.ts). What this cannot fix
 * is the account row itself, which Neon Auth creates for any POST to its sign-up
 * endpoint with no way to scope it to an invitation.
 *
 * Neon's Management API does expose a switch — `disable_sign_up` — and flipping it is
 * a single call. It is deliberately not the default here, because right now flipping
 * it breaks the product: the management API can only create an account with no
 * credential (a `password` field is ignored, and there is no update route), so the
 * auth service's own sign-up is the only thing that ever gives an invitee a password.
 * Close it and every future invitee is locked out permanently.
 *
 * So the script is a report until there is a password path to pair with it.
 */

const args = new Set(process.argv.slice(2))

async function main(): Promise<void> {
  const before = await readSignUpPolicy()

  const describe = (label: string, policy: Awaited<ReturnType<typeof readSignUpPolicy>>) => {
    console.log(`${label}`)
    console.table({
      'email + password enabled': policy.enabled,
      'public sign-up disabled': policy.disableSignUp,
      'sign-in disabled': policy.disableSignIn,
      'verification method': policy.emailVerificationMethod ?? '(none)',
      'verification required': policy.requireEmailVerification,
    })
  }

  describe('current policy', before)

  if (args.has('--enable-sign-up') || args.has('--disable-sign-up')) {
    const disabled = args.has('--disable-sign-up')
    if (disabled) {
      console.warn(
        '\n  Closing public sign-up locks out every invitee who has not signed up yet:\n' +
          '  Neon Auth has no way to give an existing account a password. Proceeding.\n',
      )
    }
    const after = await setSignUpDisabled(disabled)
    describe('after change', after)
    return
  }

  console.log('\n  write access: ')
  console.log('    npm run auth:policy -- --disable-sign-up   (closes public sign-up)')
  console.log('    npm run auth:policy -- --enable-sign-up    (opens it again)')
  console.log('\n  Do not close it while invitations rely on sign-up for the password — see')
  console.log('  src/auth/neon-management.ts.')
}

main().catch((error: unknown) => {
  console.error(`auth policy check failed: ${(error as Error).message}`)
  process.exit(1)
})
