import { expect, it, vi } from 'vitest'
import {
  analyzeNetwork,
  NetworkLog,
  navigationIssue,
  transportIssue
} from '../src/main/network-log'
import { RustSidecarClient } from '../src/main/rust-sidecar'
import {
  networkView,
  networkSelection,
  sharedTime,
  networkPhases,
  networkSummary,
  failedDocument
} from '../src/renderer/src/lib/network-view'
import { NETWORK_LIMIT, type NetworkTiming, filterNetwork } from '../src/shared/network'

it('classifies page errors without sending the URL or unknown codes to Rust', async () => {
  const request = vi.fn().mockResolvedValue({ rows: [{ issue: 'proxy' }] })
  for (const [code, issue] of [
    ['ERR_UNSAFE_PORT', 'restrictedPort'],
    ['ERR_CONNECTION_REFUSED', 'connection'],
    ['ERR_TOO_MANY_REDIRECTS', 'redirectLimit'],
    ['ERR_NAME_NOT_RESOLVED', 'dns'],
    ['ERR_BLOCKED_BY_CLIENT', 'blocked'],
    ['ERR_CERT_PRIVATE', 'certificate']
  ] as const) {
    expect(await navigationIssue(code, null, { request })).toBe(issue)
    expect(await navigationIssue(code, null)).toBe(issue)
    expect(transportIssue(code)).toBe(issue)
  }
  expect(request).toHaveBeenCalledTimes(6)
  expect(JSON.stringify(request.mock.calls)).not.toContain('PRIVATE')
  request.mockClear()
  for (const code of [
    'ERR_CONNECTION_PRIVATE',
    'ERR_UNSAFE_PORT foo',
    'http://example.test/',
    'ERR_ABORTED'
  ]) {
    expect(await navigationIssue(code, null, { request })).toBeNull()
    expect(transportIssue(code)).toBeUndefined()
  }
  expect(request).not.toHaveBeenCalled()
})

it('keeps preview errors local until a trace snapshot is requested', () => {
  expect(transportIssue('ERR_EMPTY_RESPONSE')).toBe('connection')
  expect(transportIssue('ERR_PROXY_CONNECTION_FAILED')).toBe('proxy')
  expect(transportIssue('ERR_UNEXPECTED_PROXY_AUTH')).toBe('proxy')
  expect(transportIssue('ERR_INTERNET_DISCONNECTED')).toBe('offline')
  expect(transportIssue('ERR_CONNECTION_TIMED_OUT')).toBe('timeout')
  expect(transportIssue({ code: 'ERR_EMPTY_RESPONSE' })).toBeUndefined()
})

const start = {
  id: 5,
  webContentsId: 17,
  timestamp: 1000,
  method: 'POST',
  resourceType: 'xhr' as const,
  url: 'https://user:private@example.org:8443/submit?token=private#private',
  requestHeaders: { Authorization: 'private' },
  referrer: 'private',
  uploadData: ['private']
}
const end = {
  id: 5,
  webContentsId: 17,
  timestamp: 1100,
  statusCode: 200,
  fromCache: false,
  error: 'net::OK',
  responseHeaders: { 'Set-Cookie': 'private' }
}

const windows: NetworkTiming[] = [
  [800, null],
  [100, 500],
  [200, 400],
  [500, 600],
  [200, 200],
  [350, 310]
].map(([start, end]) => ({
  startMs: start!,
  endMs: end ?? null,
  status: 200,
  error: null,
  cached: false,
  redirect: false
}))

const tied = [
  [0, 30],
  [1, 5],
  [7, 13],
  [7, 10],
  [9, 9],
  [10, 13],
  [18, 25],
  [20, 28]
].map(([startMs, endMs]) => ({
  ...windows[0]!,
  startMs: startMs!,
  endMs: endMs!
}))

const phased: NetworkTiming = {
  startMs: 1000,
  sentMs: 1005,
  responseMs: 1085,
  endMs: 1100,
  status: 200,
  error: null,
  redirect: false,
  cached: false
}

// Exercise the same listeners installed on the guest session. One listener per
// event is allowed by Electron, so an accidental Cookie hook must fail here.
function phaseSession() {
  let guest = 17
  const log = new NetworkLog(() => guest)
  const listeners: Record<string, (event: unknown, done?: () => void) => void> = {}
  const handlers = Object.fromEntries(
    [
      'onBeforeRequest',
      'onSendHeaders',
      'onResponseStarted',
      'onBeforeRedirect',
      'onCompleted',
      'onErrorOccurred'
    ].map((event) => [
      event,
      (_filter: unknown, listener: (typeof listeners)[string]) => {
        expect(listeners[event]).toBeUndefined()
        listeners[event] = listener
      }
    ])
  )
  log.install(handlers as unknown as Electron.WebRequest)
  const before = vi.fn()
  listeners.onBeforeRequest!(start, before)
  expect(before).toHaveBeenCalledExactlyOnceWith({})
  return {
    log,
    listeners,
    setGuest: (id: number) => {
      guest = id
    }
  }
}

it('partitions observed time without claiming a response for redirects or failed sends', () => {
  const phases = (patch: Partial<NetworkTiming>) =>
    analyzeNetwork([{ ...phased, ...patch }], 1090).rows[0]!.phases
  expect(phases({})).toEqual({ prepareMs: 5, waitMs: 80, receiveMs: 15 })
  expect(phases({ sentMs: 1000, responseMs: 1100 })).toEqual({
    prepareMs: 0,
    waitMs: 100,
    receiveMs: 0
  })
  expect(phases({ endMs: null })).toEqual({ prepareMs: 5, waitMs: 80, receiveMs: 5 })
  expect(phases({ endMs: null, responseMs: undefined })).toEqual({ prepareMs: 5, waitMs: 85 })
  for (const terminal of [
    { redirect: true },
    { error: 'ERR_ABORTED' },
    { error: 'ERR_CONNECTION_RESET' }
  ])
    expect(phases({ ...terminal, responseMs: undefined })).toEqual({ prepareMs: 5, waitMs: 95 })
  for (const patch of [
    { sentMs: 999 },
    { sentMs: 1099 },
    { responseMs: 1101 },
    { responseMs: undefined },
    { cached: true },
    { sentMs: undefined },
    { endMs: 999 }
  ])
    expect(phases(patch)).toBeUndefined()
})

