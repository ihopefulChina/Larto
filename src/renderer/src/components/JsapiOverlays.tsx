import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { blocksWorkspace, useApp, useT } from '@/store/app'
import {
  simulatorActions,
  useSimulator,
  type DialogState,
  type ToastState
} from '@/store/simulator'
import { ScanDialog } from './ScanDialog'
import { ImageViewer } from './ImageViewer'
import { CloseIcon, RefreshIcon } from './icons'

function MenuImage({ image, label }: { image: string; label: string }) {
  const [broken, setBroken] = useState(false)
  if (broken) return <>{label}</>
  return (
    <img
      className="menuImage"
      alt={label}
      onError={() => setBroken(true)}
      src={image.startsWith('data:') ? image : 'data:image/png;base64,' + image}
    />
  )
}

function Dialog({ d, covered }: { d: DialogState; covered: boolean }) {
  const t = useT()
  const root = useRef<HTMLDivElement>(null)
  const [value, setValue] = useState(d.defaultValue ?? '')
  const sheet = d.type === 'sheet'
  useLayoutEffect(() => {
    const layer = root.current
    const active = document.activeElement
    if (!layer || covered || layer.closest('[inert]')) return
    // A guest may call showPrompt while the user is typing in the workspace.
    if (active && active !== document.body && !active.closest('.simulatorContent')) return
    const field = layer.querySelector('input') ?? layer.querySelector('button')
    field?.focus({ preventScroll: true })
  }, [covered])

  const finish = (buttonIndex: number) => {
    const sim = useSimulator.getState()
    if (covered || sim.dialogs[0]?.id !== d.id) return
    sim.popDialog(d.id)
    if (sheet && buttonIndex < 0) d.resolve({ buttonIndex: 0, cancel: true })
    else d.resolve(d.type === 'prompt' ? { buttonIndex, value } : { buttonIndex })
  }
  const onKey = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (e.key === 'Escape' && (sheet || d.type === 'leave' || d.buttons.length > 1)) {
      e.preventDefault()
      e.stopPropagation()
      finish(sheet ? -1 : 0)
    } else if (e.key === 'Enter' && e.target instanceof HTMLInputElement) {
      e.preventDefault()
      e.stopPropagation()
      finish(d.buttons.length - 1)
    } else if (sheet && ['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) {
      e.preventDefault()
      e.stopPropagation()
      const buttons = [...root.current!.querySelectorAll('button')]
      const current = buttons.indexOf(e.target as HTMLButtonElement)
      const step = e.key === 'ArrowDown' ? 1 : -1
      const index =
        e.key === 'Home'
          ? 0
          : e.key === 'End'
            ? buttons.length - 1
            : (current + step + buttons.length) % buttons.length
      buttons[index]?.focus()
    }
  }
  const buttons = d.buttons.map((b, i) => (
    <button type="button" title={b} key={i} onClick={() => finish(i)}>
      {d.menuImages?.[i] ? <MenuImage key={d.id} image={d.menuImages[i]} label={b} /> : b}
    </button>
  ))
  return (
    <div
      className={sheet ? 'overlay bottom' : 'overlay'}
      inert={covered}
      onClick={(e) => {
        if (sheet && e.target === e.currentTarget) finish(-1)
      }}
    >
      <div
        ref={root}
        className={sheet ? 'sheet' : 'dlg'}
        role="dialog"
        aria-label={d.title || d.message || (sheet ? t('simulator.more') : d.placeholder)}
        onKeyDown={onKey}
      >
        {sheet ? (
          <>
            {d.title && <div className="title">{d.title}</div>}
            {buttons}
            <button type="button" className="cancel" onClick={() => finish(-1)}>
              {t('simulator.cancel')}
            </button>
          </>
        ) : (
          <>
            <div className="body">
              {d.title && <h4 title={d.title}>{d.title}</h4>}
              {d.message && <p>{d.message}</p>}
              {d.type === 'prompt' && (
                <input
                  aria-label={d.title || d.message || d.placeholder}
                  maxLength={d.maxLength}
                  value={value}
                  placeholder={d.placeholder}
                  onChange={(e) => setValue(e.target.value)}
                />
              )}
            </div>
            <div className="btns">{buttons}</div>
          </>
        )}
      </div>
    </div>
  )
}

function Toast({ toast }: { toast: ToastState }) {
  useEffect(() => {
    if (toast.duration === null) return
    const id = setTimeout(
      () => {
        const sim = useSimulator.getState()
        if (sim.toast === toast) sim.setToast(null)
      },
      Math.min(2147483647, toast.duration)
    )
    return () => clearTimeout(id)
  }, [toast])
  const icon = toast.icon
  const glyph = { success: '✓', error: '×', warning: '!', info: 'i' }
  return (
    <div className={`overlay transparent${toast.mask ? ' masked' : ''}`}>
      <div className="toast" role="status" data-icon={icon}>
        {icon === 'loading' ? (
          <span className="spinner" />
        ) : (
          icon !== 'none' && (
            <span className="toastGlyph" aria-hidden>
              {glyph[icon]}
            </span>
          )
        )}
        {toast.text && <span className="toastText">{toast.text}</span>}
      </div>
    </div>
  )
}

/** Page UI stays in the simulated device. A workspace dialog always owns input. */
export function JsapiOverlays({
  pc,
  sleeping,
  focusUrl
}: {
  pc: boolean
  sleeping: boolean
  focusUrl: () => void
}) {
  const t = useT()
  const dialog = useSimulator((s) => s.dialogs[0])
  const toast = useSimulator((s) => s.toast)
  const imagePreview = useSimulator((s) => s.imagePreview)
  const closed = useSimulator((s) => s.closed)
  const loading = useSimulator((s) => s.loading)
  const background = useSimulator((s) => s.visibility?.hidden)
  const modal = useApp(blocksWorkspace)
  const OverlayDialog = dialog?.scan ? ScanDialog : Dialog
  const reopen = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    // A timer can close the simulated page while the user is typing a URL.
    // Only move keyboard focus if it belonged to the outgoing page.
    if (!closed || modal) return
    const guest = useSimulator.getState().webview
    const moveFocus = () => {
      const active = document.activeElement
      if (active === document.body || active === guest)
        reopen.current?.focus({ preventScroll: true })
    }
    moveFocus()
    // Electron may forward native focus even to an inert webview.
    guest?.addEventListener('focus', moveFocus)
    return () => guest?.removeEventListener('focus', moveFocus)
  }, [closed, modal])
  if (closed)
    return (
      <div className="closedPage">
        <strong role="status">{t(loading ? 'simulator.reopening' : 'simulator.closed')}</strong>
        <div>
          <button
            ref={reopen}
            type="button"
            className="reopen"
            onClick={() => (loading ? simulatorActions.stop() : simulatorActions.reload())}
          >
            {loading ? <CloseIcon aria-hidden /> : <RefreshIcon aria-hidden />}
            {t(loading ? 'toolbar.stop' : 'simulator.reopen')}
          </button>
          <button type="button" onClick={focusUrl}>
            {t('start.replace')}
          </button>
        </div>
      </div>
    )
  return (
    <>
      {toast && <Toast toast={toast} />}
      {dialog && (
        <OverlayDialog
          key={dialog.id}
          d={dialog}
          covered={!!(imagePreview || background || modal || sleeping)}
        />
      )}
      {imagePreview && <ImageViewer key={imagePreview.id} preview={imagePreview} pc={pc} />}
    </>
  )
}
