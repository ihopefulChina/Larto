import { expect, it, vi } from 'vitest'
import { classifyJsapi, configAddressChange, jsapiLogEntry } from '../src/shared/jsapi'
import { LOCAL_METHODS } from '../src/shared/jsapi-catalog'
import { traceView } from '../src/renderer/src/jsapi/trace-view'
import { readJsapiReport } from '../src/main/jsapi-routes'
import { RustSidecarClient } from '../src/main/rust-sidecar'
import {
  analyzeJsapi,
  authStops,
  traceRoutes,
  traceStates,
  type TraceObservation
} from '../src/shared/jsapi-diagnostics'
import {
  JsapiTrace,
  onlyEventCountsChanged,
  traceObservations
} from '../src/renderer/src/jsapi/trace'

function inspect(trace: JsapiTrace, changes: Partial<Parameters<typeof traceView>[3]> = {}) {
  const rows = trace.read()
  return traceView(rows, analyzeJsapi(traceObservations(rows)), LOCAL_METHODS, {
    filter: 'all',
    query: '',
    origin: undefined,
    selected: undefined,
    context: undefined,
    ...changes
  })
}

it('counts new trace entries beyond retention, across navigation and after clear', () => {
  const trace = new JsapiTrace()
  const cursor = trace.start('config', 'main')
  trace.finish(cursor, false, 99991691)
  expect(trace.addedSince(cursor)).toEqual({ total: 0, dropped: 0 })
  trace.event('onCompassChange', true)
  trace.event('onCompassChange', true)
  expect(trace.addedSince(cursor)).toEqual({ total: 1, dropped: 0 })
  for (let i = 0; i < 300; i++) trace.start('getNetworkType', 'mock')
  trace.preserve = true
  trace.navigate()
  expect(trace.addedSince(cursor)).toEqual({ total: 301, dropped: 1 })
  expect(trace.read()).toHaveLength(300)
  trace.clear()
  expect(trace.addedSince(cursor)).toEqual({ total: 0, dropped: 0 })
  trace.start('config', 'main')
  expect(trace.addedSince(0)).toEqual({ total: 1, dropped: 0 })
  trace.preserve = false
  trace.navigate()
  expect(trace.addedSince(0)).toEqual({ total: 0, dropped: 0 })
})

it('keeps catalog event links separate from registrations across tabs and counts search matches', () => {
  const trace = new JsapiTrace()
  const query = 'onNetworkStatusChange'
  trace.finish(trace.start(query, 'shell'), true, null)
  trace.event(query, false)
  trace.event(query, true)
  trace.finish(trace.start('requestAccess', 'main'), false, 99991691)
  trace.finish(trace.start('config', 'main'), false, 99991691)
  trace.finish(trace.start('getNetworkType', 'mock'), true, null)
  const event = inspect(trace, { query, origin: 'event' })
  expect(event.visible.map((r) => r.id)).toEqual([3, 2])
  expect(event.groups.events).toHaveLength(2)
  expect(event.groups.failed.map((r) => r.id)).toEqual([2])
  expect(inspect(trace, { query, origin: 'event', filter: 'failed' }).chosen?.id).toBe(2)
  expect(inspect(trace, { query, origin: 'method' }).visible.map((r) => r.id)).toEqual([1])
  expect(inspect(trace, { query: 'tt.onNetworkStatusChange' }).visible.map((r) => r.id)).toEqual([
    3, 2, 1
  ])
  const { groups, chosen } = inspect(trace, { query: '99991691', filter: 'auth', selected: 4 })
  expect(chosen?.id).toBe(4)
  expect(groups.failed).toEqual(groups.auth)
  expect(groups.auth).toHaveLength(2)
  expect(groups.all).toHaveLength(2)
  expect(groups.mocked).toHaveLength(0)
  expect(groups.events).toHaveLength(0)
  expect(trace.read().map((r) => r.id)).toEqual([1, 2, 3, 4, 5, 6])
})

it('does not substitute a matching auth call or mock hit for a filtered selection', () => {
  const trace = new JsapiTrace()
  const selected = trace.start('config', 'main')
  trace.finish(selected, false, 99991691)
  trace.finish(trace.start('requestAccess', 'main'), false, 99991691)
  trace.finish(trace.start('getNetworkType', 'mock'), true, null)
  for (const options of [
    { query: 'requestAccess' },
    { filter: 'mocked' as const },
    { query: 'absent' }
  ]) {
    const result = inspect(trace, { ...options, selected })
    expect(result.hidden?.id).toBe(selected)
    expect(result.chosen).toBeUndefined()
    expect(result.expired).toBe(false)
  }
  expect(inspect(trace, { filter: 'auth', selected }).chosen?.id).toBe(selected)
  expect(inspect(trace, { filter: 'auth' }).chosen?.method).toBe('requestAccess')
})

it('reports only field names for malformed auth lists, including nested and sparse arrays', () => {
  const trace = new JsapiTrace()
  for (const list of [[], ['private'], ['private', 1], [{ token: 'private' }], new Array(1)]) {
    trace.start('config', 'main', {
      appId: 'private',
      nonceStr: 'private',
      signature: 'private',
      timestamp: 1,
      jsApiList: list
    })
    trace.start('requestAccess', 'main', { appID: 'private', scopeList: list })
  }
  expect(trace.read().map((row) => row.authCheck?.issues)).toEqual([
    [],
    [],
    [],
    [],
    ['jsApiList'],
    ['scopeList'],
    ['jsApiList'],
    ['scopeList'],
    ['jsApiList'],
    ['scopeList']
  ])
  expect(JSON.stringify(trace.read())).not.toContain('private')
})

it('shows authentication and adjacent calls in start order for only the anchored load', () => {
  const log = new JsapiTrace()
  log.preserve = true
  log.start('config', 'main')
  log.navigate()
  const first = log.start('config', 'main')
  log.event('onMenuItemClick', true)
  const anchor = log.start('requestAuthCode', 'main', { appId: 'private' })
  log.finish(anchor, false, 99991691)
  log.finish(first, false, 99991691)
  log.start('requestAccess', 'main')
  log.navigate()
  log.start('requestAccess', 'main')
  log.navigate()
  log.start('config', 'main')
  for (const authOnly of [false, true]) {
    const result = inspect(log, {
      selected: anchor,
      filter: 'failed',
      query: 'requestAuthCode',
      context: {
        load: log.read().find((row) => row.id === anchor)!.load,
        mode: authOnly ? 'auth' : 'all'
      }
    })
    expect(result.visible.map((r) => r.id)).toEqual(authOnly ? [2, 4, 5] : [2, 3, 4, 5])
    expect(result.chosen?.id).toBe(4)
    expect(result.visible.at(-1)?.state).toBe('interrupted')
  }
  expect(JSON.stringify(traceObservations(log.read()))).not.toMatch(
    /load|private|method|document|requestAccess/
  )
  for (let i = 0; i < 300; i++) log.finish(log.start('getSystemInfo', 'main'), true, null)
  const expired = inspect(log, { selected: anchor })
  expect(expired.expired).toBe(true)
  expect(expired.chosen).toBeUndefined()
  expect(inspect(log).chosen?.id).toBe(307)
})

