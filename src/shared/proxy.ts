import type { ProxySettings } from './settings'

export const proxySessions = ['guest', 'default', 'images', 'updater'] as const
export interface ProxyComparison {
  status: 'same' | 'different' | 'partial' | 'unknown'
  groups: number[][]
  missing: number[]
}
export interface ProxyInspection {
  ready: boolean
  origin: string | null
  routes: (string[] | null)[]
  comparison?: ProxyComparison & { source: 'Rust' | 'TypeScript' }
}

type ProxyIssue = 'urlRequired' | 'invalidUrl' | 'invalidBypass' | 'credentials'
type ParsedProxy = { value: ProxySettings } | { error: ProxyIssue; field: 'url' | 'bypass' }

function validPort(value: string) {
  return /^\d+$/.test(value) && Number(value) > 0 && Number(value) <= 65535
}

function validHost(value: string) {
  if (!value || /[\\/?#@%\s=*<>,;|]/.test(value)) return false
  try {
    const url = new URL('http://' + value)
    return !!url.hostname
  } catch {
    return false
  }
}

function validEndpoint(value: string, pattern: boolean): boolean {
  const pair = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(value)
  if (!pair || (pair[2] !== undefined && !validPort(pair[2]))) return false
  const host = pair[1]!
  return validHost(pattern ? host.replaceAll('*', 'x') : host)
}

export function validProxyRoute(item: string) {
  if (item === 'DIRECT') return true
  const pair = /^(?:PROXY|HTTPS?|SOCKS[45]?|QUIC) ([\w.\-\[\]:]+:\d+)$/.exec(item)
  return !!pair && validEndpoint(pair[1]!, false)
}

function server(raw: string): string | null {
  const token = raw.trim()
  if (/^direct:\/\/$/i.test(token)) return 'direct://'
  const pair = /^(?:(https?|socks[45]?):\/\/)?([^/]+)\/?$/i.exec(token)
  if (!pair || !validEndpoint(pair[2]!, false)) return null
  return token.replace(/\/$/, '')
}

// Electron may accept malformed rules but resolve to no proxy, or DIRECT.
// Keep Chromium's per-protocol mappings, ordered fallback lists and IPv6.
function manualRules(raw: string): string | null {
  const parts = raw
    .split(';')
    .map((v) => v.trim())
    .filter(Boolean)
  const rules: string[] = []
  for (const part of parts) {
    const mapping = /^(http|https|ftp|socks)\s*=\s*(.*)$/i.exec(part)
    if (!mapping && parts.length > 1) return null
    const chain = (mapping ? mapping[2]! : part)
      .split(',')
      .filter((v) => v.trim())
      .map(server)
    if (!chain.length || chain.includes(null)) return null
    rules.push((mapping ? mapping[1]!.toLowerCase() + '=' : '') + chain.join(','))
  }
  return rules.join(';') || null
}

function validBypass(rule: string) {
  if (/^<(local|-loopback)>$/i.test(rule)) return true
  const cidr = /^([^/]+)\/(\d+)$/.exec(rule)
  if (cidr) {
    const address = cidr[1]!
    return address.includes(':')
      ? validHost('[' + address + ']') && Number(cidr[2]) <= 128
      : /^\d+(\.\d+){3}$/.test(address) && validHost(address) && Number(cidr[2]) <= 32
  }
  return validEndpoint(rule.replace(/^[a-z][\w+.-]*:\/\//i, ''), true)
}

export function parseProxy(input: ProxySettings): ParsedProxy {
  if (input.url.includes('@')) return { error: 'credentials', field: 'url' }
  if (input.bypass.includes('@')) return { error: 'credentials', field: 'bypass' }
  const raw = input.url.trim()
  if (!raw && input.mode === 'manual') return { error: 'urlRequired', field: 'url' }
  const url = raw ? manualRules(raw) : ''
  if (url === null || /[\x00-\x1f\x7f]/.test(input.url))
    return { error: 'invalidUrl', field: 'url' }
  const entries = input.bypass
    .split(/[,;]/)
    .map((v) => v.trim())
    .filter(Boolean)
  if (/[\x00-\x1f\x7f]/.test(input.bypass) || !entries.every(validBypass))
    return { error: 'invalidBypass', field: 'bypass' }
  return { value: { mode: input.mode, url, bypass: entries.join(',') } }
}
