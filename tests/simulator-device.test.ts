import { afterEach, expect, it, vi } from 'vitest'
import { customProfile, type CustomDevice } from '../src/shared/custom-devices'
import { LOCAL_DEVICE_PROFILES, findDeviceProfile } from '../src/shared/devices'
import {
  canManageSite,
  canPreview,
  prepareInitialDock,
  simulatorActions,
  useSimulator
} from '../src/renderer/src/store/simulator'

const { getState, invoke, afterLayout } = vi.hoisted(() => ({
  getState: vi.fn(),
  invoke: vi.fn(),
  afterLayout: vi.fn()
}))
vi.mock('@/store/app', () => ({ useApp: { getState } }))
vi.mock('@/lib/bridge', () => ({ invoke }))
vi.mock('@/lib/layout', () => ({ afterLayout }))

afterEach(() => {
  vi.useRealTimers()
  useSimulator.getState().setWebview(null, null)
  useSimulator.getState().resetPage()
  vi.restoreAllMocks()
  vi.resetAllMocks()
})

it('requires a reading from the same document and ignores OS hide, duplicate clicks and stale completions', async () => {
  vi.useFakeTimers()
  const sim = useSimulator.getState()
  sim.setWebview({} as never, 2)
  const initial = { documentId: 'page', hidden: false, pending: false }
  useSimulator.setState({ visibility: initial })
  const current = () => useSimulator.getState().visibility
  simulatorActions.observeVisibility('page', true)
  expect(current()).toBe(initial)
  invoke.mockResolvedValue(true)
  simulatorActions.toggleVisibility()
  simulatorActions.toggleVisibility()
  expect(invoke).toHaveBeenCalledExactlyOnceWith('guest:visibility', 2, 'page', true)
  simulatorActions.observeVisibility('old', true)
  expect(current()).toMatchObject({ hidden: false, pending: true })
  simulatorActions.observeVisibility('page', true)
  sim.resetPage()
  expect(current()).toMatchObject({ hidden: true, pending: false })
  simulatorActions.observeVisibility('page', false)
  expect(current()).toEqual(initial)
  simulatorActions.toggleVisibility()
  sim.setWebview(null, null)
  await vi.advanceTimersByTimeAsync(3000)
  expect(current()).toBeNull()
  expect(invoke).toHaveBeenCalledTimes(2)
})

it('recovers from an unavailable or silently ignored visibility notification', async () => {
  vi.useFakeTimers()
  const showToast = vi.fn()
  getState.mockReturnValue({ lang: 'en-US', showToast })
  useSimulator.getState().setWebview({} as never, 2)
  const initial = { documentId: 'page', hidden: false, pending: false }
  useSimulator.setState({ visibility: initial })
  invoke.mockResolvedValueOnce(false).mockResolvedValue(true)
  simulatorActions.toggleVisibility()
  await vi.advanceTimersByTimeAsync(0)
  expect(useSimulator.getState().visibility).toEqual(initial)
  simulatorActions.toggleVisibility()
  await vi.advanceTimersByTimeAsync(2600)
  expect(useSimulator.getState().visibility).toEqual(initial)
  expect(invoke).toHaveBeenLastCalledWith('guest:visibility', 2, 'page', false)
  expect(showToast).toHaveBeenCalledTimes(2)
  simulatorActions.toggleVisibility()
  simulatorActions.observeVisibility('page', true)
  simulatorActions.close()
  expect(useSimulator.getState().visibility).toBeNull()
  expect(invoke.mock.calls.slice(-2)[0]).toEqual(['guest:visibility', 2, 'page', false])
})

