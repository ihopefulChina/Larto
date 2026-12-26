import { expect, it, vi } from 'vitest'
import { RustSidecarClient } from '../src/main/rust-sidecar'
import { loadMethodCatalog } from '../src/main/jsapi-routes'
import { LOCAL_JSAPI_ROUTES, classifyJsapi } from '../src/shared/jsapi'
import { JSAPI_MOCKS } from '../src/shared/jsapi-mocks'
import { parseMockRules, requiresRealAuth } from '../src/shared/mock-rules'
import {
  matchingEvents,
  eventTarget,
  findMethods,
  isMethodCatalog,
  localCatalogReport,
  LOCAL_METHODS,
  matchesSdkTrace,
  methodSuggestions,
  sdkFilters,
  sdkTarget
} from '../src/shared/jsapi-catalog'
import { inspectMockRoute } from '../src/renderer/src/jsapi/mock-editor'

const rows = LOCAL_METHODS
const target = (query: string) => sdkTarget(rows, query)
const find = (text: string) =>
  findMethods(rows, text, (r) => (r.group === 'scan' ? '扫码 scanning' : ''))
const native = { entries: rows, source: 'Rust' }

it('covers actual bridge names once, including conditional methods without a fixed response', () => {
  const all = [
    ...new Set([...Object.values(LOCAL_JSAPI_ROUTES).flat(), ...Object.keys(JSAPI_MOCKS)])
  ].sort()
  expect(rows.map((r) => r.method)).toEqual(all)
  expect(rows).toHaveLength(117)
  expect(rows.filter((r) => r.group === 'fixed')).toHaveLength(29)
  expect(rows.filter((r) => r.group === 'auth').map((r) => r.method)).toEqual(
    all.filter(requiresRealAuth)
  )
  const aliases = rows.flatMap((row) => row.sdk)
  expect(new Set(aliases).size).toBe(aliases.length)
  expect(aliases).toHaveLength(110)
  expect(methodSuggestions(rows, true)).toHaveLength(227)
  const editable = methodSuggestions(rows, false)
  expect(editable).toHaveLength(221)
  expect(editable).toContain('h5sdk.biz.util.scan')
  for (const name of ['h5sdk.config', 'config', 'tt.requestAccess', 'tt.requestAuthCode'])
    expect(editable).not.toContain(name)
  expect(find('扫码').map((r) => r.method)).toEqual(['biz.util.scan', 'scanCode'])
  expect(find('scanCode')[0]?.group).toBe('scan')
  expect(inspectMockRoute([], 'biz.util.scan', '{}')).toEqual({ kind: 'unsupported' })
  expect(
    inspectMockRoute([], 'biz.util.scan', '{}', (name) => classifyJsapi(name, 'normal', true))
  ).toEqual({ kind: 'shell' })
  expect(inspectMockRoute([], 'scanCode', '{}')).toEqual({ kind: 'mock' })
  expect(find('tt.getFileSystemManager().readFile()')[0]?.method).toBe('readFile')
  expect(find('FileSystemManager.readFile')[0]?.method).toBe('readFile')
  expect(find('readFileSync')).toEqual([])
  expect(target('h5sdk.device.base.getSystemInfo')?.method).toBe('device.base.getSystemInfo')
  expect(target('tt.getSystemInfo')?.method).toBe('getSystemInfo')
  for (const text of [
    'tt.constructor',
    'tt.readFileSync',
    'tt.onCompassChange',
    'startAccelerometer',
    'unknown.getSystemInfo',
    'tt.enableAccelerometer',
    'biz.util.scan'
  ])
    expect(target(text)).toBeUndefined()
})
it('looks up listeners without redirecting ordinary SDK calls or matching Mock rules', async () => {
  const listeners = rows.flatMap((row) => row.events ?? [])
  expect(listeners).toHaveLength(9)
  expect(new Set(listeners.map((e) => e.name)).size).toBe(9)
  expect(eventTarget(rows, 'onMenuItemClick')?.event).toEqual({ name: 'onMenuItemClick' })
  expect(eventTarget(rows, 'tt.onMenuItemClick')).toBeUndefined()
  expect([...matchingEvents(rows, 'tt.onMenuItemClick')]).toEqual([])
  expect([...matchingEvents(rows, 'tt.offCompass')]).toEqual(['onCompassChange'])
  expect([...matchingEvents(rows, 'tt.onLocationChange()')]).toEqual(['onLocationChange'])
  expect([...matchingEvents(rows, 'tt.onLocation')]).toEqual([
    'onLocationChange',
    'onLocationChangeError'
  ])
  expect(eventTarget(rows, 'tt.onNavigationBarClick')).toBeUndefined()
  for (const [name, method] of [
    ['tt.onRightNavigationBarClick', 'setNavigationBar'],
    ['tt.offLeftNavigationBarClick', 'setNavigationBar'],
    ['tt.onLeaveConfirmCancel', 'enableLeaveConfirm'],
    ['tt.offAccelerometerChange', 'enableAccelerometer'],
    ['tt.onCompassChange', 'startCompass'],
    ['tt.onLocationChangeError', 'startLocationUpdate'],
    ['tt.offLocationChange', 'startLocationUpdate']
  ] as const) {
    expect(eventTarget(rows, name.toUpperCase() + '()')?.method).toBe(method)
    expect(find(name)[0]?.method).toBe(method)
    expect(target(name)).toBeUndefined()
    expect(methodSuggestions(rows, true)).not.toContain(name)
    expect(inspectMockRoute([], name, '{}')).toEqual({ kind: 'unsupported' })
  }
  expect(target('tt.offNetworkStatusChange')?.method).toBe('offNetworkStatusChange')
  expect(eventTarget(rows, 'tt.offNetworkStatusChange')?.event.name).toBe('onNetworkStatusChange')
  for (const data of [
    rows.map(({ events: _, ...item }) => item),
    rows.map((r) => (r.method === 'startCompass' ? { ...r, events: [{ name: 'config' }] } : r))
  ]) {
    expect(isMethodCatalog({ ...native, entries: data })).toBe(false)
    expect(await loadMethodCatalog({ request: vi.fn().mockResolvedValue(data) })).toEqual(
      localCatalogReport
    )
  }
})