it('keeps the same load through anchor eviction, selection eviction and a completely expired comparison', () => {
  const log = new JsapiTrace()
  log.preserve = true
  const context = { load: log.generation, mode: 'auth' } as const
  const original = log.start('config', 'main')
  const selected = log.start('requestAccess', 'main')
  log.finish(selected, false, 99991691)
  const last = log.start('requestAuthCode', 'main')
  log.navigate()
  const another = log.start('config', 'main')
  log.start('requestAccess', 'main')
  for (let i = 0; i < 296; i++) log.event('onMenuItemClick', true)
  log.navigate()
  const options = { context, selected, query: 'config', filter: 'failed' } as const
  const view = inspect(log, options)
  expect(view.visible.map((row) => row.id)).toEqual([selected, last])
  expect(view.groups.all).toEqual(view.visible)
  expect(view.chosen?.id).toBe(selected)
  expect(view.expired).toBe(false)
  expect(inspect(log, { selected: original }).expired).toBe(true)
  expect(inspect(log, { ...options, selected: another }).chosen).toBeUndefined()
  log.start('config', 'main')
  log.navigate()
  const expired = inspect(log, options)
  expect(expired.visible.map((row) => row.id)).toEqual([last])
  expect(expired.expired).toBe(true)
  expect(expired.chosen).toBeUndefined()
  log.start('config', 'main')
  log.navigate()
  expect(inspect(log, options).visible).toEqual([])
  expect(inspect(log, options).groups.all).toEqual([])
})

it('rejects a missing, stale, forged or reordered category index without changing hints', async () => {
  const trace = new JsapiTrace()
  trace.event('onCompassChange', false)
  trace.finish(trace.start('config', 'main'), false, 99991691)
  trace.finish(trace.start('requestAccess', 'main'), false, 99991691)
  const calls = traceObservations(trace.read())
  const { byFilter, ...legacy } = analyzeJsapi(calls)
  for (const bad of [
    undefined,
    { ...byFilter, events: [] },
    { ...byFilter, auth: [2, 1] },
    { ...byFilter, failed: [0, 1, 3] }
  ]) {
    const request = vi.fn().mockResolvedValue(bad ? { ...legacy, byFilter: bad } : legacy)
    await expect(readJsapiReport(calls, { request })).resolves.toEqual({
      ...legacy,
      byFilter,
      source: 'TypeScript'
    })
    expect(request).toHaveBeenCalledExactlyOnceWith('jsapi.analyze', { calls })
  }
})

it('separates outbound events from same-name calls, strips values and groups sensor streams', async () => {
  const trace = new JsapiTrace()
  const config = trace.start('config', 'main')
  trace.finish(config, true, null)
  trace.event('onCompassChange', true)
  trace.event('onAccelerometerChange', true)
  const before = trace.read()
  for (let i = 0; i < 600; i++) {
    trace.event('onCompassChange', true)
    trace.event('onAccelerometerChange', true)
  }
  expect(onlyEventCountsChanged(before, trace.read())).toBe(true)
  expect(before[1].event?.count).toBe(1)
  expect(trace.read().map((r) => r.event?.count)).toEqual([undefined, 601, 601])
  trace.event('onRightNavigationBarClick', true, 1)
  trace.event('onRightNavigationBarClick', true, { id: 'secret' })
  trace.event('onMenuItemClick', true, 1)
  trace.event('onLeaveConfirmCancel', false)
  const register = trace.start('onNetworkStatusChange', 'shell')
  trace.finish(register, true, null)
  trace.event('onNetworkStatusChange', true)
  trace.event('onCompassChange', true)
  const rows = trace.read()
  expect(onlyEventCountsChanged(before, rows)).toBe(false)
  expect(rows[3].event?.index).toBe(1)
  expect(rows[4].event?.index).toBeUndefined()
  expect(rows[5].event?.index).toBeUndefined()
  expect(JSON.stringify(rows)).not.toContain('secret')
  expect(rows.at(-1)?.event?.count).toBe(1)
  const calls = traceObservations(rows)
  expect(calls[3]).toEqual({ route: 'event', state: 'ok', current: true, errorCode: null })
  expect(calls.slice(7, 9).map((r) => r.route)).toEqual(['shell', 'event'])
  expect(analyzeJsapi(calls)).toMatchObject({ auth: 1, failed: 1, mocked: 0, configIndex: 0 })
  expect(analyzeJsapi(calls).hints.slice(5, 7)).toEqual(['event', 'eventFailed'])
  const request = vi.fn().mockRejectedValue(new Error('-32602'))
  expect(await readJsapiReport(calls, { request })).toEqual({
    ...analyzeJsapi(calls),
    source: 'TypeScript'
  })
  trace.preserve = true
  trace.navigate()
  expect(onlyEventCountsChanged(rows, trace.read())).toBe(false)
  trace.event('onCompassChange', true)
  expect(trace.read().filter((r) => r.current)).toHaveLength(1)
  trace.clear()
  expect(trace.read()).toHaveLength(0)
})