it('separates hops under the same ID and ignores foreign contents, duplicate sends and late events', async () => {
  const { log, listeners, setGuest } = phaseSession()
  setGuest(99)
  listeners.onSendHeaders!(start)
  setGuest(17)
  listeners.onSendHeaders!({ ...start, webContentsId: 42 })
  listeners.onSendHeaders!({ ...start, timestamp: 1005.99 })
  listeners.onBeforeRedirect!({ ...end, statusCode: 302 })
  log.start({ ...start, timestamp: 1200 })
  listeners.onSendHeaders!({ id: 5, timestamp: 1205 })
  listeners.onResponseStarted!({ ...end, webContentsId: 18, timestamp: 1210 })
  listeners.onResponseStarted!({ ...end, webContentsId: undefined, timestamp: 1285.01 })
  listeners.onCompleted!({ ...end, timestamp: 1300 })
  const report = await log.read()
  expect(report.rows.map((r) => r.phases)).toEqual([
    { prepareMs: 5, waitMs: 80, receiveMs: 15 },
    { prepareMs: 5, waitMs: 95 }
  ])
  expect(networkPhases(report.rows[1]!).at(-1)?.label).toBe('toRedirect')
  const text = networkSummary(report.rows[0]!)
  expect(text).toContain('waiting 80 ms')
  expect(text).not.toMatch(/private|submit/)
  expect(JSON.stringify(report)).not.toMatch(/sentMs|responseMs|private/)
  log.start(start)
  listeners.onSendHeaders!(start)
  listeners.onSendHeaders!(start)
  listeners.onResponseStarted!(end)
  log.finish(end)
  expect((await log.read()).rows[0]).not.toHaveProperty('phases')
  log.start(start)
  listeners.onSendHeaders!(start)
  log.clear()
  listeners.onResponseStarted!(end)
  listeners.onCompleted!(end)
  expect((await log.read()).rows).toEqual([])
})

it('retains only timestamps, freezes each pending phase and falls back for old or altered native replies', async () => {
  const { log, listeners } = phaseSession()
  const pending = vi.fn().mockImplementation(async (_, { observations, nowMs }) => {
    await Promise.resolve()
    return analyzeNetwork(observations, nowMs)
  })
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1050)
  try {
    listeners.onSendHeaders!({ ...start, timestamp: 1005 })
    const waiting = log.read({ request: pending })
    clock.mockReturnValue(1090)
    listeners.onResponseStarted!({ ...end, timestamp: 1085 })
    const receiving = log.read({ request: pending })
    listeners.onCompleted!(end)
    expect((await waiting).rows[0]?.phases).toEqual({ prepareMs: 5, waitMs: 45 })
    expect((await receiving).rows[0]?.phases).toEqual({ prepareMs: 5, waitMs: 80, receiveMs: 5 })
    expect(pending.mock.calls[0]![1].observations[0]).not.toHaveProperty('responseMs')
    expect(JSON.stringify(pending.mock.calls)).not.toMatch(/private|example|Headers|url/)
    const groundTruth = analyzeNetwork([phased], 1100)
    groundTruth.rows[0]!.phases!.receiveMs = 4000
    const forged = await log.read({ request: vi.fn().mockResolvedValue(groundTruth) })
    expect(forged.source).toBe('TypeScript')
    expect(forged.rows[0]?.phases?.receiveMs).toBe(15)
    log.start(start)
    listeners.onSendHeaders!(start)
    listeners.onErrorOccurred!({ ...end, error: 'net::ERR_ABORTED' })
    const stopped = await log.read({
      request: vi.fn().mockRejectedValue(new Error('invalid params'))
    })
    expect(stopped.source).toBe('TypeScript')
    expect(networkPhases(stopped.rows[0]!).at(-1)?.label).toBe('afterSend')
    log.start(start)
    listeners.onSendHeaders!(start)
    listeners.onResponseStarted!({ ...end, fromCache: true })
    listeners.onCompleted!({ ...end, fromCache: undefined })
    const cached = (await log.read()).rows[0]!
    expect(cached.cached).toBe(true)
    expect(cached).not.toHaveProperty('phases')
  } finally {
    clock.mockRestore()
  }
})

it('shares a clock across parallel, sequential, pending and zero-duration requests', () => {
  const expected = analyzeNetwork(windows, 900)
  expect(expected.timeline).toEqual({ spanMs: 800, busyMs: 600, peak: 2 })
  expect(expected.peaks).toEqual([{ offsetMs: 100, durationMs: 200 }])
  expect(analyzeNetwork([windows[1]!, windows[3]!], 900)).not.toHaveProperty('peaks')
  expect(analyzeNetwork([windows[0]!, windows[0]!], 900).peaks).toEqual([
    { offsetMs: 0, durationMs: 100 }
  ])
  expect(expected.rows.map((r) => r.offsetMs)).toEqual([700, 0, 100, 400, 100, 250])
  expect(analyzeNetwork([], 900).timeline).toEqual({ spanMs: 0, busyMs: 0, peak: 0 })
  expect(analyzeNetwork(Array(300).fill(windows[0]), 1000).timeline).toEqual({
    spanMs: 200,
    busyMs: 200,
    peak: 300
  })
})

it('counts each intersecting request once and measures the union rather than summing pairs', () => {
  const report = analyzeNetwork(tied, 40)
  expect(report.rows.map((r) => r.overlap && [r.overlap.count, r.overlap.sharedMs])).toEqual([
    [6, 20],
    [1, 4],
    [3, 6],
    [2, 3],
    undefined,
    [2, 3],
    [2, 7],
    [2, 8]
  ])
  expect(analyzeNetwork(windows, 900).rows.map((r) => r.overlap?.sharedMs)).toEqual([
    undefined,
    200,
    200,
    undefined,
    undefined,
    undefined
  ])
  const pending = { ...windows[0]!, startMs: 0, endMs: null }
  const long = analyzeNetwork(Array(300).fill(pending), Number.MAX_SAFE_INTEGER)
  expect(
    long.rows.every(
      (r) => r.overlap?.count === 299 && r.overlap.sharedMs === Number.MAX_SAFE_INTEGER
    )
  ).toBe(true)
  expect(analyzeNetwork([pending, pending], 0).rows.every((r) => !r.overlap)).toBe(true)
})

