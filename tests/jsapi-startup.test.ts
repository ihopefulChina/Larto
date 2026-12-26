import { afterEach, expect, it, vi } from 'vitest'
import { LOCAL_JSAPI_ROUTES } from '../src/shared/jsapi'
import { DEFAULT_SETTINGS } from '../src/shared/settings'
import { customProfile } from '../src/shared/custom-devices'
import { LOCAL_DEVICE_PROFILES } from '../src/shared/devices'

const { invoke, events } = vi.hoisted(() => ({
  invoke: vi.fn(),
  events: new Map<string, (data: unknown) => void>()
}))
vi.mock('@/lib/bridge', () => ({
  invoke,
  on: (name: string, listener: (data: unknown) => void) => {
    events.set(name, listener)
    return () => events.delete(name)
  }
}))

afterEach(() => {
  vi.resetModules()
  vi.unstubAllGlobals()
  invoke.mockReset()
  events.clear()
})

it('starts with local zoom steps and preserves custom profiles when Rust resolves later', async () => {
  vi.stubGlobal('navigator', { language: 'en-US' })
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  const { useApp } = await import('../src/renderer/src/store/app')
  const local = useApp.getState().fitSteps
  const remote = structuredClone(local)
  const fit = Promise.withResolvers<typeof remote>()
  invoke.mockImplementation(async (channel: string) => {
    if (channel === 'devices:fitSteps') return fit.promise
    if (channel === 'settings:get') return DEFAULT_SETTINGS
    if (channel === 'devices:profiles') return LOCAL_DEVICE_PROFILES
    if (channel === 'theme:resolve') return { dark: false }
    if (channel === 'app:getInfo') return { systemLocale: 'en-US' }
    return undefined
  })
  await useApp.getState().init()
  expect(useApp.getState().fitSteps).toBe(local)
  const device = customProfile({
    id: 'custom-' + 'd'.repeat(32),
    name: 'Demo',
    baseId: 'nexus-5x',
    width: 421,
    height: 893,
    dpr: 2.625
  })
  events.get('devices:changed')!([...LOCAL_DEVICE_PROFILES, device])
  fit.resolve(remote)
  await vi.waitFor(() => expect(useApp.getState().fitSteps[402]).toBe(remote[402]))
  expect(useApp.getState().fitSteps[421]?.[99]?.[0]).toBe(421)
  expect(useApp.getState().deviceProfiles.at(-1)).toBe(device)
})

it.each([true, false])(
  'applies the initial panel once for a visible dock (%s)',
  async (showDevTools) => {
    vi.stubGlobal('navigator', { language: 'en-US' })
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
    const { useApp } = await import('../src/renderer/src/store/app')
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'settings:get')
        return { ...DEFAULT_SETTINGS, showDevTools, startupPanel: 'network' }
      if (channel === 'devices:profiles') return LOCAL_DEVICE_PROFILES
      if (channel === 'theme:resolve') return { dark: false }
      if (channel === 'app:getInfo') return { systemLocale: 'en-US' }
      return undefined
    })
    await useApp.getState().init()
    expect(useApp.getState().debugTab).toBe(showDevTools ? 'network' : 'devtools')
    useApp.setState({ debugTab: 'jsapi' })
    events.get('settings:changed')!({ ...DEFAULT_SETTINGS, startupPanel: 'console' })
    expect(useApp.getState().debugTab).toBe('jsapi')
  }
)