const authErrors: [TraceObservation['route'], TraceObservation['authFlow'], number, string][] = [
  ['config', undefined, 1012, 'params'],
  ['config', undefined, 305, 'network'],
  ['config', undefined, 10001, 'network'],
  ['config', undefined, 10002, 'serverData'],
  ['config', undefined, 2601001, 'serverData'],
  ['config', undefined, 333430, 'userApp'],
  ['config', undefined, 333440, 'appId'],
  ['config', undefined, 333441, 'signature'],
  ['config', undefined, 333442, 'ticket'],
  ['config', undefined, 333443, 'duplicate'],
  ['config', undefined, 333444, 'expired'],
  ['config', undefined, 333445, 'apiDenied'],
  ['config', undefined, 333446, 'apiUnknown'],
  ['config', undefined, 333447, 'domainMissing'],
  ['config', undefined, 333448, 'domainMismatch'],
  ['config', undefined, 333449, 'visibility'],
  ['config', undefined, 333450, 'userApp'],
  ['config', undefined, 99991694, 'login'],
  ['config', undefined, 99991695, 'verify'],
  ['config', undefined, 10236, 'verify'],
  ['auth', 'code', 10200, 'appId'],
  ['auth', 'code', 10207, 'login'],
  ['auth', 'code', 10210, 'login'],
  ['auth', 'code', 10233, 'login'],
  ['auth', 'code', 10227, 'codeRetry'],
  ['auth', 'code', 10228, 'visibility'],
  ['auth', 'code', 10232, 'codeRetry'],
  ['auth', 'code', 10234, 'codeRetry'],
  ['auth', 'code', 10235, 'redirectMissing'],
  ['auth', 'code', 10236, 'redirectMismatch'],
  ['auth', 'code', 2700001, 'auth'],
  ['auth', 'access', 10236, 'auth'],
  ['auth', 'access', 2700001, 'login'],
  ['auth', 'access', 2700002, 'accessStopped'],
  ['auth', undefined, 10236, 'auth'],
  ['rule', undefined, 10236, 'rule'],
  ['pageRule', undefined, 333441, 'pageRule'],
  ['shell', undefined, 99991694, 'failed']
]
const authCalls: TraceObservation[] = authErrors.map(([route, authFlow, errorCode]) => ({
  route,
  ...(authFlow ? { authFlow } : {}),
  state: 'failed',
  current: true,
  errorCode
}))

it('keeps the three H5 error namespaces independent from rules and other methods', async () => {
  const report = analyzeJsapi(authCalls)
  expect(report.hints).toEqual(authErrors.map((row) => row[3]))
  const request = vi.fn().mockResolvedValue({ ...report, hints: report.hints.map(() => 'auth') })
  await expect(readJsapiReport(authCalls, { request })).resolves.toEqual({
    ...report,
    source: 'TypeScript'
  })
  for (const invalid of [
    { route: 'auth', authFlow: 'private' },
    { route: 'config', authFlow: 'code' },
    { route: 'rule', authFlow: 'access' },
    { route: 'auth', authCheck: {} }
  ]) {
    await expect(readJsapiReport([{ ...authCalls[0], ...invalid }], { request })).rejects.toThrow(
      'Invalid JSAPI snapshot'
    )
  }
  expect(request).toHaveBeenCalledTimes(1)
})

it('keeps only fixed field labels in memory, and sends only flow enums to diagnostics', () => {
  const log = new JsapiTrace()
  const sensitive = 'private-sentinel'
  for (const app of [{ appID: sensitive }, { appId: sensitive }])
    log.start('requestAccess', 'main', { ...app, scopeList: [], state: sensitive })
  log.start('requestAuthCode', 'main', { appid: sensitive })
  log.start('requestAccess', 'main', { appID: '', appId: sensitive, scopeList: sensitive })
  log.start('config', 'main', {
    [sensitive]: 1,
    appId: sensitive,
    jsApiList: [],
    signature: sensitive,
    nonceStr: ' ',
    timestamp: 123
  })
  log.start('config', 'main', { timestamp: '123', jsApiList: sensitive })
  log.start('unknown', 'mock', { [sensitive]: 1 })
  expect(log.read().map((row) => row.authCheck?.issues)).toEqual([
    [],
    [],
    [],
    ['appID', 'scopeList'],
    ['nonceStr'],
    ['appId', 'nonceStr', 'signature', 'jsApiList'],
    undefined
  ])
  expect(
    log
      .read()
      .slice(0, 3)
      .map((row) => row.authCheck?.fields)
  ).toEqual([['appID', 'scopeList'], ['appId', 'scopeList'], ['appid']])
  expect(JSON.stringify(log.read())).not.toContain(sensitive)
  const calls = traceObservations(log.read())
  expect(calls.map((item) => item.authFlow)).toEqual([
    'access',
    'access',
    'code',
    'access',
    undefined,
    undefined,
    undefined
  ])
  expect(JSON.stringify(calls)).not.toMatch(
    /signature|timestamp|appId|appID|state:private|scopeList|requestAuthCode|requestAccess|authCheck/
  )
})

it('compares signed addresses without normalizing escaped fragments, bare queries or duplicate keys', () => {
  const base = 'https://example.test/orders'
  const url = base + '?a=%23&b=1&b=2'
  for (const original of [
    undefined,
    '',
    'about:blank',
    'data:text/html,private',
    url,
    url + '#/list'
  ]) {
    expect(configAddressChange(url + '#/detail?new=1', original)).toBeUndefined()
  }
  for (const query of ['?a=%23&b=2&b=1', '?a=%23&b=1', '?a=#&b=1&b=2', '?', '']) {
    expect(configAddressChange(base + query, url)).toBe('query')
  }
  expect(configAddressChange(base + '?', base)).toBe('query')
  expect(configAddressChange(base + '/detail?x=1', url)).toBe('path')
  expect(configAddressChange('about:blank', url)).toBeUndefined()
})

it('records bounded call-time diagnostics and keeps them on the correct paused and preserved call', () => {
  const now = 1781234567890
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
  try {
    const trace = new JsapiTrace()
    trace.preserve = true
    for (const [timestamp, change] of [
      [now - 599999, undefined],
      [now - 600000, 'query'],
      [now + 599999, undefined],
      [now + 600000, 'path'],
      [now - 86400000, undefined],
      [now + 86400000, undefined],
      [Math.trunc(now / 1000), 'query'],
      [String(now), undefined],
      [now + 0.75, undefined],
      [0, undefined],
      [null, undefined],
      ['', undefined],
      [undefined, undefined],
      [now, undefined]
    ] as const) {
      const id = trace.start(
        'config',
        'main',
        { timestamp, signature: 'private-value', nonceStr: 'private-value' },
        undefined,
        undefined,
        undefined,
        undefined,
        change
      )
      trace.finish(id, false, 99991691)
    }
    const calls = traceObservations(trace.read())
    expect(calls.map((c) => c.signClock)).toEqual([
      9,
      10,
      -9,
      -10,
      11,
      -11,
      'seconds',
      'text',
      'invalid',
      'invalid',
      undefined,
      undefined,
      undefined,
      undefined
    ])
    const notes = [
      [1, 'checkAge'],
      [1, 'routeQuery'],
      [3, 'checkAhead'],
      [3, 'routePath'],
      [4, 'checkAge'],
      [5, 'checkAhead'],
      [6, 'clockSeconds'],
      [6, 'routeQuery'],
      [7, 'clockText'],
      [8, 'clockInvalid'],
      [9, 'clockInvalid']
    ]
    expect(analyzeJsapi(calls).authNotes).toEqual(notes)
    expect(analyzeJsapi(calls).hints).toEqual(Array(calls.length).fill('login'))
    clock.mockReturnValue(now + 86400000)
    trace.navigate()
    const preserved = analyzeJsapi(traceObservations(trace.read()))
    expect(preserved.authNotes).toEqual(notes)
    expect(preserved.configIndex).toBeNull()
    expect(JSON.stringify(calls)).not.toMatch(/private|178123|nonceStr|timestamp|signature|https?:/)
  } finally {
    clock.mockRestore()
  }
})

