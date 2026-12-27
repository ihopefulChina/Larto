import { EventEmitter } from 'node:events'
import { runInNewContext } from 'node:vm'
import type { BrowserWindow, WebContents } from 'electron'
import { expect, it, vi } from 'vitest'
import { DevToolsDock } from '../src/main/devtools-dock'
import {
  INSPECT_HOOK_JS,
  INSPECT_MARK,
  NETWORK_READY,
  STOP_INSPECT_JS
} from '../src/main/devtools-frontend'
import { guestManager } from '../src/main/guest'
import { localLanguages } from '../src/main/languages'
import { BrowserLocation } from '../src/main/browser-location'

const fromId = vi.hoisted(() => vi.fn())
vi.mock('../src/main/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() })
}))
function hostView() {
  const children: unknown[] = []
  return {
    children,
    addChildView: vi.fn((child: unknown) => children.push(child)),
    removeChildView: vi.fn((child: unknown) => {
      const index = children.indexOf(child)
      if (index >= 0) children.splice(index, 1)
    })
  }
}
const windows: Popup[] = []
class Popup extends EventEmitter {
  contentView = hostView()
  destroyed = false
  minimized = false
  show = vi.fn()
  showInactive = vi.fn()
  hide = vi.fn()
  focus = vi.fn()
  restore = vi.fn(() => {
    this.minimized = false
  })
  getNormalBounds = vi.fn(() => ({ x: 72, y: 58, width: 620, height: 425 }))
  getContentBounds = vi.fn(() => ({ width: 960, height: 760 }))
  isDestroyed = () => this.destroyed
  isMinimized = () => this.minimized
  constructor() {
    super()
    windows.push(this)
  }
  destroy() {
    this.destroyed = true
    this.emit('closed')
  }
}

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
  get BaseWindow() {
    return Popup
  },
  screen: { getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1280, height: 900 } }) },
  nativeTheme: { on: vi.fn(), shouldUseDarkColors: false },
  webContents: { fromId },
  WebContentsView: class {
    webContents = Object.assign(new EventEmitter(), {
      isDestroyed: () => false,
      close: vi.fn(),
      focus: vi.fn(),
      mainFrame: { executeJavaScript: vi.fn().mockResolvedValue(undefined) },
      insertCSS: vi.fn().mockResolvedValue('test'),
      getURL: () => 'devtools://devtools/bundled/devtools_app.html',
      setBackgroundThrottling: vi.fn(),
      executeJavaScript: vi.fn().mockResolvedValue(undefined)
    })
    visible = true
    getVisible() {
      return this.visible
    }
    getBounds() {
      return { x: 0, y: 0, width: 640, height: 400 }
    }
    setVisible = vi.fn((visible: boolean) => {
      this.visible = visible
    })
    setBounds = vi.fn()
    setBackgroundColor() {}
  }
}))

async function openInspector() {
  const guest = Object.assign(new EventEmitter(), {
    id: 61,
    isDestroyed: () => false,
    closeDevTools: vi.fn(),
    setDevToolsWebContents: vi.fn(),
    openDevTools: vi.fn()
  }) as unknown as WebContents
  const win = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    getBounds: () => ({ x: 0, y: 0, width: 1024, height: 768 }),
    contentView: hostView()
  }) as unknown as BrowserWindow
  fromId.mockReturnValue(guest)
  const dock = new DevToolsDock()
  await dock.open(win, guest.id, { x: 0, y: 0, width: 640, height: 400 })
  const view = (win.contentView.addChildView as ReturnType<typeof vi.fn>).mock.calls[0]![0]
  return { guest, win, dock, view }
}

it('moves one inspector, ignores stale windows and restores the latest dock geometry', async () => {
  const { win, dock, guest, view } = await openInspector()
  guest.emit('devtools-opened')
  const place = vi.fn()
  dock.on('placement', place)
  expect(await dock.move(guest.id + 1, 'detach')).toBe(false)
  expect(await dock.move(guest.id, 'focus')).toBe(false)
  expect(await dock.move(guest.id, 'detach')).toBe(true)
  const popup = windows.at(-1)!
  expect(popup.contentView.children).toEqual([view])
  expect(win.contentView.children).toHaveLength(0)
  popup.minimized = true
  expect(await dock.move(guest.id, 'focus')).toBe(true)
  expect(popup.restore).toHaveBeenCalledOnce()
  popup.getContentBounds.mockReturnValue({ width: 540, height: 400 })
  popup.emit('resize')
  const next = { x: 320, y: 30, width: 860, height: 570 }
  dock.setBounds(next, false, true)
  expect(view.setBounds).toHaveBeenLastCalledWith({ x: 0, y: 0, width: 540, height: 400 })
  expect(view.setVisible).toHaveBeenLastCalledWith(true)
  view.webContents.emit('console-message', { message: INSPECT_MARK + 'on' })
  expect(view.webContents.executeJavaScript).not.toHaveBeenCalled()
  dock.setBounds(next, true, false)
  popup.emit('close')
  expect(view.setBounds).toHaveBeenLastCalledWith(next)
  expect(win.contentView.children).toEqual([view])
  expect(view.webContents.setBackgroundThrottling.mock.calls).toEqual([[false], [true]])
  await dock.move(guest.id, 'detach')
  const second = windows.at(-1)!
  popup.destroy()
  expect(dock.detached).toBe(true)
  expect(await dock.move(guest.id, 'dock')).toBe(true)
  expect(second.destroyed).toBe(true)
  expect(place.mock.calls).toEqual([
    [61, true],
    [61, false],
    [61, true],
    [61, false]
  ])
  expect(guest.openDevTools).toHaveBeenCalledOnce()
  expect(view.webContents.close).not.toHaveBeenCalled()
  dock.close()
})

it.each(['guest', 'window'])(
  'disposes both native windows on %s teardown without reattaching',
  async (reason) => {
    const { win, dock, guest, view } = await openInspector()
    guest.emit('devtools-opened')
    await dock.move(guest.id, 'detach')
    const popup = windows.at(-1)!
    if (reason === 'guest') guest.emit('destroyed')
    else win.emit('closed')
    expect(dock.isOpen).toBe(false)
    expect(popup.destroyed).toBe(true)
    expect(win.contentView.children).toHaveLength(0)
    expect(view.webContents.close).toHaveBeenCalledOnce()
  }
)

it('parks the existing frontend when hiding a detached inspector during network simulation', async () => {
  const { win, dock, guest, view } = await openInspector()
  guest.emit('devtools-opened')
  view.webContents.emit('console-message', { message: NETWORK_READY })
  expect(await dock.holdNetwork(win, guest)).toBe(true)
  await dock.move(guest.id, 'detach')
  const popup = windows.at(-1)!
  dock.close()
  expect(popup.destroyed).toBe(true)
  expect(win.contentView.children).toEqual([view])
  expect(view.setVisible).toHaveBeenLastCalledWith(false)
  expect(await dock.move(guest.id, 'detach')).toBe(false)
  expect(view.webContents.close).not.toHaveBeenCalled()
  dock.releaseNetwork(guest)
  expect(view.webContents.close).toHaveBeenCalledOnce()
})

it('does not interrupt inspection under a popover, but rejects late selection from a hidden tab', async () => {
  const { dock, view } = await openInspector()
  const change = vi.fn()
  dock.on('inspect-mode', change)
  const select = () => view.webContents.emit('console-message', { message: INSPECT_MARK + 'on' })
  const bounds = { x: 0, y: 0, width: 640, height: 400 }
  select()
  dock.setBounds(bounds, false, false)
  expect(change.mock.calls).toEqual([[true]])
  expect(view.webContents.executeJavaScript).not.toHaveBeenCalled()
  dock.setBounds(bounds, false, true)
  dock.setBounds(bounds, false, true)
  expect(change.mock.calls).toEqual([[true]])
  expect(view.webContents.executeJavaScript).toHaveBeenCalledTimes(1)
  view.webContents.emit('console-message', { message: INSPECT_MARK + 'off' })
  select()
  expect(change.mock.calls).toEqual([[true], [false]])
  expect(view.webContents.executeJavaScript).toHaveBeenCalledTimes(2)
  expect(view.webContents.executeJavaScript).toHaveBeenLastCalledWith(STOP_INSPECT_JS)
})

