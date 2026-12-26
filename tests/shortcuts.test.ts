import { expect, it, vi } from 'vitest'
import { SettingsSchema } from '../src/main/settings-schema'
import { loadShortcuts, setShortcutContext, yieldShortcut } from '../src/main/shortcuts'
import { RustSidecarClient } from '../src/main/rust-sidecar'
import {
  localShortcuts,
  effectiveShortcuts,
  normalizeShortcutOverrides,
  shortcutError,
  shortcutAria,
  shortcutTitle,
  shortcutLabel,
  ariaShortcut,
  matchesShortcut
} from '../src/shared/shortcuts'

const table = { mac: localShortcuts(true), other: localShortcuts(false) }
const key = {
  code: 'KeyF',
  type: 'keyDown',
  isComposing: false,
  isAutoRepeat: false,
  alt: false,
  shift: false,
  meta: false,
  control: false
}

it.each([true, false])(
  'matches only exact platform chords with no per-key IPC (mac=%s)',
  async (mac) => {
    const request = vi.fn().mockResolvedValue(structuredClone(table))
    const { source, bindings, resolve } = await loadShortcuts({ request }, mac)
    expect(source).toBe('Rust')
    expect(bindings).toEqual(localShortcuts(mac))
    const primary = { ...key, meta: mac, control: !mac }
    expect(resolve(primary)).toEqual({ type: 'findInPage', action: 'open' })
    expect(resolve({ ...primary, code: 'KeyG', shift: true })).toEqual({
      type: 'findInPage',
      action: 'previous'
    })
    expect(resolve({ ...key, code: 'F3' })).toEqual({ type: 'findInPage', action: 'next' })
    expect(resolve({ ...key, code: 'F3', shift: true })).toEqual({
      type: 'findInPage',
      action: 'previous'
    })
    expect(resolve({ ...primary, code: 'KeyP', shift: true })).toEqual({ type: 'openPreview' })
    expect(resolve({ ...primary, code: 'KeyK', shift: true })).toEqual({ type: 'quickActions' })
    expect(
      resolve({ ...key, code: mac ? 'BracketRight' : 'ArrowRight', meta: mac, alt: !mac })
    ).toEqual({ type: 'history', direction: 'forward' })
    for (const patch of [
      { isComposing: true },
      { isAutoRepeat: true },
      { type: 'keyUp' },
      { shift: true },
      { alt: true },
      { control: true, meta: true },
      { control: mac, meta: !mac },
      { code: 'KeyP' },
      { code: 'KeyK' },
      { code: 'KeyR' },
      { code: 'F3' }
    ]) {
      expect(resolve({ ...primary, ...patch })).toBeUndefined()
    }
    expect(resolve({ ...key, code: 'Meta+KeyF' })).toBeUndefined()
    expect(request).toHaveBeenCalledExactlyOnceWith('window.shortcuts', {})
  }
)

it('rejects incomplete, conflicting, unknown, cross-platform and reordered bindings', async () => {
  for (const data of [
    null,
    {},
    { mac: table.mac },
    { mac: table.other, other: table.mac },
    ...[
      { find: ['Meta+KeyK'] },
      { find: table.mac.back },
      { findNext: ['F3', 'Meta+KeyG'] },
      { extra: ['KeyQ'] }
    ].map((p) => ({ ...table, mac: { ...table.mac, ...p } }))
  ]) {
    const result = await loadShortcuts({ request: vi.fn().mockResolvedValue(data) }, false)
    expect(result.source).toBe('TypeScript')
    expect(result.bindings).toEqual(table.other)
  }
  for (const client of [
    undefined,
    { request: vi.fn().mockRejectedValue(new Error('unknown method')) }
  ]) {
    expect((await loadShortcuts(client, true)).resolve({ ...key, meta: true })).toEqual({
      type: 'findInPage',
      action: 'open'
    })
  }
})