it('only warns about non-string requestAccess state, including null, without storing it', () => {
  const trace = new JsapiTrace()
  for (const state of [undefined, '', 'private-state', null, 0, false, { private: 1 }, []])
    trace.start('requestAccess', 'main', { appID: 'private', scopeList: [], state })
  trace.start('requestAuthCode', 'main', { state: 1 })
  trace.start('config', 'main', { state: 1 })
  trace.start('showModal', 'shell', { state: 1, timestamp: 1 })
  const calls = traceObservations(trace.read())
  expect(analyzeJsapi(calls).authNotes).toEqual([3, 4, 5, 6, 7].map((i) => [i, 'ignoredState']))
  expect(JSON.stringify(trace.read())).not.toMatch(/private/)
  expect(JSON.stringify(calls)).not.toMatch(/private|appID|scopeList/)
})

it('diagnoses conflicting and mis-cased app keys without storing either app ID', () => {
  const log = new JsapiTrace()
  const appId = 'private-a'
  const other = 'private-b'
  log.start('config', 'main', { appID: appId })
  log.start('requestAuthCode', 'main', { appID: appId })
  log.start('requestAccess', 'main', { appid: appId })
  log.start('requestAuthCode', 'main', { appId, appid: other })
  log.start('requestAccess', 'main', { appID: other, appId, state: {} })
  log.start('requestAccess', 'main', { appID: '', appId })
  log.start('requestAccess', 'main', { appID: null, appId })
  log.start('requestAuthCode', 'main', { appid: appId, appId })
  log.start('requestAuthCode', 'main', { appId: null, appid: appId })
  log.start('config', 'main', { appId, appID: other })
  log.start('getSystemInfo', 'main', { appID: other, appId })
  const calls = traceObservations(log.read())
  expect(analyzeJsapi(calls).authNotes).toEqual([
    [0, 'configAppCase'],
    [1, 'codeAppCase'],
    [2, 'accessAppCase'],
    [3, 'codeAppConflict'],
    [4, 'accessAppConflict'],
    [4, 'ignoredState'],
    [5, 'accessAppConflict']
  ])
  expect(log.read()[5]!.authCheck?.issues).toContain('appID')
  expect(log.read()[6]!.authCheck?.fields).toContain('appId')
  expect(JSON.stringify(log.read())).not.toContain('private')
  expect(JSON.stringify(calls)).not.toMatch(/private|appid|stateValue/i)
})

it('attributes a local stop only to its own failed call and preserves it across loads', () => {
  const log = new JsapiTrace()
  log.preserve = true
  const first = log.start('requestAccess', 'main')
  const second = log.start('requestAccess', 'main')
  log.finish(second, false, 20047, { authStop: 'timeout' })
  log.finish(first, false, 20047, { authStop: 'superseded' })
  log.finish(second, false, 20047, { authStop: 'refused' })
  log.finish(log.start('config', 'main'), false, 20047, { authStop: 'cancelled' })
  log.finish(log.start('requestAuthCode', 'main'), false, 20047, { authStop: 'inactive' })
  log.finish(log.start('config', 'main'), false, 20047, { authStop: 'timeout' })
  log.finish(log.start('requestAccess', 'main'), false, 20047)
  log.finish(log.start('requestAccess', 'main'), false, 99991691, { authStop: 'timeout' })
  log.finish(log.start('requestAccess', 'main'), true, null, { authStop: 'refused' })
  log.finish(log.start('getNetworkType', 'mock'), false, 20047, { authStop: 'inactive' })
  const pending = log.start('requestAccess', 'main')
  log.navigate()
  log.finish(pending, false, 20047, { authStop: 'cancelled' })
  const calls = traceObservations(log.read())
  expect(calls.slice(4).every((c) => !c.authStop)).toBe(true)
  expect(analyzeJsapi(calls).hints).toEqual([
    'accessReplaced',
    'accessTimeout',
    'authChanged',
    'inactivePage',
    'refused',
    'refused',
    'login',
    'ok',
    'fixed',
    'interrupted'
  ])
})