it('keeps workbench history boundaries separate from the JSAPI back action', () => {
  invoke.mockResolvedValueOnce(undefined)
  const view = {
    isConnected: true,
    canGoBack: vi.fn(() => false),
    canGoForward: vi.fn(() => false),
    goBack: vi.fn(),
    goForward: vi.fn()
  }
  const sim = useSimulator.getState()
  sim.setWebview(view as never, 1)
  sim.patch({ canGoBack: true, canGoForward: true })
  expect(simulatorActions.traverseHistory('back')).toBe(false)
  expect(simulatorActions.traverseHistory('forward')).toBe(false)
  expect(useSimulator.getState().closed).toBe(false)
  view.canGoForward.mockReturnValue(true)
  expect(simulatorActions.traverseHistory('forward')).toBe(true)
  expect(view.goForward).toHaveBeenCalledOnce()
  simulatorActions.goBack()
  expect(useSimulator.getState().closed).toBe(true)
  expect(invoke).toHaveBeenCalledExactlyOnceWith('guest:orientation', 1, { kind: 'reset' })
  expect(view.goBack).not.toHaveBeenCalled()
  view.isConnected = false
  expect(simulatorActions.traverseHistory('forward')).toBe(false)
  sim.setWebview(null, null)
  expect(useSimulator.getState()).toMatchObject({ canGoBack: false, canGoForward: false })
})

it('settles queued prompts and sheets exactly once and rejects late dialogs after close', () => {
  const sim = useSimulator.getState()
  const prompt = vi.fn()
  const menu = vi.fn()
  const late = vi.fn()
  const shared = { title: '', message: '', buttons: ['One'] }
  sim.pushDialog({ ...shared, type: 'prompt', resolve: prompt })
  sim.pushDialog({ ...shared, type: 'sheet', resolve: menu })
  sim.setToast({ text: 'Wait', icon: 'loading', duration: null })
  expect(useSimulator.getState().dialogs.map((d) => d.type)).toEqual(['prompt', 'sheet'])
  simulatorActions.close()
  sim.pushDialog({ ...shared, type: 'alert', resolve: late })
  sim.clearOverlays()
  expect(useSimulator.getState()).toMatchObject({ dialogs: [], toast: null, closed: true })
  for (const callback of [prompt, menu, late]) {
    expect(callback).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ cancel: true }))
  }
})

it('dismisses only the pending leave question when a SPA changes the route', () => {
  const question = vi.fn()
  const alert = vi.fn()
  const shared = { title: '', message: '', buttons: [] }
  const sim = useSimulator.getState()
  sim.pushDialog({ ...shared, type: 'leave', resolve: question })
  sim.pushDialog({ ...shared, type: 'alert', resolve: alert })
  simulatorActions.dismissLeavePrompt()
  simulatorActions.dismissLeavePrompt()
  expect(question).toHaveBeenCalledExactlyOnceWith({ buttonIndex: 0, cancel: true })
  expect(alert).not.toHaveBeenCalled()
  expect(useSimulator.getState().dialogs.map((d) => d.type)).toEqual(['alert'])
})

it('waits for the accepted address without granting site access or replaying old links', async () => {
  const link = { revision: 3, url: 'https://example.org/from-app' }
  const edit = { revision: 3, url: 'https://example.org/typed' }
  const { queueAddress, trackSubmission, prepareStartup, takeQueuedAddress } = simulatorActions
  invoke.mockResolvedValueOnce(link)
  expect(queueAddress(link)).toBe(true)
  let finish!: () => void
  trackSubmission(
    new Promise<void>((resolve) => {
      finish = resolve
    }).then(() => {
      queueAddress(edit, 'edit')
    })
  )
  const ready = prepareStartup(17)
  expect(invoke).not.toHaveBeenCalled()
  finish()
  await ready
  expect(invoke).toHaveBeenCalledExactlyOnceWith('guest:startupLink', 17)
  expect(useSimulator.getState().firstRequest).toBeNull()
  expect(canManageSite(useSimulator.getState())).toBe(false)
  expect(canPreview(useSimulator.getState())).toBe(false)
  expect(takeQueuedAddress()).toEqual({ ...edit, source: 'edit' })
  expect(takeQueuedAddress()).toBeNull()
  useSimulator.getState().setWebview({} as never, 17)
  expect(queueAddress(link)).toBe(false)
})

it('gives a newer link priority over a late address check and ignores missing targets', async () => {
  const { queueAddress, prepareStartup, takeQueuedAddress } = simulatorActions
  const latest = { revision: 7, url: 'https://example.org/new' }
  invoke.mockResolvedValueOnce(latest)
  await prepareStartup(19)
  expect(queueAddress({ revision: 6, url: 'https://example.org/old' }, 'edit')).toBe(false)
  expect(queueAddress({ revision: 8, url: null })).toBe(false)
  expect(takeQueuedAddress()).toEqual({ ...latest, source: 'link' })
})

