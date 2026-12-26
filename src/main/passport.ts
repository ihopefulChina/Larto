/**
 * Pure helpers for talking to Feishu passport (no Electron imports so they can be unit-tested).
 * Response shapes follow the official IDE core (`Middleware.formatResponse` /
 * `Middleware.isSessionExpired` / `AccountModule.formatTenantList`, official tool reference §4).
 */
import type { AccountInfo, AccountTenant } from '@shared/account'
import type { FeishuEnv } from '@shared/settings'

export interface PassportUser {
  id: string
  name: string
  avatar_url?: string
  display_name?: string
  login_credential_id?: string
  tenant?: { id: string; name: string; icon_url?: string; tenant_brand?: string }
}

/** Entry of `/accounts/security/user/web_list` and of `user_center` identities. */
export interface PassportUserEntry {
  user: PassportUser
  is_login?: boolean | null
}

/**
 * Every passport/open-platform response is wrapped as `{ code, message, data }`; the official
 * client hands `data` to callers and treats these codes as an expired session regardless of
 * the HTTP status.
 */
export interface Envelope<T> {
  code?: number
  message?: string
  msg?: string
  data?: T
}

export const SESSION_EXPIRED_CODES: ReadonlySet<number> = new Set([34, 4401])
export const NOT_LOGIN_CODE = 4

export class SessionExpiredError extends Error {
  constructor(readonly code: number | 'http-401') {
    super(`passport session expired (${code})`)
    this.name = 'SessionExpiredError'
  }
}

/** Tenants of the other brand are hidden, like the official `isbrandInEnv` filter. */
export function brandMatchesEnv(brand: string | undefined, env: FeishuEnv): boolean {
  if (!brand) return true
  return env === 'feishu'
    ? ['feishu', 'feishu-boe', 'feishu-pre'].includes(brand)
    : ['lark', 'lark-boe', 'lark-pre'].includes(brand)
}

// Only reject explicit contradictions. Older records have no brand and new
// brand labels should not prevent a valid account from being restored.
export function consistentIdentity({ env, user, tenant }: AccountInfo): boolean {
  const other = env === 'feishu' ? 'lark' : 'feishu'
  return user.id === tenant.userId && (!tenant.brand || !brandMatchesEnv(tenant.brand, other))
}

// Also covers older sidecars. Never infer a new login from a duplicate row.
export function restoredTenants(account: AccountInfo): AccountTenant[] {
  const rows = new Map<string, AccountTenant>()
  for (const row of account.tenantList) {
    if (rows.has(row.userId)) continue
    if (row.userId === account.user.id) rows.set(row.userId, account.tenant)
    else if (row.userId && brandMatchesEnv(row.brand, account.env)) rows.set(row.userId, row)
  }
  const list = [...rows.values()]
  if (list.length && !rows.has(account.user.id)) list.unshift(account.tenant)
  return list
}

export function matchesSwitchTarget(account: AccountInfo, target: AccountTenant): boolean {
  return (
    consistentIdentity(account) &&
    consistentIdentity({ ...account, tenant: target }) &&
    (!target.id || !account.tenant.id || target.id === account.tenant.id)
  )
}

// Only the selected identity may contribute a missing tenant ID. Never
// borrow its switch credential or promote a secondary login.
export function alignTenant(account: AccountInfo, target: AccountTenant): boolean {
  if (!matchesSwitchTarget(account, target)) return false
  const row = account.tenantList.find((tenant) => tenant.userId === target.userId)
  const id = account.tenant.id || target.id
  if (row?.id && id && row.id !== id) return false
  if (id) {
    account.tenant.id = id
    if (row) row.id = id
  }
  return true
}

/** Switch replies can contain a session without a data field. An explicit
 * denial takes precedence over any cookies that accompanied it. */
export function checkSwitchCode(code: unknown) {
  if (code === undefined || code === 0) return
  if (typeof code === 'number' && (SESSION_EXPIRED_CODES.has(code) || code === NOT_LOGIN_CODE))
    throw new SessionExpiredError(code)
  throw new Error('passport: tenant switch rejected')
}

/** Unwraps the passport envelope; `signedIn` decides whether `code 4` means "expired". */
export function unwrapPassport<T>(body: Envelope<T> | null | undefined, signedIn: boolean): T {
  if (!body || typeof body !== 'object') throw new Error('passport: empty response')
  const code = body.code ?? 0
  if (SESSION_EXPIRED_CODES.has(code) || (code === NOT_LOGIN_CODE && signedIn))
    throw new SessionExpiredError(code)
  if (code !== 0) throw new Error(`passport: code ${code} ${body.message ?? body.msg ?? ''}`.trim())
  if (body.data === undefined || body.data === null) throw new Error('passport: no data')
  return body.data
}

/**
 * `web_list` returns the logged-in identities as a bare array; `user_center` nests every
 * bound identity under `step_info.credential_binding_identities[].user_list`. Accept both.
 */
export function toUserEntries(data: unknown, onPartial?: () => void): PassportUserEntry[] {
  const rows = (value: unknown): PassportUserEntry[] => {
    if (!Array.isArray(value)) {
      onPartial?.()
      return []
    }
    const valid = value.filter(isUserEntry)
    if (valid.length !== value.length) onPartial?.()
    return valid
  }
  if (Array.isArray(data)) return rows(data)
  if (data && typeof data === 'object') {
    const d = data as {
      user_list?: unknown
      step_info?: { credential_binding_identities?: { user_list?: unknown }[] }
    }
    if (Array.isArray(d.user_list)) return rows(d.user_list)
    const identities = d.step_info?.credential_binding_identities
    if (Array.isArray(identities)) return identities.flatMap((i) => rows(i?.user_list))
  }
  onPartial?.()
  return []
}

function isUserEntry(e: unknown): e is PassportUserEntry {
  const entry = e as PassportUserEntry | null
  const user = entry?.user
  if (!user || typeof user.id !== 'string' || !user.id.trim()) return false
  const tenant = user.tenant
  // Only the fields used to build a switch target are required here.
  return (
    (entry?.is_login == null || typeof entry.is_login === 'boolean') &&
    (tenant == null || (typeof tenant === 'object' && !Array.isArray(tenant))) &&
    [
      user.login_credential_id,
      tenant?.id,
      tenant?.name,
      tenant?.icon_url,
      tenant?.tenant_brand
    ].every((value) => value == null || typeof value === 'string')
  )
}

/** New `session` / `session_list` cookies from `/accounts/web/switch`'s Set-Cookie headers. */
export function parseSessionCookies(setCookies: readonly string[]): {
  session?: string
  sessionList?: string[]
} {
  const out: { session?: string; sessionList?: string[] } = {}
  for (const c of setCookies) {
    // A joined header may have no Path or other attributes between cookies.
    // Match just the two names, leaving Expires dates and other pairs alone.
    const re = /(?:^|,)\s*(session|session_list)=([^;,]+)/g
    for (let m = re.exec(c); m; m = re.exec(c)) {
      const value = m[2]?.trim()
      if (!value) continue
      if (m[1] === 'session') out.session = value
      else out.sessionList = value.split('_').filter(Boolean)
    }
  }
  return out
}
