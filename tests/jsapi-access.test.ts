import { expect, it, vi } from 'vitest'
import { loadMethodCatalog, readJsapiReport } from '../src/main/jsapi-routes'
import { RustSidecarClient } from '../src/main/rust-sidecar'
import { accessTargets } from '../src/renderer/src/jsapi/method-search'
import { JsapiTrace, traceObservations } from '../src/renderer/src/jsapi/trace'
import { traceView } from '../src/renderer/src/jsapi/trace-view'
import { accessAtCall, accessInput, isAccessMock } from '../src/shared/jsapi-access'
import { LOCAL_METHODS, localCatalogReport } from '../src/shared/jsapi-catalog'
import { analyzeJsapi } from '../src/shared/jsapi-diagnostics'

it('recognizes only the seven fixed bridge names and keeps real auth out of field diagnostics', () => {
  const marked = LOCAL_METHODS.filter((row) => isAccessMock(row.method))
  expect(marked.map((row) => row.method)).toEqual([
    'authorize',
    'checkWatermark',
    'getSetting',
    'getUserInfo',
    'openSetting',
    'startDeviceCredential',
    'startPasswordVerify'
  ])
  expect(marked.every((row) => row.group === 'fixed' && row.topic)).toBe(true)
  for (const name of [
    'config',
    'requestAuthCode',
    'requestAccess',
    'tt.authorize',
    'Authorize',
    '__proto__',
    'constructor',
    'getClipboardData'
  ]) {
    expect(accessInput(name, { scope: 'private' })).toBeUndefined()
    expect(accessAtCall(name, 'text', 'pc')).toBeUndefined()
  }
  expect(accessAtCall('authorize', undefined, 'ios')).toBeUndefined()
  expect(accessAtCall('authorize', 'private' as never, 'pc')).toBeUndefined()
})

it('reports field state without retaining values, inherited properties or unknown parameters', () => {
  for (const [name, key] of [
    ['authorize', 'scope'],
    ['startDeviceCredential', 'authContent']
  ] as const) {
    expect(accessInput(name, Object.create({ [key]: 'private' }))).toBe('missing')
    expect(accessInput(name, { [key]: ' \t ' })).toBe('blank')
    expect(accessInput(name, { [key]: ['private'] })).toBe('invalid')
    expect(
      accessInput(name, {
        get [key]() {
          throw new Error('private')
        }
      })
    ).toBe('invalid')
    expect(accessInput(name, { [key]: 'private' })).toBe('text')
  }
  expect(accessInput('getUserInfo', { withCredentials: false })).toBe('supplied')
  expect(accessInput('getUserInfo', {})).toBe('none')
  for (const name of ['getSetting', 'openSetting', 'startPasswordVerify', 'checkWatermark'])
    expect(
      accessInput(name, {
        get scope() {
          throw new Error('private')
        }
      })
    ).toBe('none')
})

it('resolves exact bilingual features without overriding generic workbench actions', async () => {
  const names = (s: string) => accessTargets(LOCAL_METHODS, s).map((row) => row.method)
  expect(names('授权设置')).toEqual(['getSetting', 'openSetting'])
  expect(names('permission mocks')).toEqual(['authorize', 'getSetting', 'openSetting'])
  expect(names('安全验证')).toEqual(['startDeviceCredential', 'startPasswordVerify'])
  expect(names('DEVICE   Verification ')).toEqual(['startDeviceCredential'])
  expect(names('watermark')).toEqual(['checkWatermark'])
  expect(names('头像')).toEqual(['getUserInfo'])
  for (const key of ['鉴权', '权限', '设置', 'auth', 'settings', 'pc', 'phone', ''])
    expect(names(key)).toEqual([])
  const old = LOCAL_METHODS.map((row) =>
    isAccessMock(row.method) ? { ...row, topic: undefined } : row
  )
  const request = vi.fn().mockResolvedValue(old)
  await expect(loadMethodCatalog({ request })).resolves.toEqual(localCatalogReport)
})

