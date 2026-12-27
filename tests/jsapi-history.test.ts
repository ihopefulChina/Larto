import { expect, it, vi } from 'vitest'
import { readJsapiReport } from '../src/main/jsapi-routes'
import { RustSidecarClient } from '../src/main/rust-sidecar'
import { LOCAL_METHODS } from '../src/shared/jsapi-catalog'
import { analyzeJsapi, JSAPI_TRACE_LIMIT } from '../src/shared/jsapi-diagnostics'
import { JsapiTrace, retainSnapshot, traceObservations } from '../src/renderer/src/jsapi/trace'
import { traceView, traceQuery } from '../src/renderer/src/jsapi/trace-view'
import { captureCalls } from '../src/renderer/src/jsapi/call-summary'

function fill(trace: JsapiTrace, n: number) {
  for (let i = 0; i < n; i++) trace.finish(trace.start('getNetworkType', 'mock'), true, null)
}

it('counts only evicted records, retains no arguments and never carries config across loads or clear', () => {
  const log = new JsapiTrace()
  log.preserve = true
  log.finish(log.start('config', 'main', { signature: 'private' }), false, 99991691)
  log.finish(log.start('requestAccess', 'main'), true, null)
  const pending = log.start('showModal', 'shell')
  log.event('onCompassChange', true)
  log.event('onCompassChange', true)
  fill(log, JSAPI_TRACE_LIMIT - 4)
  expect(log.history).toBeUndefined()
  fill(log, 1)
  const first = log.history
  const loss = { total: 1, failed: 1, auth: 1, unfinished: 0, config: true }
  expect(first).toEqual({ all: loss, firstLoad: loss })
  expect(analyzeJsapi(traceObservations(log.read()))).toMatchObject({
    failed: 0,
    auth: 1,
    configIndex: null
  })
  fill(log, 3)
  log.finish(pending, false, 104)
  expect(log.history?.all).toEqual({ total: 4, failed: 1, auth: 2, config: true, unfinished: 1 })
  expect(first?.all).toEqual(loss)
  log.navigate()
  expect(log.read()[0]?.current).toBe(false)
  log.finish(log.start('requestAuthCode', 'main'), false, 99991691)
  fill(log, JSAPI_TRACE_LIMIT - 1)
  expect(log.history?.all.total).toBe(JSAPI_TRACE_LIMIT + 4)
  expect(log.history?.firstLoad).toBeUndefined()
  fill(log, 1)
  expect(log.history?.firstLoad).toEqual({ ...loss, config: false })
  expect(log.history?.all).toMatchObject({ auth: 3, failed: 2, config: true })
  expect(JSON.stringify(log.history)).not.toMatch(
    /private|configIndex|99991691|method|signature|load":|params|time|errorCode/
  )
  log.clear()
  expect(log.history).toBeUndefined()
  fill(log, 301)
  log.preserve = false
  log.navigate()
  expect(log.history).toBeUndefined()
})

it('counts only admissions from the paused snapshot lost on a preserved navigation', () => {
  const log = new JsapiTrace()
  log.preserve = true
  log.finish(log.start('config', 'main'), false, 99991691)
  log.start('requestAccess', 'main')
  fill(log, 299)
  const frozen = { rows: log.read(), history: log.history }
  fill(log, 2)
  log.navigate()
  const first = retainSnapshot(frozen, log.read())
  expect(first.rows).toHaveLength(298)
  expect(first.history?.all).toEqual({ total: 3, failed: 1, auth: 2, unfinished: 1, config: true })
  expect(frozen.history?.all.total).toBe(1)
  fill(log, 301)
  log.navigate()
  const last = retainSnapshot(first, log.read())
  expect(last.rows).toHaveLength(0)
  expect(last.history?.all.total).toBe(301)
  expect(last.history?.firstLoad).toBeUndefined()
  expect(log.history?.all.total).toBe(304)
})

function diagnostics() {
  const log = new JsapiTrace()
  log.finish(log.start('chooseVideo', 'main'), false, 1301001)
  log.finish(log.start('notAWebApi', 'mock'), false, 1001)
  log.finish(log.start('config', 'main'), false, 1014, { authNetwork: 429 })
  log.finish(log.start('requestAccess', 'main'), false, 1014, { authNetwork: 503 })
  log.finish(log.start('requestAuthCode', 'main'), false, 1014, { authNetwork: 'offline' })
  log.finish(log.start('showToast', 'shell'), false, 429)
  log.finish(log.start('foo1001', 'shell'), true, null)
  log.finish(log.start('code:1001', 'mock'), false, -23)
  log.finish(log.start('showModal', 'shell'), false, 0)
  log.event('onCompassChange', false)
  return log.read()
}

