import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { I18nKey } from '@shared/i18n'
import {
  chordFor,
  matchesShortcut,
  normalizeShortcutOverrides,
  shortcutError,
  shortcutLabel,
  shortcutPlatform,
  shortcutSlots,
  shortcutValue,
  slots,
  type ShortcutAction,
  type ShortcutSlot
} from '@shared/shortcuts'
import { recordKeys } from '@/lib/shortcut-focus'
import { useApp, useT } from '@/store/app'
import { SearchIcon } from '../icons'
import '../../styles/shortcuts.css'

const titles: Record<ShortcutAction, I18nKey> = {
  back: 'toolbar.back',
  forward: 'toolbar.forward',
  openPreview: 'toolbar.preview',
  quickActions: 'quick.title',
  find: 'find.title',
  findNext: 'find.next',
  findPrevious: 'find.previous'
}

const actions = [
  'quickActions',
  'openPreview',
  'back',
  'forward',
  'find',
  'findPrevious',
  'findNext'
] as const
type Edit = { slot: ShortcutSlot; value?: string | null; warning?: string }

export function ShortcutEditor() {
  const t = useT()
  const info = useApp((s) => s.info!)
  const overrides = useApp((s) => s.settings.shortcutOverrides)
  const platform = shortcutPlatform(info.platform)
  const mac = platform === 'darwin'
  const defaults = info.shortcuts
  const changes = overrides[platform] ?? {}
  const current = (slot: ShortcutSlot) => shortcutValue(defaults, changes, slot)
  const original = (slot: ShortcutSlot) => shortcutValue(defaults, {}, slot)
  const name = (slot: ShortcutSlot) =>
    t(titles[shortcutSlots[slot][0]]) + (shortcutSlots[slot][1] ? ' · ' + t('keys.alternate') : '')
  const [query, setQuery] = useState('')
  const [edit, setEdit] = useState<Edit | null>(null)
  const [reset, setReset] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const slot = edit?.slot
  const value = edit?.value
  const modified = !!overrides[platform]
  const conflict = value && slots.find((other) => other !== slot && current(other) === value)
  const valid = slot && value !== undefined && value !== current(slot)
  const note =
    edit?.warning ||
    (conflict
      ? t(slot && current(slot) ? 'keys.conflict' : 'keys.moveConflict').replace(
          '{name}',
          name(conflict)
        )
      : t(mac ? 'keys.useMac' : 'keys.useOther'))

  const mod = mac ? '⌘' : 'Ctrl+'
  const shift = mac ? '⇧⌘' : 'Ctrl+Shift+'
  const fixed: [I18nKey, string][] = [
    ['menu.reload', mod + 'R'],
    ['menu.forceReload', shift + 'R'],
    ['menu.focusUrl', mod + 'L'],
    ['address.current', mod + 'D'],
    ['menu.toggleDevTools', shift + 'D'],
    ['capture.title', mac ? '⌥⌘S' : 'Ctrl+Alt+S'],
    ['menu.clearCache', shift + 'Delete'],
    ['settings.title', mod + ','],
    ['menu.toggleShellDevTools', mac ? '⌥⌘I' : 'Ctrl+Alt+I']
  ]
  const q = query.trim().toLowerCase()
  const matches = (title: string, labels: string[]) =>
    !q ||
    title.toLowerCase().includes(q) ||
    labels.some((key) => matchesShortcut(key, q) || key.toLowerCase().includes(q))
  const groups = actions
    .map((action) => ({ action, keys: slots.filter((key) => shortcutSlots[key][0] === action) }))
    .filter((row) =>
      matches(
        t(titles[row.action]),
        row.keys
          .map((key) => current(key))
          .map((key) => (key ? shortcutLabel(key) : t('keys.none')))
      )
    )
  const menu = fixed.filter(([label, key]) => matches(t(label), [key]))
  const recorder = () => root.current?.querySelector<HTMLButtonElement>('.keyRecorder')
  useLayoutEffect(() => {
    if (!slot) return
    recorder()?.closest('.keyEdit')?.scrollIntoView({ block: 'nearest' })
  }, [slot])
  function close() {
    setEdit(null)
    setReset(false)
    setError(false)
    if (!slot && !reset) return
    requestAnimationFrame(() => {
      // A new recording may already have started since this editor closed.
      const panel = root.current
      if (
        !panel ||
        document.activeElement !== document.body ||
        panel.querySelector('[data-escape-scope]')
      )
        return
      const target = panel.querySelector<HTMLButtonElement>(
        slot ? '[data-binding="' + slot + '"]' : '.keyReset:enabled'
      )
      ;(target ?? panel.querySelector('input'))?.focus({ preventScroll: true })
    })
  }

  async function save() {
    if (busy || (!reset && (!valid || !slot))) return
    const next = { ...overrides }
    if (reset) delete next[platform]
    else if (slot && value !== undefined) {
      const draft = { ...changes, [slot]: value }
      if (conflict) draft[conflict] = current(slot)
      const checked = normalizeShortcutOverrides({ [platform]: draft })[platform]
      if (checked) next[platform] = checked
      else delete next[platform]
    }
    setError(false)
    setBusy(true)
    try {
      const app = useApp.getState()
      await app.setSetting('shortcutOverrides', next)
      close()
      if (root.current) app.showToast(t('keys.saved'))
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }
  function record(e: KeyboardEvent<HTMLButtonElement>) {
    if (
      !slot ||
      busy ||
      e.key === 'Tab' ||
      e.key === 'Escape' ||
      e.nativeEvent.isComposing ||
      e.keyCode === 229
    )
      return
    e.preventDefault()
    e.stopPropagation()
    if (e.repeat || ['Control', 'Meta', 'Alt', 'Shift', 'AltGraph'].includes(e.key)) return
    if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
      if (valid && !conflict) void save()
      return
    }
    setError(false)
    if (
      (e.key === 'Backspace' || e.key === 'Delete') &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      !e.shiftKey
    ) {
      setEdit({ slot, value: null })
      return
    }
    const key = chordFor(e.code, e.metaKey, e.ctrlKey, e.altKey, e.shiftKey)
    const problem = shortcutError(key, mac)
    setEdit(
      problem
        ? {
            slot,
            warning: t(problem === 'reserved' ? 'keys.reserved' : 'keys.invalid').replace(
              '{key}',
              shift + 'F'
            )
          }
        : { slot, value: key }
    )
  }
  function escape(e: KeyboardEvent) {
    if (e.key === 'Escape' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
      e.preventDefault()
      e.stopPropagation()
      if (!busy) close()
    }
  }
  return (
    <div
      ref={root}
      className="keyEditor"
      role="tabpanel"
      id="settings-panel-shortcuts"
      aria-labelledby="settings-tab-shortcuts"
    >
      <div className="keyHead">
        <label>
          <SearchIcon aria-hidden />
          <input
            type="search"
            disabled={busy}
            value={query}
            placeholder={t('keys.search')}
            aria-label={t('keys.search')}
            onChange={(e) => {
              setEdit(null)
              setError(false)
              setReset(false)
              setQuery(e.target.value)
            }}
          />
        </label>
        <button
          className="btn keyReset"
          type="button"
          disabled={!modified || busy}
          onClick={() => {
            setEdit(null)
            setError(false)
            setReset(true)
            requestAnimationFrame(() =>
              root.current?.querySelector<HTMLButtonElement>('.keyResetPrompt button')?.focus()
            )
          }}
        >
          {t('keys.all')}
        </button>
      </div>
      {reset && (
        <div data-escape-scope className="keyResetPrompt" onKeyDown={escape}>
          <span>{t('keys.confirm')}</span>
          <button type="button" className="btn" disabled={busy} onClick={close}>
            {t('common.cancel')}
          </button>
          <button type="button" className="btn primary" disabled={busy} onClick={() => void save()}>
            {t('keys.reset')}
          </button>
        </div>
      )}
      {error && <p role="alert">{t('keys.failed')}</p>}
      {!!groups.length && (
        <>
          <h3>{t('keys.workspace')}</h3>
          <p>{t('keys.note')}</p>
          <div className="keyList">
            {groups.map(({ action, keys }) => (
              <div className="keyRow" key={action} data-open={!!slot && keys.includes(slot)}>
                <div className="keyLine">
                  <span>{t(titles[action])}</span>
                  {keys.map((id) => {
                    const key = current(id)
                    const text = key ? shortcutLabel(key) : t('keys.none')
                    const title =
                      name(id) +
                      ' · ' +
                      text +
                      (key !== original(id) ? ' · ' + t('keys.modified') : '')
                    return (
                      <button
                        key={id}
                        type="button"
                        disabled={busy}
                        data-binding={id}
                        data-changed={key !== original(id)}
                        aria-label={title}
                        aria-expanded={id === slot}
                        title={title}
                        onClick={() => {
                          setError(false)
                          setReset(false)
                          if (slot === id) recorder()?.focus()
                          else setEdit({ slot: id })
                        }}
                      >
                        <kbd>{text}</kbd>
                      </button>
                    )
                  })}
                </div>
                {slot && keys.includes(slot) && (
                  <div className="keyEdit" key={slot} data-escape-scope onKeyDown={escape}>
                    <button
                      type="button"
                      ref={recordKeys}
                      className="keyRecorder"
                      aria-describedby="binding-hint"
                      onKeyDown={record}
                      onClick={(e) => e.currentTarget.focus()}
                      aria-label={t('keys.record')}
                    >
                      {value === undefined
                        ? t('keys.record')
                        : value
                          ? shortcutLabel(value)
                          : t('keys.none')}
                    </button>
                    <p id="binding-hint" role="status" data-issue={!!conflict || !!edit?.warning}>
                      {note}
                    </p>
                    <div className="keyActions">
                      <button
                        className="keyClear"
                        type="button"
                        disabled={!current(slot) || busy}
                        onClick={() => setEdit({ slot, value: null })}
                      >
                        {t('keys.clear')}
                      </button>
                      <button
                        className="keyDefault"
                        type="button"
                        disabled={busy || original(slot) === current(slot)}
                        onClick={() => setEdit({ slot, value: original(slot) })}
                      >
                        {t('keys.restore')}
                      </button>
                      <button
                        className="btn keyCancel"
                        type="button"
                        disabled={busy}
                        onClick={close}
                      >
                        {t('common.cancel')}
                      </button>
                      <button
                        className="btn primary keySave"
                        type="button"
                        disabled={busy || !valid}
                        onClick={() => void save()}
                      >
                        {t(conflict ? (current(slot) ? 'keys.swap' : 'keys.move') : 'keys.save')}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        </>
      )}
      {!!menu.length && (
        <>
          <h3>
            {t('keys.menu')} <small>{t('keys.fixed')}</small>
          </h3>
          <div className="keyList keyFixed">
            {menu.map(([label, key]) => (
              <div className="keyLine" key={label}>
                <span>{t(label)}</span>
                <kbd>{key}</kbd>
              </div>
            ))}
          </div>
        </>
      )}
      {!groups.length && !menu.length && <p className="keyEmpty">{t('keys.empty')}</p>}
    </div>
  )
}