it('restores input once if the action is already off, ignoring a stale completion after re-entry', async () => {
  const { dock, view } = await openInspector()
  const change = vi.fn()
  dock.on('inspect-mode', change)
  const bounds = { x: 0, y: 0, width: 640, height: 400 }
  const signal = (state: string) =>
    view.webContents.emit('console-message', { message: INSPECT_MARK + state })
  signal('on')
  dock.setBounds(bounds, false, true)
  signal('off')
  dock.setBounds(bounds, true, false)
  signal('on')
  await new Promise((resolve) => setImmediate(resolve))
  expect(change.mock.calls).toEqual([[true], [false], [true]])
  dock.setBounds(bounds, false, true)
  await new Promise((resolve) => setImmediate(resolve))
  expect(change.mock.calls).toEqual([[true], [false], [true], [false]])
})

it('arms the network hook on the bundled frontend before load, with a safe second try', async () => {
  const { dock, guest, view } = await openInspector()
  const front = view.webContents
  const send = vi.fn(() => 42)
  const info = vi.fn((message) => front.emit('console-message', { message }))
  const context = {
    InspectorFrontendHost: {} as { sendMessageToBackend?: (message: string) => number },
    console: { info }
  }
  front.mainFrame.executeJavaScript.mockImplementation(async (script: string) =>
    runInNewContext(script, context)
  )
  front.emit('did-navigate', {}, 'https://example.org/')
  expect(front.mainFrame.executeJavaScript).not.toHaveBeenCalled()
  front.emit('did-navigate', {}, front.getURL())
  expect(front.mainFrame.executeJavaScript).toHaveBeenCalledWith(INSPECT_HOOK_JS)
  expect(context.InspectorFrontendHost.sendMessageToBackend).toBeUndefined()
  context.InspectorFrontendHost.sendMessageToBackend = send
  front.executeJavaScript.mockImplementation(async (script: string) =>
    runInNewContext(script, context)
  )
  front.emit('did-finish-load')
  runInNewContext(INSPECT_HOOK_JS, context)
  const message = JSON.stringify({ method: 'Network.overrideNetworkState' })
  expect(context.InspectorFrontendHost.sendMessageToBackend(message)).toBe(42)
  context.InspectorFrontendHost.sendMessageToBackend(message)
  expect(send).toHaveBeenCalledTimes(2)
  expect(info).toHaveBeenCalledExactlyOnceWith(NETWORK_READY)
  expect(await dock.networkInitialization(guest)).toBe(true)
  expect(dock.state.targetOpen).toBe(false)
  guest.emit('devtools-opened')
  expect(dock.state.visible).toBe(true)
  dock.close()
})

it('captures network defaults even when the load callback is late', async () => {
  const { dock, guest, view } = await openInspector()
  const front = view.webContents
  const host = { sendMessageToBackend: vi.fn() }
  const info = vi.fn((message) => front.emit('console-message', { message }))
  const context = { InspectorFrontendHost: host, console: { info } }
  front.mainFrame.executeJavaScript.mockImplementation(async (script: string) =>
    runInNewContext(script, context)
  )
  front.emit('did-navigate', {}, front.getURL())
  host.sendMessageToBackend(JSON.stringify({ method: 'Network.overrideNetworkState' }))
  expect(info).toHaveBeenCalledExactlyOnceWith(NETWORK_READY)
  expect(await dock.networkInitialization(guest)).toBe(true)
  dock.close()
})

it('marks a reloading inspector disconnected and lets the user retry before it finishes', async () => {
  const { dock, guest, view, win } = await openInspector()
  const front = view.webContents
  front.emit('did-navigate', {}, front.getURL())
  front.emit('did-finish-load')
  guest.emit('devtools-opened')
  front.emit('console-message', { message: NETWORK_READY })
  const phases = vi.fn()
  dock.on('frontend', phases)
  front.emit('did-navigate', {}, front.getURL())
  expect(dock.state.targetOpen).toBe(false)
  expect(dock.state.visible).toBe(false)
  expect(phases).toHaveBeenLastCalledWith(guest.id, 'loading')
  const pending = dock.networkInitialization(guest)
  await dock.open(win, guest.id, view.getBounds(), true)
  expect(await pending).toBe(false)
  expect(dock.webContents).not.toBe(front)
  expect(guest.openDevTools).toHaveBeenCalledTimes(2)
  guest.emit('devtools-opened')
  expect(dock.state.visible).toBe(true)
  dock.close()
})

it.each([false, true])(
  'drops pending placement when the inspector reloads, even if already reconnected (%s)',
  async (connected) => {
    const { dock, guest, view } = await openInspector()
    const front = view.webContents
    const commit = () => front.emit('did-navigate', {}, front.getURL())
    commit()
    front.emit('did-finish-load')
    guest.emit('devtools-opened')
    const gate = Promise.withResolvers<unknown>()
    const request = vi.fn().mockReturnValue(gate.promise)
    const before = windows.length
    const placement = vi.fn()
    dock.on('placement', placement)
    const moving = dock.move(guest.id, 'detach', { request })
    expect(request).toHaveBeenCalledOnce()
    commit()
    if (connected) {
      front.emit('did-finish-load')
      await new Promise((resolve) => setImmediate(resolve))
    }
    expect(dock.state.targetOpen).toBe(connected)
    gate.resolve(undefined)
    expect(await moving).toBe(false)
    expect(windows).toHaveLength(before)
    expect(placement).not.toHaveBeenCalled()
    expect(await dock.move(guest.id, 'detach')).toBe(connected)
    dock.close()
  }
)

it('only focuses a connected inspector and keeps a reloading popup hidden', async () => {
  const { dock, guest, view } = await openInspector()
  const front = view.webContents
  const request = vi.fn()
  expect(await dock.move(guest.id, 'detach', { request })).toBe(false)
  expect(request).not.toHaveBeenCalled()
  front.emit('did-navigate', {}, front.getURL())
  guest.emit('devtools-opened')
  expect(await dock.move(guest.id, 'detach')).toBe(true)
  const popup = windows.at(-1)!
  front.emit('did-navigate', {}, front.getURL())
  expect(popup.hide).toHaveBeenCalledOnce()
  expect(await dock.move(guest.id, 'focus')).toBe(false)
  expect(await dock.move(guest.id, 'detach')).toBe(false)
  expect(popup.show).toHaveBeenCalledOnce()
  front.emit('did-finish-load')
  await new Promise((resolve) => setImmediate(resolve))
  expect(popup.showInactive).toHaveBeenCalledOnce()
  expect(await dock.move(guest.id, 'focus')).toBe(true)
  dock.close()
})

it('restores a detached inspector only once after replacing a disconnected frontend', async () => {
  const { dock, guest, view } = await openInspector()
  const front = view.webContents
  front.emit('did-navigate', {}, front.getURL())
  guest.emit('devtools-opened')
  expect(await dock.move(guest.id, 'detach')).toBe(true)
  front.emit('did-navigate', {}, front.getURL())
  front.executeJavaScript.mockResolvedValueOnce(true)
  front.emit('did-finish-load')
  await new Promise((resolve) => setImmediate(resolve))
  const next = dock.webContents!
  expect(next).not.toBe(front)
  const commit = () => {
    next.emit('did-navigate', {}, next.getURL())
    next.emit('did-finish-load')
  }
  commit()
  guest.emit('devtools-opened')
  await new Promise((resolve) => setImmediate(resolve))
  expect(dock.detached).toBe(true)
  expect(await dock.move(guest.id, 'dock')).toBe(true)
  const before = windows.length
  commit()
  await new Promise((resolve) => setImmediate(resolve))
  expect(dock.state.targetOpen).toBe(true)
  expect(dock.detached).toBe(false)
  expect(windows).toHaveLength(before)
  dock.close()
})

it('ignores a disconnected answer from an earlier reload of the same inspector', async () => {
  const { dock, guest, view, win } = await openInspector()
  const front = view.webContents
  const first = Promise.withResolvers<boolean>()
  const second = Promise.withResolvers<boolean>()
  const checks = [first, second]
  front.executeJavaScript.mockImplementation(async (script: string) => {
    if (script.includes('isHostedMode')) return checks.shift()!.promise
  })
  const load = () => {
    front.emit('did-navigate', {}, front.getURL())
    front.emit('did-finish-load')
  }
  load()
  guest.emit('devtools-opened')
  load()
  const old = dock.networkInitialization(guest)
  load()
  expect(await old).toBe(false)
  first.resolve(true)
  await new Promise((resolve) => setImmediate(resolve))
  expect(dock.webContents).toBe(front)
  expect(dock.state.targetOpen).toBe(false)
  second.resolve(false)
  await new Promise((resolve) => setImmediate(resolve))
  expect(dock.state.targetOpen).toBe(true)
  expect(dock.workspacePanel(win)?.contents).toBe(front)
  dock.close()
})

