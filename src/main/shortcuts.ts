import type { WebContents } from 'electron'
import type { ShortcutContext } from '@shared/shortcuts'
import { isDeepStrictEqual } from 'node:util'
import type { ShellCommand } from '@shared/ipc'
import {
  chordFor,
  effectiveShortcuts,
  localShortcuts,
  type ShortcutChanges,
  type Shortcuts,
  type ShortcutAction
} from '@shared/shortcuts'
import type { RustSidecarClient } from './rust-sidecar'

const commands: Record<ShortcutAction, ShellCommand> = {
  back: { type: 'history', direction: 'back' },
  forward: { type: 'history', direction: 'forward' },
  openPreview: { type: 'openPreview' },
  quickActions: { type: 'quickActions' },
  find: { type: 'findInPage', action: 'open' },
  findNext: { type: 'findInPage', action: 'next' },
  findPrevious: { type: 'findInPage', action: 'previous' }
}

type Input = Pick<
  Electron.Input,
  'type' | 'code' | 'meta' | 'control' | 'alt' | 'shift' | 'isComposing' | 'isAutoRepeat'
>

function compile(bindings: Shortcuts, source: 'Rust' | 'TypeScript') {
  const chords = new Map<string, ShellCommand>()
  function apply(changes?: ShortcutChanges) {
    const active = effectiveShortcuts(bindings, changes)
    chords.clear()
    for (const action of Object.keys(commands) as ShortcutAction[]) {
      for (const key of active[action]) chords.set(key, commands[action])
    }
  }
  apply()
  function resolve(input: Input) {
    if (
      input.type !== 'keyDown' ||
      input.isComposing ||
      input.isAutoRepeat ||
      !input.code ||
      input.code.includes('+')
    )
      return
    const key = chordFor(input.code, input.meta, input.control, input.alt, input.shift)
    return chords.get(key)
  }
  return { source, bindings, resolve, apply }
}

// Only the trusted shell can temporarily yield its accelerators. Never put
// the guest, a login window or an inspector into recording mode.
const contexts = new WeakMap<WebContents, ShortcutContext>()
export function setShortcutContext(shell: WebContents, context: ShortcutContext) {
  if (!['record', 'resize', 'normal'].includes(context)) throw new Error('Invalid shortcut context')
  if (shell.isDestroyed()) return
  shell.setIgnoreMenuShortcuts(context === 'record')
  if (context === 'normal') contexts.delete(shell)
  else contexts.set(shell, context)
}
export function yieldShortcut(shell: WebContents, input: Input) {
  const context = contexts.get(shell)
  return (
    context === 'record' ||
    (context === 'resize' &&
      input.alt &&
      (input.code === 'ArrowLeft' || input.code === 'ArrowRight'))
  )
}

export async function loadShortcuts(
  client?: Pick<RustSidecarClient, 'request'>,
  mac = process.platform === 'darwin'
) {
  const expected = { mac: localShortcuts(true), other: localShortcuts(false) }
  const platform = mac ? 'mac' : 'other'
  if (client) {
    try {
      const table = await client.request<typeof expected>('window.shortcuts', {})
      if (isDeepStrictEqual(table, expected)) return compile(table[platform], 'Rust')
    } catch {
      // Older sidecars have no binding table. No key waits for the sidecar.
    }
  }
  return compile(expected[platform], 'TypeScript')
}
