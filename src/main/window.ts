import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { app, BrowserWindow, screen, shell } from 'electron'
import { APP_NAME } from '@shared/constants'
import { customProfile } from '@shared/custom-devices'
import { DEFAULT_DEVICE_ID, DEFAULT_ZOOM, findDevice, type DeviceSpec } from '@shared/devices'
import type { IpcEventChannel, IpcEvents } from '@shared/ipc'
import type { SettingsStore } from './store'
import { resolveTheme, windowBackgroundColor } from './theme'
import { createLogger } from './logger'
import { storageAccess } from './web-storage'
import { DEFAULT_WINDOW, localWindowSize, type WindowSizer } from './window-sizes'

const log = createLogger('window')

export { DEFAULT_WINDOW }

export interface NativeFrameSize {
  width: number
  height: number
}

let mainWindow: BrowserWindow | null = null
export const SHELL_ENTRY_FILE = join(import.meta.dirname, '../renderer/index.html')

export function getMainWindow(): BrowserWindow | null {
  return mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
}

/**
 * Window size at which the simulated device is fully visible next to a DevTools column,
 * clamped to the work area. PC presets fill whatever column they get, so they keep the default.
 */
export function sizeForDevice(
  device: DeviceSpec,
  zoom: number,
  area: Electron.Rectangle,
  frame: NativeFrameSize = { width: 0, height: 0 },
  sizeFor: WindowSizer = localWindowSize
): { width: number; height: number } {
  return framedSize(sizeFor(device, zoom), area, frame)
}

function framedSize(size: NativeFrameSize, area: Electron.Rectangle, frame: NativeFrameSize) {
  return {
    width: Math.min(size.width + frame.width, area.width),
    height: Math.min(size.height + frame.height, area.height)
  }
}

function nativeFrameSize(win: BrowserWindow): NativeFrameSize {
  const outer = win.getBounds()
  const content = win.getContentBounds()
  return {
    width: Math.max(0, outer.width - content.width),
    height: Math.max(0, outer.height - content.height)
  }
}

/**
 * Official rule (`setBrowserOptions`): the window's minimum width follows the simulated
 * device, `deviceWidth + 70 + 387 + 100`, so the frame and the DevTools column always fit.
 * On top of that the window grows (never shrinks) until the whole device at the current zoom
 * is visible, so switching to a taller preset or zooming in does not leave the frame cut off.
 * Everything is clamped to the current display so large presets (iPad Pro) stay on screen.
 */
export function fitWindowToDevice(
  device: DeviceSpec,
  zoom: number,
  sizeFor: WindowSizer = localWindowSize,
  autoFit = false
): void {
  const win = getMainWindow()
  if (!win) return
  const area = screen.getDisplayMatching(win.getBounds()).workArea
  // macOS hiddenInset is effectively frameless. Native Windows/Linux title/menu bars reduce the
  // content area, so size the *outer* window by that measured inset. We keep persisting outer
  // bounds; unlike `useContentSize`, this therefore cannot add the frame again on every launch.
  const frame = nativeFrameSize(win)
  const isPc = device.platform === 'pc'
  // In auto mode the simulated screen follows the window. A tablet's
  // unscaled minimum would prevent shrinking the window after rotation.
  const size = autoFit ? DEFAULT_WINDOW : sizeFor(device, zoom)
  const minWidth = Math.min(size.minWidth + frame.width, area.width)
  const minHeight = Math.min(size.minHeight + frame.height, area.height)
  win.setMinimumSize(minWidth, minHeight)
  if (autoFit) return
  if (win.isFullScreen() || win.isMaximized()) return
  const bounds = win.getBounds()
  const wanted = framedSize(size, area, frame)
  const width = Math.max(bounds.width, minWidth, isPc ? 0 : wanted.width)
  const height = isPc ? bounds.height : Math.max(bounds.height, wanted.height)
  if (width === bounds.width && height === bounds.height) return
  const x = Math.max(area.x, Math.min(bounds.x, area.x + area.width - width))
  const y = Math.max(area.y, Math.min(bounds.y, area.y + area.height - height))
  win.setBounds({ x, y, width, height }, true)
}

export function sendToRenderer<C extends IpcEventChannel>(channel: C, payload: IpcEvents[C]): void {
  const win = getMainWindow()
  if (win) win.webContents.send(channel, payload)
}