it('observes a slow inspector without pinning it or accepting signals from a replaced view', async () => {
  vi.useFakeTimers()
  try {
    const { dock, guest, win, view } = await openInspector()
    const result = vi.fn()
    const pending = dock.networkInitialization(guest)!.then(result)
    await vi.advanceTimersByTimeAsync(51_000)
    expect(result).not.toHaveBeenCalled()
    dock.close()
    await pending
    expect(result).toHaveBeenCalledExactlyOnceWith(false)
    expect(dock.networkInitialization(guest)).toBeUndefined()
    await dock.open(win, guest.id, { x: 0, y: 0, width: 640, height: 400 })
    const second = dock.networkInitialization(guest)!.then(result)
    view.webContents.emit('console-message', { message: NETWORK_READY })
    await vi.advanceTimersByTimeAsync(51_000)
    expect(result).toHaveBeenCalledTimes(1)
    dock.webContents!.emit('console-message', { message: NETWORK_READY })
    await second
    expect(result).toHaveBeenLastCalledWith(true)
    expect(await dock.holdNetwork(win, guest)).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})

it('waits for network defaults across a cold inspector start and clears both timers', async () => {
  vi.useFakeTimers()
  try {
    const { guest, win, dock, view } = await openInspector()
    const ready = vi.fn()
    const pending = dock.holdNetwork(win, guest).then(ready)
    await vi.advanceTimersByTimeAsync(65_000)
    guest.emit('devtools-opened')
    await vi.advanceTimersByTimeAsync(4000)
    expect(ready).not.toHaveBeenCalled()
    view.webContents.emit('console-message', { message: NETWORK_READY })
    await pending
    expect(ready).toHaveBeenCalledExactlyOnceWith(true)
    expect(vi.getTimerCount()).toBe(0)
    expect(guest.listenerCount('devtools-opened')).toBe(0)
    dock.releaseNetwork(guest)
  } finally {
    vi.useRealTimers()
  }
})

it('bounds a stalled cold start and can retry once the frontend opens', async () => {
  vi.useFakeTimers()
  try {
    const { guest, win, dock, view } = await openInspector()
    const first = dock.holdNetwork(win, guest)
    await vi.advanceTimersByTimeAsync(90_100)
    expect(await first).toBe(false)
    dock.releaseNetwork(guest)
    guest.emit('devtools-opened')
    view.webContents.emit('console-message', { message: NETWORK_READY })
    expect(await dock.holdNetwork(win, guest)).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    dock.releaseNetwork(guest)
  } finally {
    vi.useRealTimers()
  }
})

it('can retry if inspector network defaults arrive after the first timeout', async () => {
  vi.useFakeTimers()
  try {
    const { guest, win, dock, view } = await openInspector()
    guest.emit('devtools-opened')
    const first = dock.holdNetwork(win, guest)
    await vi.advanceTimersByTimeAsync(5100)
    expect(await first).toBe(false)
    dock.releaseNetwork(guest)
    view.webContents.emit('console-message', { message: NETWORK_READY })
    expect(await dock.holdNetwork(win, guest)).toBe(true)
    dock.releaseNetwork(guest)
  } finally {
    vi.useRealTimers()
  }
})

it('does not release custom Wi-Fi on dock restoration or reapply a late plan after reset', async () => {
  const host = {} as WebContents
  let attached = false
  const dbg = Object.assign(new EventEmitter(), {
    isAttached: () => attached,
    attach: () => {
      attached = true
    },
    detach: vi.fn(() => {
      attached = false
    }),
    sendCommand: vi.fn(async (_method: string, _params?: unknown) => {})
  })
  const guest = Object.assign(new EventEmitter(), {
    id: 103,
    debugger: dbg,
    isDestroyed: () => false,
    getType: () => 'webview',
    hostWebContents: host
  }) as unknown as WebContents
  const custom = { profile: 'normal', downloadKbps: 0, uploadKbps: 256, latencyMs: 100 } as const
  const plan = {
    connectionType: 'wifi',
    offline: false,
    latency: 100,
    downloadThroughput: -1,
    uploadThroughput: 32000
  }
  const changes = vi.fn()
  guestManager.on('networkChanged', changes)
  try {
    fromId.mockReturnValue(guest)
    await guestManager.attach(guest.id)
    const request = vi.fn().mockResolvedValue(plan)
    expect(await guestManager.setNetworkProfile(host, guest.id, custom, { request })).toBe(true)
    expect(changes).toHaveBeenLastCalledWith({ profile: 'normal', id: guest.id, custom })
    dbg.sendCommand.mockClear()
    await guestManager.restoreAfterDock(guest)
    expect(dbg.detach).not.toHaveBeenCalled()
    expect(dbg.sendCommand).toHaveBeenLastCalledWith('Network.overrideNetworkState', plan)
    expect(request).toHaveBeenCalledExactlyOnceWith('network.custom', custom)
    let resume!: (result: unknown) => void
    request.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resume = resolve
        })
    )
    dbg.sendCommand.mockClear()
    const slow = guestManager.setNetworkProfile(
      host,
      guest.id,
      { ...custom, profile: '3g' },
      { request }
    )
    guestManager.resetNetwork()
    resume({ ...plan, connectionType: 'cellular3g' })
    expect(await slow).toBe(false)
    await guestManager.setNetworkProfile(host, guest.id, 'normal')
    expect(dbg.sendCommand.mock.calls.map(([method]) => method)).toEqual([
      'Network.emulateNetworkConditionsByRule',
      'Network.overrideNetworkState',
      'Network.disable'
    ])
    expect(changes).toHaveBeenLastCalledWith({ id: guest.id, profile: 'normal' })
    const invalid = { ...custom, url: 'example.invalid' }
    expect(await guestManager.setNetworkProfile(host, guest.id, invalid, { request })).toBe(false)
    expect(request).toHaveBeenCalledTimes(2)
  } finally {
    guestManager.off('networkChanged', changes)
    guest.emit('destroyed')
  }
})

it('keeps a replacement guest isolated from old detaches and rolls back partial network writes', async () => {
  const host = {} as WebContents
  const createGuest = (id: number) => {
    let attached = false
    const dbg = Object.assign(new EventEmitter(), {
      isAttached: () => attached,
      attach: () => {
        attached = true
      },
      detach: () => {
        attached = false
        dbg.emit('detach', {}, 'closed')
      },
      sendCommand: vi.fn(async (_method: string) => {})
    })
    return Object.assign(new EventEmitter(), {
      id,
      debugger: dbg,
      isDestroyed: () => false,
      getType: () => 'webview',
      hostWebContents: host
    })
  }
  const a = createGuest(40),
    b = createGuest(41)
  const changes = vi.fn()
  guestManager.on('networkChanged', changes)
  try {
    fromId.mockReturnValue(a)
    await guestManager.attach(a.id)
    fromId.mockReturnValue(b)
    await guestManager.attach(b.id)
    expect(await guestManager.setNetworkProfile(host, a.id, 'offline')).toBe(false)
    expect(await guestManager.setNetworkProfile({} as WebContents, b.id, 'offline')).toBe(false)
    expect(await guestManager.setNetworkProfile(host, b.id, '__proto__' as never)).toBe(false)
    expect(await guestManager.setNetworkProfile(host, b.id, 'offline')).toBe(true)
    a.debugger.detach()
    expect(changes.mock.calls).toEqual([
      [{ id: b.id, profile: 'offline', applying: true }],
      [{ id: b.id, profile: 'offline' }]
    ])
    changes.mockClear()
    b.debugger.sendCommand
      .mockImplementationOnce(async () => {})
      .mockImplementationOnce(async () => {})
      .mockRejectedValueOnce(new Error('overrideNetworkState failed'))
    expect(await guestManager.setNetworkProfile(host, b.id, '3g')).toBe(false)
    expect(changes.mock.calls).toEqual([
      [{ id: b.id, profile: '3g', applying: true }],
      [{ id: b.id, profile: 'normal', applying: true }],
      [{ id: b.id, profile: 'normal' }]
    ])
    expect(changes).toHaveBeenLastCalledWith({ id: b.id, profile: 'normal' })
    expect(b.debugger.sendCommand).toHaveBeenLastCalledWith('Network.disable')
    expect(await guestManager.setNetworkProfile(host, b.id, 'offline')).toBe(true)
    guestManager.resetNetwork()
    await guestManager.setNetworkProfile(host, b.id, 'normal')
    expect(changes).toHaveBeenLastCalledWith({ id: b.id, profile: 'normal' })
  } finally {
    guestManager.off('networkChanged', changes)
    b.emit('destroyed')
  }
})

