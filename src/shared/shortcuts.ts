// Ordered like Electron Input modifiers. Only trusted workbench commands are
// eligible here. Native menu accelerators stay with Electron.
export function localShortcuts(mac: boolean) {
  const primary = mac ? 'Meta' : 'Control'
  return {
    back: [mac ? 'Meta+BracketLeft' : 'Alt+ArrowLeft'],
    forward: [mac ? 'Meta+BracketRight' : 'Alt+ArrowRight'],
    quickActions: [primary + '+Shift+KeyK'],
    openPreview: [primary + '+Shift+KeyP'],
    find: [primary + '+KeyF'],
    findNext: [primary + '+KeyG', 'F3'],
    findPrevious: [primary + '+Shift+KeyG', 'Shift+F3']
  }
}

export type Shortcuts = ReturnType<typeof localShortcuts>
export type ShortcutAction = keyof Shortcuts

export function ariaShortcut(chord: string): string {
  return chord
    .replace('Digit', '')
    .replace('BracketLeft', '[')
    .replace('BracketRight', ']')
    .replace(/\bKey([A-Z])$/, '$1')
}

export function shortcutLabel(chord: string): string {
  return ariaShortcut(chord)
    .replace('Meta+Shift+', '⇧⌘')
    .replace('Meta+', '⌘')
    .replace('Control+', 'Ctrl+')
    .replace('Alt+Arrow', 'Alt+')
}

// Support both the displayed symbols and typed names e.g. "Cmd + Shift + P".
export function matchesShortcut(label: string | undefined, query: string): boolean {
  const normalize = (s: string) =>
    s
      .normalize('NFKC')
      .toLowerCase()
      .replace(/\s+/g, '')
      .replace(/⌥⌘/g, 'cmd+alt+')
      .replace(/⇧⌘/g, 'cmd+shift+')
      .replace(/⌘/g, 'cmd+')
      .replace(/⌥/g, 'alt+')
      .replace(/^(command|meta)\+/, 'cmd+')
      .replace(/^control\+/, 'ctrl+')
      .replace(/^(shift|alt)\+(cmd|ctrl)\+/, '$2+$1+')
  return !!label && normalize(label) === normalize(query)
}

// Physical slots are stable even if the primary action is unbound.
export const shortcutSlots = {
  quickActions: ['quickActions', 0],
  openPreview: ['openPreview', 0],
  back: ['back', 0],
  forward: ['forward', 0],
  find: ['find', 0],
  findPrevious: ['findPrevious', 0],
  findPreviousAlt: ['findPrevious', 1],
  findNext: ['findNext', 0],
  findNextAlt: ['findNext', 1]
} as const
export type ShortcutSlot = keyof typeof shortcutSlots
export const slots = Object.keys(shortcutSlots) as ShortcutSlot[]
export type ShortcutPlatform = 'darwin' | 'win32' | 'linux'
export type ShortcutChanges = Partial<Record<ShortcutSlot, string | null>>
export type ShortcutOverrides = Partial<Record<ShortcutPlatform, ShortcutChanges>>
export type ShortcutContext = 'normal' | 'resize' | 'record'
export function shortcutPlatform(platform: string): ShortcutPlatform {
  return platform === 'darwin' || platform === 'win32' ? platform : 'linux'
}

export function chordFor(
  code: string,
  meta: boolean,
  control: boolean,
  alt: boolean,
  shift: boolean
) {
  return (
    (meta ? 'Meta+' : '') +
    (control ? 'Control+' : '') +
    (alt ? 'Alt+' : '') +
    (shift ? 'Shift+' : '') +
    code
  )
}

const reserved = new Set([
  'KeyA',
  'KeyC',
  'KeyD',
  'KeyH',
  'KeyL',
  'KeyM',
  'KeyQ',
  'KeyR',
  'KeyV',
  'KeyW',
  'KeyX',
  'KeyY',
  'KeyZ',
  'Shift+KeyD',
  'Shift+KeyR',
  'Shift+KeyV',
  'Shift+KeyW',
  'Shift+KeyZ',
  'Shift+KeyQ',
  'Comma',
  'Shift+Delete',
  'Alt+KeyI',
  'Alt+KeyS'
])
export function shortcutError(key: string, mac: boolean): 'reserved' | 'invalid' | undefined {
  if (!mac && (key === 'Alt+ArrowLeft' || key === 'Alt+ArrowRight')) return
  if (/^(Shift\+)?F([1-9]|12)$/.test(key)) return
  if (/^(Shift\+)?F1[01]$/.test(key)) return 'reserved'
  const prefix = mac ? 'Meta+' : 'Control+'
  if (!key.startsWith(prefix)) return 'invalid'
  const rest = key.slice(prefix.length)
  if (reserved.has(rest) || (mac && /^Shift\+Digit[3-6]$/.test(rest))) return 'reserved'
  if (!/^(Shift\+)?(Key[A-Z]|Digit[0-9]|BracketLeft|BracketRight)$/.test(rest)) return 'invalid'
}

export function shortcutValue(defaults: Shortcuts, changes: ShortcutChanges, slot: ShortcutSlot) {
  const [action, index] = shortcutSlots[slot]
  return changes[slot] === undefined ? defaults[action][index]! : changes[slot]
}

export function effectiveShortcuts(defaults: Shortcuts, changes?: ShortcutChanges): Shortcuts {
  if (!changes) return defaults
  const result: Shortcuts = {
    quickActions: [],
    openPreview: [],
    back: [],
    forward: [],
    find: [],
    findPrevious: [],
    findNext: []
  }
  for (const slot of slots) {
    const chord = shortcutValue(defaults, changes, slot)
    if (chord) result[shortcutSlots[slot][0]].push(chord)
  }
  return result
}

export function normalizeShortcutOverrides(input: unknown): ShortcutOverrides {
  const result: ShortcutOverrides = {}
  if (!input || typeof input !== 'object' || Array.isArray(input)) return result
  for (const platform of ['darwin', 'win32', 'linux'] as const) {
    const raw = (input as Record<string, unknown>)[platform]
    if (
      !raw ||
      typeof raw !== 'object' ||
      Array.isArray(raw) ||
      Object.keys(raw).some((k) => !Object.hasOwn(shortcutSlots, k))
    )
      continue
    const mac = platform === 'darwin'
    const defaults = localShortcuts(mac)
    const changes: ShortcutChanges = {}
    const used = new Set<string>()
    const valid = slots.every((slot) => {
      const original = shortcutValue(defaults, {}, slot)
      const key = Object.hasOwn(raw, slot) ? (raw as Record<string, unknown>)[slot] : original
      if (key !== null) {
        if (typeof key !== 'string' || shortcutError(key, mac) || used.has(key)) return false
        used.add(key)
      }
      if (key !== original) changes[slot] = key
      return true
    })
    if (valid && Object.keys(changes).length) result[platform] = changes
  }
  return result
}

export function shortcutTitle(label: string, chords: string[]) {
  return chords.length ? label + ' (' + chords.map(shortcutLabel).join(' / ') + ')' : label
}
export function shortcutAria(chords: string[]) {
  return chords.length ? chords.map(ariaShortcut).join(' ') : undefined
}
