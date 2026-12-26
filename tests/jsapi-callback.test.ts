import { expect, it, vi } from 'vitest'
import { readJsapiReport } from '../src/main/jsapi-routes'
import { RustSidecarClient } from '../src/main/rust-sidecar'
import { jsapiLogEntry, callbackIssues } from '../src/shared/jsapi'
import {
  analyzeJsapi,
  JSAPI_TRACE_LIMIT,
  type TraceObservation
} from '../src/shared/jsapi-diagnostics'
import {
  JsapiTrace,
  traceObservations,
  onlyEventCountsChanged
} from '../src/renderer/src/jsapi/trace'
import { traceView } from '../src/renderer/src/jsapi/trace-view'

function hit(trace: JsapiTrace, id: number, ok = true) {
  trace.rule({
    kind: 'ruleHit',
    id,
    method: 'biz.navigation.setLeft',
    pageRule: true,
    documentId: 'not-shared',
    ruleNumber: 1,
    ok,
    errorCode: ok ? null : 49
  })
}
function started(trace: JsapiTrace, id: number) {
  return trace.start(
    'requestAuthCode',
    'main',
    { appId: 'private', callback: 'private' },
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    id
  )
}
it('pairs out-of-order callback problems with their invocation, including two hits on the same rule', () => {
  const trace = new JsapiTrace()
  hit(trace, 6)
  const auth = started(trace, 8)
  trace.callback(8, 'nameMissing')
  expect(trace.read()[1]?.callbackIssue).toBeUndefined()
  trace.finish(auth, false, 99991691)
  hit(trace, 13)
  const before = trace.read()
  trace.callback(13, 'sameName')
  trace.callback(8, 'nameMissing')
  trace.callback(6, 'exception')
  expect(before.every((r) => !r.callbackIssue)).toBe(true)
  expect(onlyEventCountsChanged(before, trace.read())).toBe(false)
  expect(trace.read().map((r) => r.callbackIssue)).toEqual(['exception', 'nameMissing', 'sameName'])
  const inputs = traceObservations(trace.read())
  expect(JSON.stringify(inputs)).not.toMatch(
    /invocation|private|not-shared|biz\.|method|callbackId/i
  )
  expect(analyzeJsapi(inputs)).toMatchObject({
    failed: 1,
    auth: 1,
    mocked: 2,
    hints: [expect.any(String), 'login', expect.any(String)],
    callbackNotes: [
      [0, 'successException'],
      [1, 'missingFailure'],
      [2, 'sharedName']
    ]
  })
  expect(trace.isCurrent(before[2]!.id)).toBe(true)
  trace.callback(13, 'exception')
  const after = trace.read()
  trace.callback(13, 'sameName')
  trace.callback(13, 'nameMissing')
  expect(trace.read()).toBe(after)
  expect(after[2]?.callbackIssue).toBe('exception')
  expect(trace.addedSince(after[2]!.id)).toEqual({ total: 0, dropped: 0 })
})
it('discards late, invalid and evicted reports and isolates repeated IDs on navigation', () => {
  const trace = new JsapiTrace()
  trace.preserve = true
  hit(trace, 12)
  trace.callback(12, 'sameName')
  const first = trace.read()[0]!
  trace.navigate()
  expect(trace.isCurrent(first.id)).toBe(false)
  trace.callback(12, 'delivery')
  hit(trace, 12, false)
  trace.callback(12, 'private' as never)
  trace.callback(12, 'nameMissing')
  expect(trace.read().map((r) => r.callbackIssue)).toEqual(['sameName', 'nameMissing'])
  trace.clear()
  trace.callback(12, 'exception')
  expect(trace.read()).toEqual([])
  for (let i = 1; i <= JSAPI_TRACE_LIMIT + 1; i++) hit(trace, i)
  const rows = trace.read()
  trace.callback(1, 'sameName')
  trace.callback(NaN, 'nameMissing')
  expect(trace.read()).toBe(rows)
  expect(rows).toHaveLength(JSAPI_TRACE_LIMIT)
})
it('intersects callback hints with text and preserves the full chronological context', () => {
  const trace = new JsapiTrace()
  hit(trace, 11)
  hit(trace, 12)
  const auth = started(trace, 14)
  trace.finish(auth, false, 99991691)
  trace.callback(14, 'nameMissing')
  trace.callback(11, 'sameName')
  const rows = trace.read(),
    report = analyzeJsapi(traceObservations(rows))
  const options = {
    filter: 'callbacks' as const,
    origin: undefined,
    query: 'setLeft',
    context: undefined,
    selected: undefined
  }
  const found = traceView(rows, report, [], options)
  expect(found.visible).toEqual([rows[0]])
  expect(found.groups.all).toHaveLength(2)
  expect(found.groups.failed).toHaveLength(0)
  expect(traceView(rows, report, [], { ...options, query: '' }).visible).toEqual([rows[2], rows[0]])
  expect(
    traceView(rows, report, [], { ...options, context: { load: 0, mode: 'all' } }).visible
  ).toEqual(rows)
})
it('excludes callback aliases at both log boundaries without removing ordinary data or changing arguments', () => {
  const params = Object.freeze({
    onSuccess: 'private',
    onFailed: 'private',
    onProgress: 'private',
    callback: 'private',
    callbackId: 55,
    success: 'private',
    fail: 'private',
    complete: 'private',
    onFail: 'private',
    probe: true
  })
  const entry = jsapiLogEntry({
    method: 'getNetworkType',
    ts: 1,
    ok: true,
    handler: 'mock',
    params,
    result: { networkType: 'wifi' }
  })
  expect(entry.params).toEqual({ probe: true })
  expect(entry.result).toEqual({ networkType: 'wifi' })
  expect(params.callback).toBe('private')
  expect(jsapiLogEntry(entry)).toEqual(entry)
})
const cases: TraceObservation[] = callbackIssues.flatMap((callbackIssue) =>
  ['ok', 'failed'].map((state): TraceObservation => ({
    state: state === 'ok' ? 'ok' : 'failed',
    current: true,
    route: 'pageRule',
    errorCode: null,
    callbackIssue
  }))
)
const invalid = [
  { route: 'event' },
  { state: 'pending' },
  { state: 'interrupted' },
  { callbackIssue: 'private' },
  { callbackName: 'private' },
  { id: 11 },
  { invocation: 1 }
].map((fields) => ({ ...cases[0], ...fields }))
it('rejects raw metadata and impossible callback states before forwarding to Rust', async () => {
  const request = vi.fn()
  for (const row of invalid)
    await expect(readJsapiReport([row], { request })).rejects.toThrow('Invalid JSAPI snapshot')
  expect(request).not.toHaveBeenCalled()
})
it('falls back on old reports, errors and incorrect advice without replacing API results', async () => {
  const report = analyzeJsapi(cases)
  expect(report.callbackNotes?.map(([, note]) => note)).toEqual([
    'sharedName',
    'sharedName',
    'missingSuccess',
    'missingFailure',
    'missingInvoke',
    'missingInvoke',
    'missingSubscription',
    'missingSubscription',
    'successException',
    'failureException',
    'delivery',
    'delivery'
  ])
  for (const request of [
    vi.fn().mockResolvedValue({ ...report, callbackNotes: undefined }),
    vi.fn().mockResolvedValue({ ...report, callbackNotes: [[1, 'sharedName']] }),
    vi.fn().mockRejectedValue(new Error('unsupported'))
  ])
    expect(await readJsapiReport(cases, { request })).toEqual({ ...report, source: 'TypeScript' })
  const ordinary = analyzeJsapi([{ state: 'ok', route: 'fixed', errorCode: null, current: true }])
  expect(ordinary).not.toHaveProperty('callbackNotes')
})
it.runIf(process.env.LARTO_TEST_SIDECAR)(
  'checks all diagnoses in the native implementation and rejects raw identifiers',
  async () => {
    const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR! })
    try {
      const rows = Array.from({ length: JSAPI_TRACE_LIMIT }, (_, i) => ({
        ...cases[i % cases.length]!,
        current: i > 170
      }))
      expect(await readJsapiReport(rows, client)).toEqual({ ...analyzeJsapi(rows), source: 'Rust' })
      for (const row of invalid)
        await expect(client.request('jsapi.analyze', { calls: [row] })).rejects.toMatchObject({
          code: -32602
        })
    } finally {
      await client.close()
    }
  }
)