it('uses real auth aliases, keeps rule names exact and distinguishes start and stop', () => {
  for (const name of ['tt.requestAccess', 'tt.requestAuthCode', 'h5sdk.config']) {
    const method = target(name)!.method
    expect(inspectMockRoute(parseMockRules([{ apiName: method }]), method, '{}')).toEqual({
      kind: 'realAuth'
    })
  }
  for (const op of ['start', 'stop'] as const) {
    const direct = op + 'Accelerometer'
    const entry = target('tt.' + direct + '()')!
    expect(find('tt.' + direct)[0]!.method).toBe('enableAccelerometer')
    expect(find(direct)[0]!.method).toBe(direct)
    expect(entry.condition).toEqual({ enable: op === 'start' })
    const rules = parseMockRules([
      { apiName: entry.method, paramRules: sdkFilters(entry.condition) },
      { apiName: direct }
    ])
    expect(
      inspectMockRoute(rules, entry.method, '{}', classifyJsapi, entry.condition)
    ).toMatchObject({
      kind: 'hit',
      row: 1
    })
    expect(
      inspectMockRoute(rules, entry.method, '{}', classifyJsapi, { enable: op !== 'start' })
    ).toEqual({
      kind: 'shell'
    })
    expect(inspectMockRoute(rules, direct, '{}')).toMatchObject({ kind: 'hit', row: 2 })
    expect(matchesSdkTrace(entry, { method: entry.method, acceleration: op })).toBe(true)
    expect(matchesSdkTrace(entry, { method: direct, acceleration: op })).toBe(false)
    expect(
      matchesSdkTrace(entry, {
        method: entry.method,
        acceleration: op === 'start' ? 'stop' : 'start'
      })
    ).toBe(false)
  }
})
it('resolves each verified legacy SDK name to its exact bridge without rewriting literal rules', () => {
  const legacy = rows.filter((row) => row.callbacks)
  expect(legacy).toHaveLength(23)
  for (const row of legacy) {
    const name = 'h5sdk.' + row.method
    expect(row.sdk).toEqual([name])
    expect(target(name)?.method).toBe(row.method)
    expect(find(name.toUpperCase() + '()')[0]).toBe(row)
    expect(target(row.method)).toBeUndefined()
    expect(matchesSdkTrace(target(name), { method: row.method })).toBe(true)
    expect(matchesSdkTrace(target(name), { method: name })).toBe(false)
    const rules = parseMockRules([{ apiName: name }, { apiName: row.method }])
    expect(inspectMockRoute(rules, name, '{}')).toMatchObject({ kind: 'hit', row: 1 })
    expect(inspectMockRoute(rules, target(name)!.method, '{}')).toMatchObject({
      kind: 'hit',
      row: 2
    })
  }
  for (const name of [
    'h5sdk.requestAccess',
    'h5sdk.biz.util.scanCode',
    'h5sdk.device.notification.unknown',
    'h5sdk.openSchema',
    'h5sdk.__proto__'
  ])
    expect(target(name)).toBeUndefined()
  for (const [method, callbacks] of [
    ['biz.navigation.setRight', 'successFail'],
    ['device.geolocation.start', 'onSuccessFail'],
    ['biz.util.scan', 'onSuccessOnly'],
    ['device.notification.hidePreloader', 'none']
  ] as const)
    expect(find('h5sdk.' + method)[0]).toMatchObject({ method, callbacks })
})

