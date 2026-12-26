export const NETWORK_LIMIT = 300
export const networkProfiles = ['normal', '4g', '3g', 'offline'] as const
export type NetworkProfile = (typeof networkProfiles)[number]
export interface Connection {
  networkType: 'wifi' | '4g' | '3g' | 'none'
  pcType: 'connected' | 'none'
  isConnected: boolean
  wifi: 'connected' | 'disconnected' | 'off'
}
export type Connectivity = Record<NetworkProfile, Connection>
export const LOCAL_CONNECTIVITY: Connectivity = {
  normal: { networkType: 'wifi', pcType: 'connected', isConnected: true, wifi: 'connected' },
  '4g': { networkType: '4g', pcType: 'connected', isConnected: true, wifi: 'disconnected' },
  '3g': { networkType: '3g', pcType: 'connected', isConnected: true, wifi: 'disconnected' },
  offline: { networkType: 'none', pcType: 'none', isConnected: false, wifi: 'off' }
}

export function isConnectivity(value: unknown): value is Connectivity {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== networkProfiles.length)
    return false
  return networkProfiles.every((key) => {
    const row = (value as Partial<Connectivity>)[key]
    const expected = LOCAL_CONNECTIVITY[key]
    return (
      !!row &&
      Object.keys(row).length === 4 &&
      row.networkType === expected.networkType &&
      row.pcType === expected.pcType &&
      row.isConnected === expected.isConnected &&
      row.wifi === expected.wifi
    )
  })
}

// Online connection identity stays independent of the link limits. Zero
// releases a single direction. Values sent over IPC are integer Kbps and ms.
export interface CustomNetwork {
  profile: Exclude<NetworkProfile, 'offline'>
  downloadKbps: number
  uploadKbps: number
  latencyMs: number
}
export type LimitPresets = Record<CustomNetwork['profile'], Omit<CustomNetwork, 'profile'>>
export const LOCAL_LIMIT_PRESETS: LimitPresets = {
  normal: { downloadKbps: 2000, uploadKbps: 256, latencyMs: 120 },
  '4g': { downloadKbps: 4000, uploadKbps: 2000, latencyMs: 100 },
  '3g': { downloadKbps: 400, uploadKbps: 200, latencyMs: 400 }
}

export function isLimitPresets(value: unknown): value is LimitPresets {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length !== 3
  )
    return false
  return (['normal', '4g', '3g'] as const).every((key) => {
    const row = (value as Partial<LimitPresets>)[key]
    const expected = LOCAL_LIMIT_PRESETS[key]
    return (
      !!row &&
      Object.keys(row).length === 3 &&
      row.downloadKbps === expected.downloadKbps &&
      row.uploadKbps === expected.uploadKbps &&
      row.latencyMs === expected.latencyMs
    )
  })
}

export const MAX_KBPS = 1_000_000
export const MAX_LATENCY = 60_000
export function isCustomNetwork(value: unknown): value is CustomNetwork {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const keys = ['profile', 'downloadKbps', 'uploadKbps', 'latencyMs']
  if (Object.keys(value).length !== keys.length || !keys.every((k) => Object.hasOwn(value, k)))
    return false
  const { profile, downloadKbps, uploadKbps, latencyMs } = value as CustomNetwork
  const valid = (n: number, max: number) => Number.isInteger(n) && n >= 0 && n <= max
  return (
    (profile === 'normal' || profile === '4g' || profile === '3g') &&
    valid(downloadKbps, MAX_KBPS) &&
    valid(uploadKbps, MAX_KBPS) &&
    valid(latencyMs, MAX_LATENCY) &&
    (downloadKbps > 0 || uploadKbps > 0 || latencyMs > 0)
  )
}
export function networkLimitLabel({ profile, downloadKbps, uploadKbps, latencyMs }: CustomNetwork) {
  const rate = (v: number) => (v ? (v % 1000 === 0 ? v / 1000 + ' Mbps' : v + ' Kbps') : '∞')
  return [
    profile === 'normal' ? 'Wi-Fi' : profile.toUpperCase(),
    '↓ ' + rate(downloadKbps),
    '↑ ' + rate(uploadKbps),
    latencyMs + ' ms'
  ].join(' · ')
}

export interface NetworkPreparation {
  id: number
  request: number
  stage: 'waiting' | 'done' | 'cancelled'
}

export interface NetworkProfileChange {
  custom?: CustomNetwork
  id: number
  profile: NetworkProfile
  /** Traffic changed, but Chromium has not acknowledged navigator.onLine yet. */
  applying?: boolean
  needsReset?: boolean
}
export type NetworkIssue =
  | 'dns'
  | 'proxy'
  | 'offline'
  | 'simulatedOffline'
  | 'timeout'
  | 'certificate'
  | 'connection'
  | 'blocked'
  | 'restrictedPort'
  | 'redirectLimit'
  | 'transport'
  | 'authentication'
  | 'forbidden'
  | 'missing'
  | 'rateLimit'
  | 'server'
  | 'request'
