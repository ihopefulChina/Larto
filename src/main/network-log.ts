import { isDeepStrictEqual } from 'node:util'
import { copyDiagnosticText } from './diagnostic-text'
import { compareNetwork } from './network-comparison'
import type { WebRequest } from 'electron'
import { ENV_ENDPOINTS } from '@shared/constants'
import {
  NETWORK_LIMIT,
  type NetworkAnalysis,
  type NavigationGroup,
  type NetworkBaseline,
  type NetworkComparison,
  type NetworkAnalysisRow,
  type NetworkEntry,
  type NetworkPhases,
  type NetworkProfile,
  type CustomNetwork,
  type NetworkReport,
  type NetworkSeries,
  type NetworkTiming,
  type NetworkIssue
} from '@shared/network'
import type {
  NetworkClock,
  NetworkCursor,
  NetworkFrame,
  NetworkRefresh
} from '@shared/network-clock'
import { requestTimeline } from '@shared/network-selection'
import type { RustSidecarClient } from './rust-sidecar'

type Client = Pick<RustSidecarClient, 'request'>
type Start = Pick<
  Electron.OnBeforeRequestListenerDetails,
  'id' | 'webContentsId' | 'timestamp' | 'method' | 'url' | 'resourceType'
>
type Finish = Pick<Start, 'id' | 'webContentsId' | 'timestamp'> & {
  fromCache?: boolean
  referrer?: string
  statusCode?: number
  error?: string
}
type RequestRecord = {
  navigation: number
  profile: NetworkProfile
  custom?: CustomNetwork
  requestId: number
  previousId?: number
  chainId: number
  webContentsId: number
  id: number
  method: string
  origin: string
  path: string
  truncated: boolean
  type: string
  timing: NetworkTiming
  ambiguousTiming?: boolean
}
const privateHosts = new Set(
  Object.values(ENV_ENDPOINTS).flatMap((ep) =>
    [ep.open, ep.accounts, ep.passport].map((origin) => new URL(origin).hostname)
  )
)

export function isPrivateDiagnosticHost(url: URL): boolean {
  return privateHosts.has(url.hostname.replace(/\.$/, ''))
}

function issueFor(error: string | null, status: number | null): NetworkIssue | null {
  if (error) {
    if (error === 'ERR_UNSAFE_PORT') return 'restrictedPort'
    if (error === 'ERR_TOO_MANY_REDIRECTS') return 'redirectLimit'
    if (error === 'ERR_NAME_NOT_RESOLVED' || error === 'ERR_NAME_RESOLUTION_FAILED') return 'dns'
    if (error === 'ERR_INTERNET_DISCONNECTED') return 'offline'
    if (
      [
        'ERR_PROXY_CONNECTION_FAILED',
        'ERR_TUNNEL_CONNECTION_FAILED',
        'ERR_NO_SUPPORTED_PROXIES',
        'ERR_PROXY_AUTH_REQUESTED',
        'ERR_UNEXPECTED_PROXY_AUTH',
        'ERR_SOCKS_CONNECTION_FAILED',
        'ERR_SOCKS_CONNECTION_HOST_UNREACHABLE',
        'ERR_MANDATORY_PROXY_CONFIGURATION_FAILED'
      ].includes(error)
    )
      return 'proxy'
    if (error === 'ERR_TIMED_OUT' || error === 'ERR_CONNECTION_TIMED_OUT') return 'timeout'
    if (/^ERR_(CERT|SSL)_/.test(error)) return 'certificate'
    if (
      error.startsWith('ERR_CONNECTION_') ||
      error === 'ERR_EMPTY_RESPONSE' ||
      error === 'ERR_ADDRESS_UNREACHABLE'
    )
      return 'connection'
    if (error.startsWith('ERR_BLOCKED_')) return 'blocked'
    return 'transport'
  }
  if (status === null) return 'transport'
  if (status === 401) return 'authentication'
  if (status === 403) return 'forbidden'
  if (status === 404) return 'missing'
  if (status === 407) return 'proxy'
  if (status === 429) return 'rateLimit'
  if (status >= 500) return 'server'
  return status >= 400 ? 'request' : null
}