it('uses display labels, named modifiers and accessibility key names', () => {
  expect(ariaShortcut(table.mac.back[0]!)).toBe('Meta+[')
  expect(ariaShortcut(table.other.find[0]!)).toBe('Control+F')
  expect(shortcutLabel(table.mac.quickActions[0]!)).toBe('⇧⌘K')
  expect(shortcutLabel(table.other.forward[0]!)).toBe('Alt+Right')
  for (const q of ['⇧⌘P', 'Cmd + shift + P', 'Shift+Cmd+P', 'Command+Shift+P'])
    expect(matchesShortcut('⇧⌘P', q)).toBe(true)
  expect(matchesShortcut('Ctrl+F', 'Control + F')).toBe(true)
  expect(matchesShortcut('⌘F', 'Ｆ')).toBe(false)
  expect(matchesShortcut('⌘R', '⌘R')).toBe(true)
  expect(matchesShortcut('⌘F', '⌘G')).toBe(false)
})

if (process.env.LARTO_TEST_SIDECAR)
  it('can resolve workbench shortcuts after the prefetching sidecar stops', async () => {
    const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR })
    try {
      const { resolve, source } = await loadShortcuts(client, true)
      expect(source).toBe('Rust')
      await client.close()
      expect(resolve({ ...key, meta: true })).toEqual({ type: 'findInPage', action: 'open' })
    } finally {
      await client.close()
    }
  })

it('keeps only complete, non-conflicting platform deltas including unbound keys', () => {
  const changes = {
    darwin: { find: 'Meta+KeyG', findNext: 'Meta+KeyF', findNextAlt: null },
    win32: { find: 'Control+Shift+KeyF', quickActions: null }
  }
  const input = { ...changes, linux: { find: 'Shift+F3' }, unknown: { find: 'F2' } }
  expect(normalizeShortcutOverrides(input)).toEqual(changes)
  expect(SettingsSchema.parse({ shortcutOverrides: input, zoom: 85 })).toMatchObject({
    shortcutOverrides: changes,
    zoom: 85
  })
  expect(
    normalizeShortcutOverrides({ darwin: { find: 'Meta+KeyF', back: 'Meta+BracketLeft' } })
  ).toEqual({})
  expect(normalizeShortcutOverrides({ win32: { find: 'F3', findNextAlt: null } })).toEqual({
    win32: { find: 'F3', findNextAlt: null }
  })
  for (const bad of [
    false,
    [],
    { back: null, other: null },
    { toString: 'Meta+KeyT' },
    { find: 'Meta+KeyG' },
    { find: 'F3' },
    { find: 123 },
    { find: 'F1', back: 'F1' }
  ]) {
    expect(normalizeShortcutOverrides({ darwin: bad, win32: changes.win32 })).toEqual({
      win32: changes.win32
    })
  }
})

it('rejects plain typing, foreign modifiers, reserved native accelerators and malformed chords', () => {
  for (const mac of [true, false]) {
    const mod = mac ? 'Meta+' : 'Control+'
    for (const reserved of [
      'KeyC',
      'KeyV',
      'KeyX',
      'KeyZ',
      'KeyR',
      'Shift+KeyD',
      'Shift+KeyR',
      'Comma',
      'Alt+KeyI',
      'Alt+KeyS',
      'Shift+Delete'
    ]) {
      expect(shortcutError(mod + reserved, mac)).toBe('reserved')
    }
    for (const bad of [
      '',
      'KeyM',
      'Shift+KeyF',
      'Shift+Digit3',
      'F13',
      'Shift+F02',
      'F1\n',
      mod + 'Digit９',
      mod + 'Alt+KeyB',
      mod + 'Shift+Shift+KeyT',
      (mac ? 'Control+' : 'Meta+') + 'KeyT'
    ])
      expect(shortcutError(bad, mac)).toBeTruthy()
    for (const good of [
      'F1',
      'F12',
      'Shift+F2',
      mod + 'KeyB',
      mod + 'Shift+KeyF',
      mod + 'Digit2',
      mod + 'BracketRight'
    ])
      expect(shortcutError(good, mac)).toBeUndefined()
  }
  expect(shortcutError('Alt+ArrowRight', false)).toBeUndefined()
  expect(shortcutError('Alt+ArrowRight', true)).toBeTruthy()
  expect(shortcutError('Meta+Shift+Digit4', true)).toBe('reserved')
  expect(shortcutLabel('Control+Shift+Digit4')).toBe('Ctrl+Shift+4')
  expect(shortcutTitle('Back', [])).toBe('Back')
  expect(shortcutAria([])).toBeUndefined()
  expect(shortcutAria(['Meta+KeyG', 'F3'])).toBe('Meta+G F3')
  expect(matchesShortcut('⌥⌘S', 'Cmd + Alt + S')).toBe(true)
})