it('matches a millisecond oracle on unordered requests, shared edges and incomplete timings', () => {
  for (let n = 1; n <= 40; n++) {
    const batch = Array.from({ length: n }, (_, j) => ({
      ...windows[j % windows.length]!,
      startMs: (j * 7 + n * 19) % 31,
      endMs: j % 4 === 0 ? null : (j * 11 + n * 3) % 40,
      error: j % 7 === 0 ? 'ERR_ABORTED' : null,
      cached: j % 5 === 0
    }))
    const now = 30
    const active = Array.from({ length: 40 }, (_, t) =>
      batch.flatMap((r, i) => (r.startMs <= t && t < (r.endMs ?? now) ? [i] : []))
    )
    const expected = batch.map((_, index) => {
      const same = active.filter((ids) => ids.length > 1 && ids.includes(index))
      return same.length
        ? { count: new Set(same.flat()).size - 1, sharedMs: same.length }
        : undefined
    })
    expect(analyzeNetwork(batch, now).rows.map((r) => r.overlap)).toEqual(expected)
  }
})

it('keeps the original request distinct from peak members, filtered rows and evicted selections', async () => {
  const log = new NetworkLog(() => 17)
  tied.forEach(({ startMs, endMs }, i) => {
    log.start({ ...start, id: i, timestamp: 1000 + startMs })
    log.finish({ ...end, id: i, timestamp: 1000 + endMs! })
  })
  const report = await log.read()
  const anchor = report.rows.find((r) => r.id === 4)!
  const full = networkView(report, '#4', 'failed', true, undefined, anchor)
  expect(full.rows.map((r) => [r.id, sharedTime(anchor, r)])).toEqual([
    [1, 3],
    [3, 3],
    [4, 3]
  ])
  const long = networkView(report, '#4', 'failed', true, undefined, report.rows.at(-1))
  expect(long.rows.map((r) => r.id)).toEqual([1, 2, 3, 4, 6, 7, 8])
  expect(networkSelection(report.rows, full.rows, 4).selected).toBe(anchor)
  expect(networkSelection(report.rows, full.rows, 7)).toEqual({
    missing: 'outside',
    selected: undefined
  })
  expect(networkSelection(report.rows, [], 4).missing).toBe('outside')
  expect(networkSelection(report.rows, full.rows, 10)).toEqual({
    missing: 'expired',
    selected: undefined
  })
  expect(networkSelection(report.rows, full.rows).selected?.id).toBe(1)
  expect(report.rows[0]?.id).toBe(8)
})

it('rejects missing or forged per-request overlap details without disclosing request identity', async () => {
  for (const overlap of [undefined, { count: 2, sharedMs: 100 }, { count: 1, sharedMs: 101 }]) {
    const log = new NetworkLog(() => 17)
    for (const id of [4, 5]) {
      log.start({ ...start, id })
      log.finish({ ...end, id })
    }
    const request = vi.fn().mockImplementation(async (_name, { observations, nowMs }) => {
      const result = analyzeNetwork(observations, nowMs)
      if (overlap) result.rows[0]!.overlap = overlap
      else delete result.rows[0]!.overlap
      return result
    })
    const report = await log.read({ request })
    expect(report.source).toBe('TypeScript')
    expect(report.rows.map((r) => r.overlap)).toEqual(Array(2).fill({ count: 1, sharedMs: 100 }))
    expect(request).toHaveBeenCalledOnce()
    expect(JSON.stringify(request.mock.calls)).not.toMatch(
      /submit|private|example|origin|POST|overlap|path/
    )
  }
})

it('keeps every tied peak and splits same-millisecond handoffs, ignoring zero spans and lower peaks', async () => {
  function capture() {
    const log = new NetworkLog(() => 17)
    for (const [id, obs] of tied.entries()) {
      log.start({ ...start, id, timestamp: 1000 + obs.startMs })
      log.finish({ ...end, id, timestamp: 1000 + obs.endMs! })
    }
    return log
  }
  const report = await capture().read()
  const peaks = [
    { offsetMs: 7, durationMs: 3 },
    { offsetMs: 10, durationMs: 3 },
    { offsetMs: 20, durationMs: 5 }
  ]
  expect(report.peaks).toEqual(peaks)
  expect(report.timeline.peak).toBe(3)
  const original = report.rows.map((row) => row.id)
  const views = peaks.map((peak) => networkView(report, '#5', 'failed', true, undefined, peak))
  expect(views.map((v) => v.rows.map((row) => row.id))).toEqual([
    [1, 3, 4],
    [1, 3, 6],
    [1, 7, 8]
  ])
  expect(views[1]).toMatchObject({ start: 0, span: 30 })
  expect(report.rows.map((row) => row.id)).toEqual(original)
  for (const bad of [
    undefined,
    peaks.slice().reverse(),
    peaks.slice(1),
    [...peaks, { offsetMs: 7, durationMs: 0 }]
  ]) {
    const request = vi.fn().mockImplementation(async (method, params) => {
      const { peaks: _, ...base } = analyzeNetwork(params.observations, params.nowMs)
      return bad ? { ...base, peaks: bad } : base
    })
    const fallback = await capture().read({ request })
    expect(request).toHaveBeenCalledOnce()
    expect(JSON.stringify(request.mock.calls)).not.toMatch(/private|submit|example/)
    expect(fallback).toEqual(report)
    expect(fallback.source).toBe('TypeScript')
  }
})