function requestPhases(obs: NetworkTiming, nowMs: number): NetworkPhases | undefined {
  const { startMs, sentMs, responseMs } = obs
  if (obs.cached || sentMs === undefined || sentMs < startMs) return
  const end = obs.endMs ?? nowMs
  const boundary = responseMs ?? end
  if (boundary < sentMs || boundary > end) return
  if (responseMs === undefined && obs.endMs !== null && !obs.redirect && obs.error === null) return
  return {
    prepareMs: sentMs - startMs,
    waitMs: boundary - sentMs,
    ...(responseMs !== undefined ? { receiveMs: end - responseMs } : {})
  }
}

function redirectChains(observations: NetworkTiming[], nowMs: number) {
  const chains: NonNullable<NetworkAnalysis['chains']> = []
  const tails = new Map<number, (typeof chains)[number]>()
  observations.forEach((row, index) => {
    const previous = row.redirectFrom
    if (previous === undefined) return
    const parent = observations[previous]
    if (!parent?.redirect || previous >= index || parent.endMs === null || parent.error) return
    let chain = tails.get(previous)
    if (!chain) {
      chain = { members: [previous] }
      if (parent.endMs >= parent.startMs) chain.spanMs = parent.endMs - parent.startMs
      chains.push(chain)
    }
    tails.delete(previous)
    tails.set(index, chain)
    chain.members.push(index)
    const end = row.endMs ?? nowMs
    if (row.startMs < parent.endMs || end < row.startMs) delete chain.spanMs
    else if (chain.spanMs !== undefined)
      chain.spanMs = end - observations[chain.members[0]!]!.startMs
  })
  return chains
}

function pathSeries(observations: NetworkTiming[], rows: NetworkAnalysisRow[]): NetworkSeries[] {
  const groups = new Map<number, number[]>()
  observations.forEach(({ seriesFrom }, index) => {
    if (seriesFrom === undefined) return
    const group = groups.get(seriesFrom)
    if (group) group.push(index)
    else groups.set(seriesFrom, [seriesFrom, index])
  })
  return [...groups.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, members]) => {
      members.sort((a, b) => rows[a]!.offsetMs - rows[b]!.offsetMs || a - b)
      const group: NetworkSeries = { members, failed: 0 }
      for (const i of members) {
        const row = rows[i]!
        if (row.state === 'failed') {
          group.firstFailure ??= i
          group.failed++
        }
        if (row.state === 'cancelled' || row.state === 'pending') continue
        if (group.longest === undefined || rows[group.longest]!.durationMs < row.durationMs)
          group.longest = i
      }
      return group
    })
}

function navigationGroups(observations: NetworkTiming[], rows: NetworkAnalysisRow[]) {
  const groups = new Map<number, NavigationGroup>()
  observations.forEach(({ navigationFrom }, index) => {
    if (navigationFrom === undefined) return
    let group = groups.get(navigationFrom)
    if (!group) {
      group = { members: [], failed: 0, pending: 0 }
      groups.set(navigationFrom, group)
    }
    group.members.push(index)
    const { state } = rows[index]!
    if (state === 'pending') group.pending++
    if (state === 'failed') {
      group.failed++
      group.firstFailure ??= index
    }
  })
  return [...groups.values()]
}