it('finds all three vibration calls without merging their Mock rules', () => {
  for (const [name, method] of [
    ['tt.vibrateShort', 'vibrateShort'],
    ['tt.vibrateLong', 'vibrateLong'],
    ['h5sdk.device.notification.vibrate', 'device.notification.vibrate']
  ] as const) {
    expect(target(name)?.method).toBe(method)
    expect(find(name)[0]).toMatchObject({ method, group: 'fixed' })
    expect(classifyJsapi(method)).toBe('mock')
  }
})
it('tracks SDK loading through Toast without changing direct bridge calls', () => {
  expect(target('tt.enableLeaveConfirm')?.method).toBe('enableLeaveConfirm')
  expect(target('tt.closeWindow')?.method).toBe('closeWindow')
  expect(target('tt.config')).toBeUndefined()
  const show = target('tt.showLoading')!
  expect(show.method).toBe('showToast')
  expect(show.condition).toEqual({ icon: 'loading' })
  expect(find('showLoading')[0]?.method).toBe('showLoading')
  expect(matchesSdkTrace(show, { method: 'showToast' })).toBe(false)
  expect(matchesSdkTrace(show, { method: 'showToast', loading: true })).toBe(true)
  expect(matchesSdkTrace(show, { method: 'showLoading' })).toBe(false)
  const rules = parseMockRules([{ apiName: show.method, paramRules: sdkFilters(show.condition) }])
  expect(inspectMockRoute(rules, show.method, '{}', classifyJsapi, show.condition)).toMatchObject({
    kind: 'hit'
  })
  expect(inspectMockRoute(rules, show.method, '{"icon":"none"}')).toEqual({ kind: 'shell' })
  for (const name of ['tt.hideToast', 'tt.hideLoading']) {
    expect(target(name)?.method).toBe('hideToast')
    expect(sdkFilters(target(name)?.condition)).toEqual([])
    expect(matchesSdkTrace(target(name), { method: 'hideToast' })).toBe(true)
  }
})

it('validates the entire read-only snapshot and falls back with no page or query sent', async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(rows)
    .mockRejectedValueOnce(new Error('unsupported'))
  expect(await loadMethodCatalog({ request })).toEqual(native)
  expect(isMethodCatalog(native)).toBe(true)
  expect(await loadMethodCatalog({ request })).toEqual(localCatalogReport)
  expect(await loadMethodCatalog()).toEqual(localCatalogReport)
  for (const entries of [
    null,
    {},
    [],
    rows.map((row) =>
      row.method === 'biz.navigation.setTitle' ? { ...row, topic: 'location' } : row
    ),
    rows.map(({ contact: _, ...entry }) => entry),
    rows.map((r) =>
      r.contact ? { ...r, contact: { ...r.contact, fields: r.contact.fields.slice(1) } } : r
    ),
    rows.map((r) =>
      r.contact ? { ...r, contact: { ...r.contact, fields: [...r.contact.fields].reverse() } } : r
    ),
    rows.map((r) => (r.contact ? { ...r, contact: { ...r.contact, mobileSince: '7.99' } } : r)),
    rows.map((r) =>
      r.method === 'config'
        ? { ...r, contact: rows.find((entry) => entry.method === 'mailto')?.contact }
        : r
    ),
    rows.slice(1),
    rows.map((row) => (row.callbacks ? { method: row.method, group: row.group, sdk: [] } : row)),
    rows.map((row) =>
      row.method === 'biz.util.scan' ? { ...row, callbacks: 'successFail' } : row
    ),
    rows.map((row) => (row.method === 'config' ? { ...row, callbacks: 'none' } : row)),
    [...rows].reverse(),
    rows.map((row) => (row.group === 'auth' ? { ...row, group: 'main' } : row)),
    rows.map((row) =>
      row.method === 'enableAccelerometer' ? { ...row, sdk: ['tt.stopAccelerometer'] } : row
    )
  ]) {
    expect(isMethodCatalog({ source: 'Rust', entries })).toBe(false)
    request.mockResolvedValueOnce(entries)
    expect(await loadMethodCatalog({ request })).toEqual(localCatalogReport)
  }
  for (const call of request.mock.calls) expect(call).toEqual(['jsapi.catalog', {}])
})
if (process.env.LARTO_TEST_SIDECAR)
  it('uses the real sidecar directory including SDK aliases', async () => {
    const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR! })
    try {
      expect(await loadMethodCatalog(client)).toEqual(native)
    } finally {
      await client.close()
    }
  })