const checks: TraceObservation[] = [
  ...authStops.map((authStop) => ({
    route: 'auth' as const,
    authFlow: 'access' as const,
    state: 'failed' as const,
    errorCode: 20047,
    current: true,
    authStop
  })),
  {
    route: 'config',
    appKeyIssue: 'case',
    state: 'failed',
    current: false,
    errorCode: 20047,
    authStop: 'cancelled'
  },
  {
    route: 'auth',
    authFlow: 'code',
    appKeyIssue: 'conflict',
    state: 'failed',
    current: true,
    errorCode: 20047,
    authStop: 'inactive'
  },
  {
    route: 'auth',
    authFlow: 'code',
    appKeyIssue: 'case',
    state: 'pending',
    current: true,
    errorCode: null
  },
  {
    route: 'auth',
    authFlow: 'access',
    appKeyIssue: 'case',
    state: 'interrupted',
    current: false,
    errorCode: null
  },
  {
    route: 'auth',
    authFlow: 'access',
    appKeyIssue: 'conflict',
    state: 'failed',
    current: true,
    errorCode: 20047,
    nonTextState: true
  },
  ...(['text', 'invalid', 'seconds', -11, -10, -9, 0, 9, 10, 11] as const).map((signClock, i) => ({
    route: 'config' as const,
    current: i > 1,
    state: 'failed' as const,
    errorCode: 333441,
    signChange: i % 2 === 0 ? ('path' as const) : ('query' as const),
    signClock
  })),
  {
    route: 'auth',
    authFlow: 'access',
    state: 'failed',
    current: true,
    errorCode: 99991691,
    nonTextState: true
  }
]
it('rejects raw time, addresses, wrong flows and unsolicited fields before invoking the sidecar', async () => {
  const request = vi.fn()
  for (const extra of [
    { appKeyIssue: 'private' },
    { appKeyIssue: 'conflict' },
    { route: 'rule', appKeyIssue: 'case' },
    { route: 'auth', appKeyIssue: 'conflict' },
    { authStop: 'timeout', errorCode: 20047 },
    { authStop: 'inactive', errorCode: 99991691 },
    { route: 'auth', authFlow: 'code', authStop: 'superseded', errorCode: 20047 },
    { route: 'auth', authFlow: 'access', authStop: 'private', errorCode: 20047 },
    { route: 'auth', authFlow: 'access', authStop: 'closed', errorCode: 20047, state: 'pending' },
    { route: 'rule', authStop: 'cancelled', errorCode: 20047 },
    { signClock: 1781234567890 },
    { signClock: 'private' },
    { signClock: -12 },
    { signClock: 12 },
    { signClock: 0.5 },
    { signChange: 'https://example.test/' },
    { signChange: 'private' },
    { nonTextState: true },
    { route: 'rule', signClock: 0 },
    { route: 'fixed', signChange: 'path' },
    { route: 'auth', authFlow: 'access', nonTextState: 'private' },
    { route: 'auth', authFlow: 'access', nonTextState: false },
    { route: 'auth', authFlow: 'code', nonTextState: true },
    { route: 'auth', nonTextState: true }
  ]) {
    await expect(
      readJsapiReport(
        [{ route: 'config', state: 'ok', current: true, errorCode: null, ...extra }],
        { request }
      )
    ).rejects.toThrow('Invalid JSAPI snapshot')
  }
  expect(request).not.toHaveBeenCalled()
})
it('uses local auth notes for missing, altered, reordered or unsupported reports', async () => {
  const expected = analyzeJsapi(checks)
  const { authNotes, ...legacy } = expected
  const request = vi
    .fn()
    .mockRejectedValueOnce(new Error('older binary'))
    .mockResolvedValueOnce(legacy)
    .mockResolvedValueOnce({ ...legacy, authNotes: [[4, 'private']] })
    .mockResolvedValueOnce({ ...legacy, authNotes: authNotes!.toReversed() })
  for (let i = 0; i < 4; i++)
    await expect(readJsapiReport(checks, { request })).resolves.toEqual({
      ...expected,
      source: 'TypeScript'
    })
  expect(request).toHaveBeenCalledTimes(4)
})

it('keeps call-time limits local and independent of authentication and routing', async () => {
  const log = new JsapiTrace()
  const upload = { profile: 'normal', downloadKbps: 0, uploadKbps: 256, latencyMs: 100 } as const
  const download = { profile: '3g', downloadKbps: 400, uploadKbps: 0, latencyMs: 250 } as const
  for (const limits of [upload, download]) {
    const method = 'getNetworkType'
    const handler = classifyJsapi(method, limits.profile)
    log.finish(log.start(method, handler, {}, limits.profile, limits), true, null)
  }
  const auth = log.start(
    'requestAuthCode',
    classifyJsapi('requestAuthCode', '3g'),
    {},
    undefined,
    download
  )
  log.finish(auth, false, 99991691)
  const rows = log.read()
  expect(rows[0]).toMatchObject({ route: 'fixed', network: 'normal', limits: upload })
  expect(rows[1]).toMatchObject({ route: 'shell', network: '3g', limits: download })
  expect(rows[2]).not.toHaveProperty('limits')
  const calls = traceObservations(rows)
  expect(calls).toEqual([
    { route: 'fixed', current: true, state: 'ok', errorCode: null },
    { route: 'shell', current: true, state: 'ok', errorCode: null },
    { route: 'auth', current: true, state: 'failed', errorCode: 99991691, authFlow: 'code' }
  ])
  const request = vi.fn().mockRejectedValue(new Error('unsupported'))
  await expect(readJsapiReport(calls, { request })).resolves.toMatchObject({
    source: 'TypeScript',
    hints: ['fixed', 'ok', 'login']
  })
  expect(request).toHaveBeenCalledExactlyOnceWith('jsapi.analyze', { calls })
})

it('retains interface-specific hints when paused history is reclassified on navigation', () => {
  const log = new JsapiTrace()
  log.preserve = true
  log.finish(log.start('requestAuthCode', 'main'), false, 10236)
  log.finish(log.start('requestAccess', 'main'), false, 2700001)
  log.finish(log.start('requestAccess', 'main'), false, 10236)
  const live = analyzeJsapi(traceObservations(log.read()))
  expect(live.hints).toEqual(['redirectMismatch', 'login', 'auth'])
  log.navigate()
  expect(log.read().every((row) => !row.current)).toBe(true)
  expect(analyzeJsapi(log.read()).hints).toEqual(live.hints)
  expect(analyzeJsapi(traceObservations(log.read())).hints).toEqual(live.hints)
})

it('only notifies inspector resets on document boundaries and clear, never during callbacks', () => {
  const log = new JsapiTrace()
  const reset = vi.fn()
  const off = log.onReset(reset)
  log.finish(log.start('config', 'main'), false, 99991691)
  const pending = log.start('requestAccess', 'main')
  expect(reset).not.toHaveBeenCalled()
  log.preserve = true
  log.navigate()
  expect(reset).toHaveBeenCalledExactlyOnceWith([
    expect.objectContaining({ current: false, state: 'failed' }),
    expect.objectContaining({ current: false, state: 'interrupted' })
  ])
  log.finish(pending, true, null)
  log.clear()
  expect(reset).toHaveBeenLastCalledWith([])
  off()
  log.navigate()
  expect(reset).toHaveBeenCalledTimes(2)
})

const hidden = {
  route: 'page',
  state: 'ok',
  current: true,
  errorCode: null,
  visibility: 'hidden'
} as const
const visible = { ...hidden, visibility: 'visible' } as const
const transitions: TraceObservation[] = [
  hidden,
  { ...hidden, current: false },
  visible,
  hidden,
  hidden,
  { ...visible, route: 'rule' },
  { ...visible, state: 'failed' },
  visible,
  visible,
  hidden,
  visible,
  hidden
]

