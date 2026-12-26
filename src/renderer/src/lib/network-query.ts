import type { NetworkEntry } from '@shared/network'

export const queryFields = ['method', 'status-code', 'domain', 'type', 'is', 'duration'] as const
export type QueryField = (typeof queryFields)[number]
export const queryStates = [
  'pending',
  'failed',
  'complete',
  'cancelled',
  'cached',
  'slow',
  'redirect'
] as const
type Predicate = (r: NetworkEntry) => boolean

export const isRedirect = (r: NetworkEntry) =>
  r.state === 'redirect' || !!r.chain || !!r.earlierRedirect

function parseField(token: string) {
  const m = /^(-?)(method|status-code|status|domain|type|is|duration):(.*)$/i.exec(token)
  if (!m) return
  const name = m[2]!.toLowerCase()
  return {
    negative: !!m[1],
    field: (name === 'status' ? 'status-code' : name) as QueryField,
    value: m[3]!.toLowerCase()
  }
}

function predicate(field: QueryField, value: string): Predicate | undefined {
  if (!value) return
  switch (field) {
    case 'method':
      return (r) => r.method.toLowerCase() === value
    case 'status-code':
      if (/^[1-5]xx$/.test(value))
        return (r) => r.status !== null && Math.floor(r.status / 100) === Number(value[0])
      if (/^\d{3}$/.test(value)) return (r) => r.status === Number(value)
      return
    case 'domain': {
      const wildcard = value.startsWith('*.')
      const host = wildcard ? value.slice(2) : value
      if (!host || host.endsWith(':') || /[\\/@?#*]/.test(host)) return
      // Normalize international domain names and IPv6. Preserve explicit
      // default ports so :80 never also matches an HTTPS request on 443.
      const parsed = URL.parse('http://' + host)
      if (!parsed) return
      const port = /:(\d+)$/.exec(host)?.[1]
      return (r) => {
        const url = URL.parse(r.origin)
        if (!url) return false
        if (port && Number(port) !== Number(url.port || (url.protocol === 'https:' ? 443 : 80)))
          return false
        return wildcard
          ? url.hostname.endsWith('.' + parsed.hostname)
          : url.hostname === parsed.hostname
      }
    }
    case 'type':
      return (r) => r.type.toLowerCase() === (value === 'fetch' ? 'xhr' : value)
    case 'is': {
      const state = value === 'running' ? 'pending' : value
      if (state === 'cached' || state === 'slow') return (r) => r[state]
      if (state === 'redirect') return isRedirect
      if (queryStates.some((item) => item === state)) return (r) => r.state === state
      return
    }
    case 'duration': {
      const m = /^(>=|<=|>|<|=)?(\d+(?:\.\d+)?)(ms|s)?$/.exec(value)
      if (!m) return
      const ms = Number(m[2] + (m[3] === 's' ? 'e3' : ''))
      if (!Number.isFinite(ms) || ms > Number.MAX_SAFE_INTEGER) return
      return ({ durationMs: n }) => {
        switch (m[1]) {
          case '<':
            return n < ms
          case '>':
            return n > ms
          case '<=':
            return n <= ms
          case '>=':
            return n >= ms
          default:
            return n === ms
        }
      }
    }
  }
}

// Decode complete non-ASCII characters independently so a truncated ending
// cannot hide the rest. Preserve separators, invisible characters and controls.
export function readablePath(path: string) {
  return path.replace(/%[c-f][\da-f](?:%[89ab][\da-f]){1,3}/gi, (bytes) => {
    try {
      const value = decodeURIComponent(bytes)
      return /[\p{C}\p{Z}]/u.test(value) ? bytes : value
    } catch {
      return bytes
    }
  })
}

// Searches remain in the shell. Only match the sanitized display path, never
// reconstruct the URL, fragment, query parameters, body or request headers.
function textMatches(row: NetworkEntry, needle: string) {
  const { method, origin, path, type, status, error, state } = row
  if ([method, origin + path, type, status, error, state].join(' ').toLowerCase().includes(needle))
    return true
  if (!path.includes('%')) return false
  return (origin + readablePath(path)).toLowerCase().includes(needle)
}

export function queryNetwork(
  rows: NetworkEntry[],
  input: string
): { matches: NetworkEntry[]; invalid?: QueryField } {
  const needle = input.trim().toLowerCase()
  if (!needle) return { matches: rows }
  const checks: Predicate[] = []
  const plain: string[] = []
  for (const token of needle.split(/\s+/)) {
    if (/^#\d+$/.test(token)) {
      const id = Number(token.slice(1))
      checks.push((r) => r.id === id)
      continue
    }
    const term = parseField(token)
    if (!term) {
      plain.push(token)
      continue
    }
    const test = predicate(term.field, term.value)
    if (!test) return { matches: [], invalid: term.field }
    checks.push(term.negative ? (r) => !test(r) : test)
  }
  // Keep existing literal substring search until a field or ID is present.
  if (!checks.length) return { matches: rows.filter((row) => textMatches(row, needle)) }
  return {
    matches: rows.filter(
      (r) => checks.every((test) => test(r)) && plain.every((term) => textMatches(r, term))
    )
  }
}

export function setQueryField(input: string, field: QueryField, value: string, negative: boolean) {
  const tokens = input
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .filter((token) => {
      const term = parseField(token)
      if (term?.field !== field) return true
      if (term.value === value.toLowerCase()) return false
      return negative || term.negative || field === 'is'
    })
  return [...tokens, (negative ? '-' : '') + field + ':' + value].join(' ')
}

export function clearRequestIds(input: string) {
  if (!/(?:^|\s)#\d+(?=\s|$)/.test(input)) return input
  return input
    .trim()
    .split(/\s+/)
    .filter((s) => !/^#\d+$/.test(s))
    .join(' ')
}
