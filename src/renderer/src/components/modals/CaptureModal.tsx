import { useEffect, useState } from 'react'
import type { CaptureRequest, CaptureResult } from '@shared/ipc'
import type { I18nKey } from '@shared/i18n'
import { invoke, on } from '@/lib/bridge'
import { useApp, useT } from '@/store/app'
import { useSimulator } from '@/store/simulator'
import { Modal } from '../Modal'

export function canCapture(s: ReturnType<typeof useSimulator.getState>) {
  return (
    !!s.webContentsId &&
    !!s.url &&
    s.url !== 'about:blank' &&
    !s.closed &&
    !s.loading &&
    !!s.visibility &&
    !s.visibility.pending &&
    !s.visibility.hidden &&
    !s.dialogs.length &&
    !s.imagePreview
  )
}

export function openCapture() {
  const app = useApp.getState()
  if (!app.modal && canCapture(useSimulator.getState())) app.openModal('capture')
}

function dismissCapture() {
  const app = useApp.getState()
  if (app.modal === 'capture') app.openModal(null)
}

export function CaptureModal() {
  const t = useT()
  const [mode, setMode] = useState<CaptureRequest['mode']>('viewport')
  const [attempt, retry] = useState(0)
  const [shot, setShot] = useState<(CaptureResult & { id: string }) | null>(null)
  const [busy, setBusy] = useState(false)
  const [fit, setFit] = useState(true)
  const [message, setMessage] = useState<I18nKey | null>(null)
  const [original] = useState(() => useSimulator.getState().visibility?.documentId)
  const available = useSimulator((s) => canCapture(s) && s.visibility?.documentId === original)
  const image = shot?.status === 'ready' ? shot : null

  useEffect(() => {
    const { webContentsId } = useSimulator.getState()
    if (!available || !original || !webContentsId) {
      dismissCapture()
      return
    }
    const id = crypto.randomUUID()
    let alive = true
    const unsubscribe = on('capture:expired', (expired) => {
      if (expired === id) dismissCapture()
    })
    void invoke('capture:page', { id, guestId: webContentsId, documentId: original, mode })
      .then((result) => {
        if (alive) setShot({ ...result, id })
      })
      .catch(() => {
        if (alive) setShot({ status: 'failed', id })
      })
    return () => {
      alive = false
      unsubscribe()
      void invoke('capture:clear', id).catch(() => undefined)
    }
  }, [attempt, mode, available, original])

  const take = (next: CaptureRequest['mode']) => {
    setMessage(null)
    setShot(null)
    setMode(next)
    setFit(next === 'viewport')
    retry((n) => n + 1)
  }
  const output = async (copy: boolean) => {
    if (!image || busy) return
    setBusy(true)
    setMessage(null)
    try {
      if (copy)
        setMessage(
          (await invoke('capture:copy', image.id)) ? 'preview.copied' : 'preview.copyFailed'
        )
      else {
        const status = await invoke('capture:save', image.id)
        if (status !== 'cancelled')
          setMessage(status === 'saved' ? 'image.saved' : 'image.saveFailed')
      }
    } catch {
      setMessage(copy ? 'preview.copyFailed' : 'image.saveFailed')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      title={t('capture.title')}
      width={648}
      className="pageCapture"
      footer={
        <>
          <button
            className="btn captureAgain"
            type="button"
            disabled={busy || !shot}
            onClick={() => take(mode)}
          >
            {t('capture.again')}
          </button>
          <button
            className="btn captureCopy"
            type="button"
            disabled={busy || !image}
            onClick={() => void output(true)}
          >
            {t('capture.copy')}
          </button>
          <button
            className="btn primary captureSave"
            type="button"
            disabled={busy || !image}
            onClick={() => void output(false)}
          >
            {t('capture.save')}
          </button>
        </>
      }
    >
      <div className="captureBar">
        <div className="segmented" role="group" aria-label={t('capture.title')}>
          {(['viewport', 'full'] as const).map((option) => (
            <button
              type="button"
              key={option}
              aria-pressed={mode === option}
              className={mode === option ? 'active' : ''}
              data-mode={option}
              disabled={busy}
              onClick={() => {
                if (mode !== option) take(option)
              }}
              title={t(option === 'full' ? 'capture.note' : 'capture.scope')}
            >
              {t(option === 'full' ? 'capture.full' : 'capture.viewport')}
            </button>
          ))}
        </div>
        {image && (
          <button type="button" className="tbtn captureFit" onClick={() => setFit(!fit)}>
            {t(fit ? 'capture.width' : 'capture.fit')}
          </button>
        )}
      </div>
      <div
        className="captureCanvas"
        data-fit={fit}
        key={String(fit) + attempt}
        tabIndex={image ? 0 : undefined}
        role="region"
        aria-label={t('capture.title')}
        aria-busy={!shot}
      >
        {image ? (
          <img
            draggable={false}
            alt={t(mode === 'viewport' ? 'capture.viewport' : 'capture.full')}
            src={image.src}
          />
        ) : (
          <span role="status">
            {t(
              !shot
                ? 'capture.busy'
                : shot.status === 'large'
                  ? 'capture.large'
                  : shot.status === 'changed'
                    ? 'capture.changed'
                    : 'capture.failed'
            )}
          </span>
        )}
      </div>
      <div className="captureInfo" role="status">
        {image && (
          <span data-engine={image.source}>
            PNG · {image.width} × {image.height} px ·{' '}
            {image.bytes >= 1048576
              ? (image.bytes / 1048576).toFixed(1) + ' MB'
              : Math.ceil(image.bytes / 1024) + ' KB'}
          </span>
        )}
        {message && <strong>{t(message)}</strong>}
      </div>
      <div className="captureNote">{t(mode === 'full' ? 'capture.note' : 'capture.scope')}</div>
    </Modal>
  )
}
