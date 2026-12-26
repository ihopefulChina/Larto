import type { AccountInfo, AccountState, AccountTenant } from '@shared/account'

/** A restored profile waits for the guest cookie mirror and the active proxy. */
export function deferredProfileRefresh(
  read: () => { account: object } | undefined,
  refresh: () => Promise<unknown>
) {
  const initial = read()
  if (!initial) return
  // retrySync replaces the status wrapper, but keeps its profile. Don't retain
  // tenant data while waiting indefinitely for the user to repair the proxy.
  const profile = new WeakRef(initial.account)
  return async () => {
    const current = read()
    if (current && current.account === profile.deref()) await refresh()
  }
}

/** Keep the MCP account shape without disclosing Passport switch credentials. */
export function withoutCredentialIds(account: AccountInfo): AccountInfo {
  const tenant = (row: AccountTenant) => ({ ...row, credentialId: '' })
  return {
    ...account,
    user: { ...account.user, loginCredentialId: '' },
    tenant: tenant(account.tenant),
    tenantList: account.tenantList.map(tenant)
  }
}

/** Only the active account can supply an identity to the guest. A prompt
 * temporarily replaces signedOut or expired in the toolbar. */
export function accountTransition(
  previous: AccountState,
  next: AccountState,
  sessionChanged: boolean,
  promptOnly: boolean
) {
  if (sessionChanged) return 'identity'
  if (previous.status === 'signedIn' || next.status === 'signedIn') {
    if (
      previous.status !== 'signedIn' ||
      next.status !== 'signedIn' ||
      previous.account.env !== next.account.env ||
      previous.account.user.id !== next.account.user.id ||
      previous.account.tenant.id !== next.account.tenant.id
    )
      return 'identity'
    return 'sync'
  }
  if (promptOnly) return 'prompt'
  return previous.status !== next.status ? 'identity' : 'sync'
}

/** Account statuses that must never be overwritten by a stale `refresh()` / `loadAccount`. */
export type AccountCommitStatus = 'signedOut' | 'signingIn' | 'signedIn' | 'expired'

/** A no-op refresh must not bump generation, or an in-flight QR login is discarded. */
export function canStartAccountRefresh(input: {
  status: AccountCommitStatus
  hasSecrets: boolean
}): boolean {
  return input.hasSecrets && input.status !== 'signedOut' && input.status !== 'signingIn'
}

/**
 * After every `await`, a profile write is only legal if this call still owns the generation,
 * still holds the same in-memory secrets, and the user has not logged out or started a new login.
 */
export function canCommitAccountWork(input: {
  startedGeneration: number
  currentGeneration: number
  startedSecrets: object | null
  currentSecrets: object | null
  status: AccountCommitStatus
}): boolean {
  return (
    input.startedGeneration === input.currentGeneration &&
    input.startedSecrets !== null &&
    input.startedSecrets === input.currentSecrets &&
    input.status !== 'signedOut' &&
    input.status !== 'signingIn'
  )
}

/** One mutating Passport request per source session. A background refresh
 * arriving during a switch only matters if that session remains in use. */
export class TenantSwitchGate {
  private pending?: { owner: object; recheck: boolean }

  begin(owner: object) {
    if (this.pending?.owner === owner) throw new Error('tenant switch already in progress')
    const attempt = { owner, recheck: false }
    this.pending = attempt
    return () => {
      if (this.pending !== attempt) return false
      this.pending = undefined
      return attempt.recheck
    }
  }

  deferRefresh(owner: object): boolean {
    if (this.pending?.owner !== owner) return false
    this.pending.recheck = true
    return true
  }
}
