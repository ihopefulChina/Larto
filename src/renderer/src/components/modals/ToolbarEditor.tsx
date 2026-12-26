import { useState } from 'react'
import {
  DEBUG_ACTIONS,
  DEFAULT_TOOLBAR,
  PAGE_ACTIONS,
  isDebugAction,
  normalizeToolbar,
  type ToolbarAction
} from '@shared/toolbar'
import { useApp, useT } from '@/store/app'
import { ChevronDown } from '../icons'
import { Modal } from '../Modal'
import { toolbarItems } from '../toolbar-items'
import '../../styles/toolbar.css'

export function ToolbarEditor() {
  const t = useT()
  const [draft, setDraft] = useState(() => useApp.getState().settings.toolbar)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [drag, setDrag] = useState<ToolbarAction>()
  const [over, setOver] = useState<ToolbarAction>()
  const close = () => useApp.getState().openModal(null)
  const save = async () => {
    setBusy(true)
    setFailed(false)
    try {
      await useApp.getState().setSetting('toolbar', draft)
      if (useApp.getState().modal === 'toolbar') close()
    } catch {
      setFailed(true)
      setBusy(false)
    }
  }

  const move = (key: ToolbarAction, to: ToolbarAction) => {
    if (key === to || isDebugAction(key) !== isDebugAction(to)) return
    const next = draft.filter((id) => id !== key)
    next.splice(draft.indexOf(to), 0, key)
    setDraft(next)
  }
  const group = (left: boolean) => {
    const pinned = draft.filter((key) => isDebugAction(key) === left)
    const others = (left ? DEBUG_ACTIONS : PAGE_ACTIONS).filter((key) => !draft.includes(key))
    return (
      <section>
        <h3>{t(left ? 'toolbar.left' : 'toolbar.right')}</h3>
        <ul>
          {[...pinned, ...others].map((key, index) => {
            const checked = index < pinned.length
            const [label, Icon] = toolbarItems[key]
            const name = t(label)
            return (
              <li
                key={key}
                data-item={key}
                data-over={key === over || undefined}
                draggable={checked && !busy}
                onDragStart={(e) => {
                  setDrag(key)
                  e.dataTransfer.effectAllowed = 'move'
                  e.dataTransfer.setData('application/x-larto-action', key)
                }}
                onDragOver={(e) => {
                  if (drag && checked && isDebugAction(key) === isDebugAction(drag)) {
                    e.preventDefault()
                    setOver(key)
                  }
                }}
                onDragEnd={() => {
                  setDrag(undefined)
                  setOver(undefined)
                }}
                onDrop={(e) => {
                  e.preventDefault()
                  if (drag && checked) move(drag, key)
                  setDrag(undefined)
                  setOver(undefined)
                }}
              >
                <label>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={busy}
                    onChange={() =>
                      setDraft(
                        checked ? draft.filter((x) => x !== key) : normalizeToolbar([...draft, key])
                      )
                    }
                  />
                  <Icon aria-hidden />
                  {name}
                </label>
                {checked &&
                  [-1, 1].map((delta) => {
                    const target = pinned[index + delta]
                    const title = t(delta < 0 ? 'toolbar.earlier' : 'toolbar.later') + ' ' + name
                    return (
                      <button
                        type="button"
                        className="tbtn icon"
                        key={delta}
                        data-move={delta}
                        title={title}
                        aria-label={title}
                        disabled={busy || !target}
                        onClick={() => target && move(key, target)}
                      >
                        <ChevronDown aria-hidden />
                      </button>
                    )
                  })}
              </li>
            )
          })}
        </ul>
      </section>
    )
  }
  return (
    <Modal
      title={t('toolbar.customize')}
      width={590}
      className="toolbarEditor"
      dismissible={!busy}
      footer={
        <>
          <button
            className="btn restore"
            disabled={busy}
            onClick={() => setDraft([...DEFAULT_TOOLBAR])}
          >
            {t('toolbar.restore')}
          </button>
          <button className="btn" disabled={busy} onClick={close}>
            {t('common.cancel')}
          </button>
          <button className="btn primary" disabled={busy} onClick={() => void save()}>
            {t('toolbar.apply')}
          </button>
        </>
      }
    >
      <p>{t('toolbar.help')}</p>
      <div className="toolbarColumns">
        {group(true)}
        {group(false)}
      </div>
      <p role={failed ? 'alert' : undefined}>
        {t(failed ? 'toolbar.saveError' : 'toolbar.adaptive')}
      </p>
    </Modal>
  )
}