it('retains the location override on network rollback failure and recovers a lost debugger', async () => {
  const host = {} as WebContents
  let attached = false
  const dbg = Object.assign(new EventEmitter(), {
    isAttached: () => attached,
    attach: () => {
      attached = true
    },
    detach: vi.fn(() => {
      attached = false
      dbg.emit('detach', {}, 'closed')
    }),
    sendCommand: vi.fn(async (_method: string) => {})
  })
  const guest = Object.assign(new EventEmitter(), {
    id: 104,
    debugger: dbg,
    isDestroyed: () => false,
    getType: () => 'webview',
    hostWebContents: host
  })
  const original = guestManager.location
  guestManager.location = new BrowserLocation()
  try {
    fromId.mockReturnValue(guest)
    await guestManager.attach(guest.id)
    guestManager.setLocation({
      mockLocation: { latitude: 0, longitude: 120 },
      syncBrowserLocation: true
    })
    await guestManager.locationReady
    expect(guestManager.location.status.state).toBe('point')
    expect(await guestManager.setNetworkProfile(host, guest.id, 'offline')).toBe(true)
    const changes = vi.fn()
    const release = vi.fn()
    const previous = guestManager.releaseInspector
    guestManager.releaseInspector = release
    guestManager.on('networkChanged', changes)
    try {
      // Traffic clears, but navigator.onLine is still false after both writes.
      dbg.sendCommand.mockImplementation(async (method) => {
        if (method === 'Network.overrideNetworkState') throw new Error('state unavailable')
      })
      expect(await guestManager.setNetworkProfile(host, guest.id, '3g')).toBe(false)
      expect(dbg.detach).not.toHaveBeenCalled()
      expect(release).not.toHaveBeenCalled()
      expect(changes).toHaveBeenLastCalledWith({
        id: guest.id,
        profile: 'normal',
        needsReset: true
      })
      expect(guestManager.location.status.state).toBe('point')
      dbg.sendCommand.mockReset()
      expect(await guestManager.setNetworkProfile(host, guest.id, 'normal')).toBe(true)
      expect(dbg.sendCommand.mock.calls.map(([method]) => method)).toEqual([
        'Network.emulateNetworkConditionsByRule',
        'Network.overrideNetworkState',
        'Network.disable'
      ])
      expect(changes).toHaveBeenLastCalledWith({ id: guest.id, profile: 'normal' })
      expect(release).toHaveBeenCalledExactlyOnceWith(guest)
      expect(await guestManager.setNetworkProfile(host, guest.id, 'normal')).toBe(true)
      expect(dbg.sendCommand).toHaveBeenCalledTimes(3)
      dbg.sendCommand.mockImplementation(async (method) => {
        if (method.startsWith('Network.')) throw new Error('network unavailable')
      })
      expect(await guestManager.setNetworkProfile(host, guest.id, 'offline')).toBe(false)
      expect(dbg.detach).not.toHaveBeenCalled()
      expect(changes).toHaveBeenLastCalledWith({
        id: guest.id,
        profile: 'normal',
        needsReset: true
      })
    } finally {
      guestManager.off('networkChanged', changes)
      guestManager.releaseInspector = previous
    }
    dbg.detach()
    expect(guestManager.location.canRequest).toBe(false)
    guestManager.setLocation({ mockLocation: null, syncBrowserLocation: true })
    await guestManager.locationReady
    expect(guestManager.location.status.state).toBe('unavailable')
    expect(dbg.sendCommand).toHaveBeenCalledWith('Emulation.setGeolocationOverride', {})
  } finally {
    guest.emit('destroyed')
    guestManager.location = original
  }
})

it('retires pending PC and LAN previews across same-document round trips and identity changes', async () => {
  const host = {} as WebContents
  const page = 'https://example.org/preview'
  let url = page
  let loading = false
  const guest = Object.assign(new EventEmitter(), {
    id: 719,
    hostWebContents: host,
    isDestroyed: () => false,
    isLoadingMainFrame: () => loading,
    isLoading: () => loading,
    getType: () => 'webview',
    getTitle: () => '',
    getURL: () => url,
    navigationHistory: { getActiveIndex: () => 0, canGoBack: () => false },
    debugger: Object.assign(new EventEmitter(), {
      isAttached: () => true,
      sendCommand: vi.fn(async () => undefined)
    })
  })
  fromId.mockReturnValue(guest)
  await guestManager.attach(guest.id)
  try {
    guest.emit('did-navigate', {}, page)
    guestManager.registerDocument('preview')
    const pending = guestManager.previewGuard(page)
    guest.emit('did-navigate-in-page', {}, page + '#child', false)
    guest.emit('did-navigate-in-page', {}, page, true)
    expect(pending()).toBe(true)
    url = page + '#different'
    guest.emit('did-navigate-in-page', {}, url, true)
    url = page
    guest.emit('did-navigate-in-page', {}, url, true)
    expect(guestManager.isCurrentDocument(host, guest.id, 'preview')).toBe(true)
    expect(pending()).toBe(false)
    const retry = guestManager.previewGuard(page)
    expect(retry()).toBe(true)
    guestManager.identityChanged()
    expect(retry()).toBe(false)
    const fresh = guestManager.previewGuard(page)
    loading = true
    expect(fresh()).toBe(false)
    loading = false
    guestManager.closeDocument(host, 'preview')
    expect(fresh()).toBe(false)
    expect(guestManager.previewGuard(page)()).toBe(false)
  } finally {
    guest.emit('destroyed')
  }
})

it.each(['', 'about:blank'])(
  'holds the first address through a device change on the bootstrap document (%j)',
  async (url) => {
    const guest = Object.assign(new EventEmitter(), {
      id: 718,
      isDestroyed: () => false,
      isLoadingMainFrame: () => false,
      getURL: () => url,
      loadURL: vi.fn(async () => undefined),
      reload: vi.fn(),
      debugger: Object.assign(new EventEmitter(), {
        isAttached: () => true,
        sendCommand: vi.fn(async () => undefined)
      })
    })
    fromId.mockReturnValue(guest)
    await guestManager.attach(guest.id)
    try {
      guestManager.deviceSwitch(guest.id, 'phone', 'begin')
      const pending = guestManager.navigate(guest as unknown as WebContents, 'https://example.org/')
      expect(guest.loadURL).not.toHaveBeenCalled()
      await guestManager.setDevice(guest.id, 'iphone-13', undefined, { reload: true })
      expect(guest.reload).not.toHaveBeenCalled()
      expect(guest.loadURL).not.toHaveBeenCalled()
      guestManager.deviceSwitch(guest.id, 'phone', 'applied')
      await pending
      expect(guest.loadURL).toHaveBeenCalledExactlyOnceWith('https://example.org/')
    } finally {
      guest.emit('destroyed')
    }
  }
)

it('cancels a queued reload when a closed page changes its address before dispatch', async () => {
  const host = {} as WebContents
  const guest = Object.assign(new EventEmitter(), {
    id: 717,
    hostWebContents: host,
    isDestroyed: () => false,
    isLoadingMainFrame: () => false,
    isLoading: () => false,
    getTitle: () => 'Closed',
    getURL: () => 'https://example.org/test',
    reload: vi.fn(),
    debugger: Object.assign(new EventEmitter(), {
      isAttached: () => true,
      sendCommand: vi.fn(async () => undefined)
    })
  })
  fromId.mockReturnValue(guest)
  await guestManager.attach(guest.id)
  try {
    await guestManager.markRendererReady(guest.id)
    guestManager.registerDocument('test')
    guestManager.closeDocument(host, 'test')
    const pending = guestManager.reloadPage(guest as unknown as WebContents)
    guest.getURL = () => 'https://example.org/hidden#mode=debug'
    await expect(pending).rejects.toThrow('closed page changed')
    expect(guest.reload).not.toHaveBeenCalled()
    expect(guestManager.pageClosed).toBe(true)
  } finally {
    guest.emit('destroyed')
  }
})