it('allows stopping a queued link without replaying it or the previous URL after proxy recovery', async () => {
  const { queueAddress, prepareStartup, stop, takeQueuedAddress } = simulatorActions
  const link = { revision: 4, url: 'https://example.org/queued' }
  const saved = 'https://example.org/last'
  expect(queueAddress(link)).toBe(true)
  stop()
  expect(useSimulator.getState().queuedAddress).toBeNull()
  useSimulator.getState().setWebview(null, null)
  invoke.mockResolvedValueOnce(link)
  await prepareStartup(14)
  expect(takeQueuedAddress(saved)).toBeNull()
  expect(takeQueuedAddress(saved)).toEqual({ url: saved })
  expect(invoke).toHaveBeenCalledExactlyOnceWith('guest:startupLink', 14)
})

it('accepts manual resubmission and newer links after cancelling, ignoring delayed notices', () => {
  const { queueAddress, stop, takeQueuedAddress } = simulatorActions
  const link = { revision: 6, url: 'https://example.org/open' }
  expect(queueAddress(link, 'edit')).toBe(true)
  stop()
  expect(queueAddress({ ...link, revision: 5 }, 'edit')).toBe(false)
  expect(queueAddress(link)).toBe(false)
  expect(queueAddress(link, 'edit')).toBe(true)
  stop()
  expect(queueAddress({ ...link, revision: 7 })).toBe(true)
  expect(takeQueuedAddress()).toEqual({ ...link, revision: 7, source: 'link' })
})

it('keeps page-owned UI until a navigation actually replaces its document', async () => {
  const { webview } = setup()
  const sim = useSimulator.getState()
  sim.setNavBar({ title: 'Keep', menu: [{ text: 'Action' }] })
  invoke.mockResolvedValueOnce('loaded').mockResolvedValueOnce('aborted')
  await simulatorActions.loadUrlAndWait('https://example.org/app#route')
  expect(webview.loadURL).not.toHaveBeenCalled()
  await expect(simulatorActions.loadUrlAndWait('https://example.org/other')).rejects.toThrow(
    'ERR_ABORTED'
  )
  expect(useSimulator.getState().navBar).toMatchObject({
    title: 'Keep',
    menu: [{ text: 'Action' }]
  })
})

it('shows only the live device wait and stops it without affecting the guest or granting site privileges', () => {
  const webview = { stop: vi.fn() }
  const sim = useSimulator.getState()
  sim.setWebview(webview as never, 17)
  const event = { id: 17, order: 2, url: 'https://example.org/' }
  simulatorActions.observeWaiting(event)
  simulatorActions.observeWaiting({ ...event, order: 1, url: null })
  simulatorActions.observeWaiting({ ...event, id: 18, url: 'https://old.test' })
  expect(useSimulator.getState().waitingNavigation).toEqual(event)
  expect(canManageSite(useSimulator.getState())).toBe(false)
  expect(canPreview(useSimulator.getState())).toBe(false)
  invoke.mockResolvedValueOnce(undefined)
  simulatorActions.stop()
  expect(invoke).toHaveBeenCalledExactlyOnceWith('guest:cancelNavigation', 17, 2)
  expect(webview.stop).not.toHaveBeenCalled()
  simulatorActions.observeWaiting({ ...event, url: null })
  expect(useSimulator.getState().waitingNavigation).toBeNull()
  simulatorActions.observeWaiting(event)
  sim.setWebview(webview as never, 18)
  expect(useSimulator.getState().waitingNavigation).toBeNull()
})

it('retries an uncommitted first request without giving it site privileges or reusing it after replacement', () => {
  const webview = { loadURL: vi.fn(), reload: vi.fn() }
  const sim = useSimulator.getState()
  sim.setWebview(webview as never, 17)
  const firstRequest = 'http://127.0.0.1:5173/one?mode=two#draft'
  sim.patch({ url: 'about:blank', firstRequest })
  simulatorActions.reload()
  expect(invoke).toHaveBeenCalledExactlyOnceWith('guest:loadPage', 17, firstRequest)
  expect(webview.loadURL).not.toHaveBeenCalled()
  expect(useSimulator.getState().url).toBe('about:blank')
  expect(webview.reload).not.toHaveBeenCalled()
  sim.setWebview(webview as never, 18)
  expect(useSimulator.getState().firstRequest).toBeNull()
  simulatorActions.reload()
  expect(webview.reload).toHaveBeenCalledOnce()
  sim.patch({ url: '' })
})