export function analyzeNetwork(observations: NetworkTiming[], nowMs: number): NetworkAnalysis {
  const summary = { total: observations.length, failed: 0, pending: 0, slow: 0, cached: 0 }
  const first = observations.length ? Math.min(...observations.map((r) => r.startMs)) : 0
  const rows = observations.map((obs): NetworkAnalysisRow => {
    const durationMs = Math.max(0, (obs.endMs ?? nowMs) - obs.startMs)
    let issue: NetworkIssue | null = null
    let state: NetworkAnalysisRow['state']
    if (obs.endMs === null) state = 'pending'
    else if (obs.error === 'ERR_ABORTED') state = 'cancelled'
    else if (obs.redirect && !obs.error) state = 'redirect'
    else {
      issue = issueFor(obs.error, obs.status)
      if (issue === 'offline' && obs.simulatedOffline) issue = 'simulatedOffline'
      state = issue ? 'failed' : 'complete'
    }
    const slow = durationMs >= 1000 && state !== 'cancelled'
    if (slow) summary.slow++
    if (state === 'pending') summary.pending++
    if (state === 'failed') summary.failed++
    if (obs.cached) summary.cached++
    const offsetMs = obs.startMs - first
    const phases = requestPhases(obs, nowMs)
    return { offsetMs, durationMs, state, issue, slow, ...(phases ? { phases } : {}) }
  })
  const { timeline, peaks } = requestTimeline(rows, rows)
  const chains = redirectChains(observations, nowMs)
  const series = pathSeries(observations, rows)
  const navigations = navigationGroups(observations, rows)
  return {
    timeline,
    summary,
    rows,
    ...(navigations.length && { navigations }),
    ...(peaks.length && { peaks }),
    ...(series.length && { series }),
    ...(chains.length && { chains })
  }
}

// At a shared boundary, new starts and finishes can change the peak and
// other rows' overlap. Wait for a sample strictly past every recorded event.
function liveClock(
  observations: NetworkTiming[],
  atMs: number,
  analysis: NetworkAnalysis
): NetworkClock | undefined {
  if (!analysis.summary.pending || !Number.isSafeInteger(atMs) || atMs < 0) return
  const pending: number[] = []
  for (const [i, row] of observations.entries()) {
    if (
      [row.startMs, row.endMs, row.sentMs, row.responseMs].some(
        (t) => t != null && (!Number.isSafeInteger(t) || t < 0 || t >= atMs)
      )
    )
      return
    if (row.endMs === null) pending.push(i)
  }
  const chainRows = (analysis.chains ?? []).flatMap(({ members, spanMs }) =>
    spanMs !== undefined && observations[members.at(-1)!]!.endMs === null ? members : []
  )
  return {
    atMs,
    pending,
    chainRows,
    extendPeak: pending.length > 1 && pending.length === analysis.timeline.peak
  }
}

export async function checkedNetworkAnalysis(
  observations: NetworkTiming[],
  nowMs: number,
  client?: Client,
  includeClock = false
) {
  let analysis = analyzeNetwork(observations, nowMs)
  let clock = includeClock ? liveClock(observations, nowMs, analysis) : undefined
  let source: NetworkReport['source'] = 'TypeScript'
  if (client) {
    try {
      const reply = await client.request<NetworkAnalysis & { clock?: NetworkClock }>(
        'network.analyze',
        {
          observations,
          nowMs,
          ...(clock && { includeClock: true })
        }
      )
      if (isDeepStrictEqual(reply, clock ? { ...analysis, clock } : analysis)) {
        const { clock: plan, ...result } = reply
        analysis = result
        clock = plan
        source = 'Rust'
      }
    } catch {
      // No retries. A missing or outdated method leaves collection intact.
    }
  }
  return { analysis, source, clock }
}

// Pass only a known Chromium constant or a status. No location, response,
// raw rejection text, or account data ever enters the diagnostic request.
const navigationErrors = new Set([
  'ERR_UNSAFE_PORT',
  'ERR_TOO_MANY_REDIRECTS',
  'ERR_BLOCKED_BY_CLIENT',
  'ERR_BLOCKED_BY_RESPONSE',
  'ERR_BLOCKED_BY_ADMINISTRATOR',
  'ERR_PROXY_CONNECTION_FAILED',
  'ERR_TUNNEL_CONNECTION_FAILED',
  'ERR_NO_SUPPORTED_PROXIES',
  'ERR_PROXY_AUTH_REQUESTED',
  'ERR_UNEXPECTED_PROXY_AUTH',
  'ERR_SOCKS_CONNECTION_FAILED',
  'ERR_SOCKS_CONNECTION_HOST_UNREACHABLE',
  'ERR_MANDATORY_PROXY_CONFIGURATION_FAILED',
  'ERR_CONNECTION_REFUSED',
  'ERR_CONNECTION_FAILED',
  'ERR_CONNECTION_CLOSED',
  'ERR_CONNECTION_RESET',
  'ERR_CONNECTION_ABORTED',
  'ERR_ADDRESS_UNREACHABLE',
  'ERR_EMPTY_RESPONSE',
  'ERR_INTERNET_DISCONNECTED',
  'ERR_NAME_NOT_RESOLVED',
  'ERR_NAME_RESOLUTION_FAILED',
  'ERR_TIMED_OUT',
  'ERR_CONNECTION_TIMED_OUT'
])