it('retains correct time offsets when an old or inconsistent sidecar is used', async () => {
  const log = new NetworkLog(() => 17)
  log.start(start)
  log.finish(end)
  log.start({ ...start, id: 8, timestamp: 1050 })
  log.finish({ ...end, id: 8, timestamp: 1150 })
  const request = vi.fn().mockImplementation(async (_, { observations, nowMs }) => {
    const { timeline, ...legacy } = analyzeNetwork(observations, nowMs)
    return { ...legacy, rows: legacy.rows.map(({ offsetMs, ...row }) => row) }
  })
  const report = await log.read({ request })
  expect(report.source).toBe('TypeScript')
  expect(report.timeline).toEqual({ spanMs: 150, busyMs: 150, peak: 2 })
  expect(report.rows.map((r) => r.offsetMs)).toEqual([50, 0])
})

it('searches exact request IDs and zooms to matching requests without mutating the shared snapshot', async () => {
  const log = new NetworkLog(() => 17)
  for (let id = 1; id <= 12; id++) {
    const timestamp = 1000 + id * 100
    log.start({
      ...start,
      id,
      timestamp,
      url: 'https://example.org/' + (id <= 9 ? 'other' : 'batch') + '?secret=test'
    })
    log.finish({
      ...end,
      id,
      timestamp: timestamp + (id === 10 ? 1200 : 50),
      fromCache: id === 12,
      statusCode: id === 11 ? 503 : 200
    })
  }
  const report = await log.read()
  expect(networkView(report, ' #1 ', 'all', false).rows.map((r) => r.id)).toEqual([1])
  const { counts, start: offset, span, rows } = networkView(report, 'BATCH', 'all', true)
  expect(counts).toEqual({ all: 3, slow: 1, failed: 1, cached: 1, pending: 0, xhr: 3, redirect: 0 })
  expect(rows.map((r) => r.id)).toEqual([10, 12, 11])
  expect([offset, span]).toEqual([900, 1200])
  expect(networkView(report, 'batch', 'cached', true)).toMatchObject({
    start: 1100,
    span: 50,
    rows: [{ id: 12 }]
  })
  expect(networkView(report, 'secret', 'all', true).rows).toEqual([])
  expect(networkView(report, '', 'all', false).span).toBe(report.timeline.spanMs)
  expect(report.rows[0]?.id).toBe(12)
  expect(networkSummary(rows[2]!)).toBe('#11 · POST · https://example.org · 503 · failed · 50 ms')
})

it('locates the most recent matching failed document, ignoring query, fragment and newer fetches', async () => {
  const log = new NetworkLog(() => 17)
  for (const type of ['mainFrame', 'mainFrame', 'xhr'] as const) {
    log.start({ ...start, resourceType: type })
    log.finish({ ...end, statusCode: 500 })
  }
  const { rows } = await log.read()
  expect(failedDocument(rows, 'https://example.org:8443/submit?hidden#test')?.id).toBe(2)
  expect(failedDocument(rows, 'https://example.org/submit')).toBeUndefined()
  expect(failedDocument(rows, 'https://example.org:8443/other')).toBeUndefined()
  expect(failedDocument(rows, '')).toBeUndefined()
  log.start({ ...start, resourceType: 'mainFrame' })
  log.finish(end)
  expect(failedDocument((await log.read()).rows, start.url)).toBeUndefined()
})

it('isolates the current webview and excludes non-web and authentication hosts', async () => {
  const log = new NetworkLog(() => 17)
  log.start({ ...start, webContentsId: 18 })
  log.start({ ...start, webContentsId: undefined })
  for (const url of [
    'file:///x',
    'data:,test',
    'bad url',
    'https://passport.feishu.cn/login',
    'https://accounts.larksuite.com./',
    'https://open.feishu.cn/authen'
  ])
    log.start({ ...start, url })
  expect((await log.read()).rows).toEqual([])
  log.start(start)
  log.finish({ ...end, webContentsId: 18 })
  expect((await log.read()).rows[0]?.state).toBe('pending')
  log.finish(end)
  const report = await log.read()
  expect(report.rows[0]).toEqual({
    id: 1,
    startMs: 1000,
    status: 200,
    method: 'POST',
    origin: 'https://example.org:8443',
    path: '/submit',
    type: 'xhr',
    offsetMs: 0,
    durationMs: 100,
    slow: false,
    error: null,
    issue: null,
    state: 'complete',
    cached: false
  })
  expect(JSON.stringify(report)).not.toContain('private')
})

it('keeps redirects with shared IDs separate and filters in start order', async () => {
  const log = new NetworkLog(() => 17)
  log.start(start)
  log.finish({ ...end, statusCode: 302 }, true)
  log.start({ ...start, url: 'https://example.org/next' })
  log.start({ ...start, id: 6, resourceType: 'script' })
  log.finish({ ...end, id: 6, statusCode: 304, fromCache: true })
  log.finish({ ...end, timestamp: 2000, statusCode: 503 })
  const { rows, summary } = await log.read()
  expect(rows.map((r) => r.state)).toEqual(['complete', 'failed', 'redirect'])
  expect(summary).toEqual({ total: 3, failed: 1, pending: 0, cached: 1, slow: 1 })
  expect(filterNetwork(rows, 'xhr').map((r) => r.id)).toEqual([2, 1])
  expect(filterNetwork(rows, 'failed')).toEqual(filterNetwork(rows, 'slow'))
})

