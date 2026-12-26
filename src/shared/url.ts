import { ENV_ENDPOINTS } from './constants'
import { MAX_URL_LENGTH } from './settings'

function limitUrl(input: string): string {
  // Keep the 2048 UTF-16 unit limit without leaving a dangling high surrogate.
  return input.slice(0, MAX_URL_LENGTH).replace(/[\uD800-\uDBFF]$/, '')
}

function withScheme(trimmed: string): string {
  // A local host and port, e.g. localhost:5173, isn't a URL scheme.
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) || /^(about|data|blob|file):/i.test(trimmed)
    ? trimmed
    : 'http://' + trimmed
}

/** Legacy normalization keeps the official tool's truncation contract (§7). */
export function normalizeUrl(input: string): string | null {
  const trimmed = limitUrl(input.trim())
  if (!trimmed) return null
  const candidate = limitUrl(withScheme(trimmed))
  return URL.canParse(candidate) ? candidate : null
}

export type AddressIssue = 'empty' | 'invalidPort' | 'invalidUrl' | 'relativePath' | 'tooLong'
export type AddressInspection = { url: string } | { error: AddressIssue }

export function hasUnpairedSurrogate(input: string) {
  return /[\uD800-\uDFFF]/u.test(input)
}

// WHATWG URL accepts extra slashes. Do not let a pasted path choose a
// host, or let a damaged scheme send a request to a server named "https".
export function ambiguousAddress(raw: string): boolean {
  return (
    /[\x00-\x1f\x7f]/.test(raw) ||
    /^(?:\\|\/(?!\/[^/\\])|\.{1,2}(?:[/?#\\]|$))/.test(raw) ||
    /^(?:https?|opdev)(?:[\\/]|:(?!\/\/))/i.test(raw) ||
    /^https?:\/\/[\\/]/i.test(raw)
  )
}

function relativePath(input: string): boolean {
  return /^(?:\/(?![\\/])|\.{1,2}\/)/.test(input) && !/[\\\x00-\x1f\x7f]/.test(input)
}

/** A suggestion for editing only. Never resolve against a queued URL or send the base to Rust. */
export function completeAddressPath(input: string, current: string): URL | null {
  const path = input.trim()
  if (!relativePath(path) || hasUnpairedSurrogate(path) || !isPreviewableUrl(current)) return null
  const url = URL.parse(path, current)
  return url && url.origin === new URL(current).origin && url.href.length <= MAX_URL_LENGTH
    ? url
    : null
}

/** Only submit a complete address. The added http:// counts toward the limit. */
export function inspectAddress(input: string): AddressInspection {
  const trimmed = input.trim()
  if (!trimmed) return { error: 'empty' }
  if (trimmed.length > MAX_URL_LENGTH) return { error: 'tooLong' }
  if (hasUnpairedSurrogate(trimmed)) return { error: 'invalidUrl' }
  if (relativePath(trimmed)) return { error: 'relativePath' }
  if (ambiguousAddress(trimmed)) return { error: 'invalidUrl' }
  const candidate = trimmed.startsWith('//') ? 'http:' + trimmed : withScheme(trimmed)
  if (candidate.length > MAX_URL_LENGTH) return { error: 'tooLong' }
  if (/^opdev:\/\//i.test(trimmed)) {
    const url = parseOpdevDeepLink(trimmed)
    if (!url || !isPreviewableUrl(url)) return { error: 'invalidUrl' }
    return url.length > MAX_URL_LENGTH ? { error: 'tooLong' } : { url }
  }
  if (URL.canParse(candidate)) return { url: candidate }

  // WHATWG URL doesn't expose the parse error. Only diagnose a port in the
  // authority, excluding user info and the colons inside an IPv6 literal.
  const authority = /^[a-z][a-z0-9+.-]*:\/\/([^/?#\\]*)/i.exec(candidate)?.[1] ?? ''
  const host = authority.slice(authority.lastIndexOf('@') + 1)
  const port = /^(?:\[[^\]]+\]|[^:\s]+):(.+)$/.exec(host)?.[1]
  return { error: port && (/\D/.test(port) || Number(port) > 65535) ? 'invalidPort' : 'invalidUrl' }
}

/** Browser-only pages and embedded credentials must not be sent to another client. */
export function isPreviewableUrl(raw: string): boolean {
  if (typeof raw !== 'string' || !/^https?:\/\//i.test(raw) || /[\x00-\x1f\x7f]/.test(raw))
    return false
  const url = URL.parse(raw)
  return !!url && !url.username && !url.password
}

/** Hosts that refer to this machine and need substitution for phone preview. */
export function isLocalPreviewUrl(url: string): boolean {
  try {
    const target = new URL(url)
    const host = target.hostname.replace(/\.$/, '')
    return (
      /^https?:$/.test(target.protocol) &&
      (host === 'localhost' ||
        host.endsWith('.localhost') ||
        /^127\.\d+\.\d+\.\d+$/.test(host) ||
        host === '0.0.0.0' ||
        // URL canonicalizes IPv4-mapped IPv6 literals to two hexadecimal words.
        /^\[::ffff:(?:7f[0-9a-f]{2}:[0-9a-f]{1,4}|0:0)\]$/.test(host) ||
        host === '[::1]' ||
        host === '[::]')
    )
  } catch {
    return false
  }
}

/** Official default pages are hidden from the address bar. */
export function isDefaultPage(url: string): boolean {
  try {
    const page = new URL(url)
    return Object.values(ENV_ENDPOINTS).some(
      ({ defaultPage }) => page.origin + page.pathname === defaultPage
    )
  } catch {
    return false
  }
}

export function displayUrl(url: string): string {
  return !url || url === 'about:blank' || isDefaultPage(url) ? '' : url
}

/**
 * Official page-driven tenant/debug protocol (official tool reference §3): a page
 * navigation ending in `#mode=account` tells the tool to adopt the guest partition's
 * session as the account; `#mode=debug` switches the guest to the page's own identity.
 */
export function guestHashMode(url: string): 'account' | 'debug' | null {
  try {
    const hash = new URL(url).hash
    if (hash === '#mode=account') return 'account'
    if (hash === '#mode=debug' || hash.startsWith('#mode=debug&')) return 'debug'
    return null
  } catch {
    return null
  }
}

/**
 * `opdev://` deep links (official URL scheme). Accepts `opdev://open?url=<http(s) url>`
 * and `opdev://<host>/<path>` forms; returns the wrapped http(s) target or null.
 */
export function parseOpdevDeepLink(raw: string): string | null {
  if (!raw.startsWith('opdev://')) return null
  try {
    const parsed = new URL(raw)
    if (parsed.username || parsed.password) return null
    const query = parsed.searchParams.get('url')
    if (parsed.hostname === 'open' && query !== null) {
      if (!/^https?:\/\//i.test(query) || ambiguousAddress(query)) return null
      return new URL(query).href
    }
    const candidate = decodeURIComponent(`${parsed.host}${parsed.pathname}`.replace(/^\/*/, ''))
    if (/^https?:\/\//i.test(candidate))
      return ambiguousAddress(candidate) ? null : new URL(candidate).href
    if (parsed.host && parsed.hostname !== 'open')
      return new URL('https://' + parsed.host + parsed.pathname + parsed.search + parsed.hash).href
  } catch {
    /* fall through */
  }
  return null
}
