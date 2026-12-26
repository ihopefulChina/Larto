import { describe, expect, it, vi } from 'vitest'
import type { MenuItemConstructorOptions } from 'electron'
import { DEFAULT_SETTINGS } from '../src/shared/settings'
import { LOCAL_DEVICE_PROFILES } from '../src/shared/devices'

vi.mock('electron', () => ({
  app: { name: 'Larto' },
  clipboard: { writeText: vi.fn() },
  dialog: { showMessageBox: vi.fn() },
  Menu: { buildFromTemplate: vi.fn(), setApplicationMenu: vi.fn() },
  shell: { openExternal: vi.fn(), openPath: vi.fn() },
  BrowserWindow: class {},
  screen: {}
}))

const { createMenuTemplate } = await import('../src/main/menu')

function makeDeps() {
  return {
    deviceProfiles: LOCAL_DEVICE_PROFILES,
    settings: {
      get: () => DEFAULT_SETTINGS,
      patch: vi.fn()
    },
    updater: { check: vi.fn().mockResolvedValue({ status: 'notAvailable' }) },
    getLang: () => 'en-US' as const,
    sendCommand: vi.fn(),
    diagnostics: () => 'diagnostics'
  }
}

function items(value: MenuItemConstructorOptions['submenu']): MenuItemConstructorOptions[] {
  return Array.isArray(value) ? value : []
}

function collectAccelerators(menu: MenuItemConstructorOptions[]): string[] {
  return menu.flatMap((item) => [
    ...(item.accelerator ? [String(item.accelerator)] : []),
    ...collectAccelerators(items(item.submenu))
  ])
}

describe('native application menu', () => {
  it('reads the current debugger preference at click time while the shell is still starting', () => {
    const deps = makeDeps()
    const menu = createMenuTemplate(deps as never, 'win32')
    const toggle = menu
      .flatMap((m) => items(m.submenu))
      .find((item) => item.accelerator === 'CmdOrCtrl+Shift+D')
    for (const shown of [false, true]) {
      deps.settings.get = () => ({ ...DEFAULT_SETTINGS, showDevTools: shown })
      toggle?.click?.({} as never, undefined, {} as never)
      expect(deps.sendCommand).toHaveBeenLastCalledWith({ type: 'toggleDevTools', show: !shown })
    }
  })
  it('distinguishes automatic from manual zoom and suspends auto fit on PC', () => {
    const deps = makeDeps()
    const zoom = (deviceId: string) => {
      deps.settings.get = () => ({ ...DEFAULT_SETTINGS, autoFit: true, deviceId })
      const root = createMenuTemplate(deps as never, 'darwin')
      return items(root.flatMap((m) => items(m.submenu)).find((m) => m.label === 'Zoom')?.submenu)
    }
    const active = zoom('ipad-pro')
    expect(active.filter((item) => item.checked).map((item) => item.label)).toEqual(['Auto fit'])
    active.find((item) => item.label === 'Auto fit')?.click?.({} as never, undefined, {} as never)
    expect(deps.sendCommand).toHaveBeenCalledWith({ type: 'setAutoFit', enabled: false })
    const desktop = zoom('pc-mac')
    expect(desktop.map((item) => item.label)).not.toContain('Auto fit')
    expect(desktop.filter((item) => item.checked).map((item) => item.label)).toEqual(['100%'])
  })
  it('keeps macOS-only system roles out of Windows and Linux menus', () => {
    const mac = createMenuTemplate(makeDeps() as never, 'darwin')
    const windows = createMenuTemplate(makeDeps() as never, 'win32')
    const linux = createMenuTemplate(makeDeps() as never, 'linux')

    const macRoles = items(mac[0]?.submenu).map((item) => item.role)
    expect(macRoles).toEqual(expect.arrayContaining(['services', 'hide', 'hideOthers', 'unhide']))
    for (const menu of [windows, linux]) {
      const roles = items(menu[0]?.submenu).map((item) => item.role)
      expect(roles).not.toEqual(
        expect.arrayContaining(['services', 'hide', 'hideOthers', 'unhide'])
      )
      const help = menu.at(-1)
      expect(items(help?.submenu)[0]?.label).toBe('About Larto')
    }
  })

  it('uses CommandOrControl accelerators on every platform', () => {
    for (const platform of ['darwin', 'win32', 'linux'] as const) {
      const accelerators = collectAccelerators(createMenuTemplate(makeDeps() as never, platform))
      expect(accelerators).not.toContain('CmdOrCtrl+F')
      expect(accelerators).not.toContain('CmdOrCtrl+G')
      expect(accelerators).not.toContain('F3')
      const menu = createMenuTemplate(makeDeps() as never, platform)
      expect(items(menu[1]?.submenu).map((item) => item.label)).toEqual(
        expect.arrayContaining(['Find in page…', 'Next match', 'Previous match'])
      )
      expect(accelerators).toContain('CmdOrCtrl+R')
      expect(accelerators).toContain('CmdOrCtrl+Shift+R')
      expect(accelerators.every((value) => !/(^|\+)Cmd\+/.test(value))).toBe(true)
    }
  })
})