it('distinguishes full JSAPI codes and auth HTTP status, keeping selection and load context independent', () => {
  const rows = diagnostics()
  const report = analyzeJsapi(traceObservations(rows))
  const view = (query: string, options: Partial<Parameters<typeof traceView>[3]> = {}) =>
    traceView(rows, report, LOCAL_METHODS, {
      filter: 'all',
      origin: undefined,
      context: undefined,
      selected: undefined,
      query,
      ...options
    })
  const find = (query: string) => view(query).visible.map((r) => r.method)
  expect(find('1001')).toEqual(['notAWebApi'])
  expect(find('1301001')).toEqual(['chooseVideo'])
  expect(find('code:0')).toEqual(['showModal'])
  expect(find('-23')).toEqual(['code:1001'])
  expect(find('foo1001')).toEqual(['foo1001'])
  expect(find('429')).toEqual(['showToast'])
  expect(find('STATUS-CODE:429')).toEqual(['config'])
  expect(find('requestaccess code:1014')).toEqual(['requestAccess'])
  expect(find('code:1014 status-code:503')).toEqual(['requestAccess'])
  expect(find('status-code:429 code:429')).toEqual([])
  for (const invalid of [
    'code:',
    'code:1.0',
    'code:constructor',
    'code:1e3',
    'status-code:4',
    'code:9007199254740992'
  ])
    expect(find(invalid)).toEqual([])
  expect(view('code:1001', { origin: 'method' }).visible.map((r) => r.method)).toEqual([
    'code:1001'
  ])
  expect(view('1001', { selected: rows[0]!.id }).hidden).toBe(rows[0])
  expect(view('1001', { context: { load: rows[0]!.load, mode: 'auth' } }).visible).toHaveLength(3)
  expect(view('foo1001').codes).toEqual([])
  expect(view('1001', { filter: 'auth' }).codes).toEqual([{ code: 1014, count: 3 }])
  expect(view('Config code:429').http).toEqual([{ code: 429, count: 1 }])
  expect(view('config', { filter: 'mocked' }).codes).toEqual([])
  expect(view('config code:1014', { origin: 'method' }).visible).toEqual([rows[2]])
  expect(find('code:1014 code:1014 status-code:429')).toEqual(['config'])
  expect(find('code:1014 code:429 status-code:429')).toEqual([])
  const results = view('code:1014')
  expect(results.groups.failed).toHaveLength(3)
  expect(results.groups.auth).toHaveLength(3)
  expect(captureCalls(results.visible).calls).toHaveLength(3)
  expect(traceQuery('  config   code:1014  ').text).toBe('config')
})

it('falls back with correct grouping when older versions omit indices or return wrong positions', async () => {
  const calls = traceObservations(diagnostics())
  const { byCode, byHttp, ...older } = analyzeJsapi(calls)
  for (const reply of [
    older,
    { ...older, byCode, byHttp: { 429: [1] } },
    { ...older, byHttp, byCode: { 1001: [0, 1] } }
  ]) {
    const request = vi.fn().mockResolvedValue(reply)
    expect(await readJsapiReport(calls, { request })).toEqual({
      ...older,
      byCode,
      byHttp,
      source: 'TypeScript'
    })
    expect(request).toHaveBeenCalledWith('jsapi.analyze', { calls })
  }
})
it.runIf(process.env.LARTO_TEST_SIDECAR)(
  'matches native code and HTTP indexes for a full log',
  async () => {
    const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR! })
    try {
      const calls = traceObservations(Array.from({ length: 30 }, diagnostics).flat())
      const report = await readJsapiReport(calls, client)
      expect(report.source).toBe('Rust')
      expect(report.byCode?.[1014]).toHaveLength(90)
      expect(report.byHttp?.[429]).toHaveLength(30)
      expect(report.byHttp?.[503]).toHaveLength(30)
    } finally {
      await client.close()
    }
  }
)
