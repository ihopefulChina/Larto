import { afterEach, expect, it, vi } from 'vitest'
import { LOCAL_DEVICE_PROFILES, findDeviceProfile } from '../src/shared/devices'
import { simulatorActions, useSimulator } from '../src/renderer/src/store/simulator'

const { getState, invoke, afterLayout } = vi.hoisted(() => ({
  getState: vi.fn(),
  invoke: vi.fn(),
  afterLayout: vi.fn()
}))
vi.mock('@/store/app', () => ({ useApp: { getState } }))
vi.mock('@/lib/bridge', () => ({ invoke }))
vi.mock('@/lib/layout', () => ({ afterLayout }))

afterEach(() => {
  useSimulator.getState().setWebview(null, null)
  vi.restoreAllMocks()
  vi.resetAllMocks()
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