it('pairs only current page notifications, preserving the first hide and ignoring unmatched events', async () => {
  const report = analyzeJsapi(transitions)
  expect(report.resumes).toEqual([
    [3, 7],
    [9, 10]
  ])
  expect(analyzeJsapi([visible, hidden]).resumes).toBeUndefined()
  for (const invalid of ['private', null, { state: 'hidden' }]) {
    await expect(readJsapiReport([{ ...visible, visibility: invalid }])).rejects.toThrow(
      'Invalid JSAPI snapshot'
    )
  }
  const request = vi.fn().mockResolvedValue({ ...report, resumes: [[2, 7]] })
  await expect(readJsapiReport(transitions, { request })).resolves.toEqual({
    ...report,
    source: 'TypeScript'
  })
})

it('traces ongoing and interrupted calls without attributing previous config to a new document', () => {
  const log = new JsapiTrace()
  log.preserve = true
  const config = log.start('config', 'main')
  log.finish(config, false, 99991691)
  const pending = log.start('showModal', 'shell')
  const initial = log.read()
  expect(analyzeJsapi(initial)).toEqual({
    byFilter: { failed: [0], auth: [0], mocked: [], pages: [], events: [] },
    byCode: { 99991691: [0] },
    configIndex: 0,
    auth: 1,
    failed: 1,
    mocked: 0,
    hints: ['login', 'pending']
  })
  log.navigate()
  log.finish(pending, true, null)
  expect(analyzeJsapi(log.read())).toEqual({
    byFilter: { failed: [0], auth: [0], mocked: [], pages: [], events: [] },
    byCode: { 99991691: [0] },
    configIndex: null,
    auth: 1,
    failed: 1,
    mocked: 0,
    hints: ['login', 'interrupted']
  })
  expect(initial[1]?.state).toBe('pending')
  log.preserve = false
  log.navigate()
  expect(log.read()).toEqual([])
})

it('keeps only 300 entries, independently of browser callback IDs, clear and late results', () => {
  const log = new JsapiTrace()
  const id = log.start('requestAccess', 'main')
  for (let i = 0; i < 300; i++) log.start('showToast', 'shell')
  log.finish(id, true, undefined)
  expect(log.read()).toHaveLength(300)
  expect(log.read()[0]?.id).toBe(2)
  log.clear()
  log.start('getLocation', 'main')
  log.finish(id + 1, true, undefined)
  expect(log.read()).toMatchObject([{ route: 'location', state: 'pending' }])
})

it('separates page rules from saved rows, unknown methods and fixed responses without relaying method or rule names', async () => {
  const log = new JsapiTrace()
  for (const pageRule of [true, false])
    log.rule({
      kind: 'ruleHit',
      documentId: 'document-id',
      ruleRevision: 0,
      method: 'private',
      ruleNumber: 4,
      pageRule,
      ok: false,
      errorCode: 99991691
    })
  log.finish(log.start('constructor', 'mock'), false, 1001)
  log.finish(log.start('getNetworkType', 'mock'), true, undefined)
  log.finish(log.start('loadLocation', 'main'), false, 1001)
  log.finish(log.start('biz.util.getClipboardInfo', 'main'), false, 1002)
  log.finish(log.start('requestAccess', 'main'), false, 20047)
  const snapshot = traceObservations(log.read())
  expect(JSON.stringify(snapshot)).not.toMatch(
    /private|method|ruleNumber|ruleRevision|documentId|time|durationMs/
  )
  const report = {
    byFilter: { failed: [0, 1, 2, 4, 5, 6], auth: [6], mocked: [0, 1, 3], pages: [], events: [] },
    byCode: { 1001: [2, 4], 1002: [5], 20047: [6], 99991691: [0, 1] },
    failed: 6,
    mocked: 3,
    auth: 1,
    configIndex: null,
    hints: ['pageRule', 'rule', 'unsupported', 'fixed', 'location', 'permission', 'refused']
  }
  const request = vi.fn().mockResolvedValue(report)
  await expect(readJsapiReport(snapshot, { request })).resolves.toEqual({
    ...report,
    source: 'Rust'
  })
  expect(request).toHaveBeenCalledExactlyOnceWith('jsapi.analyze', { calls: snapshot })
  for (const bad of [
    [...snapshot, { ...snapshot[0], params: {} }],
    Array(301).fill(snapshot[0]),
    [{ ...snapshot[0], route: 'bad' }],
    [{ ...snapshot[0], errorCode: 1.1 }]
  ]) {
    await expect(readJsapiReport(bad, { request })).rejects.toThrow('Invalid JSAPI snapshot')
  }
  expect(request).toHaveBeenCalledTimes(1)
})

it('falls back for an old sidecar, timeout, mismatched result and missing Rust', async () => {
  const calls: TraceObservation[] = [
    { route: 'config', state: 'failed', errorCode: 1014, current: true }
  ]
  const expected = { ...analyzeJsapi(calls), source: 'TypeScript' }
  const request = vi
    .fn()
    .mockRejectedValueOnce(new Error('method not found'))
    .mockRejectedValueOnce(new Error('timeout'))
    .mockResolvedValueOnce({ ...expected, auth: 0 })
  for (let i = 0; i < 3; i++)
    await expect(readJsapiReport(calls, { request })).resolves.toEqual(expected)
  await expect(readJsapiReport(calls)).resolves.toEqual(expected)
})

it.each([
  'updateMeta',
  'pageshow',
  'visibilitychange',
  'enableLeaveConfirm',
  'disableLeaveConfirm',
  'getSystemInfo',
  'device.base.getSystemInfo',
  'getClipboardData',
  'setClipboardData',
  'biz.util.copyText',
  'biz.util.getClipboardInfo',
  'showPrompt',
  'enableAccelerometer',
  'startAccelerometer',
  'stopAccelerometer',
  'showLoading',
  'hideLoading',
  'showToast',
  'hideToast',
  'device.notification.showPreloader',
  'device.notification.hidePreloader',
  'scanCode',
  'biz.util.scan',
  'device.notification.prompt',
  'previewImage',
  'biz.util.openLink',
  'getLocation',
  'device.geolocation.get',
  'device.geolocation.start',
  'device.geolocation.stop',
  'loadLocation',
  'showModal',
  'showActionSheet',
  'getIp'
])('redacts %s payloads on both sides of the log IPC', (method) => {
  const entry = {
    ts: 1,
    method,
    handler: 'shell' as const,
    ok: false,
    params: { header: 'sensitive' },
    result: { errorCode: 104, value: 'sensitive' }
  }
  expect(jsapiLogEntry(jsapiLogEntry(entry))).toEqual({
    ...entry,
    params: {},
    result: { errorCode: 104 }
  })
  expect(entry.result.value).toBe('sensitive')
})