it('links interleaved redirects only by batch indices, with stable IDs and a filter round trip', async () => {
  const log = new NetworkLog(() => 17)
  const launch = (id: number, timestamp: number) => log.start({ ...start, id, timestamp })
  const finish = (id: number, timestamp: number, statusCode: number) =>
    log.finish({ ...end, id, timestamp, statusCode }, statusCode === 302)
  launch(101, 10)
  launch(102, 11)
  finish(101, 12, 302)
  launch(101, 16)
  finish(102, 20, 302)
  launch(102, 22)
  finish(101, 30, 302)
  launch(101, 34)
  finish(102, 39, 200)
  const request = vi
    .fn()
    .mockImplementation(async (_, { observations, nowMs }) => analyzeNetwork(observations, nowMs))
  const pending = log.read({ request })
  finish(101, 45, 404)
  const initial = await pending
  expect(initial.rows[0]).toMatchObject({
    state: 'pending',
    chain: { count: 3, firstId: 1, index: 2 }
  })
  launch(101, 57)
  finish(101, 61, 200)
  const report = await log.read({ request })
  expect(report.source).toBe('Rust')
  const batch = request.mock.calls[1]![1]
  expect(batch.observations.map((r: NetworkTiming) => r.redirectFrom)).toEqual([
    undefined,
    undefined,
    0,
    1,
    2,
    undefined
  ])
  expect(JSON.stringify(batch.observations)).not.toMatch(
    /101|102|example|requestId|previousId|submit|private|origin|POST/
  )
  expect(report.rows.map((r) => r.chain?.firstId)).toEqual([undefined, 1, 2, 1, 2, 1])
  expect(report.rows[1]?.chain).toEqual({ firstId: 1, index: 2, count: 3, spanMs: 35 })
  expect(report.rows[2]?.chain?.spanMs).toBe(28)
  const match = networkView(report, '#5', 'failed', true)
  expect(match.counts.redirect).toBe(1)
  expect(match.rows.map((r) => r.id)).toEqual([5])
  const expanded = networkView(report, '#5', 'failed', true, 1)
  expect(expanded.rows.map((r) => r.id)).toEqual([1, 3, 5])
  expect(expanded.span).toBe(35)
  expect(networkView(report, '', 'redirect', false).rows.map((r) => r.id)).toEqual([5, 4, 3, 2, 1])
  expect(networkView(report, '#5', 'failed', true, 999)).toEqual(match)
  expect(report.rows.map((r) => r.id)).toEqual([6, 5, 4, 3, 2, 1])
})

it('cuts chains at login hosts, guest changes, missing owners, clears, errors and eviction', async () => {
  for (const boundary of ['login', 'other', 'missing', 'clear', 'error', 'evicted']) {
    const log = new NetworkLog(() => 17)
    log.start(start)
    log.finish(
      { ...end, statusCode: 307, error: boundary === 'error' ? 'net::ERR_ABORTED' : undefined },
      true
    )
    if (boundary === 'login')
      log.start({ ...start, url: 'https://passport.feishu.cn/foo?token=private' })
    if (boundary === 'other') log.start({ ...start, webContentsId: 999 })
    if (boundary === 'missing') log.start({ ...start, webContentsId: undefined })
    if (boundary === 'clear') log.clear()
    if (boundary === 'evicted')
      for (let i = 0; i < NETWORK_LIMIT; i++) log.start({ ...start, id: 3000 + i })
    log.start({ ...start, timestamp: 1200 })
    log.finish({ ...end, timestamp: 1300 })
    expect(
      (await log.read()).rows.some((r) => r.chain),
      boundary
    ).toBe(false)
  }
})

it('reads only the selected chain with full-page offsets and never sends paths or IDs', async () => {
  const log = new NetworkLog(() => 17)
  log.start({ ...start, resourceType: 'mainFrame' })
  log.finish({ ...end, statusCode: 302 }, true)
  log.start({ ...start, id: 7, timestamp: 750 })
  log.finish({ ...end, id: 7, timestamp: 1250 })
  log.start({ ...start, timestamp: 1200 })
  const request = vi
    .fn()
    .mockImplementation(async (_, { observations, nowMs }) => analyzeNetwork(observations, nowMs))
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1500)
  try {
    expect(await log.record(3, 1000, { request })).toBeNull()
    expect(await log.record(1, 1200, { request })).toBeNull()
    expect(await log.record(1, NaN, { request })).toBeNull()
    expect(request).not.toHaveBeenCalled()
    const first = await log.record(1, 1000, { request })
    const last = await log.record(3, 1200, { request })
    expect(first).toMatchObject({
      navigation: 1,
      offsetMs: 250,
      chain: { count: 2, index: 0, spanMs: 500 }
    })
    expect(last).toMatchObject({
      state: 'pending',
      offsetMs: 450,
      durationMs: 300,
      chain: { index: 1 }
    })
    for (const [name, input] of request.mock.calls) {
      expect(name).toBe('network.analyze')
      expect(input.observations).toHaveLength(2)
      expect(input.observations[1].redirectFrom).toBe(0)
      expect(JSON.stringify(input)).not.toMatch(/private|submit|example|"id"|requestId|chainId/)
    }
    const full = await log.read()
    for (const detail of [first, last]) {
      const original = full.rows.find((r) => r.id === detail!.id)!
      expect(original.overlap).toBeDefined()
      const { overlap, ...rest } = original
      expect(detail).toEqual(rest)
    }
    clock.mockReturnValue(1600)
    expect((await log.record(1, 1000))?.chain?.spanMs).toBe(600)
    log.finish({ ...end, timestamp: 1700, statusCode: 201 })
    const completed = await log.record(3, 1200, {
      request: vi.fn().mockRejectedValue(new Error('offline'))
    })
    expect(completed).toMatchObject({ status: 201, durationMs: 500, state: 'complete' })
    const cached = await log.read()
    expect(await log.record(3, 1200, { request })).toEqual(completed)
    expect(request).toHaveBeenCalledTimes(2)
    expect(cached.rows[0]!.overlap).toBeDefined()
  } finally {
    clock.mockRestore()
  }
})

it('limits a cold detail to one timing despite 299 neighbors and rejects late reads', async () => {
  for (const change of ['clear', 'evict']) {
    const log = new NetworkLog(() => 17)
    for (let id = 0; id < NETWORK_LIMIT; id++) log.start({ ...start, id })
    const request = vi.fn().mockResolvedValue({ rows: [{ state: 'failed', path: 'wrong' }] })
    expect(await log.record(1, 1000, { request })).toMatchObject({
      id: 1,
      state: 'pending',
      path: '/submit'
    })
    expect(request.mock.calls[0]![1].observations).toHaveLength(1)
    const late = log.record(1, 1000, { request })
    if (change === 'clear') log.clear()
    log.start({ ...start, id: 500 })
    expect(await late).toBeNull()
    expect(await log.record(1, 1000)).toBeNull()
  }
})