it.each([
  ['valid', 'valid'],
  ['malformed', 'malformed'],
  ['missing', 'missing'],
  ['valid', 'missing'],
  ['malformed', 'valid']
])('initializes the shell once with %s route IPC and %s auto fit IPC', async (mode, fitMode) => {
  vi.stubGlobal('navigator', { language: 'en-US' })
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  const { useApp } = await import('../src/renderer/src/store/app')
  const initial = useApp.getState().classifyJsapi
  const steps = useApp.getState().fitSteps
  const stepsCopy = structuredClone(steps)
  const search = useApp.getState().deviceSearch
  const searchCopy = structuredClone(search)
  const local = useApp.getState().feedback
  const snapshot = structuredClone(local)
  const updates = useApp.getState().locationUpdates
  const updatesCopy = structuredClone(updates)
  const connectivity = useApp.getState().connectivity
  const connections = structuredClone(connectivity)
  const presets = useApp.getState().limitPresets
  const speeds = structuredClone(presets)
  const accelerometer = useApp.getState().accelerometer
  const motionCopy = structuredClone(accelerometer)
  const compass = useApp.getState().compass
  const compassCopy = structuredClone(compass)
  const backlight = useApp.getState().backlight
  const lightCopy = structuredClone(backlight)
  let finish!: () => void
  const wait = new Promise<void>((resolve) => {
    finish = resolve
  })
  invoke.mockImplementation(async (channel: string) => {
    if (channel === 'settings:get') return DEFAULT_SETTINGS
    if (channel === 'devices:profiles') return LOCAL_DEVICE_PROFILES
    if (channel === 'devices:fitSteps') {
      if (fitMode === 'missing') throw new Error('unknown IPC channel')
      return fitMode === 'valid' ? stepsCopy : { ...stepsCopy, 1366: [] }
    }
    if (channel === 'devices:searchIndex') {
      if (mode === 'missing') throw new Error('unknown IPC channel')
      return mode === 'valid' ? searchCopy : searchCopy.slice(1)
    }
    if (channel === 'devices:backlight') {
      if (mode === 'missing') throw new Error('unknown IPC channel')
      return mode === 'valid' ? lightCopy : { ...lightCopy, gains: [1] }
    }
    if (channel === 'network:limitPresets') {
      if (mode === 'missing') throw new Error('unknown IPC channel')
      return mode === 'valid' ? speeds : { ...speeds, '4g': speeds['3g'] }
    }
    if (channel === 'network:connectivity') {
      if (mode === 'missing') throw new Error('unknown IPC channel')
      return mode === 'valid' ? connections : { ...connections, normal: connections.offline }
    }
    if (channel === 'devices:accelerometer') {
      if (mode === 'missing') throw new Error('unknown IPC channel')
      return mode === 'valid' ? motionCopy : { ...motionCopy, shake: [0] }
    }
    if (channel === 'devices:compass') {
      if (mode === 'missing') throw new Error('unknown IPC channel')
      return mode === 'valid' ? compassCopy : { ...compassCopy, turn: [] }
    }
    if (channel === 'jsapi:locationUpdates') {
      if (mode === 'missing') throw new Error('unknown ipc channel')
      return mode === 'valid' ? updatesCopy : { ...updatesCopy, intervalMs: 0 }
    }
    if (channel === 'jsapi:feedback') {
      if (mode === 'missing') throw new Error('unknown ipc channel jsapi:feedback')
      return mode === 'valid'
        ? snapshot
        : { ...snapshot, navigation: { ...snapshot.navigation, pc: {} } }
    }
    if (channel !== 'jsapi:routes') return {}
    await wait
    if (mode === 'missing') throw new Error('unknown ipc channel jsapi:routes')
    return mode === 'valid' ? structuredClone(LOCAL_JSAPI_ROUTES) : { main: [], shell: ['config'] }
  })
  const ready = Promise.all([useApp.getState().init(), useApp.getState().init()])
  expect(useApp.getState().ready).toBe(false)
  finish()
  await ready
  const state = useApp.getState()
  expect(state.ready).toBe(true)
  expect(state.fitSteps).toBe(fitMode === 'valid' ? stepsCopy : steps)
  expect(invoke.mock.calls.filter(([c]) => c === 'devices:fitSteps')).toEqual([
    ['devices:fitSteps']
  ])
  expect(state.deviceSearch).toBe(mode === 'valid' ? searchCopy : search)
  expect(invoke.mock.calls.filter(([c]) => c === 'devices:searchIndex')).toEqual([
    ['devices:searchIndex']
  ])
  expect(state.limitPresets).toBe(mode === 'valid' ? speeds : presets)
  expect(invoke.mock.calls.filter(([channel]) => channel === 'network:limitPresets')).toEqual([
    ['network:limitPresets']
  ])
  expect(state.connectivity).toBe(mode === 'valid' ? connections : connectivity)
  expect(invoke.mock.calls.filter(([channel]) => channel === 'network:connectivity')).toEqual([
    ['network:connectivity']
  ])
  expect(state.accelerometer).toBe(mode === 'valid' ? motionCopy : accelerometer)
  expect(state.classifyJsapi('enableAccelerometer')).toBe('shell')
  expect(invoke.mock.calls.filter(([channel]) => channel === 'devices:accelerometer')).toEqual([
    ['devices:accelerometer']
  ])
  expect(state.compass).toBe(mode === 'valid' ? compassCopy : compass)
  expect(state.backlight).toBe(mode === 'valid' ? lightCopy : backlight)
  expect(invoke.mock.calls.filter(([channel]) => channel === 'devices:backlight')).toHaveLength(1)
  expect(invoke.mock.calls.filter(([channel]) => channel === 'devices:compass')).toEqual([
    ['devices:compass']
  ])
  expect(state.locationUpdates).toBe(mode === 'valid' ? updatesCopy : updates)
  expect(invoke.mock.calls.filter(([channel]) => channel === 'jsapi:locationUpdates')).toEqual([
    ['jsapi:locationUpdates']
  ])
  expect(state.feedback).toBe(mode === 'valid' ? snapshot : local)
  expect(state.classifyJsapi('showLoading')).toBe('shell')
  expect(invoke.mock.calls.filter(([channel]) => channel === 'jsapi:feedback')).toEqual([
    ['jsapi:feedback']
  ])
  expect(state.classifyJsapi === initial).toBe(mode !== 'valid')
  expect(state.classifyJsapi('config')).toBe('main')
  expect(state.classifyJsapi('requestAuthCode')).toBe('main')
  expect(state.classifyJsapi('openSchema')).toBe('mock')
  expect(state.classifyJsapi('openSchema', 'offline', true, true, true, true, true, true)).toBe(
    'main'
  )
  expect(state.classifyJsapi('setNavigationInfo')).toBe('shell')
  expect(state.classifyJsapi('getSystemInfo')).toBe('main')
  expect(state.classifyJsapi('getNetworkType')).toBe('mock')
  expect(state.classifyJsapi('device.connection.getNetworkType', 'offline')).toBe('shell')
  expect(state.classifyJsapi('device.connection.getNetworkType')).toBe('mock')
  expect(state.classifyJsapi('requestAccess', 'offline', true, true, true)).toBe('main')
  expect(invoke.mock.calls.filter(([channel]) => channel === 'jsapi:routes')).toEqual([
    ['jsapi:routes']
  ])
})

