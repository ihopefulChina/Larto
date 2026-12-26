import type { FeishuEnv } from './settings'

export type LoginIssue =
  | 'offline'
  | 'proxy'
  | 'dns'
  | 'certificate'
  | 'timeout'
  | 'connection'
  | 'server'
  | 'rateLimit'
  | 'storage'
  | 'unknown'
export type LoginResult = AccountState | { status: 'failed'; reason: LoginIssue }

/** Public (non-secret) shape of the signed-in account, safe to send to the renderer. */
export interface AccountUser {
  id: string
  name: string
  displayName: string
  avatar: string
  loginCredentialId: string
}

export interface AccountTenant {
  id: string
  name: string
  avatar: string
  /** Tenant brand as reported by passport, e.g. "feishu" | "lark". */
  brand: string
  /** Only tenants with an active login can be switched to without re-auth. */
  isLogin: boolean
  /** Passport user id bound to this tenant (needed by `/accounts/web/switch`). */
  userId: string
  /** `login_credential_id` of that user; `/accounts/web/switch` wants the target's, not ours. */
  credentialId: string
}

export interface AccountInfo {
  env: FeishuEnv
  user: AccountUser
  tenant: AccountTenant
  tenantList: AccountTenant[]
}

export type TenantListIssue = 'sessions' | 'bindings' | 'cached'

export function tenantChoiceStatus(
  tenant: AccountTenant,
  currentUser: string,
  issue?: TenantListIssue
) {
  if (tenant.userId === currentUser) return 'current'
  if (!tenant.isLogin) return issue === 'sessions' || issue === 'cached' ? 'unknown' : 'inactive'
  return tenant.credentialId.trim() && tenant.userId.trim() ? 'available' : 'incomplete'
}

export type AccountSaveIssue = 'memoryOnly' | 'stale'
export type SaveRetryResult = 'ignored' | 'saved' | 'failed'
export type AccountRestoreIssue = 'unreadable' | 'locked' | 'unprotected'
export type RestoreResult = 'failed' | 'empty' | 'restored' | 'ignored'
export type AccountCleanup = 'storage' | 'cookies' | 'both'

export type AccountState =
  | { status: 'signedOut'; cleanup?: AccountCleanup; restoreIssue?: AccountRestoreIssue }
  | { status: 'signingIn'; stage: 'preparing' | 'waiting' | 'confirming' | 'syncing' }
  | {
      status: 'signedIn'
      account: AccountInfo
      tenantIssue?: TenantListIssue
      cookieSyncFailed?: true
      saveIssue?: AccountSaveIssue
    }
  | { status: 'expired'; account: AccountInfo; cleanup?: AccountCleanup }