it('reports a lost renderer through a pending reload and recovers only at a new commit', async () => {
  const url = 'https://example.org/test'
  const guest = Object.assign(new EventEmitter(), {
    id: 710,
    isDestroyed: () => false,
    isLoadingMainFrame: () => false,
    isLoading: () => false,
    getTitle: () => 'Test',
    getURL: () => url,
    navigationHistory: { canGoBack: () => false, getActiveIndex: () => 0 },
    reload: vi.fn(),
    debugger: Object.assign(new EventEmitter(), {
      isAttached: () => true,
      sendCommand: vi.fn(async () => undefined)
    })
  })
  const contents = guest as unknown as WebContents
  fromId.mockReturnValue(guest)
  await guestManager.attach(guest.id)
  try {
    expect(guestManager.canNavigate).toBe(false)
    guest.emit('did-start-navigation', { url, isMainFrame: false, isSameDocument: false })
    expect(guestManager.canNavigate).toBe(false)
    const start = { url, isMainFrame: true, isSameDocument: false }
    guest.emit('did-start-navigation', start)
    expect(guestManager.canNavigate).toBe(true)
    expect(guestManager.state.attached).toBe(false)
    guest.emit('did-navigate', {}, url)
    await guestManager.markRendererReady(guest.id)
    const pending = guestManager.reloadPage(contents)
    await vi.waitFor(() => expect(guest.reload).toHaveBeenCalledOnce())
    guest.emit('render-process-gone', {}, { reason: 'crashed' })
    await expect(pending).rejects.toThrow('renderer exited')
    expect(guestManager.canNavigate).toBe(true)
    guest.emit('did-start-navigation', start)
    guest.emit('did-fail-load', {}, -3, 'ERR_ABORTED', url, true)
    expect(guestManager.state).toMatchObject({
      attached: false,
      attaching: false,
      error: 'RENDERER_GONE'
    })
    guest.emit('did-navigate', {}, url)
    expect(guestManager.state).toMatchObject({ attached: true, attaching: false, error: null })
  } finally {
    guest.emit('destroyed')
  }
  expect(guestManager.canNavigate).toBe(false)
})

it('reports only the disposition of an HTTP load and never navigates an unrelated guest', async () => {
  const host = {} as WebContents
  const loadURL = vi.fn()
  const guest = Object.assign(new EventEmitter(), {
    id: 711,
    hostWebContents: host,
    getType: () => 'webview',
    isDestroyed: () => false,
    loadURL,
    debugger: Object.assign(new EventEmitter(), {
      isAttached: () => true,
      sendCommand: vi.fn(async () => undefined)
    })
  })
  fromId.mockReturnValue(guest)
  await guestManager.attach(guest.id)
  try {
    const url = 'https://example.invalid/path?private=token#section'
    expect(await guestManager.loadPage(host, 712, url)).toBe('aborted')
    expect(await guestManager.loadPage({} as WebContents, guest.id, url)).toBe('aborted')
    expect(await guestManager.loadPage(host, guest.id, 'file:///path')).toBe('failed')
    expect(loadURL).not.toHaveBeenCalled()
    loadURL
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(Object.assign(new Error(url), { code: 'ERR_ABORTED' }))
      .mockRejectedValueOnce(new Error(url))
    for (const expected of ['loaded', 'aborted', 'failed']) {
      expect(await guestManager.loadPage(host, guest.id, url)).toBe(expected)
    }
    expect(loadURL.mock.calls).toEqual([[url], [url], [url]])
  } finally {
    guest.emit('destroyed')
  }
})

it('targets visibility only at the attached webview owned by the shell for the current document', async () => {
  const host = {} as WebContents
  const send = vi.fn()
  const guest = Object.assign(new EventEmitter(), {
    id: 7,
    hostWebContents: host,
    getType: () => 'webview',
    isDestroyed: () => false,
    debugger: Object.assign(new EventEmitter(), {
      isAttached: () => true,
      sendCommand: vi.fn(async () => undefined)
    }),
    getURL: () => 'https://example.test/a',
    getTitle: () => 'before',
    navigationHistory: { getActiveIndex: () => 0, canGoBack: () => false },
    isLoading: () => false,
    isLoadingMainFrame: () => true,
    stop: vi.fn(),
    _sendInternal: send
  })
  fromId.mockReturnValue(guest)
  await guestManager.attach(7)
  expect(guestManager.setPageVisibility(host, 7, 'a', true)).toBe(false)
  guestManager.registerDocument('a')
  expect(guestManager.setPageVisibility(host, 8, 'a', true)).toBe(false)
  expect(guestManager.setPageVisibility({} as WebContents, 7, 'a', true)).toBe(false)
  expect(guestManager.setPageVisibility(host, 7, 'b', true)).toBe(false)
  expect(guestManager.setPageVisibility(host, 7, 'a', 'hidden' as never)).toBe(false)
  guest.getType = () => 'window'
  expect(guestManager.setPageVisibility(host, 7, 'a', true)).toBe(false)
  guest.getType = () => 'webview'
  expect(guestManager.setPageVisibility(host, 7, 'a', true)).toBe(true)
  expect(guestManager.setPageVisibility(host, 7, 'a', false)).toBe(true)
  guest.emit('render-process-gone', {}, { reason: 'crashed' })
  expect(guestManager.setPageVisibility(host, 7, 'a', false)).toBe(false)
  expect(send.mock.calls).toEqual([
    ['GUEST_INSTANCE_VISIBILITY_CHANGE', 'hidden'],
    ['GUEST_INSTANCE_VISIBILITY_CHANGE', 'visible']
  ])
  guestManager.registerDocument('b')
  guestManager.closeDocument(host, 'a')
  guestManager.closeDocument({} as WebContents, 'b')
  expect(guestManager.isCurrentDocument(host, 7, 'b')).toBe(true)
  guestManager.closeDocument(host, 'b')
  expect(guestManager.isCurrentDocument(host, 7, 'b')).toBe(false)
  expect(guest.stop).toHaveBeenCalledOnce()
  const preventDefault = vi.fn()
  guest.emit('will-navigate', { preventDefault })
  expect(preventDefault).toHaveBeenCalledOnce()
  guest.getURL = () => 'https://example.test/hidden#mode=debug'
  guest.emit('did-navigate-in-page', {}, guest.getURL(), true)
  guest.emit('page-title-updated', {}, 'hidden')
  guestManager.registerDocument('late')
  expect(guestManager.isCurrentDocument(host, 7, 'late')).toBe(false)
  expect(guestManager.state).toMatchObject({ url: 'https://example.test/a', title: 'before' })
  guest.emit('did-fail-load', {}, -3, 'ERR_ABORTED', guest.getURL(), true)
  expect(guestManager.pageClosed).toBe(true)
  guest.emit('did-navigate', {}, 'https://example.test/fresh')
  guest.emit('will-navigate', { preventDefault })
  expect(preventDefault).toHaveBeenCalledOnce()
  expect(guestManager.pageClosed).toBe(false)
  guestManager.registerDocument('c')
  expect(guestManager.isCurrentDocument(host, 7, 'c')).toBe(true)
  Reflect.deleteProperty(guest, '_sendInternal')
  expect(guestManager.setPageVisibility(host, 7, 'c', true)).toBe(false)
  guest.emit('destroyed')
})

it('waits for both language overrides even if Sensors owns the locale, then restores system preferences', async () => {
  const profiles = localLanguages('zh-CN')
  let finish!: () => void
  const pending = new Promise<void>((resolve) => {
    finish = resolve
  })
  let attached = false
  const sendCommand = vi.fn(async (_method: string, _params: unknown) => {})
  const dbg = Object.assign(new EventEmitter(), {
    isAttached: () => attached,
    attach: () => {
      attached = true
    },
    sendCommand
  })
  const guest = Object.assign(new EventEmitter(), {
    id: 39,
    isDestroyed: () => false,
    debugger: dbg
  })
  fromId.mockReturnValue(guest)
  guestManager.setLanguage(profiles['en-US'])
  await guestManager.attach(39)
  expect(sendCommand).toHaveBeenCalledWith('Emulation.setUserAgentOverride', {
    userAgent: '',
    acceptLanguage: 'en-US,en'
  })
  sendCommand.mockClear()
  sendCommand.mockReturnValueOnce(pending).mockRejectedValueOnce(new Error('locale busy'))
  guestManager.setLanguage(profiles['zh-CN'])
  guestManager.setLanguage(profiles.system)
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(sendCommand).toHaveBeenCalledTimes(2)
  finish()
  await guestManager.languageReady
  expect(sendCommand.mock.calls).toEqual([
    ['Emulation.setUserAgentOverride', { userAgent: '', acceptLanguage: 'zh-CN,zh' }],
    ['Emulation.setLocaleOverride', { locale: 'zh-CN' }],
    ['Emulation.setUserAgentOverride', { userAgent: '', acceptLanguage: '' }],
    ['Emulation.setLocaleOverride', { locale: '' }]
  ])
  guest.emit('destroyed')
})

