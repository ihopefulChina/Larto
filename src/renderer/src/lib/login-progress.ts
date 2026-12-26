import type { AccountState } from '@shared/account'

/** Only an open Passport window can receive focus. After the profile
 * commits, the cookie mirror must finish before other account actions. */
export function loginProgress(account: AccountState) {
  if (account.status !== 'signingIn') return null
  const focus = account.stage === 'waiting'
  const message = `login.${account.stage}` as const
  return {
    message,
    hint: focus ? ('preview.signingIn' as const) : message,
    focus,
    cancel: account.stage !== 'syncing'
  }
}
