import { afterEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { findDevice } from '../src/shared/devices'
import { localWindowSize } from '../src/main/window-sizes'
import type { SettingsStore } from '../src/main/store'

const { newWindow, workArea } = vi.hoisted(() => ({
  newWindow: vi.fn(),
  workArea: { x: -1600, y: 10, width: 1600, height: 1000 }
}))

vi.mock('electron', () => ({
  app: {},
  BrowserWindow: newWindow,
  nativeTheme: {
    themeSource: 'dark',
    shouldUseDarkColors: true,
    on: vi.fn(),
    off: vi.fn()
  },
  screen: {
    getDisplayMatching: () => ({ workArea }),
    getPrimaryDisplay: () => ({ workArea })
  },
  shell: {}
}))

const { isTrustedShellUrl, sizeForDevice, createMainWindow, fitWindowToDevice, getMainWindow } =
  await import('../src/main/window')

describe('sizeForDevice', () => {
  const area = { x: 0, y: 0, width: 2000, height: 1400 }

  it('adds native frame insets to preserve the intended content area', () => {
    const device = findDevice('iphone-17-pro')
    const frameless = sizeForDevice(device, 75, area)
    const framed = sizeForDevice(device, 75, area, { width: 16, height: 54 })
    expect(framed).toEqual({ width: frameless.width + 16, height: frameless.height + 54 })
  })

  it('clamps the complete outer window to the display work area', () => {
    const area = { x: 0, y: 0, width: 1000, height: 700 }
    const framed = sizeForDevice(findDevice('ipad-pro'), 100, area, {
      width: 16,
      height: 54
    })
    expect(framed).toEqual({ width: 1000, height: 700 })
  })
})

describe('host window sizing', () => {
  const phone = findDevice('iphone-17-pro')
  const saved = { x: -1100, y: 50, width: 1000, height: 760 }

  function open(windowBounds?: Electron.Rectangle, autoFit = false) {
    const sizeFor = vi.fn(localWindowSize)
    const getBounds = vi.fn(() => saved)
    const win = Object.assign(new EventEmitter(), {
      webContents: { setWindowOpenHandler: vi.fn(), on: vi.fn() },
      isDestroyed: () => false,
      loadFile: vi.fn(),
      loadURL: vi.fn(),
      show: vi.fn(),
      isFullScreen: vi.fn(() => false),
      isMaximized: vi.fn(() => false),
      getBounds,
      getContentBounds: () => ({ width: getBounds().width - 16, height: getBounds().height - 54 }),
      setMinimumSize: vi.fn(),
      setSize: vi.fn(),
      center: vi.fn(),
      setBounds: vi.fn()
    })
    newWindow.mockImplementationOnce(function () {
      return win
    })
    const settings = {
      get: () => ({ deviceId: phone.id, zoom: 75, windowBounds, autoFit })
    } as SettingsStore
    createMainWindow(settings, undefined, sizeFor)
    win.emit('ready-to-show')
    return { win, sizeFor }
  }

  afterEach(() => {
    getMainWindow()?.emit('closed')
    newWindow.mockClear()
  })

  it('uses the startup preset before any native frame exists', () => {
    const { sizeFor } = open()
    expect(sizeFor).toHaveBeenCalledExactlyOnceWith(phone, 75)
    expect(newWindow).toHaveBeenCalledWith(expect.objectContaining({ width: 1180, height: 766 }))
  })

  it('restores saved outer bounds then measures the frame and clamps to a left-hand display', () => {
    const { win, sizeFor } = open(saved)
    expect(newWindow).toHaveBeenCalledWith(expect.objectContaining(saved))
    expect(sizeFor).not.toHaveBeenCalled()
    fitWindowToDevice(phone, 100, sizeFor)
    expect(sizeFor).toHaveBeenCalledExactlyOnceWith(phone, 100)
    expect(win.setMinimumSize).toHaveBeenCalledWith(975, 694)
    expect(win.setBounds).toHaveBeenCalledWith({ x: -1196, y: 10, width: 1196, height: 1000 }, true)
  })

  it('gives auto fit a full phone on a tall display and accounts for native borders once', () => {
    const { win, sizeFor } = open(undefined, true)
    expect(sizeFor).toHaveBeenCalledExactlyOnceWith(phone, 100)
    expect(newWindow).toHaveBeenCalledWith(expect.objectContaining({ width: 1180, height: 984 }))
    expect(win.setSize).toHaveBeenCalledExactlyOnceWith(1196, 1000)
    expect(win.center).toHaveBeenCalledOnce()
  })

  it('retains the saved outer bounds in auto mode including on a small screen', () => {
    const { win, sizeFor } = open(saved, true)
    expect(newWindow).toHaveBeenCalledWith(expect.objectContaining(saved))
    expect(win.setSize).not.toHaveBeenCalled()
    expect(win.center).not.toHaveBeenCalled()
    expect(sizeFor).not.toHaveBeenCalled()
  })

  it('allows a tablet to use a compact window without growing it in auto mode', () => {
    const { win, sizeFor } = open(saved)
    fitWindowToDevice(findDevice('ipad-pro'), 100, sizeFor, true)
    expect(win.setMinimumSize).toHaveBeenCalledWith(925, 694)
    expect(win.setBounds).not.toHaveBeenCalled()
  })

  it('does not force a PC to its initial size or shrink an already larger window', () => {
    const { win, sizeFor } = open(saved)
    fitWindowToDevice(findDevice('pc-windows'), 150, sizeFor)
    expect(win.setMinimumSize).toHaveBeenCalledWith(925, 694)
    expect(win.setBounds).not.toHaveBeenCalled()
    win.getBounds.mockReturnValue({ ...saved, width: 1500, height: 940 })
    fitWindowToDevice(phone, 50, sizeFor)
    expect(win.setBounds).not.toHaveBeenCalled()
  })

  it.each(['isFullScreen', 'isMaximized'] as const)('only adjusts minimums when %s', (mode) => {
    const { win, sizeFor } = open(saved)
    win[mode].mockReturnValue(true)
    fitWindowToDevice(findDevice('ipad-pro'), 150, sizeFor)
    expect(win.setMinimumSize).toHaveBeenCalledWith(1597, 694)
    expect(win.setBounds).not.toHaveBeenCalled()
  })
})

describe('trusted shell URL', () => {
  const shellFile = resolve('fixtures', 'app.asar', 'out', 'renderer', 'index.html')

  it('allows only the packaged renderer file when no dev server is configured', () => {
    expect(isTrustedShellUrl(pathToFileURL(shellFile).href, undefined, shellFile)).toBe(true)
    expect(isTrustedShellUrl('file:///tmp/untrusted.html', undefined, shellFile)).toBe(false)
    expect(isTrustedShellUrl('https://example.com/', undefined, shellFile)).toBe(false)
  })

  it('matches a development origin instead of a string prefix', () => {
    const dev = 'http://127.0.0.1:5173/'
    expect(isTrustedShellUrl('http://127.0.0.1:5173/settings', dev, shellFile)).toBe(true)
    expect(isTrustedShellUrl('http://127.0.0.1:51730/', dev, shellFile)).toBe(false)
    expect(isTrustedShellUrl('http://127.0.0.1:5173.attacker.example/', dev, shellFile)).toBe(false)
    expect(isTrustedShellUrl('blob:http://127.0.0.1:5173/untrusted', dev, shellFile)).toBe(false)
  })
})