it('restores the simulator session after docking without waiting for the DevTools frontend', async () => {
  const events: string[] = []
  let attached = false
  const sendCommand = vi.fn(async (_method: string, _params: unknown) => undefined)
  const dbg = Object.assign(new EventEmitter(), {
    isAttached: () => attached,
    attach: () => {
      attached = true
      events.push('attach')
    },
    detach: () => {
      attached = false
      events.push('detach')
    },
    sendCommand
  })
  const guest = Object.assign(new EventEmitter(), {
    id: 2,
    debugger: dbg,
    isDestroyed: () => false,
    setDevToolsWebContents: vi.fn(),
    openDevTools: () => events.push('dock')
  }) as unknown as WebContents
  fromId.mockReturnValue(guest)
  await guestManager.attach(2)
  const dock = new DevToolsDock()
  dock.afterOpen = (contents) => guestManager.restoreAfterDock(contents)
  const win = Object.assign(new EventEmitter(), {
    contentView: { addChildView: vi.fn(), removeChildView: vi.fn() }
  }) as unknown as BrowserWindow
  const open = dock.open(win, 2, { x: 0, y: 0, width: 400, height: 640 })
  // No DOM or load events arrive from the cold DevTools page.
  await open
  expect(events).toEqual(['attach', 'dock', 'detach', 'attach'])
  expect(sendCommand).toHaveBeenCalledWith('Emulation.setSafeAreaInsetsOverride', {
    insets: { top: 0, left: 0, right: 0, bottom: 20, bottomMax: 20 }
  })

  sendCommand.mockClear()
  const resize = guestManager.setDevice(2, 'pc-mac', { width: 640, height: 600 })
  await Promise.all([resize, guestManager.restoreAfterDock(guest)])
  const metrics = sendCommand.mock.calls.filter(
    ([method]) => method === 'Emulation.setDeviceMetricsOverride'
  )
  expect(metrics).toHaveLength(2)
  for (const [, params] of metrics)
    expect(params).toMatchObject({
      width: 640,
      height: 600,
      screenWidth: 640,
      screenHeight: 600,
      mobile: false
    })
  expect(sendCommand).toHaveBeenCalledWith('Emulation.setSafeAreaInsetsOverride', {
    insets: { top: 0, left: 0, right: 0, bottom: 0, bottomMax: 0 }
  })
  expect(dbg.listenerCount('detach')).toBe(1)
  await guestManager.restoreAfterDock({} as WebContents)
  expect(events).toEqual(['attach', 'dock', 'detach', 'attach', 'detach', 'attach'])

  await guestManager.setDevice(2, 'iphone-13')
  const rotate = () => guestManager.setOrientation(2, { kind: 'rotate', deviceId: 'iphone-13' })
  await rotate()
  sendCommand.mockClear()
  await guestManager.restoreAfterDock(guest)
  expect(sendCommand).toHaveBeenCalledWith(
    'Emulation.setDeviceMetricsOverride',
    expect.objectContaining({
      width: 844,
      height: 346,
      screenWidth: 844,
      screenHeight: 390,
      screenOrientation: { type: 'landscapePrimary', angle: 90 }
    })
  )
  expect(sendCommand).toHaveBeenCalledWith('Emulation.setSafeAreaInsetsOverride', {
    insets: { left: 47, right: 47, leftMax: 47, rightMax: 47, top: 0, bottom: 20, bottomMax: 20 }
  })
  await rotate()
  sendCommand.mockClear()
  const first = rotate()
  await Promise.resolve()
  await Promise.all([first, guestManager.restoreAfterDock(guest), rotate()])
  const orientations = sendCommand.mock.calls.filter(
    ([method]) => method === 'Emulation.setDeviceMetricsOverride'
  )
  expect(orientations[0]?.[1]).toMatchObject({ screenWidth: 844 })
  expect(orientations.at(-1)?.[1]).toMatchObject({
    screenWidth: 390,
    screenOrientation: { type: 'portraitPrimary', angle: 0 }
  })
  expect(guestManager.currentDisplay).toMatchObject({ landscape: false, sideInset: 0 })
  expect(guestManager.currentViewport).toEqual({ width: 390, height: 753 })
  guestManager.registerDocument('new')
  const lock = (
    value: 'clockwise' | 'counterclockwise' | null,
    documentId = 'new',
    deviceId = 'iphone-13'
  ) => guestManager.setOrientation(2, { kind: 'sdk', value, documentId, deviceId })
  await lock('clockwise', 'old')
  await lock('clockwise', 'new', 'ipad')
  expect(guestManager.currentDisplay.locked).toBe(false)
  await lock('clockwise')
  await rotate()
  expect(guestManager.currentDisplay.angle).toBe(90)
  sendCommand.mockClear()
  sendCommand.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('insets failed'))
  await expect(lock('counterclockwise')).rejects.toThrow()
  expect(guestManager.currentDisplay.angle).toBe(90)
  await lock('counterclockwise')
  expect(guestManager.currentDisplay.angle).toBe(270)
  expect(
    sendCommand.mock.calls
      .filter(([method]) => method === 'Emulation.setDeviceMetricsOverride')
      .at(-1)?.[1]
  ).toMatchObject({
    screenOrientation: { type: 'landscapeSecondary', angle: 270 }
  })
  await lock(null)
  expect(guestManager.currentDisplay.angle).toBe(0)
  await guestManager.setOrientation(2, { kind: 'tag', value: 'landscape', documentId: 'old' })
  expect(guestManager.currentDisplay.locked).toBe(false)
  sendCommand.mockClear()
  sendCommand.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('insets failed'))
  await expect(rotate()).rejects.toThrow()
  expect(guestManager.currentDisplay.landscape).toBe(false)
  expect(
    sendCommand.mock.calls
      .filter(([method]) => method === 'Emulation.setDeviceMetricsOverride')
      .at(-1)?.[1]
  ).toMatchObject({ width: 390, height: 753 })
  await rotate()
  expect(guestManager.currentDisplay.landscape).toBe(true)
  await guestManager.setDevice(2, 'pc-mac', { width: 640, height: 600 })
  sendCommand.mockClear()
  await guestManager.setOrientation(2, { kind: 'tag', value: 'landscape', documentId: 'new' })
  expect(guestManager.currentDisplay).toMatchObject({
    source: 'tag',
    hint: 'landscape',
    locked: false
  })
  await guestManager.setOrientation(2, { kind: 'tag', value: null, documentId: 'new' })
  expect(guestManager.currentDisplay.hint).toBeNull()
  expect(sendCommand).not.toHaveBeenCalled()
  expect(guestManager.currentDisplay.landscape).toBe(false)
  expect(guestManager.currentViewport).toEqual({ width: 640, height: 600 })
})

it('releases the cold-start timer and listener on cancellation without closing a visible dock', async () => {
  vi.useFakeTimers()
  try {
    const { dock, win, guest, view } = await openInspector()
    const controller = new AbortController()
    const pending = dock.holdNetwork(win, guest, controller.signal)
    controller.abort()
    expect(await pending).toBe(false)
    dock.releaseNetwork(guest)
    expect(dock.isOpen).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    expect(guest.listenerCount('devtools-opened')).toBe(1)
    view.webContents.emit('console-message', { message: NETWORK_READY })
    expect(await dock.holdNetwork(win, guest)).toBe(true)
    dock.releaseNetwork(guest)
  } finally {
    vi.useRealTimers()
  }
})

async function networkFixture() {
  const host = {} as WebContents
  let attached = false
  const sendCommand = vi.fn(async (_method: string, _params?: unknown) => {})
  const dbg = Object.assign(new EventEmitter(), {
    isAttached: () => attached,
    attach: () => {
      attached = true
    },
    detach: () => {
      attached = false
    },
    sendCommand
  })
  const guest = Object.assign(new EventEmitter(), {
    id: 119,
    debugger: dbg,
    isDestroyed: () => false,
    getType: () => 'webview',
    hostWebContents: host
  }) as unknown as WebContents
  fromId.mockReturnValue(guest)
  await guestManager.attach(guest.id)
  sendCommand.mockClear()
  const release = vi.fn()
  const events = vi.fn()
  const stages = vi.fn()
  const ready = Promise.withResolvers<boolean>()
  guestManager.holdInspector = () => ready.promise
  guestManager.releaseInspector = release
  guestManager.on('networkChanged', events)
  guestManager.on('networkPreparation', stages)
  const choose = guestManager.setNetworkProfile.bind(guestManager, host, guest.id)
  const cleanup = () => {
    ready.resolve(true)
    guestManager.off('networkChanged', events)
    guestManager.off('networkPreparation', stages)
    guestManager.holdInspector = undefined
    guestManager.releaseInspector = undefined
    guest.emit('destroyed')
  }
  return { host, guest, sendCommand, ready, release, events, stages, choose, cleanup }
}