it('marks a partial chain after eviction, and falls back when the sidecar misses the links', async () => {
  const log = new NetworkLog(() => 17)
  for (const timestamp of [1000, 1200, 1400]) {
    log.start({ ...start, timestamp })
    log.finish({ ...end, timestamp: timestamp + 100, statusCode: 302 }, true)
  }
  for (let id = 10; id < 10 + NETWORK_LIMIT - 2; id++) {
    log.start({ ...start, id })
    log.finish({ ...end, id })
  }
  const old = vi.fn().mockImplementation(async (_, { observations, nowMs }) => {
    const analysis = analyzeNetwork(observations, nowMs)
    delete analysis.chains
    return analysis
  })
  const detail = await log.record(2, 1200, { request: old })
  expect(old.mock.calls[0]![1].observations).toHaveLength(2)
  expect(detail?.chain).toMatchObject({ firstId: 2, count: 2, spanMs: 300, truncated: true })
  const report = await log.read({ request: old })
  expect(report.source).toBe('TypeScript')
  expect(report.rows.at(-1)?.chain).toEqual({
    firstId: 2,
    index: 0,
    count: 2,
    spanMs: 300,
    truncated: true
  })
})

it('retains an evicted redirect predecessor on the only remaining hop, never across a clear', async () => {
  const log = new NetworkLog(() => 17)
  log.start(start)
  log.finish({ ...end, statusCode: 302 }, true)
  log.start({ ...start, timestamp: 1200 })
  log.finish({ ...end, statusCode: 503, timestamp: 1300 })
  for (let id = 10; id < 10 + NETWORK_LIMIT - 1; id++) {
    log.start({ ...start, id })
    log.finish({ ...end, id })
  }
  expect(await log.record(2, 1200)).toMatchObject({ earlierRedirect: true, state: 'failed' })
  const report = await log.read()
  const hop = report.rows.at(-1)!
  expect(hop).toMatchObject({ id: 2, state: 'failed', earlierRedirect: true })
  expect(hop.chain).toBeUndefined()
  expect(networkView(report, '', 'redirect', false).rows).toEqual([hop])
  log.clear()
  log.start(start)
  log.finish({ ...end, statusCode: 301 }, true)
  log.clear()
  log.start(start)
  expect((await log.read()).rows[0]!.earlierRedirect).toBeUndefined()
})
it('finishes a streamed document after frame swap only for an admitted current request', async () => {
  let guest = 17
  const log = new NetworkLog(() => guest)
  log.start({ ...start, resourceType: 'mainFrame' })
  const finish = { id: 5, timestamp: 1234, statusCode: 200, fromCache: false }
  guest = 18
  log.finish(finish)
  expect((await log.read()).summary.pending).toBe(1)
  guest = 17
  log.finish({ ...finish, id: 99 })
  expect((await log.read()).summary.pending).toBe(1)
  log.finish(finish)
  expect((await log.read()).rows[0]).toMatchObject({
    state: 'complete',
    status: 200,
    durationMs: 234
  })
})

it('ignores a cache-only probe of the loaded document but keeps real network errors', async () => {
  const log = new NetworkLog(() => 17)
  const main = { ...start, method: 'GET', resourceType: 'mainFrame' as const }
  log.start(main)
  log.finish(end)
  const miss = { webContentsId: 17, timestamp: 1300, error: 'net::ERR_CACHE_MISS', referrer: '' }
  log.start({ ...main, id: 6, resourceType: 'other' })
  log.finish({ ...miss, id: 6 })
  log.start({ ...main, id: 7, resourceType: 'xhr' })
  log.finish({ ...miss, id: 7 })
  log.start({ ...main, id: 8, resourceType: 'other', url: 'https://example.org/different' })
  log.finish({ ...miss, id: 8 })
  log.start({ ...main, id: 9 })
  log.finish({ ...miss, id: 9 })
  const report = await log.read()
  expect(report.rows.map((r) => r.id)).toEqual([5, 4, 3, 1])
  expect(report.summary.failed).toBe(3)
  expect(report.rows.every((r) => r.cached === false)).toBe(true)
})

it('ignores late completions and analyses after clear or identity change', async () => {
  const log = new NetworkLog(() => 17)
  log.start(start)
  let release!: () => void
  const request = vi.fn().mockReturnValue(
    new Promise<void>((r) => {
      release = r
    })
  )
  const read = log.read({ request })
  log.clear()
  log.finish(end)
  log.start({ ...start, id: 7 })
  release()
  expect((await read).rows).toEqual([])
  expect((await log.read()).rows.map((r) => r.id)).toEqual([2])
})

it('bounds outstanding requests and does not resurrect evicted rows', async () => {
  const log = new NetworkLog(() => 17)
  for (let id = 0; id <= NETWORK_LIMIT; id++) log.start({ ...start, id })
  log.finish({ ...end, id: 0 })
  expect((await log.read()).summary.pending).toBe(NETWORK_LIMIT)
  log.clear()
  log.finish(end)
  expect((await log.read()).rows).toEqual([])
})

it('sends only timing, status and safe error facts to the batch RPC and caches settled pages', async () => {
  const log = new NetworkLog(() => 17)
  log.start(start)
  log.finish({ ...end, error: 'net::ERR_FAILED https://private.test', statusCode: undefined })
  const request = vi
    .fn()
    .mockImplementation(async (_, { observations, nowMs }) => analyzeNetwork(observations, nowMs))
  const result = await log.read({ request })
  expect(result.source).toBe('Rust')
  expect(result.rows[0]?.error).toBe('ERR_FAILED')
  expect(await log.read({ request })).toBe(result)
  expect(request).toHaveBeenCalledExactlyOnceWith('network.analyze', {
    nowMs: expect.any(Number),
    observations: [
      {
        startMs: 1000,
        endMs: 1100,
        status: null,
        error: 'ERR_FAILED',
        cached: false,
        redirect: false
      }
    ]
  })
})