it('strips caller-supplied fields from legacy navigation, language and orientation logs', () => {
  for (const method of [
    'biz.navigation.close',
    'biz.navigation.goBack',
    'biz.util.getAppLanguage',
    'device.screen.lockViewOrientation',
    'device.screen.unlockViewOrientation'
  ]) {
    const entry = {
      ts: 7,
      method,
      handler: classifyJsapi(method),
      ok: true,
      params: { marker: 'private' },
      result: { extra: 'private' }
    }
    expect(jsapiLogEntry(entry), method).toEqual({ ...entry, params: {}, result: {} })
  }
})

it('redacts successful link, location, identity and document mocks before IPC and MCP', () => {
  for (const method of [
    'vibrateShort',
    'vibrateLong',
    'device.notification.vibrate',
    'chooseLocation',
    'openLocation',
    'reverseGeocode',
    'openSchema',
    'openDocument',
    'docsPicker',
    'getUserInfo',
    'getDeviceID',
    'getChatInfo',
    'chooseChat',
    'sendMessageCard',
    'authorize',
    'getSetting',
    'openSetting',
    'getSDKConfig',
    'startDeviceCredential',
    'startPasswordVerify',
    'checkWatermark',
    'monitorReport'
  ]) {
    const entry = {
      ts: 7,
      method,
      ok: true,
      handler: 'mock' as const,
      params: { schema: 'https://example.invalid/?code=private', latitude: 3.4 },
      result: { token: 'private', longitude: 9.8 }
    }
    const sanitized = jsapiLogEntry(entry)
    expect(sanitized, method).toEqual({ ...entry, params: {}, result: {} })
    expect(jsapiLogEntry(sanitized)).toEqual(sanitized)
    expect(entry.params.latitude).toBe(3.4)
  }
})

const previewCases = [
  ['busy', 1001, 'previewBusy'],
  ['external', 1001, 'previewExternal'],
  ['proxySetup', 1014, 'previewSetup'],
  ['proxyTimeout', 1014, 'previewSetupTimeout'],
  ['loadTimeout', 1014, 'previewLoadTimeout'],
  ['redirect', 1014, 'previewRedirect'],
  ['empty', 1014, 'previewEmpty'],
  ['download', 1014, 'previewDownload'],
  ['partial', 1014, 'previewPartial'],
  ['dns', 1014, 'previewDns'],
  ['offline', 1014, 'previewOffline'],
  ['proxy', 1014, 'previewProxy'],
  ['timeout', 1014, 'previewTimeout'],
  ['certificate', 1014, 'previewCertificate'],
  ['connection', 1014, 'previewConnection'],
  ['restrictedPort', 1014, 'previewPort'],
  ['redirectLimit', 1014, 'previewLoop'],
  ['blocked', 1014, 'previewBlocked']
] as const

const authNetworkCases = [
  [403, 'authForbidden'],
  [407, 'authProxy'],
  [408, 'authTimeout'],
  [429, 'authRateLimit'],
  [422, 'authRequest'],
  [500, 'authServer'],
  [503, 'authServer'],
  ['offline', 'authOffline'],
  ['proxy', 'authProxy'],
  ['timeout', 'authTimeout'],
  ['dns', 'authDns'],
  ['connection', 'authConnection'],
  ['certificate', 'authCertificate'],
  ['blocked', 'authBlocked']
] as const
const authNetworkCalls: TraceObservation[] = authNetworkCases.map(([authNetwork], i) => ({
  ...(i % 3 === 0
    ? { route: 'config' as const }
    : { route: 'auth' as const, authFlow: i % 3 === 1 ? ('code' as const) : ('access' as const) }),
  state: 'failed',
  current: true,
  errorCode: 1014,
  authNetwork
}))

it('diagnoses only confirmed DOM timeouts for auth with callback codes 20 and 23', () => {
  for (const errorCode of [20, 23]) {
    const trace = new JsapiTrace()
    for (const method of ['requestAccess', 'requestAuthCode', 'config']) {
      trace.finish(trace.start(method, 'main'), false, errorCode, { authNetwork: 'timeout' })
      trace.finish(trace.start(method, 'main'), false, errorCode, { authNetwork: 429 })
    }
    const calls = traceObservations(trace.read())
    expect(calls.map((c) => c.authNetwork)).toEqual([
      'timeout',
      undefined,
      'timeout',
      undefined,
      undefined,
      undefined
    ])
    expect(analyzeJsapi(calls).hints.map((h) => h === 'authTimeout')).toEqual([
      true,
      false,
      true,
      false,
      false,
      false
    ])
  }
})

it('keeps transport details separate from auth callback codes and rejects stale reports', async () => {
  const trace = new JsapiTrace()
  for (const { authNetwork, authFlow } of authNetworkCalls) {
    const method =
      authFlow === 'access' ? 'requestAccess' : authFlow === 'code' ? 'requestAuthCode' : 'config'
    trace.finish(trace.start(method, 'main'), false, 1014, { authNetwork })
  }
  const calls = traceObservations(trace.read())
  expect(calls).toEqual(authNetworkCalls)
  const hints = authNetworkCases.map(([, hint]) => hint)
  expect(analyzeJsapi(calls).hints).toEqual(hints)
  const request = vi
    .fn()
    .mockResolvedValue({ ...analyzeJsapi(calls), hints: hints.map(() => 'network') })
  expect(await readJsapiReport(calls, { request })).toMatchObject({ source: 'TypeScript', hints })
  for (const bad of [
    { route: 'rule' },
    { route: 'auth' },
    { state: 'ok' },
    { errorCode: 99991691 },
    { authNetwork: 401 },
    { authNetwork: 399 },
    { authNetwork: 600 },
    { authNetwork: 407.5 },
    { authNetwork: 'private' }
  ]) {
    await expect(
      readJsapiReport([{ ...authNetworkCalls[0], ...bad }], { request })
    ).rejects.toThrow()
  }
  expect(request).toHaveBeenCalledOnce()
  const rejected = new JsapiTrace()
  rejected.finish(rejected.start('config', 'main'), false, 99991691, { authNetwork: 429 })
  rejected.finish(rejected.start('requestAccess', 'main'), true, null, { authNetwork: 'timeout' })
  rejected.finish(rejected.start('getNetworkType', 'mock'), false, 1014, { authNetwork: 'proxy' })
  rejected.finish(rejected.start('config', 'main'), false, 1014, { authNetwork: 401 })
  expect(traceObservations(rejected.read()).every((c) => c.authNetwork === undefined)).toBe(true)
})