export function createMainWindow(
  settings: SettingsStore,
  onShown?: () => void,
  sizeFor: WindowSizer = localWindowSize
): BrowserWindow {
  const existing = getMainWindow()
  if (existing) {
    existing.show()
    onShown?.()
    existing.focus()
    return existing
  }

  const bounds = restoreBounds(settings, sizeFor)
  const { dark } = resolveTheme()

  const nativeChrome =
    process.platform === 'darwin'
      ? ({
          titleBarStyle: 'hiddenInset',
          trafficLightPosition: { x: 12, y: 19 }
        } as const)
      : {}

  const win = new BrowserWindow({
    ...bounds,
    ...nativeChrome,
    minWidth: DEFAULT_WINDOW.minWidth,
    minHeight: DEFAULT_WINDOW.minHeight,
    show: false,
    title: APP_NAME,
    backgroundColor: windowBackgroundColor(dark),
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/shell.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
      spellcheck: false
    }
  })
  mainWindow = win

  // Only new automatic windows need this correction. Saved bounds already
  // include the native frame, and manual zoom grows through fitWindowToDevice.
  if (!settings.get().windowBounds && settings.get().autoFit) {
    const frame = nativeFrameSize(win)
    const area = screen.getDisplayMatching(win.getBounds()).workArea
    const outer = framedSize(bounds, area, frame)
    if (outer.width !== bounds.width || outer.height !== bounds.height) {
      win.setSize(outer.width, outer.height)
      win.center()
    }
  }

  // App startup waits for the first show attempt. macOS can deliver ready-to-show and
  // complete show() without emitting a separate visibility transition.
  const show = () => {
    clearTimeout(fallback)
    win.off('ready-to-show', show)
    if (win.isDestroyed()) return
    win.show()
    onShown?.()
  }
  const fallback = setTimeout(show, 2500)
  win.once('ready-to-show', show)
  win.on('close', () => persistBounds(win, settings))
  win.on('closed', () => {
    storageAccess.release()
    mainWindow = null
  })

  // The shell renderer never opens new windows; external links go to the OS browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  const guardShellNavigation = (event: Electron.Event, url: string) => {
    if (!isCurrentShellUrl(url)) {
      event.preventDefault()
      log.warn('blocked shell navigation', url)
    }
  }
  win.webContents.on('will-navigate', guardShellNavigation)
  win.webContents.on('will-redirect', guardShellNavigation)
  win.webContents.on('did-navigate', () => storageAccess.release())

  if (!app.isPackaged && process.env['ELECTRON_RENDERER_URL']) {
    void win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void win.loadFile(SHELL_ENTRY_FILE)
  }
  return win
}

export function isTrustedShellUrl(
  url: string,
  devUrl?: string,
  shellFile = SHELL_ENTRY_FILE
): boolean {
  try {
    const candidate = new URL(url)
    if (devUrl) {
      const dev = new URL(devUrl)
      return (
        (dev.protocol === 'http:' || dev.protocol === 'https:') &&
        candidate.protocol === dev.protocol &&
        candidate.origin === dev.origin
      )
    }
    return candidate.protocol === 'file:' && fileURLToPath(candidate) === shellFile
  } catch {
    return false
  }
}

export function isCurrentShellUrl(url: string): boolean {
  const devUrl = !app.isPackaged ? process.env['ELECTRON_RENDERER_URL'] : undefined
  return isTrustedShellUrl(url, devUrl)
}

function restoreBounds(settings: SettingsStore, sizeFor: WindowSizer) {
  const { windowBounds: saved, deviceId, zoom, autoFit } = settings.get()
  // First launch: size the window so the default device is fully visible (centred by Electron).
  if (!saved && autoFit && deviceId !== DEFAULT_DEVICE_ID)
    return framedSize(DEFAULT_WINDOW, screen.getPrimaryDisplay().workArea, { width: 0, height: 0 })
  const custom = settings.get().customDevices?.find((row) => row.id === deviceId)
  if (!saved)
    return sizeForDevice(
      custom ? customProfile(custom).device : findDevice(deviceId),
      autoFit ? DEFAULT_ZOOM : zoom,
      screen.getPrimaryDisplay().workArea,
      undefined,
      sizeFor
    )
  const display = screen.getDisplayMatching(saved)
  const { x, y, width, height } = display.workArea
  const fits =
    saved.x >= x - 20 &&
    saved.y >= y - 20 &&
    saved.x + saved.width <= x + width + 20 &&
    saved.y + saved.height <= y + height + 20
  return fits
    ? saved
    : { width: Math.min(saved.width, width), height: Math.min(saved.height, height) }
}

function persistBounds(win: BrowserWindow, settings: SettingsStore): void {
  if (win.isMinimized() || win.isFullScreen()) return
  try {
    settings.patch({ windowBounds: win.getNormalBounds() })
  } catch {
    log.warn('could not save window bounds')
  }
}