it('rebinds the live dispatcher without reloading defaults, even when both alternatives are disabled', async () => {
  const request = vi.fn().mockResolvedValue(table)
  const dispatcher = await loadShortcuts({ request }, true)
  const fn = dispatcher.resolve
  const changes = { find: 'Meta+Shift+KeyF', findNext: null, findNextAlt: null, quickActions: 'F3' }
  dispatcher.apply(changes)
  expect(fn({ ...key, meta: true })).toBeUndefined()
  expect(fn({ ...key, meta: true, shift: true })).toEqual({ type: 'findInPage', action: 'open' })
  expect(fn({ ...key, code: 'F3' })).toEqual({ type: 'quickActions' })
  expect(effectiveShortcuts(table.mac, changes).findNext).toEqual([])
  dispatcher.apply()
  expect(fn({ ...key, meta: true })).toEqual({ type: 'findInPage', action: 'open' })
  expect(fn({ ...key, code: 'F3' })).toEqual({ type: 'findInPage', action: 'next' })
  expect(request).toHaveBeenCalledOnce()
})

it('yields arrows only to the focused resize handle and reserves recording for the shell', () => {
  const shell = {
    isDestroyed: () => false,
    setIgnoreMenuShortcuts: vi.fn()
  } as unknown as Electron.WebContents
  const left = { ...key, alt: true, code: 'ArrowLeft' }
  setShortcutContext(shell, 'resize')
  expect(yieldShortcut(shell, left)).toBe(true)
  expect(yieldShortcut(shell, { ...key, meta: true })).toBe(false)
  setShortcutContext(shell, 'record')
  expect(yieldShortcut(shell, key)).toBe(true)
  expect(yieldShortcut({} as Electron.WebContents, key)).toBe(false)
  expect(shell.setIgnoreMenuShortcuts).toHaveBeenLastCalledWith(true)
  setShortcutContext(shell, 'normal')
  expect(shell.setIgnoreMenuShortcuts).toHaveBeenLastCalledWith(false)
  expect(yieldShortcut(shell, left)).toBe(false)
})

if (process.env.LARTO_TEST_SIDECAR)
  it('matches Rust preference normalization and conflict recovery on each host platform', async () => {
    const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR })
    try {
      const cases: unknown[] = [
        null,
        [],
        'bad',
        {
          linux: { findNextAlt: null, find: 'F3' },
          darwin: { back: null, find: 'Meta+BracketLeft' },
          win32: { forward: 'Alt+ArrowLeft' }
        }
      ]
      for (const prefix of ['Meta+', 'Meta+Shift+', 'Control+', 'Control+Shift+', 'Shift+', '']) {
        for (const name of [
          'KeyR',
          'KeyG',
          'KeyH',
          'KeyB',
          'Digit0',
          'Digit3',
          'KeyF',
          'KeyW',
          'F3',
          'F11',
          'F2',
          'BracketLeft',
          'ArrowLeft',
          'Delete',
          'Comma'
        ]) {
          cases.push(
            Object.fromEntries(
              ['darwin', 'win32', 'linux'].map((platform) => [
                platform,
                { find: prefix + name, openPreview: null }
              ])
            )
          )
        }
      }
      for (const shortcutOverrides of cases) {
        const result = await client.request<{ shortcutOverrides: unknown }>('settings.normalize', {
          settings: { shortcutOverrides }
        })
        expect(result.shortcutOverrides).toEqual(normalizeShortcutOverrides(shortcutOverrides))
      }
    } finally {
      await client.close()
    }
  })
