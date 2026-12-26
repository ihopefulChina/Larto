import { MAX_URL_HISTORY, MAX_URL_LENGTH, type Settings } from './settings'
import { ambiguousAddress, inspectAddress } from './url'

export const MAX_BOOKMARKS = 10
export const MAX_BOOKMARK_NAME = 48

export type Bookmark = { name: string; url: string }
export type AddressEdit =
  ({ action: 'save'; previous?: string } & Bookmark) | { action: 'unpin' | 'remove'; url: string }
export type AddressResult = 'ok' | 'invalid' | 'full' | 'duplicate' | 'missing'

export function addressKey(raw: string): string {
  return URL.parse(raw)?.href ?? raw
}

// Older MCP clients could save an unexpanded link. Keep valid targets
// available for explicit selection, but never launch the wrapper at startup.
function unresolved(raw: string): boolean {
  return /^(?:opdev:|localhost:\d|\/\/)/i.test(raw)
}

export function canRemember(raw: string): boolean {
  if (unresolved(raw.trim()) || ambiguousAddress(raw.trim())) return false
  const url = URL.parse(raw)
  return !url?.username && !url?.password
}

/** First spelling wins. A masked label is never an identity key. */
export function normalizeHistory(input: unknown): string[] {
  if (!Array.isArray(input)) return []
  const recent: string[] = []
  const seen = new Set<string>()
  for (const value of input) {
    if (typeof value !== 'string' || !value || value.length > MAX_URL_LENGTH) continue
    const result = unresolved(value) ? inspectAddress(value) : { url: value }
    if (!('url' in result) || !canRemember(result.url)) continue
    const raw = result.url
    const key = addressKey(raw)
    if (seen.has(key)) continue
    seen.add(key)
    recent.push(raw)
    if (recent.length === MAX_URL_HISTORY) break
  }
  return recent
}

export function canBookmark(raw: string): boolean {
  if (!raw || raw.length > MAX_URL_LENGTH || raw.trim() !== raw || /[\x00-\x1f\x7f]/.test(raw))
    return false
  const url = URL.parse(raw)
  return !!url && /^https?:\/\//i.test(raw) && canRemember(raw)
}

function validName(name: string): boolean {
  return !!name.trim() && name.length <= MAX_BOOKMARK_NAME && !/[\x00-\x1f\x7f]/.test(name)
}

export function normalizeBookmarks(raw: unknown): Bookmark[] {
  const entries: Bookmark[] = []
  if (!Array.isArray(raw)) return entries
  for (const row of raw) {
    if (typeof row?.name !== 'string' || typeof row.url !== 'string') continue
    const { name, url } = row
    if (!validName(name) || !canBookmark(url)) continue
    if (entries.some((b) => addressKey(b.url) === addressKey(url))) continue
    entries.push({ name, url })
    if (entries.length === MAX_BOOKMARKS) break
  }
  return entries
}

type AddressPatch = Pick<Settings, 'urlHistory' | 'lastUrl'> | Pick<Settings, 'bookmarks'>
type AddressPlan =
  | { error: Exclude<AddressResult, 'ok'> }
  | { request: AddressEdit & AddressPatch; patch: AddressPatch }

/** Validate shell input, then send only the fields needed by this operation. */
export function planAddressEdit(settings: Settings, input: AddressEdit): AddressPlan {
  if (
    !input ||
    typeof input.url !== 'string' ||
    !input.url ||
    input.url.length > MAX_URL_LENGTH ||
    !canRemember(input.url)
  )
    return { error: 'invalid' }
  const { action, url } = input
  const key = addressKey(url)
  const { urlHistory, lastUrl, bookmarks } = settings
  if (action === 'remove') {
    return {
      request: { action, url, urlHistory, lastUrl },
      patch: {
        urlHistory: urlHistory.filter((h) => addressKey(h) !== key),
        lastUrl: addressKey(lastUrl) === key ? '' : lastUrl
      }
    }
  }
  if (action === 'unpin') {
    if (!bookmarks.some((b) => b.url === url)) return { error: 'missing' }
    return {
      request: { action, url, bookmarks },
      patch: { bookmarks: bookmarks.filter((b) => b.url !== url) }
    }
  }
  if (action !== 'save' || typeof input.name !== 'string' || !canBookmark(url))
    return { error: 'invalid' }
  const name = input.name.trim()
  if (!validName(name)) return { error: 'invalid' }
  const previous = input.previous
  const index = bookmarks.findIndex((b) => b.url === previous)
  if (previous !== undefined && index < 0) return { error: 'missing' }
  if (bookmarks.some((b, i) => i !== index && addressKey(b.url) === key))
    return { error: 'duplicate' }
  if (index < 0 && bookmarks.length >= MAX_BOOKMARKS) return { error: 'full' }
  const next = bookmarks.slice()
  if (index < 0) next.unshift({ url, name })
  else next[index] = { url, name }
  return {
    request: { action, url, name, bookmarks, ...(previous === undefined ? {} : { previous }) },
    patch: { bookmarks: next }
  }
}