it('labels a simulated disconnect at request start without sending the profile or URL', async () => {
  let offline = true
  const log = new NetworkLog(
    () => 17,
    undefined,
    () => (offline ? 'offline' : 'normal')
  )
  const disconnected = { ...end, statusCode: undefined, error: 'net::ERR_INTERNET_DISCONNECTED' }
  log.start(start)
  offline = false
  log.finish(disconnected)
  log.start(start)
  log.finish(disconnected)
  const request = vi.fn().mockRejectedValue(new Error('old sidecar'))
  const result = await log.read({ request })
  expect(result.rows.map((r) => [r.issue, r.profile])).toEqual([
    ['offline', undefined],
    ['simulatedOffline', 'offline']
  ])
  const params = request.mock.calls[0]![1]
  expect(params.observations[0].simulatedOffline).toBe(true)
  expect(params.observations[1]).not.toHaveProperty('simulatedOffline')
  expect(JSON.stringify(params)).not.toMatch(/private|example|profile/)
  expect(result.source).toBe('TypeScript')
})

it('counts only capacity evictions in the sampled revision, across clear and suppressed probes', async () => {
  const log = new NetworkLog(() => 17)
  log.start({ ...start, method: 'GET', resourceType: 'mainFrame' })
  log.finish(end)
  log.start({ ...start, id: 6, method: 'GET', resourceType: 'other' })
  log.finish({ ...end, id: 6, error: 'net::ERR_CACHE_MISS', referrer: '' })
  expect((await log.read()).rows).toHaveLength(1)
  for (let i = 0; i < NETWORK_LIMIT; i++) log.start({ ...start, id: i + 10 })
  const pending = log.read({ request: vi.fn().mockResolvedValue(null) })
  log.start({ ...start, id: 7 })
  expect((await pending).omitted).toBe(1)
  expect((await log.read()).omitted).toBe(2)
  log.clear()
  log.start(start)
  expect((await log.read()).omitted).toBeUndefined()
})

it('keeps a pending read coherent when an error completes during analysis', async () => {
  const log = new NetworkLog(() => 17)
  log.start(start)
  const before = log.read({ request: vi.fn().mockRejectedValue(new Error('timeout')) })
  log.finish({ ...end, error: 'net::ERR_ABORTED', statusCode: undefined })
  expect((await before).rows[0]).toMatchObject({ state: 'pending', error: null })
  expect((await log.read()).rows[0]).toMatchObject({
    state: 'cancelled',
    error: 'ERR_ABORTED',
    slow: false
  })
})

it('shares in-flight reads but refreshes pending timers and respects newer records', async () => {
  const log = new NetworkLog(() => 17)
  const request = vi.fn().mockResolvedValue(undefined)
  log.start(start)
  const first = log.read({ request })
  expect(log.read({ request })).toBe(first)
  await first
  const second = log.read({ request })
  expect(second).not.toBe(first)
  log.finish(end)
  const last = log.read({ request })
  await second
  expect(log.read({ request })).toBe(last)
  expect((await last).summary.pending).toBe(0)
  expect(request).toHaveBeenCalledTimes(3)
})

it('rejects malformed, reordered or stale native analyses', async () => {
  for (const reply of [
    undefined,
    {},
    { rows: [{ state: 'failed' }] },
    { ...analyzeNetwork([], 0), rows: [{ path: 'private' }] }
  ]) {
    const log = new NetworkLog(() => 17)
    log.start(start)
    log.finish(end)
    const result = await log.read({ request: vi.fn().mockResolvedValue(reply) })
    expect(result.source).toBe('TypeScript')
    expect(result.rows[0]?.state).toBe('complete')
  }
})

if (process.env.LARTO_TEST_SIDECAR)
  it('compares native and fallback HTTP and transport diagnostics', async () => {
    const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR })
    try {
      for (const observations of [
        windows,
        tied,
        [],
        Array(300).fill(windows[0]),
        Array.from({ length: 300 }, (_, i) => ({
          ...phased,
          startMs: i * 2,
          endMs: i * 2 + 1,
          redirect: i !== 299,
          ...(i ? { redirectFrom: i - 1 } : {})
        })),
        [
          { ...phased, redirect: true },
          { ...phased, redirect: true },
          { ...phased, redirectFrom: 1, startMs: 1120, endMs: null },
          { ...phased, redirectFrom: 0, startMs: 1100, endMs: 1200, redirect: true },
          { ...phased, redirectFrom: 3, startMs: 1210, endMs: 1550 }
        ],
        Array(300).fill(phased),
        [
          phased,
          { ...phased, cached: true },
          { ...phased, responseMs: 1200 },
          { ...phased, sentMs: 800 },
          { ...phased, redirect: true, responseMs: undefined },
          { ...phased, error: 'ERR_ABORTED', responseMs: undefined },
          { ...phased, endMs: null, startMs: 50, sentMs: 100, responseMs: undefined },
          { ...phased, endMs: null, startMs: 50, sentMs: 100, responseMs: 850 },
          { ...phased, sentMs: 1000, responseMs: 1100 },
          { ...phased, sentMs: undefined }
        ]
      ]) {
        expect(await client.request('network.analyze', { observations, nowMs: 900 })).toEqual(
          analyzeNetwork(observations, 900)
        )
      }
      const row: NetworkTiming = {
        startMs: 1,
        endMs: 1001,
        status: 200,
        error: null,
        redirect: false,
        cached: false
      }
      const observations: NetworkTiming[] = [
        ...[200, 204, 301, 304, 400, 401, 403, 404, 407, 409, 429, 500, 502, 503].map((status) => ({
          ...row,
          status
        })),
        ...[
          'ABORTED',
          'NAME_NOT_RESOLVED',
          'CONNECTION_TIMED_OUT',
          'CONNECTION_REFUSED',
          'PROXY_CONNECTION_FAILED',
          'TUNNEL_CONNECTION_FAILED',
          'BLOCKED_BY_CLIENT',
          'CERT_INVALID',
          'SSL_PROTOCOL_ERROR',
          'INTERNET_DISCONNECTED',
          'UNSAFE_PORT',
          'TOO_MANY_REDIRECTS',
          'EMPTY_RESPONSE',
          'ADDRESS_UNREACHABLE',
          'TIMED_OUT',
          'FAILED'
        ].map((error) => ({ ...row, error: 'ERR_' + error, status: null })),
        { ...row, endMs: null, status: null },
        { ...row, endMs: 0, redirect: true },
        { ...row, cached: true }
      ]
      expect(await client.request('network.analyze', { observations, nowMs: 2001 })).toEqual(
        analyzeNetwork(observations, 2001)
      )
      const log = new NetworkLog(() => 17)
      log.start(start)
      log.finish(end)
      log.start({ ...start, id: 8 })
      log.finish({ id: 8, webContentsId: 17, timestamp: 2000, error: 'net::ERR_EMPTY_RESPONSE' })
      expect((await log.read(client)).source).toBe('Rust')
    } finally {
      await client.close()
    }
  })