it('preserves prompts on interrupted reloads and covers closed pages until commit', () => {
  const webview = {
    reload: vi.fn(),
    reloadIgnoringCache: vi.fn(),
    stop: vi.fn(),
    getURL: () => 'https://example.test/page'
  }
  const sim = useSimulator.getState()
  sim.setWebview(webview as never, 17)
  sim.setNavBar({ title: 'Keep' })
  const resolve = vi.fn()
  sim.pushDialog({ type: 'prompt', title: 'Ask', message: '', buttons: [], resolve })
  simulatorActions.reload()
  simulatorActions.reload(true)
  simulatorActions.stop()
  expect(webview.stop).not.toHaveBeenCalled()
  sim.patch({ loading: true })
  simulatorActions.stop()
  sim.patch({ loading: false })
  expect(webview.reload).toHaveBeenCalledOnce()
  expect(webview.reloadIgnoringCache).toHaveBeenCalledOnce()
  expect(webview.stop).toHaveBeenCalledOnce()
  expect(useSimulator.getState().navBar.title).toBe('Keep')
  expect(resolve).not.toHaveBeenCalled()
  sim.resetPage()
  expect(resolve).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ cancel: true }))
  sim.patch({ closed: true, url: webview.getURL() })
  simulatorActions.reload()
  expect(webview.reload).toHaveBeenCalledTimes(2)
  expect(useSimulator.getState().closed).toBe(true)
  sim.patch({ loading: true })
  simulatorActions.stop()
  sim.patch({ loading: false })
  expect(useSimulator.getState().closed).toBe(true)
  simulatorActions.reload(true)
  expect(webview.reloadIgnoringCache).toHaveBeenCalledTimes(2)
  expect(useSimulator.getState().closed).toBe(true)
  sim.resetPage(webview.getURL())
  expect(useSimulator.getState().closed).toBe(false)
})