export interface NetworkTiming {
  /** First retained member of an observed navigation, relative to this batch. */
  navigationFrom?: number
  /** Snapshot index of the first matching method, origin and full path. */
  seriesFrom?: number
  /** The prior observed hop's position within this snapshot only. */
  redirectFrom?: number
  simulatedOffline?: boolean
  /** Before send and response-start events, on the same clock as startMs. */
  sentMs?: number
  responseMs?: number
  startMs: number
  endMs: number | null
  status: number | null
  error: string | null
  redirect: boolean
  cached: boolean
}
export interface NetworkPhases {
  prepareMs: number
  waitMs: number
  /** Absent until a response starts. A measured 0 ms is a valid value. */
  receiveMs?: number
}
export interface NetworkAnalysisRow {
  /** Other requests intersecting this span, with shared time counted once. */
  overlap?: { count: number; sharedMs: number }
  phases?: NetworkPhases
  offsetMs: number
  state: 'pending' | 'cancelled' | 'failed' | 'redirect' | 'complete'
  durationMs: number
  slow: boolean
  issue: NetworkIssue | null
}
/** Relative to the first retained request. Adjacent windows can have different members. */
export interface NetworkPeak {
  offsetMs: number
  durationMs: number
}
/** Positions in an analysis, local request IDs in a report. */
export interface NetworkSeries {
  members: number[]
  failed: number
  firstFailure?: number
  longest?: number
}
export interface NavigationGroup {
  members: number[]
  failed: number
  pending: number
  firstFailure?: number
}
export interface NetworkNavigation extends NavigationGroup {
  /** The local request number of the original navigation, even after eviction. */
  id: number
}
export interface NetworkAnalysis {
  navigations?: NavigationGroup[]
  series?: NetworkSeries[]
  peaks?: NetworkPeak[]
  chains?: { members: number[]; spanMs?: number }[]
  timeline: { spanMs: number; busyMs: number; peak: number }
  summary: { total: number; pending: number; failed: number; slow: number; cached: number }
  rows: NetworkAnalysisRow[]
}
export interface NetworkEntry extends NetworkAnalysisRow {
  /** First observed top-level request. Omitted before one has been recorded. */
  navigation?: number
  /** Local display IDs replace snapshot indices before IPC. Never part of network_log. */
  chain?: { firstId: number; index: number; count: number; spanMs?: number; truncated?: boolean }
  /** Profile at request start, independent of later changes. Local UI only. */
  profile?: NetworkProfile
  custom?: CustomNetwork
  id: number
  startMs: number
  method: string
  origin: string
  /** Visible to the local shell only. Omitted entirely from MCP. */
  path: string
  pathTruncated?: boolean
  /** The only remaining hop still has a known, evicted predecessor. */
  earlierRedirect?: true
  type: string
  status: number | null
  error: string | null
  cached: boolean
}
export interface NetworkReport {
  navigations?: NetworkNavigation[]
  /** Records evicted by capacity since the last clear, excluding suppressed probes. */
  omitted?: number
  series?: NetworkSeries[]
  peaks?: NetworkPeak[]
  timeline: NetworkAnalysis['timeline']
  summary: NetworkAnalysis['summary']
  rows: NetworkEntry[]
  source: 'Rust' | 'TypeScript'
}
export const networkFilters = ['all', 'failed', 'slow', 'pending', 'xhr'] as const
export type NetworkFilter = (typeof networkFilters)[number]
export function filterNetwork(rows: NetworkEntry[], filter: NetworkFilter): NetworkEntry[] {
  if (filter === 'all') return rows
  if (filter === 'slow') return rows.filter((row) => row.slow)
  if (filter === 'xhr') return rows.filter((row) => row.type === 'xhr')
  return rows.filter((row) => row.state === filter)
}

/** Kept in memory until discarded or the network log is cleared. */
export interface NetworkBaseline {
  id: number
  time: number
  count: number
  partial: boolean
}

export interface NetworkSampleStats {
  total: number
  failed: number
  pending: number
  cancelled: number
  redirects: number
  cached: number
  medianMs: number | null
  /** Zero, one or two positions in this side's sample list, never request IDs. */
  medianAt: number[]
}

export const comparisonFilters = ['all', 'errors', 'slower', 'added', 'absent'] as const
export type ComparisonFilter = (typeof comparisonFilters)[number]

export interface NetworkDifference {
  rank: number
  filters: Exclude<ComparisonFilter, 'all'>[]
  before: NetworkSampleStats
  after: NetworkSampleStats
  deltaMs: number | null
}

export interface NetworkComparison {
  source: NetworkReport['source']
  baseline: NetworkBaseline
  time: number
  count: number
  partial: boolean
  skipped: number
  groups: (NetworkDifference & {
    method: string
    origin: string
    path: string
    first: NetworkEntry[]
    second: NetworkEntry[]
  })[]
}

/** Rounded milliseconds since top-level navigation, without a time origin or URL. */
export type PageMarks = {
  request: number
  response: number
  received: number
  dom: number
  load: number
  paint: number | null
}
export type PageBreakdown = {
  intervalsMs: number[]
  longest: number | null
  toPaintMs: number | null
}
export type PageTiming = PageBreakdown & {
  marks: PageMarks
  source: 'Rust' | 'TypeScript'
}