it('keeps the device queue free while a cold inspector waits and never applies offline after reset', async () => {
  const { choose, ready, events, sendCommand, cleanup } = await networkFixture()
  try {
    const cold = choose('offline')
    const work = vi.fn()
    const capture = guestManager.queueCapture(async () => work())
    await new Promise((resolve) => setImmediate(resolve))
    const finishedBeforeReady = work.mock.calls.length
    guestManager.resetNetwork()
    ready.resolve(true)
    await capture
    expect(await cold).toBe(false)
    expect(finishedBeforeReady).toBe(1)
    expect(events).not.toHaveBeenCalled()
    expect(sendCommand).not.toHaveBeenCalled()
  } finally {
    cleanup()
  }
})

it('cancels only the matching preparation, clears its timer and ignores delayed network plans', async () => {
  vi.useFakeTimers()
  const { guest, host, choose, stages, release, events, ready, sendCommand, cleanup } =
    await networkFixture()
  try {
    const planning = Promise.withResolvers<unknown>()
    const request = vi.fn().mockReturnValue(planning.promise)
    const pending = choose(
      { profile: '4g', downloadKbps: 200, uploadKbps: 0, latencyMs: 40 },
      { request }
    )
    await vi.advanceTimersByTimeAsync(500)
    const notice = stages.mock.calls[0]![0]
    expect(notice).toMatchObject({ id: guest.id, stage: 'waiting' })
    expect(guestManager.cancelNetworkChange({} as WebContents, guest.id, notice.request)).toBe(
      false
    )
    expect(guestManager.cancelNetworkChange(host, guest.id + 1, notice.request)).toBe(false)
    expect(guestManager.cancelNetworkChange(host, guest.id, notice.request + 1)).toBe(false)
    expect(guestManager.cancelNetworkChange(host, guest.id, notice.request)).toBe(true)
    expect(await pending).toBe(false)
    expect(stages).toHaveBeenLastCalledWith({ ...notice, stage: 'cancelled' })
    expect(release).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
    const next = choose('3g')
    expect(guestManager.cancelNetworkChange(host, guest.id, notice.request)).toBe(false)
    ready.resolve(true)
    expect(await next).toBe(true)
    planning.resolve(null)
    await vi.advanceTimersByTimeAsync(50)
    expect(release).toHaveBeenCalledOnce()
    expect(events.mock.calls.map(([c]) => c.profile)).toEqual(['3g', '3g'])
    expect(sendCommand).toHaveBeenCalledTimes(3)
    expect(await choose('normal')).toBe(true)
    expect(release).toHaveBeenCalledTimes(2)
  } finally {
    cleanup()
    vi.useRealTimers()
  }
})

it('does not let superseded preflight release a replacement inspector or apply a queued preset', async () => {
  const { choose, ready, release, sendCommand, events, cleanup } = await networkFixture()
  const hold = Promise.withResolvers<void>()
  try {
    const capture = guestManager.queueCapture(() => hold.promise)
    const first = choose('offline')
    ready.resolve(true)
    await new Promise((resolve) => setImmediate(resolve))
    const second = choose('4g')
    hold.resolve()
    await capture
    expect(await first).toBe(false)
    expect(await second).toBe(true)
    expect(release).not.toHaveBeenCalled()
    expect(sendCommand).toHaveBeenCalledTimes(3)
    expect(events.mock.calls.map(([c]) => c.profile)).toEqual(['4g', '4g'])
  } finally {
    hold.resolve()
    cleanup()
  }
})

it('does not restore last limits or send a stale offline command if identity resets during enable', async () => {
  const { choose, ready, sendCommand, events, cleanup } = await networkFixture()
  try {
    ready.resolve(true)
    for (const input of [
      'offline',
      { profile: '4g', downloadKbps: 120, uploadKbps: 0, latencyMs: 2 }
    ] as const) {
      sendCommand.mockImplementationOnce(async (method) => {
        expect(method).toBe('Network.enable')
        guestManager.resetNetwork()
      })
      expect(await choose(input)).toBe(false)
      await guestManager.queueCapture(async () => {})
      expect(events.mock.calls.some(([event]) => event.custom || event.profile !== 'normal')).toBe(
        false
      )
      expect(
        sendCommand.mock.calls.some(
          ([name, p]) =>
            name === 'Network.overrideNetworkState' && (p as { offline: boolean }).offline
        )
      ).toBe(false)
      expect(sendCommand).toHaveBeenLastCalledWith('Network.disable')
    }
  } finally {
    cleanup()
  }
})

it('allows cancellation behind a pending capture even after the inspector is ready', async () => {
  vi.useFakeTimers()
  const { guest, host, choose, stages, release, ready, sendCommand, cleanup } =
    await networkFixture()
  const hold = Promise.withResolvers<void>()
  try {
    const capture = guestManager.queueCapture(() => hold.promise)
    ready.resolve(true)
    const result = choose('offline')
    await vi.advanceTimersByTimeAsync(400)
    const notice = stages.mock.calls[0]?.[0]
    expect(notice).toMatchObject({ id: guest.id, stage: 'waiting' })
    expect(guestManager.cancelNetworkChange(host, guest.id, notice.request)).toBe(true)
    expect(await result).toBe(false)
    expect(stages).toHaveBeenLastCalledWith({ ...notice, stage: 'cancelled' })
    hold.resolve()
    await capture
    await guestManager.queueCapture(async () => {})
    expect(sendCommand).not.toHaveBeenCalled()
    expect(release).toHaveBeenCalledOnce()
  } finally {
    hold.resolve()
    cleanup()
    vi.useRealTimers()
  }
})

it('releases a hidden inspector after a queued identity reset and cancelled replacement', async () => {
  vi.useFakeTimers()
  const { guest, host, choose, stages, release, ready, cleanup } = await networkFixture()
  const hold = Promise.withResolvers<void>()
  const planning = Promise.withResolvers<unknown>()
  try {
    ready.resolve(true)
    expect(await choose('offline')).toBe(true)
    const capture = guestManager.queueCapture(() => hold.promise)
    guestManager.resetNetwork()
    const result = choose(
      { profile: '4g', downloadKbps: 200, uploadKbps: 0, latencyMs: 40 },
      { request: vi.fn().mockReturnValue(planning.promise) }
    )
    await vi.advanceTimersByTimeAsync(400)
    expect(guestManager.cancelNetworkChange(host, guest.id, stages.mock.calls[0]![0].request)).toBe(
      true
    )
    expect(await result).toBe(false)
    expect(release).not.toHaveBeenCalled()
    hold.resolve()
    await capture
    await guestManager.queueCapture(async () => {})
    expect(release).toHaveBeenCalledOnce()
  } finally {
    hold.resolve()
    planning.resolve(null)
    cleanup()
    vi.useRealTimers()
  }
})

it('replaces a stalled parked inspector only on explicit retry', async () => {
  const { guest, dock, win, view } = await openInspector()
  const held = dock.holdNetwork(win, guest)
  dock.close()
  const bounds = { x: 0, y: 0, width: 460, height: 400 }
  await dock.open(win, guest.id, bounds)
  expect(dock.webContents).toBe(view.webContents)
  dock.close()
  await dock.open(win, guest.id, bounds, true)
  expect(await held).toBe(false)
  expect(dock.webContents).not.toBe(view.webContents)
  expect(guest.openDevTools).toHaveBeenCalledTimes(2)
  expect(win.contentView.children).toHaveLength(1)
  dock.close()
})

it('does not open a stale window when a slow placement request outlives the inspector', async () => {
  const { guest, dock } = await openInspector()
  guest.emit('devtools-opened')
  const pending = Promise.withResolvers<unknown>()
  const request = vi.fn().mockReturnValue(pending.promise)
  const before = windows.length
  const move = dock.move(guest.id, 'detach', { request })
  expect(request).toHaveBeenCalledOnce()
  dock.close()
  pending.resolve(undefined)
  expect(await move).toBe(false)
  expect(windows).toHaveLength(before)
})

it('composites only a live dock in the owning main window', async () => {
  const { guest, win, dock, view } = await openInspector()
  Object.assign(view.webContents, { getURL: () => 'devtools://devtools/bundled/devtools_app.html' })
  expect(dock.workspacePanel(win)).toBeNull()
  guest.emit('devtools-opened')
  const shown = { contents: view.webContents, bounds: view.getBounds() }
  expect(dock.workspacePanel(win)).toEqual(shown)
  expect(dock.workspacePanel({} as BrowserWindow)).toBeNull()
  dock.setBounds(shown.bounds, false, true)
  expect(dock.workspacePanel(win)).toBeNull()
  dock.setBounds(shown.bounds, true, false)
  await dock.move(guest.id, 'detach')
  expect(dock.state.visible).toBe(true)
  expect(dock.workspacePanel(win)).toBeNull()
  await dock.move(guest.id, 'dock')
  expect(dock.workspacePanel(win)).toEqual(shown)
  guest.emit('devtools-closed')
  expect(dock.workspacePanel(win)).toBeNull()
})