it('shares the dock preparation across retries and bounds the wait with no frontend', async () => {
  vi.useFakeTimers()
  try {
    const ready = prepareInitialDock(15)
    expect(useSimulator.getState().webContentsId).toBeNull()
    expect(prepareInitialDock(15)).toBe(ready)
    useSimulator.getState().preparingDock!.done()
    await ready
    expect(prepareInitialDock(15)).toBe(ready)
    expect(vi.getTimerCount()).toBe(0)
    useSimulator.getState().setWebview(null, null)
    const reopened = prepareInitialDock(15)
    expect(reopened).not.toBe(ready)
    await vi.advanceTimersByTimeAsync(3200)
    await reopened
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})

function setup() {
  const deviceProfiles = structuredClone(LOCAL_DEVICE_PROFILES)
  const settings = { deviceId: 'iphone-17-pro', pcViewport: { width: 801, height: 590 } }
  const app = {
    settings,
    lang: 'zh-CN',
    deviceProfiles,
    showToast: vi.fn(),
    setSetting: vi.fn(async (_key, id) => {
      settings.deviceId = id
    })
  }
  getState.mockImplementation(() => ({ ...app }))
  useSimulator.getState().patch({ url: 'https://example.org/' })
  const webview = { setUserAgent: vi.fn(), loadURL: vi.fn() }
  useSimulator.getState().setWebview(webview as never, 17)
  return { app, webview }
}

it('uses the selected profile and restores the previous viewport with the current language on CDP failure', async () => {
  const { app, webview } = setup()
  const previous = findDeviceProfile(app.deviceProfiles, app.settings.deviceId)
  const next = findDeviceProfile(app.deviceProfiles, 'nexus-5x')
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  invoke.mockRejectedValueOnce(new Error('CDP detached')).mockResolvedValueOnce(undefined)
  afterLayout.mockResolvedValueOnce(undefined).mockImplementationOnce(() => {
    app.lang = 'en-US'
  })
  await simulatorActions.changeDevice('nexus-5x', 'change-1')
  expect(webview.setUserAgent.mock.calls).toEqual([
    [next.userAgents['zh-CN']],
    [previous.userAgents['en-US']]
  ])
  expect(invoke).toHaveBeenCalledTimes(2)
  expect(invoke.mock.calls[0]![1].viewport).toBe(next.viewport)
  expect(invoke.mock.calls[1]![1].viewport).toBe(previous.viewport)
  expect(invoke.mock.calls[1]![1]).toMatchObject({ deviceId: 'iphone-17-pro', reload: true })
  expect(app.settings.deviceId).toBe('iphone-17-pro')
  expect(webview.loadURL).not.toHaveBeenCalled()
})

it('rolls back both the stored custom row and the applied guest for a same-id edit', async () => {
  const { app, webview } = setup()
  const old = {
    id: 'custom-' + 'a'.repeat(32),
    baseId: 'iphone-13',
    name: 'QA',
    width: 407,
    height: 899,
    dpr: 2.75
  }
  const next = { ...old, baseId: 'nexus-5x', width: 421 }
  let state = { deviceId: old.id, customDevices: [old] }
  const setPreferences = vi.fn(
    async (patch: { deviceId: string; customDevices: CustomDevice[] }) => {
      state = patch
    }
  )
  getState.mockImplementation(() => ({
    ...app,
    settings: state,
    setPreferences,
    deviceProfiles: [...app.deviceProfiles, ...state.customDevices.map(customProfile)]
  }))
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  invoke.mockRejectedValueOnce(new Error('CDP detached')).mockResolvedValueOnce(undefined)
  expect(await simulatorActions.changeDevice(old.id, undefined, [next])).toBe(false)
  expect(setPreferences.mock.calls.map(([p]) => p.customDevices)).toEqual([[next], [old]])
  expect(webview.setUserAgent.mock.calls).toEqual(
    [next, old].map((row) => [customProfile(row).userAgents['zh-CN']])
  )
  expect(invoke.mock.calls.map(([, p]) => p.viewport)).toEqual([
    customProfile(next).viewport,
    customProfile(old).viewport
  ])
  expect(state).toEqual({ deviceId: old.id, customDevices: [old] })
  expect(webview.loadURL).not.toHaveBeenCalled()
})

it('keeps the live PC viewport and sets its UA before the correlated reload', async () => {
  const { app, webview } = setup()
  await simulatorActions.changeDevice('pc-windows', 'pc-1')
  expect(webview.setUserAgent).toHaveBeenCalledBefore(invoke)
  expect(webview.setUserAgent).toHaveBeenCalledWith(expect.stringContaining('Windows NT'))
  expect(invoke).toHaveBeenCalledExactlyOnceWith('guest:setDevice', {
    deviceId: 'pc-windows',
    webContentsId: 17,
    viewport: app.settings.pcViewport,
    reload: true,
    requestId: 'pc-1'
  })
})

it('reports a failed network change once even if the limits editor closed while waiting', async () => {
  const showToast = vi.fn()
  getState.mockReturnValue({ lang: 'en-US', showToast })
  useSimulator.getState().setWebview({} as never, 2)
  useSimulator.setState({ closed: false })
  const result = Promise.withResolvers<boolean>()
  invoke.mockResolvedValueOnce(false).mockReturnValueOnce(result.promise)
  const displayError = vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(false)
  expect(await simulatorActions.setNetworkProfile('3g', displayError)).toBe(false)
  expect(showToast).not.toHaveBeenCalled()
  const next = simulatorActions.setNetworkProfile('4g', displayError)
  result.resolve(false)
  expect(await next).toBe(false)
  expect(displayError).toHaveBeenCalledTimes(2)
  expect(showToast).toHaveBeenCalledOnce()
  invoke.mockResolvedValueOnce(false)
  const cancelled = simulatorActions.setNetworkProfile('offline', displayError)
  useSimulator.setState({ changingNetwork: null })
  expect(await cancelled).toBe(false)
  expect(displayError).toHaveBeenCalledTimes(2)
  expect(showToast).toHaveBeenCalledOnce()
})