const previewCalls: TraceObservation[] = previewCases.map(([previewIssue, errorCode]) => ({
  route: 'main',
  state: 'failed',
  current: true,
  errorCode,
  previewIssue
}))

it('keeps only consistent local preview observations and falls back for outdated reports', async () => {
  const trace = new JsapiTrace()
  for (const [previewIssue, code] of previewCases) {
    const id = trace.start('openSchema', 'main', { schema: 'https://site.test/?key=private' })
    trace.finish(id, false, code, { previewIssue })
  }
  expect(traceObservations(trace.read())).toEqual(previewCalls)
  expect(JSON.stringify(trace.read())).not.toContain('private')
  const hints = previewCases.map(([, , hint]) => hint)
  const request = vi
    .fn()
    .mockResolvedValue({ ...analyzeJsapi(previewCalls), hints: hints.map(() => 'network') })
  expect(await readJsapiReport(previewCalls, { request })).toMatchObject({
    source: 'TypeScript',
    hints
  })
  expect(request).toHaveBeenCalledWith('jsapi.analyze', { calls: previewCalls })
  for (const invalid of [
    { route: 'pageRule' },
    { route: 'auth' },
    { state: 'ok' },
    { errorCode: 1014 },
    { previewIssue: 'private' }
  ]) {
    await expect(
      readJsapiReport([{ ...previewCalls[0], ...invalid }], { request })
    ).rejects.toThrow('Invalid JSAPI snapshot')
  }
  expect(request).toHaveBeenCalledTimes(1)
  trace.finish(trace.start('other', 'main'), false, 1014, { previewIssue: 'redirect' })
  trace.finish(trace.start('openSchema', 'mock'), false, 1014, { previewIssue: 'connection' })
  trace.finish(trace.start('openSchema', 'main'), true, null, { previewIssue: 'busy' })
  trace.finish(trace.start('openSchema', 'main'), false, 1002, { previewIssue: 'proxySetup' })
  expect(
    trace
      .read()
      .slice(previewCases.length)
      .every((row) => !row.previewIssue)
  ).toBe(true)
})

const fileCases = [
  ['busy', 107, 'fileBusy'],
  ['inactive', 109, 'fileInactive'],
  ['temporary', 208, 'tempQuota'],
  ['saved', 208, 'savedQuota'],
  ['reads', 208, 'readQuota'],
  ['video', 208, 'videoSize'],
  ['image', 210, 'imageSize'],
  ['read', 210, 'readSize'],
  ['io', 201, 'fileIo']
] as const

const fileCalls: TraceObservation[] = fileCases.map(([fileIssue, errorCode]) => ({
  route: 'files',
  state: 'failed',
  current: true,
  errorCode,
  fileIssue
}))

it('separates file picker contention from cancellation without copying paths or messages', async () => {
  const log = new JsapiTrace()
  for (const [fileIssue, code] of fileCases) {
    const id = log.start('chooseMedia', 'main', { filePath: 'private.mp4' })
    log.finish(id, false, code, { fileIssue })
  }
  expect(traceObservations(log.read())).toEqual(fileCalls)
  const expected = fileCases.map(([, , hint]) => hint)
  const request = vi
    .fn()
    .mockResolvedValue({ ...analyzeJsapi(fileCalls), hints: expected.map(() => 'cancel') })
  expect(await readJsapiReport(fileCalls, { request })).toMatchObject({
    source: 'TypeScript',
    hints: expected
  })
  expect(request).toHaveBeenCalledWith('jsapi.analyze', { calls: fileCalls })
  for (const bad of [
    { route: 'pageRule' },
    { state: 'ok' },
    { errorCode: 109 },
    { fileIssue: 'private.mp4' }
  ]) {
    await expect(readJsapiReport([{ ...fileCalls[0], ...bad }], { request })).rejects.toThrow(
      'Invalid JSAPI snapshot'
    )
  }
  expect(request).toHaveBeenCalledTimes(1)
  log.finish(log.start('filePicker', 'main'), false, 107)
  log.finish(log.start('config', 'main'), false, 107, { fileIssue: 'busy' })
  log.finish(log.start('chooseImage', 'main'), true, null, { fileIssue: 'inactive' })
  log.finish(log.start('saveImageToPhotosAlbum', 'main'), false, 1300012)
  log.finish(log.start('compressImage', 'main'), false, 1300003)
  const tail = traceObservations(log.read().slice(fileCalls.length))
  expect(tail.some((call) => call.fileIssue)).toBe(false)
  expect(analyzeJsapi(tail).hints).toEqual(['cancel', 'verify', 'ok', 'imageSave', 'imageCompress'])
})

if (process.env.LARTO_TEST_SIDECAR) {
  it('the binary agrees across every diagnostic route, state and error category', async () => {
    const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR })
    try {
      await expect(readJsapiReport(checks, client)).resolves.toEqual({
        ...analyzeJsapi(checks),
        source: 'Rust'
      })
      await expect(readJsapiReport(authNetworkCalls, client)).resolves.toEqual({
        ...analyzeJsapi(authNetworkCalls),
        source: 'Rust'
      })
      await expect(readJsapiReport(previewCalls, client)).resolves.toEqual({
        ...analyzeJsapi(previewCalls),
        source: 'Rust'
      })
      await expect(readJsapiReport(fileCalls, client)).resolves.toEqual({
        ...analyzeJsapi(fileCalls),
        source: 'Rust'
      })
      await expect(readJsapiReport(authCalls, client)).resolves.toEqual({
        ...analyzeJsapi(authCalls),
        source: 'Rust'
      })
      await expect(readJsapiReport(transitions, client)).resolves.toEqual({
        ...analyzeJsapi(transitions),
        source: 'Rust'
      })
      for (const errorCode of [
        null,
        99991691,
        103,
        107,
        109,
        201,
        203,
        204,
        207,
        208,
        210,
        213,
        214,
        1300001,
        1300003,
        1300012,
        1300009,
        1300011,
        1301001,
        1301002,
        1301003,
        1301004,
        1301011,
        1301012,
        104,
        1002,
        1014,
        1001,
        20047,
        20050,
        33300001,
        Number.MAX_SAFE_INTEGER
      ]) {
        const calls = traceRoutes.flatMap((route) =>
          traceStates.map((state) => ({ route, state, errorCode, current: true }))
        )
        await expect(readJsapiReport(calls, client)).resolves.toEqual({
          ...analyzeJsapi(calls),
          source: 'Rust'
        })
      }
    } finally {
      await client.close()
    }
  })
}