it('reports the actual custom inspector connection to MCP, separately from the selected tab', async () => {
  const { guest, dock, view } = await openInspector()
  Object.assign(view.webContents, { getURL: () => 'devtools://devtools/bundled/devtools_app.html' })
  Object.assign(guest, { isDevToolsOpened: () => false })
  expect(dock.state.targetOpen).toBe(false)
  guest.emit('devtools-opened')
  expect(dock.state.targetOpen).toBe(true)
  dock.setBounds(view.getBounds(), false, true)
  expect(dock.state.targetOpen).toBe(true)
  await dock.move(guest.id, 'detach')
  expect(dock.state.targetOpen).toBe(true)
  guest.emit('devtools-closed')
  expect(dock.state.targetOpen).toBe(false)
})

it('does not cover the loading state or a different tab while Chromium starts', async () => {
  const { dock, guest, view } = await openInspector()
  const phase = vi.fn()
  dock.on('frontend', phase)
  expect(view.setVisible).toHaveBeenLastCalledWith(false)
  dock.setBounds({ x: 5, y: 7, width: 410, height: 600 }, false, true)
  guest.emit('devtools-opened')
  expect(phase).toHaveBeenLastCalledWith(guest.id, 'ready')
  expect(view.setVisible).toHaveBeenLastCalledWith(false)
  dock.close()
  expect(phase).toHaveBeenCalledOnce()
})

it.each(['devtools-closed', 'destroyed', 'render-process-gone', 'did-fail-load'])(
  'clears a disconnected independent inspector on %s without switching the active tab',
  async (reason) => {
    const { dock, guest, win, view } = await openInspector()
    const phase = vi.fn(),
      placement = vi.fn()
    dock.on('frontend', phase)
    dock.on('placement', placement)
    guest.emit('devtools-opened')
    expect(await dock.move(guest.id, 'detach')).toBe(true)
    const popup = windows.at(-1)!
    const startup = dock.networkInitialization(guest)!
    const frontend = view.webContents
    frontend.emit('did-fail-load', {}, -2, '', '', false)
    expect(dock.isOpen).toBe(true)
    if (reason === 'devtools-closed') guest.emit(reason)
    else {
      if (reason === 'destroyed') view.webContents = undefined
      frontend.emit(reason, {}, -2, '', '', true)
    }
    expect(dock.isOpen).toBe(false)
    expect(popup.destroyed).toBe(true)
    expect(await startup).toBe(false)
    expect(phase.mock.calls).toEqual([
      [guest.id, 'ready'],
      [guest.id, 'lost']
    ])
    expect(placement.mock.calls).toEqual([[guest.id, true]])
    await dock.open(win, guest.id, { x: 2, y: 0, width: 400, height: 400 })
    frontend.emit('destroyed')
    expect(dock.isOpen).toBe(true)
    expect(phase).toHaveBeenLastCalledWith(guest.id, 'loading')
    guest.emit('devtools-opened')
    dock.close()
    expect(guest.listenerCount('devtools-closed')).toBe(0)
  }
)

it('removes the native child and listeners when opening Chromium throws', async () => {
  const { dock, guest, win } = await openInspector()
  dock.close()
  const phase = vi.fn()
  dock.on('frontend', phase)
  vi.mocked(guest.openDevTools).mockImplementationOnce(() => {
    throw Error('unavailable')
  })
  expect(() => dock.open(win, guest.id, { x: 2, y: 0, width: 400, height: 400 })).toThrow()
  expect(win.contentView.children).toHaveLength(0)
  expect(guest.listenerCount('devtools-opened')).toBe(0)
  expect(phase).toHaveBeenLastCalledWith(guest.id, 'lost')
})

it('waits for the previous binding to close before retrying, and ignores a cancelled retry', async () => {
  for (const cancel of [false, true]) {
    const { guest, dock, win, view } = await openInspector()
    const active = { devToolsWebContents: view.webContents }
    Object.defineProperty(guest, 'devToolsWebContents', { get: () => active.devToolsWebContents })
    const pending = dock.open(win, guest.id, view.getBounds(), true)
    expect(guest.openDevTools).toHaveBeenCalledOnce()
    if (cancel) dock.close()
    active.devToolsWebContents = undefined
    guest.emit('devtools-closed')
    await pending
    expect(guest.openDevTools).toHaveBeenCalledTimes(cancel ? 1 : 2)
    expect(dock.isOpen).toBe(!cancel)
    dock.close()
    expect(guest.listenerCount('devtools-closed')).toBe(0)
  }
})

it('still restores offline if a later profile is cancelled in the capture queue', async () => {
  vi.useFakeTimers()
  const { guest, host, choose, ready, stages, sendCommand, cleanup } = await networkFixture()
  const hold = Promise.withResolvers<void>()
  try {
    ready.resolve(true)
    expect(await choose('offline')).toBe(true)
    sendCommand.mockClear()
    const capture = guestManager.queueCapture(() => hold.promise)
    const replay = guestManager.reassertNetwork(guest)
    const result = choose('3g')
    await vi.advanceTimersByTimeAsync(400)
    const notice = stages.mock.calls.at(-1)![0]
    expect(guestManager.cancelNetworkChange(host, guest.id, notice.request)).toBe(true)
    expect(await result).toBe(false)
    hold.resolve()
    await capture
    await replay
    expect(sendCommand).toHaveBeenLastCalledWith(
      'Network.overrideNetworkState',
      expect.objectContaining({ offline: true })
    )
  } finally {
    hold.resolve()
    cleanup()
    vi.useRealTimers()
  }
})

it('cancels a prepared change when its inspector closes before the first write', async () => {
  vi.useFakeTimers()
  const { guest, choose, ready, stages, sendCommand, cleanup } = await networkFixture()
  const hold = Promise.withResolvers<void>()
  try {
    ready.resolve(true)
    const capture = guestManager.queueCapture(() => hold.promise)
    const result = choose('offline')
    await vi.advanceTimersByTimeAsync(400)
    expect(stages).toHaveBeenLastCalledWith(expect.objectContaining({ stage: 'waiting' }))
    const replay = guestManager.reassertNetwork(guest, true)
    hold.resolve()
    await capture
    await replay
    expect(await result).toBe(false)
    expect(sendCommand).not.toHaveBeenCalled()
    expect(stages).toHaveBeenLastCalledWith(expect.objectContaining({ stage: 'cancelled' }))
  } finally {
    hold.resolve()
    cleanup()
    vi.useRealTimers()
  }
})

it('restores the offline bit before a queued user reconnect can release it', async () => {
  const { guest, choose, ready, sendCommand, cleanup } = await networkFixture()
  const hold = Promise.withResolvers<void>()
  try {
    ready.resolve(true)
    expect(await choose('offline')).toBe(true)
    expect(guestManager.offlineSimulation).toBe(true)
    sendCommand.mockClear()
    const capture = guestManager.queueCapture(() => hold.promise)
    const replay = guestManager.reassertNetwork(guest, true)
    const reconnect = choose('normal')
    expect(guestManager.offlineSimulation).toBe(true)
    hold.resolve()
    await capture
    await replay
    expect(await reconnect).toBe(true)
    expect(
      sendCommand.mock.calls
        .filter(([method]) => method === 'Network.overrideNetworkState')
        .map(([, params]) => (params as { offline: boolean }).offline)
    ).toEqual([true, false])
    expect(guestManager.offlineSimulation).toBe(false)
  } finally {
    hold.resolve()
    cleanup()
  }
})

it('replays applied limits after frontend loss but never across identity reset', async () => {
  const { choose, ready, guest, events, sendCommand, cleanup } = await networkFixture()
  try {
    ready.resolve(true)
    expect(await choose('offline')).toBe(true)
    sendCommand.mockClear()
    events.mockClear()
    await guestManager.reassertNetwork(guest)
    expect(sendCommand).toHaveBeenLastCalledWith(
      'Network.overrideNetworkState',
      expect.objectContaining({ offline: true })
    )
    expect(events).not.toHaveBeenCalled()
    sendCommand.mockClear()
    const replay = guestManager.reassertNetwork(guest)
    guestManager.resetNetwork()
    await replay
    await guestManager.queueCapture(async () => {})
    expect(
      sendCommand.mock.calls.some(([, params]) => (params as { offline?: boolean })?.offline)
    ).toBe(false)
    expect(sendCommand).toHaveBeenLastCalledWith('Network.disable')
  } finally {
    cleanup()
  }
})
