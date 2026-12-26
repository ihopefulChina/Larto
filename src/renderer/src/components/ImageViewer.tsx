import { useEffect, useRef, useState } from 'react'
import type { ImagePreview, PreviewContent } from '@shared/image-preview'
import { loadSlide } from '@/jsapi/image-loader'
import { invoke } from '@/lib/bridge'
import { useApp, useT } from '@/store/app'
import { useSimulator } from '@/store/simulator'
import { BackIcon, CloseIcon } from './icons'

export function ImageViewer({ preview, pc }: { preview: ImagePreview; pc: boolean }) {
  const t = useT()
  const root = useRef<HTMLDivElement>(null)
  const [content, display] = useState<PreviewContent>()
  const [decoded, setDecoded] = useState(false)
  const [menu, setMenu] = useState(false)
  const menuPressed = useRef(false)
  const [busy, setBusy] = useState(false)
  const press = useRef<{
    x: number
    y: number
    timer?: ReturnType<typeof setTimeout>
    held: boolean
  } | null>(null)
  const { urls, current, allowSave } = preview
  const setPreview = useSimulator.getState().setImagePreview
  const saveEnabled = allowSave && decoded && content?.status === 'ready'
  const stopPress = () => {
    clearTimeout(press.current?.timer)
    press.current = null
  }
  const move = (offset: number) =>
    setPreview({
      ...preview,
      id: crypto.randomUUID(),
      current: (current + offset + urls.length) % urls.length
    })
  const dismiss = () => {
    menuPressed.current = false
    setMenu(false)
    root.current?.focus({ preventScroll: true })
  }
  const save = async () => {
    if (!saveEnabled || busy) return
    dismiss()
    setBusy(true)
    const result = await invoke('image:save', preview.id).catch(() => 'failed')
    if (preview !== useSimulator.getState().imagePreview) return
    setBusy(false)
    if (result !== 'cancelled')
      useApp.getState().showToast(t(result === 'saved' ? 'image.saved' : 'image.saveFailed'))
  }
  useEffect(() => {
    const previous = document.activeElement
    if (!previous || previous === document.body || previous.closest('.simulatorContent'))
      root.current?.focus({ preventScroll: true })
    const cancel = loadSlide(preview.id, preview, display)
    return () => {
      cancel()
      stopPress()
      if (
        previous instanceof HTMLElement &&
        previous.isConnected &&
        document.activeElement === document.body
      )
        previous.focus({ preventScroll: true })
    }
  }, [preview])
  return (
    <div
      className="overlay imgPreview"
      role="dialog"
      aria-label={t('image.preview')}
      tabIndex={-1}
      data-source={content?.status === 'ready' ? content.source : undefined}
      ref={root}
      onKeyDown={(e) => {
        if (e.key === 'Escape') menu ? dismiss() : setPreview(null)
        else if (!menu && e.key === 'ArrowLeft' && urls.length > 1) move(-1)
        else if (!menu && e.key === 'ArrowRight' && urls.length > 1) move(1)
        else if (!pc && saveEnabled && (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')))
          setMenu(true)
        else return
        e.preventDefault()
        e.stopPropagation()
      }}
    >
      <header>
        <button
          className="imageClose"
          title={t('simulator.close')}
          aria-label={t('simulator.close')}
          onClick={() => setPreview(null)}
        >
          <CloseIcon />
        </button>
        <span aria-live="polite">
          {current + 1} / {urls.length}
        </span>
        {pc && saveEnabled && (
          <button className="imageSave" disabled={busy} onClick={save}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"
              />
            </svg>
            {t('image.download')}
          </button>
        )}
      </header>
      <div
        className="imageStage"
        onContextMenu={(e) => {
          e.preventDefault()
          if (!pc && saveEnabled) setMenu(true)
        }}
        onPointerDown={(e) => {
          if (!e.isPrimary || e.button !== 0 || (e.target as Element).closest('button')) return
          e.currentTarget.setPointerCapture(e.pointerId)
          const start: NonNullable<typeof press.current> = {
            x: e.clientX,
            y: e.clientY,
            held: false
          }
          press.current = start
          if (!pc && saveEnabled)
            start.timer = setTimeout(() => {
              start.held = true
              setMenu(true)
            }, 500)
        }}
        onPointerMove={(e) => {
          const start = press.current
          if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 8)
            clearTimeout(start.timer)
        }}
        onPointerCancel={stopPress}
        onPointerUp={(e) => {
          const start = press.current
          stopPress()
          if (!start || start.held) return
          const dx = e.clientX - start.x,
            dy = e.clientY - start.y
          if (urls.length > 1 && Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy))
            move(dx < 0 ? 1 : -1)
          else if (Math.hypot(dx, dy) < 8) setPreview(null)
        }}
      >
        {content?.status === 'ready' && (
          <img
            draggable={false}
            alt={t('image.preview')}
            src={content.src}
            onLoad={() => setDecoded(true)}
            onError={() => display({ status: 'failed' })}
          />
        )}
        {(!content || (content.status === 'ready' && !decoded)) && (
          <span className="spinner" role="status" aria-label={t('image.loading')} />
        )}
        {content && content.status !== 'ready' && (
          <div className="imageError" role="alert">
            <span>
              {t(
                content.status === 'large'
                  ? 'image.large'
                  : content.status === 'unsupported'
                    ? 'image.unsupported'
                    : 'image.failed'
              )}
            </span>
            {content.status === 'failed' && (
              <button onClick={() => move(0)}>{t('simulator.retry')}</button>
            )}
          </div>
        )}
      </div>
      <footer>
        {urls.length > 1 && (
          <button
            className="imagePrev"
            aria-label={t('image.prev')}
            title={t('image.prev')}
            onClick={() => move(-1)}
          >
            <BackIcon />
          </button>
        )}
        {!pc && saveEnabled && <span>{t('image.hold')}</span>}
        {urls.length > 1 && (
          <button
            className="imageNext"
            aria-label={t('image.next')}
            title={t('image.next')}
            onClick={() => move(1)}
          >
            <BackIcon />
          </button>
        )}
      </footer>
      {menu && saveEnabled && (
        <div
          className="overlay bottom"
          onPointerDown={() => {
            menuPressed.current = true
          }}
          onClickCapture={(e) => {
            // Chromium may target a long press's release at the newly opened
            // sheet. Only a new press or a keyboard click can act on it.
            if (e.detail !== 0 && !menuPressed.current) {
              e.stopPropagation()
              e.preventDefault()
            }
            menuPressed.current = false
          }}
          onClick={dismiss}
        >
          <div className="sheet">
            <button autoFocus className="imageSave" disabled={busy} onClick={save}>
              {t('image.save')}
            </button>
            <button className="cancel">{t('simulator.cancel')}</button>
          </div>
        </div>
      )}
    </div>
  )
}