function history() {
  const trace = new JsapiTrace()
  trace.preserve = true
  trace.finish(trace.start('config', 'main'), false, 99991691)
  const anchor = trace.start(
    'authorize',
    'mock',
    {},
    undefined,
    undefined,
    undefined,
    accessAtCall('authorize', 'text', 'ios')
  )
  trace.finish(anchor, true, null)
  trace.finish(trace.start('getNetworkType', 'mock'), true, null)
  for (const pageRule of [false, true]) {
    const method = pageRule ? 'openSetting' : 'getSetting'
    trace.rule(
      {
        kind: 'ruleHit',
        documentId: 'private',
        ruleRevision: 1,
        method,
        pageRule,
        ruleNumber: 1,
        ok: true,
        errorCode: null
      },
      accessAtCall(method, 'none', 'ios')
    )
  }
  trace.finish(trace.start('requestAccess', 'main'), false, 99991691)
  trace.navigate()
  trace.finish(trace.start('requestAuthCode', 'main'), false, 99991691)
  trace.finish(
    trace.start(
      'authorize',
      'mock',
      {},
      undefined,
      undefined,
      undefined,
      accessAtCall('authorize', 'missing', 'pc')
    ),
    true,
    null
  )
  const rows = trace.read()
  const calls = traceObservations(rows)
  return { anchor, rows, calls, report: analyzeJsapi(calls) }
}

it('compares only the selected load in chronological order without changing real auth counts', () => {
  const { anchor, rows, calls, report } = history()
  expect(report.accessReview).toEqual([0, 1, 3, 4, 5, 6, 7])
  expect(report.byFilter.auth).toEqual([0, 5, 6])
  expect(report.byFilter.mocked).toEqual([1, 2, 3, 4, 7])
  expect(calls[1]).toEqual({
    route: 'fixed',
    current: false,
    errorCode: null,
    state: 'ok',
    accessMock: true
  })
  expect(JSON.stringify(calls)).not.toMatch(
    /private|authorize|ios|missing|scope|input|platform|documentId/
  )
  const options = {
    filter: 'all',
    query: '授权设置',
    selected: anchor,
    origin: undefined,
    context: undefined
  } as const
  expect(traceView(rows, report, LOCAL_METHODS, options).visible.map((r) => r.method)).toEqual([
    'openSetting',
    'getSetting'
  ])
  const view = traceView(rows, report, LOCAL_METHODS, {
    ...options,
    context: { load: rows.find((r) => r.id === anchor)!.load, mode: 'access' }
  })
  expect(view.visible.map((r) => r.method)).toEqual([
    'config',
    'authorize',
    'getSetting',
    'openSetting',
    'requestAccess'
  ])
  expect(view.chosen?.access?.platform).toBe('ios')
  expect(view.groups.auth.map((r) => r.method)).toEqual(['config', 'requestAccess'])
  expect(view.groups.all).toHaveLength(6)
})

it('falls back on missing, reordered or contaminated indexes and rejects invalid snapshots before RPC', async () => {
  const { calls, report } = history()
  const { accessReview, ...old } = report
  for (const bad of [
    old,
    { ...old, accessReview: accessReview?.slice().reverse() },
    { ...old, accessReview: [0, 1, 2, 3, 4, 5, 6, 7] }
  ]) {
    const request = vi.fn().mockResolvedValue(bad)
    await expect(readJsapiReport(calls, { request })).resolves.toEqual({
      ...report,
      source: 'TypeScript'
    })
    expect(request).toHaveBeenCalledExactlyOnceWith('jsapi.analyze', { calls })
  }
  const request = vi.fn()
  for (const bad of [
    { ...calls[0], accessMock: true },
    { ...calls[5], accessMock: true },
    { ...calls[1], scope: 'private' },
    { ...calls[1], accessMock: 'text' }
  ]) {
    await expect(readJsapiReport([bad], { request })).rejects.toThrow('Invalid JSAPI snapshot')
  }
  expect(request).not.toHaveBeenCalled()
  expect(analyzeJsapi([calls[0]!])).not.toHaveProperty('accessReview')
})

if (process.env.LARTO_TEST_SIDECAR) {
  it('the packaged sidecar agrees on a mixed permission and real auth history', async () => {
    const { calls, report } = history()
    const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR })
    try {
      await expect(readJsapiReport(calls, client)).resolves.toEqual({ ...report, source: 'Rust' })
    } finally {
      await client.close()
    }
  })
}