it.each(['current', 'stale', 'missing'])(
  'keeps a device update during %s route prefetch and classifies synchronously after edits',
  async (mode) => {
    vi.stubGlobal('navigator', { language: 'en-US' })
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
    const { useApp } = await import('../src/renderer/src/store/app')
    const local = useApp.getState().classifyJsapi
    let finish!: () => void
    const loading = new Promise<void>((resolve) => {
      finish = resolve
    })
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'settings:get') return DEFAULT_SETTINGS
      if (channel === 'devices:profiles') return LOCAL_DEVICE_PROFILES
      if (channel === 'jsapi:mockTargets') return { revision: 0, ruleNumbers: [] }
      if (channel !== 'jsapi:routes') return {}
      await loading
      if (mode === 'missing') throw new Error('Method not found')
      return mode === 'stale'
        ? { ...LOCAL_JSAPI_ROUTES, realAuth: ['config'] }
        : structuredClone(LOCAL_JSAPI_ROUTES)
    })
    const ready = useApp.getState().init()
    const row = {
      id: 'custom-' + 'c'.repeat(32),
      name: 'QA',
      baseId: 'nexus-5x',
      width: 421,
      height: 893,
      dpr: 2.625
    }
    const publish = (width: number) => {
      const device = { ...row, width }
      events.get('devices:changed')!([...LOCAL_DEVICE_PROFILES, customProfile(device)])
      events.get('settings:changed')!({
        ...DEFAULT_SETTINGS,
        deviceId: device.id,
        customDevices: [device]
      })
    }
    const targets = { revision: 3, ruleNumbers: [2] }
    events.get('jsapi:mockTargetsChanged')!(targets)
    publish(421)
    expect(useApp.getState().ready).toBe(false)
    finish()
    await ready
    const classify = useApp.getState().classifyJsapi
    expect(classify === local).toBe(mode !== 'current')
    for (const width of [421, 448]) {
      if (width !== 421) publish(width)
      const state = useApp.getState()
      expect(state.settings.deviceId).toBe(row.id)
      expect(state.mockTargets).toEqual(targets)
      expect(state.deviceProfiles.at(-1)?.viewport).toEqual({ width, height: 829 })
      expect(state.deviceSearch.at(-1)?.tags).toContain(width + 'x893')
      expect(state.fitSteps[width]?.[99]?.[0]).toBe(width)
      expect(state.classifyJsapi).toBe(classify)
      const calls = invoke.mock.calls.length
      for (const method of ['config', 'requestAuthCode', 'requestAccess']) {
        expect(classify(method, 'offline', true, true, true, true, true)).toBe('main')
      }
      expect(classify('getNetworkType')).toBe('mock')
      expect(classify('getNetworkType', 'offline')).toBe('shell')
      expect(invoke).toHaveBeenCalledTimes(calls)
    }
    events.get('devices:changed')!(LOCAL_DEVICE_PROFILES)
    events.get('settings:changed')!(DEFAULT_SETTINGS)
    expect(useApp.getState().deviceSearch.some((d) => d.id === row.id)).toBe(false)
    expect(useApp.getState().classifyJsapi).toBe(classify)
    expect(invoke.mock.calls.filter(([channel]) => channel === 'jsapi:routes')).toEqual([
      ['jsapi:routes']
    ])
  }
)