function navigationError(code: unknown) {
  if (typeof code !== 'string') return null
  return navigationErrors.has(code)
    ? code
    : /^ERR_(CERT|SSL)_/.test(code)
      ? 'ERR_CERT_INVALID'
      : null
}

// Keep preview and authentication callbacks independent of RPC. Analyze the
// coarse observation only when its snapshot is requested.
export function transportIssue(code: unknown) {
  const error = navigationError(code)
  if (!error) return
  const issue = issueFor(error, null)
  switch (issue) {
    case 'dns':
    case 'offline':
    case 'proxy':
    case 'timeout':
    case 'certificate':
    case 'connection':
    case 'restrictedPort':
    case 'redirectLimit':
    case 'blocked':
      return issue
  }
}

export async function navigationIssue(
  code: string,
  status: number | null,
  client?: Client
): Promise<NetworkIssue | null> {
  if (typeof code !== 'string') return null
  const error = navigationError(code)
  if (!error && !status) return null
  const { analysis } = await checkedNetworkAnalysis(
    [{ startMs: 0, endMs: 0, error, status, cached: false, redirect: false }],
    0,
    client
  )
  return analysis.rows[0]?.issue ?? null
}

/** One bounded buffer per simulator. Entries contain no Electron request objects,
 * query strings, userinfo, headers, request bodies or redirect destinations. */
export class NetworkLog {
  private sequence = 0
  private navigation = 0
  private lastEvicted = 0
  private omitted = 0
  private baseline?: { info: NetworkBaseline; cursor: number; rows: Promise<NetworkEntry[] | null> }
  private generation = 0
  private revision = 0
  private records: RequestRecord[] = []
  private active = new Map<number, RequestRecord>()
  private redirects = new Map<number, RequestRecord>()
  private cached?: Promise<NetworkReport>
  // Keep the panel-only plan with that precise in-flight snapshot. A second
  // reader of the same revision can have a different sample time.
  private readonly clocks = new WeakMap<NetworkReport, NetworkClock>()

  constructor(
    private guestId: () => number | undefined,
    private onClear?: () => void,
    private profile: () => NetworkProfile = () => 'normal',
    private custom?: () => CustomNetwork | undefined
  ) {}

  install(webRequest: WebRequest): void {
    // Attach only unused event types. The guest's separate Cookie handlers own
    // onBeforeSendHeaders and onHeadersReceived.
    const filter = { urls: ['http://*/*', 'https://*/*'] }
    webRequest.onBeforeRequest(filter, (details, callback) => {
      try {
        this.start(details)
      } finally {
        callback({})
      }
    })
    webRequest.onSendHeaders(filter, (details) => this.mark(details, 'sentMs'))
    webRequest.onResponseStarted(filter, (details) => this.mark(details, 'responseMs'))
    webRequest.onBeforeRedirect(filter, (details) => this.finish(details, true))
    webRequest.onCompleted(filter, (details) => this.finish(details))
    webRequest.onErrorOccurred(filter, (details) => this.finish(details))
  }