it('freezes the custom Wi-Fi limits at request start without sending them to the analyzer', async () => {
  const custom = { profile: 'normal' as const, downloadKbps: 0, uploadKbps: 256, latencyMs: 75 }
  const log = new NetworkLog(
    () => 17,
    undefined,
    () => 'normal',
    () => custom
  )
  log.start(start)
  custom.uploadKbps = 500
  log.finish(end)
  const request = vi.fn().mockRejectedValue(new Error('unavailable'))
  const entry = (await log.read({ request })).rows[0]!
  expect(entry.custom).toEqual({ ...custom, uploadKbps: 256 })
  expect(networkSummary(entry)).toContain('Wi-Fi · ↓ ∞ · ↑ 256 Kbps · 75 ms')
  expect(JSON.stringify(request.mock.calls)).not.toMatch(/private|uploadKbps|normal|latencyMs/)
})

it('polls only changed snapshots, keeps pending timers live and discards a cleared cached reply', async () => {
  const log = new NetworkLog(() => 17)
  const request = vi
    .fn()
    .mockImplementation(async (_, { observations, nowMs }) => analyzeNetwork(observations, nowMs))
  const client = { request }
  const empty = await log.poll(undefined, client)
  expect(empty!.report.rows).toHaveLength(0)
  expect(await log.poll(empty!.revision, client)).toBeNull()
  log.start(start)
  const pending = await log.poll(empty!.revision, client)
  expect(pending!.report.summary.pending).toBe(1)
  const delayed = log.poll(pending!.revision, client)
  log.finish(end)
  const stillActive = (await delayed)!
  expect(stillActive.report.summary.pending).toBe(1)
  const finished = (await log.poll(stillActive.revision, client))!
  expect(finished.report.summary.pending).toBe(0)
  expect(await log.poll(finished.revision, client)).toBeNull()
  expect(request).toHaveBeenCalledTimes(4)
  const cached = log.poll(undefined, client)
  log.clear()
  expect(await cached).toBeNull()
  const cleared = (await log.poll(finished.revision, client))!
  expect(cleared.report.rows).toHaveLength(0)
  expect(cleared.revision).not.toBe(empty!.revision)
})

it('compares repeated complete paths locally by method and origin, with no text in the RPC', async () => {
  const log = new NetworkLog(() => 17)
  const send = (id: number, url: string, method = 'POST') => {
    log.start({ ...start, id, method, url, timestamp: id * 100 })
    log.finish({
      ...end,
      id,
      timestamp: id * 100 + (id === 4 ? 64 : 50),
      statusCode: id === 3 ? 503 : 200
    })
  }
  const path = 'https://local.test/private'
  send(1, path + '?a=1')
  send(2, path, 'GET')
  send(3, path + '?a=2')
  send(4, path)
  send(5, 'https://local.test:444/private')
  send(6, path + '/detail')
  send(7, 'http://local.test/private')
  send(8, path + 'a'.repeat(512) + '1')
  send(9, path + 'a'.repeat(512) + '2')
  send(10, path, 'PATCH-OTHER')
  send(11, path, 'OTHER-REQUEST')
  const request = vi
    .fn()
    .mockImplementation(async (_, { observations, nowMs }) => analyzeNetwork(observations, nowMs))
  const report = await log.read({ request })
  expect(report.series).toEqual([{ members: [1, 3, 4], failed: 1, firstFailure: 3, longest: 4 }])
  expect(
    request.mock.calls[0]![1].observations.flatMap((o: NetworkTiming) => o.seriesFrom ?? [])
  ).toEqual([0, 0])
  expect(JSON.stringify(request.mock.calls)).not.toMatch(
    /private|local\.test|POST|GET|PATCH|OTHER|origin|path":|a=1/
  )
  expect(report.source).toBe('Rust')
  send(12, path)
  const legacy = vi.fn().mockImplementation(async (_, { observations, nowMs }) => {
    const { series: _series, ...rest } = analyzeNetwork(observations, nowMs)
    return rest
  })
  const fallback = await log.read({ request: legacy })
  expect(fallback.source).toBe('TypeScript')
  expect(fallback.series?.[0]?.members).toEqual([1, 3, 4, 12])
})

it('keeps distinct cache misses and never locates a failed document by a truncated prefix', async () => {
  const log = new NetworkLog(() => 17)
  const prefix = 'https://example.org/' + 'x'.repeat(511)
  const main = { ...start, method: 'GET', resourceType: 'mainFrame' as const, url: prefix + 'a' }
  log.start(main)
  log.finish(end)
  log.start({ ...main, id: 6, resourceType: 'other', url: prefix + 'b' })
  log.finish({
    id: 6,
    timestamp: 1300,
    webContentsId: 17,
    error: 'net::ERR_CACHE_MISS',
    referrer: ''
  })
  log.start({ ...main, id: 7, url: prefix + 'c' })
  log.finish({ ...end, id: 7, statusCode: 500 })
  const report = await log.read()
  expect(report.summary.failed).toBe(2)
  expect(report.series).toBeUndefined()
  expect(failedDocument(report.rows, main.url)).toBeUndefined()
  expect(failedDocument(report.rows, prefix)).toBeUndefined()
  expect(report.rows.every((row) => row.path.length === 512)).toBe(true)
})