it('keeps consent in front and restores only a still-open bookmark edit', async () => {
  vi.stubGlobal('navigator', { language: 'en-US' })
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  invoke.mockImplementation(async (channel: string) => {
    if (channel === 'settings:get') return DEFAULT_SETTINGS
    if (channel === 'devices:profiles') return LOCAL_DEVICE_PROFILES
    return {}
  })
  const { useApp } = await import('../src/renderer/src/store/app')
  await useApp.getState().init()
  const state = useApp.getState
  const bookmarkTarget = 'http://localhost:5173/'
  const show = events.get('jsapi:consent')!
  const close = events.get('jsapi:consentClosed')!
  const update = events.get('update:state')!
  useApp.setState({ bookmarkTarget, modal: 'bookmark' })
  state().openQuickActions()
  update({ status: 'available' })
  expect(state().modal).toBe('bookmark')
  state().openModal('about')
  update({ status: 'downloaded' })
  expect(state().modal).toBe('about')
  state().openModal(null)
  expect(state().modal).toBe('bookmark')
  show({ id: 'one' })
  state().openQuickActions()
  state().openModal('settings')
  state().openModal('update')
  expect(state().modal).toBe('consent')
  expect(invoke.mock.calls.some(([name]) => name === 'jsapi:consentDecision')).toBe(false)
  show({ id: 'two' })
  close({ id: 'one', reason: 'superseded' })
  state().finishConsent('one')
  expect(state().consent?.id).toBe('two')
  state().finishConsent('two')
  expect(state()).toMatchObject({ bookmarkTarget, modal: 'bookmark', consent: null })
  show({ id: 'three' })
  close({ id: 'three', reason: 'timeout' })
  expect(state().toast).toMatch(/timed out/i)
  expect(state().modal).toBe('bookmark')
  show({ id: 'four' })
  state().finishBookmark()
  expect(state()).toMatchObject({ bookmarkTarget: '', modal: 'consent' })
  close({ id: 'four', reason: 'cancelled' })
  expect(state()).toMatchObject({ modal: null, consent: null })
  state().openQuickActions()
  update({ status: 'available' })
  expect(state().modal).toBe('quick')
  state().openModal('preview')
  update({ status: 'available' })
  update({ status: 'downloaded' })
  expect(state().modal).toBe('preview')
  show({ id: 'from-search' })
  expect(state().modal).toBe('consent')
  expect(invoke.mock.calls.some(([name]) => name === 'jsapi:consentDecision')).toBe(false)
  close({ id: 'from-search', reason: 'timeout' })
  expect(state().modal).toBe(null)
  update({ status: 'available' })
  expect(state().modal).toBe('update')
})

it('loads the workspace and applies unrelated settings without waiting for the MCP listener', async () => {
  vi.stubGlobal('navigator', { language: 'en-US' })
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  const { useApp } = await import('../src/renderer/src/store/app')
  const stalled = Promise.withResolvers<unknown>()
  invoke.mockImplementation(async (channel: string) => {
    if (channel === 'mcp:getStatus') return stalled.promise
    if (channel === 'settings:get') return DEFAULT_SETTINGS
    if (channel === 'devices:profiles') return LOCAL_DEVICE_PROFILES
    if (channel === 'jsapi:routes') return LOCAL_JSAPI_ROUTES
    return {}
  })
  const init = useApp.getState().init()
  await new Promise((resolve) => setImmediate(resolve))
  const firstPaint = useApp.getState().ready
  stalled.resolve({ running: false, url: null })
  await init
  events.get('settings:changed')!({ ...DEFAULT_SETTINGS, theme: 'dark' })
  expect(firstPaint).toBe(true)
  expect(invoke).not.toHaveBeenCalledWith('mcp:getStatus')
  expect(useApp.getState().settings.theme).toBe('dark')
})