  start(event: Start): void {
    // Consume once, even for skipped login endpoints. A subsequent public
    // request must never bridge a hole in our observed history.
    const previous = this.redirects.get(event.id)
    this.redirects.delete(event.id)
    if (event.webContentsId === undefined || event.webContentsId !== this.guestId()) return
    const url = URL.parse(event.url)
    if (!url || !['https:', 'http:'].includes(url.protocol)) return
    // Don't record login endpoints. Local paths are only for the shell.
    if (isPrivateDiagnosticHost(url)) {
      if (event.resourceType === 'mainFrame') this.navigation = 0
      return
    }
    // Use request admission, not URL equality or response order. A redirect
    // queued by an earlier request keeps its original group after a reload.
    const parent = previous?.webContentsId === event.webContentsId ? previous : undefined
    const id = ++this.sequence
    if (event.resourceType === 'mainFrame' && !parent) this.navigation = id
    const profile = this.profile()
    const custom = this.custom?.()
    const path = url.pathname
    const record: RequestRecord = {
      profile,
      ...(custom && { custom: { ...custom } }),
      id,
      navigation: parent?.navigation ?? this.navigation,
      requestId: event.id,
      chainId: parent?.chainId ?? id,
      ...(parent && { previousId: parent.id }),
      webContentsId: event.webContentsId,
      method: /^(GET|POST|HEAD|OPTIONS|PUT|PATCH|DELETE|CONNECT|TRACE)$/.test(event.method)
        ? event.method
        : 'OTHER',
      origin: copyDiagnosticText(url.origin),
      path: copyDiagnosticText(path.slice(0, 512)),
      truncated: path.length > 512,
      type: event.resourceType,
      timing: {
        ...(profile === 'offline' ? { simulatedOffline: true } : {}),
        startMs: Math.floor(event.timestamp),
        endMs: null,
        status: null,
        error: null,
        cached: false,
        redirect: false
      }
    }
    this.records.push(record)
    this.active.set(event.id, record)
    if (this.records.length > NETWORK_LIMIT) {
      const removed = this.records.shift()!
      this.lastEvicted = removed.id
      this.omitted++
      if (this.active.get(removed.requestId) === removed) this.active.delete(removed.requestId)
      if (this.redirects.get(removed.requestId) === removed)
        this.redirects.delete(removed.requestId)
    }
    this.invalidate()
  }

  private admitted(event: Finish) {
    // A response can outlive its provisional frame. Only accept a missing
    // webContentsId for a request already admitted for this exact guest.
    const record = this.active.get(event.id)
    if (!record || record.webContentsId !== this.guestId()) return
    if (event.webContentsId !== undefined && event.webContentsId !== record.webContentsId) return
    return record
  }

  private mark(event: Finish, key: 'sentMs' | 'responseMs') {
    const record = this.admitted(event)
    if (!record || record.ambiguousTiming) return
    const { sentMs, responseMs, ...base } = record.timing
    // Multiple sends (e.g. a challenge) cannot be safely paired with one response.
    // Replace, never mutate, the timing object shared with outstanding snapshots.
    const expected = sentMs === undefined ? 'sentMs' : 'responseMs'
    if (responseMs !== undefined || key !== expected) {
      record.ambiguousTiming = true
      record.timing = base
    } else {
      record.timing = {
        ...record.timing,
        [key]: Math.floor(event.timestamp),
        cached: base.cached || event.fromCache === true
      }
    }
    this.invalidate()
  }

  finish(event: Finish, redirect = false): void {
    const record = this.admitted(event)
    if (!record) return
    this.active.delete(event.id)
    const error =
      event.error && event.error !== 'net::OK'
        ? (/^net::(ERR_[A-Z0-9_]{1,80})$/.exec(event.error)?.[1] ?? 'ERR_FAILED')
        : null
    // Docked DevTools may probe its document after a successful navigation.
    // A cache-only miss for this probe did not fail the actual page load.
    // Keep real navigation failures and fetch/XHR cache misses visible.
    if (
      error === 'ERR_CACHE_MISS' &&
      record.type === 'other' &&
      record.method === 'GET' &&
      event.referrer === ''
    ) {
      const page = this.records.findLast((row) => row.type === 'mainFrame' && row.id < record.id)
      if (
        page &&
        !page.truncated &&
        !record.truncated &&
        page.origin === record.origin &&
        page.path === record.path &&
        page.timing.status === 200 &&
        !page.timing.error
      ) {
        this.records = this.records.filter((row) => row !== record)
        this.invalidate()
        return
      }
    }
    if (redirect && !error) this.redirects.set(event.id, record)
    record.timing = {
      ...record.timing,
      endMs: Math.floor(event.timestamp),
      status: event.statusCode ?? null,
      error,
      // Electron omits this field on some onErrorOccurred events.
      cached: record.timing.cached || event.fromCache === true,
      redirect
    }
    this.invalidate()
  }

