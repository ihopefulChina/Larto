/**
 * Guest-side passport request rewriting, mirroring the official tool
 * (official tool reference §3 BaseWindow + §4.4 guest session):
 * requests the H5 page itself sends to the passport/open-platform auth
 * endpoints get the signed-in account's session cookies injected at the
 * header layer in addition to the guest's mirrored cookies and are marked with `X-Device-Info: platform=websdk`.
 *
 * Pure functions only (no Electron imports) so they stay unit-testable.
 */
import type { FeishuEnv } from '@shared/settings'
import type { AdoptCookieSpec } from './account'
import type { Cookie } from 'electron'
import { ENV_ENDPOINTS } from '@shared/constants'

export { isPassportApiUrl, passportApiOrigins } from '@shared/passport-api'

function passportScopes(env: FeishuEnv) {
  const ep = ENV_ENDPOINTS[env]
  return [new URL(ep.accounts).hostname, new URL(ep.passport).hostname, ep.domain]
}

/** Only a complete pair at a higher-priority host rules out an identity change. */
export function passportCookieChange(
  env: FeishuEnv,
  selectedDomain: string | undefined,
  changedDomain: string | undefined
) {
  const scopes = passportScopes(env)
  const index = (domain?: string) => scopes.indexOf(domain?.replace(/^\./, '') ?? '')
  const changed = index(changedDomain)
  if (changed < 0) return 'unrelated'
  const selected = index(selectedDomain)
  return selected >= 0 && changed > selected ? 'secondary' : 'possible'
}

/** Select both credentials from the same cookie scope within the current brand. */
export function findPassportCookies(cookies: Cookie[], env: FeishuEnv): [Cookie, Cookie] | null {
  for (const scope of passportScopes(env)) {
    const matches = cookies.filter((c) => c.domain?.replace(/^\./, '') === scope && c.value)
    for (const first of matches.filter((c) => c.name === 'session')) {
      const list = matches.find(
        (c) =>
          c.name === 'session_list' &&
          c.path === first.path &&
          c.domain === first.domain &&
          /[^_]/.test(c.value)
      )
      if (list) return [first, list]
    }
  }
  return null
}

/**
 * The encrypted context can outlive its device cookies. Validate their scope
 * again before mirroring them as session cookies or filling credential slots.
 */
export function eligibleContextCookies(
  cookies: readonly AdoptCookieSpec[],
  env: FeishuEnv,
  now = Date.now() / 1000
): AdoptCookieSpec[] {
  const root = ENV_ENDPOINTS[env].domain
  const scopes = passportScopes(env)
  const context: AdoptCookieSpec[] = []
  const credentials = new Map<string, Map<string, AdoptCookieSpec>>()
  for (const cookie of cookies) {
    const host = cookie.domain.replace(/^\./, '')
    if (
      (host !== root && !host.endsWith('.' + root)) ||
      !host.split('.').every((part) => /^[a-z0-9_-]+$/i.test(part)) ||
      typeof cookie.path !== 'string' ||
      !cookie.path.startsWith('/') ||
      typeof cookie.secure !== 'boolean' ||
      typeof cookie.httpOnly !== 'boolean' ||
      (cookie.sameSite !== undefined &&
        !['unspecified', 'no_restriction', 'lax', 'strict'].includes(cookie.sameSite)) ||
      (cookie.expirationDate !== undefined &&
        (!Number.isFinite(cookie.expirationDate) || cookie.expirationDate <= now))
    )
      continue
    if (cookie.name !== 'session' && cookie.name !== 'session_list') {
      context.push(cookie)
      continue
    }
    // Login via the guest stores only the original scopes, never an
    // independent second session. Do not extend it to other subdomains.
    if (!scopes.includes(host) || !cookie.secure) continue
    const key = cookie.domain + cookie.path
    const pair = credentials.get(key) ?? new Map<string, AdoptCookieSpec>()
    pair.set(cookie.name, cookie)
    credentials.set(key, pair)
  }
  for (const pair of credentials.values()) {
    const first = pair.get('session')
    const list = pair.get('session_list')
    if (first && list) context.push(first, list)
  }
  return context
}

export function passportCookiePair(cookies: Cookie[], env: FeishuEnv) {
  const pair = findPassportCookies(cookies, env)
  return pair
    ? { session: pair[0].value, sessionList: pair[1].value.split('_').filter(Boolean) }
    : null
}

/**
 * Official cookie splice: drop the guest's own `session`/`session_list` entries
 * and append the account's `session=…; session_list=…` pair (`_` joined).
 */
export function rewriteCookieHeader(existing: string | undefined, accountCookie: string): string {
  const kept = (existing ?? '')
    .split(';')
    .map((c) => c.trim())
    .filter(Boolean)
    .filter((c) => {
      const eq = c.indexOf('=')
      const name = eq === -1 ? c : c.slice(0, eq).trim()
      return name !== 'session' && name !== 'session_list'
    })
  return [...kept, accountCookie].join('; ')
}

/**
 * Chrome-jar semantics on top of the official splice: when the jar already
 * carries exactly the session we would inject, leave the header untouched —
 * passport may have rotated it mid-flow and the jar copy is the fresh one.
 * A missing or different session still triggers the official strip-and-splice.
 */
export function mergeCookieHeader(existing: string | undefined, accountCookie: string): string {
  const credentials = existing
    ?.split(';')
    .map((pair) => pair.trim())
    .filter((pair) => /^(session|session_list)=/.test(pair))
  const expected = accountCookie.split(';').map((pair) => pair.trim())
  if (
    existing &&
    credentials?.length === expected.length &&
    expected.every((pair) => credentials.includes(pair))
  )
    return existing
  return rewriteCookieHeader(existing, accountCookie)
}
