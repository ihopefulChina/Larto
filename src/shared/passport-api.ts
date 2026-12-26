import { ENV_ENDPOINTS } from './constants'
import type { FeishuEnv } from './settings'

/**
 * Official BaseWindow passport path table (7 paths, 5 patterns): tenant switch,
 * user identity lists and the authen family — plus `/authen/v1/authorize`, the
 * OAuth web-flow entry that H5 pages redirect to (`open.feishu.cn/open-apis/
 * authen/v1/authorize`); without an injected session that navigation bounces to
 * the accounts login page. The whole `/authen/v1/` family is covered by prefix
 * because the endpoint names drift over time (confirm vs confirm_inner) and the
 * open-origin variants appear both with and without the `/open-apis` prefix —
 * the prefix is stripped before matching.
 */
const PASSPORT_API_PATHS: readonly string[] = [
  '/accounts/web/switch',
  '/accounts/security/user/',
  '/accounts/auth/code/',
  '/authen/v1/'
]

/**
 * Origins whose requests get the account session injected. Covers the passport
 * host, the accounts host (where the web session actually lives — the OAuth
 * authorize flow lands there after open.* delegates to it) and the open host.
 */
export function passportApiOrigins(env: FeishuEnv): string[] {
  const ep = ENV_ENDPOINTS[env]
  return [ep.passport, ep.accounts, ep.open]
}

/** True when the URL is one of the passport endpoints the official tool rewrites. */
export function isPassportApiUrl(url: string, origins: readonly string[]): boolean {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  if (!origins.includes(parsed.origin)) return false
  const pathname = parsed.pathname.replace(/^\/open-apis(?=\/)/, '')
  return PASSPORT_API_PATHS.some((p) => pathname === p || pathname.startsWith(p))
}

const allOrigins = [...passportApiOrigins('feishu'), ...passportApiOrigins('lark')]

/** A browser can upgrade HTTP to HTTPS before guest cookie injection. */
export function isPassportImageTarget(input: URL): boolean {
  if (input.protocol !== 'http:' && input.protocol !== 'https:') return false
  const target = new URL(input.href)
  target.protocol = 'https:'
  return isPassportApiUrl(target.href, allOrigins)
}