  clear(): void {
    this.generation++
    this.navigation = 0
    this.baseline = undefined
    this.lastEvicted = 0
    this.omitted = 0
    this.active.clear()
    this.redirects.clear()
    this.records = []
    this.invalidate()
    this.onClear?.()
  }

  // Capture the boundary synchronously, even while the panel is between polls.
  // A late failure on an older request is never a second-sample request.
  setBaseline(client?: Client): NetworkBaseline | null {
    if (this.baseline) return this.baseline.info
    if (!this.records.length) return null
    const info = {
      id: ++this.revision,
      time: Date.now(),
      count: this.records.length,
      partial: this.lastEvicted > 0
    }
    this.baseline = {
      info,
      cursor: this.sequence,
      // A panel refresh may share this in-flight snapshot with the mark.
      rows: this.read(client, true)
        .then((report) => report.rows)
        .catch(() => null)
    }
    return info
  }

  discardBaseline(id: number): boolean {
    if (!this.baseline || id !== this.baseline.info.id) return false
    this.baseline = undefined
    this.revision++
    return true
  }

  async compare(id: number, client?: Client): Promise<NetworkComparison | null> {
    const mark = this.baseline
    if (!mark || mark.info.id !== id) return null
    const time = Date.now()
    const partial = this.lastEvicted > mark.cursor
    const [first, report] = await Promise.all([mark.rows, this.read(client)])
    if (!first || mark !== this.baseline) return null
    const second = report.rows.filter((row) => row.id > mark.cursor)
    const result = await compareNetwork(first, second, client)
    if (mark !== this.baseline) return null
    return { ...result, baseline: mark.info, time, count: second.length, partial }
  }

  private invalidate() {
    this.revision++
    this.cached = undefined
  }

  // A running request changes duration even without webRequest events. Capture
  // the revision before awaiting so a later completion still triggers a refresh.
  async poll(since?: number, client?: Client, live = false): Promise<NetworkFrame | null> {
    const revision = this.revision
    if (since === revision && !this.active.size) return null
    const generation = this.generation
    const mark = this.baseline
    const report = await this.read(client, live)
    if (this.generation !== generation || mark !== this.baseline) return null
    const clock = live && this.clocks.get(report)
    return { revision, report, ...(mark && { baseline: mark.info }), ...(clock && { clock }) }
  }

  async watch(cursor?: NetworkCursor, client?: Client): Promise<NetworkRefresh | null> {
    const since = cursor?.revision
    if (
      since === this.revision &&
      this.active.size &&
      cursor?.atMs !== undefined &&
      Number.isSafeInteger(cursor.atMs)
    ) {
      const nowMs = Date.now()
      if (nowMs >= cursor.atMs) return { revision: since, nowMs }
    }
    return this.poll(since, client, true)
  }

  read(client?: Client, live = false): Promise<NetworkReport> {
    // The panel and MCP can ask for the same snapshot concurrently. Only keep
    // it after completion if there are no running timers left to update.
    if (this.cached) return this.cached
    const pending = this.snapshot(client, undefined, live)
    this.cached = pending
    if (this.active.size) {
      const release = () => {
        if (this.cached === pending) this.cached = undefined
      }
      void pending.then(release, release)
    }
    return pending
  }

  async record(id: number, at: number, client?: Client): Promise<NetworkEntry | null> {
    if (!Number.isSafeInteger(id) || !Number.isSafeInteger(at)) return null
    const selected = this.records.find((row) => row.id === id && row.timing.startMs === at)
    if (!selected) return null
    // A detail needs the entire retained redirect chain, but its time origin
    // still belongs to the full waterfall. Capture both before the RPC.
    const first = Math.min(...this.records.map((row) => row.timing.startMs))
    const report = await (this.cached ??
      this.snapshot(
        client,
        this.records.filter((row) => row.chainId === selected.chainId)
      ))
    if (!this.records.includes(selected)) return null
    const row = report.rows.find((row) => row.id === id)
    if (!row) return null
    // Overlap is a whole-buffer statistic, never a property of the chain alone.
    const detail = { ...row, offsetMs: at - first }
    delete detail.overlap
    return detail
  }

  private async snapshot(
    client?: Client,
    records = this.records.slice(),
    live = false
  ): Promise<NetworkReport> {
    const generation = this.generation
    const omitted = this.omitted
    // mark() and finish() replace the timing object. A slow reply cannot mix a new
    // terminal state with an older snapshot or re-populate a cleared view.
    const positions = new Map(records.map(({ id }, index) => [id, index]))
    const paths = new Map<string, number>()
    const heads = new Map<number, number>()
    const observations = records.map(
      ({ navigation, previousId, timing, method, origin, path, truncated }, i) => {
        if (navigation && !heads.has(navigation)) heads.set(navigation, i)
        const navigationFrom = heads.get(navigation)
        const redirectFrom = previousId === undefined ? undefined : positions.get(previousId)
        // Only compare complete, unambiguous paths. The key stays in this process.
        const key = truncated || method === 'OTHER' ? undefined : method + ' ' + origin + path
        const seriesFrom = key === undefined ? undefined : paths.get(key)
        if (key !== undefined && seriesFrom === undefined) paths.set(key, i)
        if (redirectFrom === undefined && seriesFrom === undefined && navigationFrom === undefined)
          return timing
        return {
          ...timing,
          ...(navigationFrom !== undefined && { navigationFrom }),
          ...(redirectFrom !== undefined && { redirectFrom }),
          ...(seriesFrom !== undefined && { seriesFrom })
        }
      }
    )
    const nowMs = Date.now()
    const { analysis, source, clock } = await checkedNetworkAnalysis(
      observations,
      nowMs,
      client,
      live
    )
    if (generation !== this.generation) {
      const { timeline, summary } = analyzeNetwork([], nowMs)
      return { timeline, summary, rows: [], source }
    }
    const idAt = (index: number) => records[index]!.id
    const navigationIds = new Map<number, number>()
    const navigations = analysis.navigations
      ?.map(({ members, failed, pending, firstFailure }) => {
        const id = records[members[0]!]!.navigation
        for (const index of members) navigationIds.set(index, id)
        return {
          id,
          members: members.map(idAt),
          failed,
          pending,
          ...(firstFailure !== undefined && { firstFailure: idAt(firstFailure) })
        }
      })
      .sort((a, b) => b.id - a.id)
    const series = analysis.series?.map(({ members, failed, firstFailure, longest }) => ({
      members: members.map(idAt),
      failed,
      ...(firstFailure !== undefined && { firstFailure: idAt(firstFailure) }),
      ...(longest !== undefined && { longest: idAt(longest) })
    }))
    const hops: NetworkEntry['chain'][] = []
    for (const { members, spanMs } of analysis.chains ?? []) {
      const first = records[members[0]!]!
      members.forEach((position, index) => {
        hops[position] = {
          firstId: first.id,
          index,
          count: members.length,
          ...(spanMs === undefined ? {} : { spanMs }),
          ...(first.previousId !== undefined ? { truncated: true } : {})
        }
      })
    }
    const rows = records
      .map(({ id, method, type, origin, path, truncated, profile, custom, previousId }, i) => {
        const { startMs, status, error, cached } = observations[i]!
        return {
          ...(navigationIds.has(i) && { navigation: navigationIds.get(i)! }),
          ...(hops[i] && { chain: hops[i] }),
          ...(!hops[i] &&
            previousId !== undefined &&
            observations[i]!.redirectFrom === undefined && { earlierRedirect: true as const }),
          ...(truncated && { pathTruncated: true }),
          ...(profile === 'normal' && !custom ? {} : { profile }),
          ...(custom && { custom }),
          id,
          startMs,
          status,
          error,
          cached,
          method,
          type,
          origin,
          path,
          ...analysis.rows[i]!
        }
      })
      .reverse()
    const report: NetworkReport = {
      source,
      timeline: analysis.timeline,
      summary: analysis.summary,
      ...(navigations && { navigations }),
      ...(omitted && { omitted }),
      rows,
      ...(series && { series }),
      ...(analysis.peaks && { peaks: analysis.peaks })
    }
    if (clock) this.clocks.set(report, clock)
    return report
  }
}
