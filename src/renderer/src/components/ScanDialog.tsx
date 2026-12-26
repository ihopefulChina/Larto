import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { SCAN_LIMIT, type ScanCode } from '@shared/scan'
import type { I18nKey } from '@shared/i18n'
import { MAX_SCAN_FILE, readScan, scanFrame } from '@/jsapi/scan-image'
import { blocksWorkspace, useT, useApp } from '@/store/app'
import { useSimulator, type DialogState } from '@/store/simulator'
import { ScanIcon } from './icons'
import '../styles/scan.css'

export function ScanDialog({ d, covered }: { d: DialogState; covered: boolean }) {
  const t = useT()
  const { kinds, manual, origin, guestId, documentId } = d.scan!
  const input = useRef<HTMLInputElement>(null)
  const picker = useRef<HTMLButtonElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const active = useRef<AbortController | null>(null)
  const [result, setResult] = useState<(ScanCode & { source: string }) | null>(null)
  const [typing, setTyping] = useState(false)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<I18nKey>()
  const value = typing ? text : result?.text
  const ready = !!value && value.length <= SCAN_LIMIT && !busy
  const available = () => {
    const sim = useSimulator.getState()
    return (
      !covered &&
      !blocksWorkspace(useApp.getState()) &&
      sim.dialogs[0]?.id === d.id &&
      sim.scanEnabled &&
      !sim.imagePreview &&
      !sim.visibility?.hidden &&
      sim.visibility?.documentId === documentId &&
      sim.webContentsId === guestId
    )
  }
  useEffect(() => () => active.current?.abort(), [])
  useLayoutEffect(() => {
    const focus = document.activeElement
    if (covered || (focus && focus !== document.body && !focus.closest('.simulatorContent'))) return
    const target = typing ? field : picker
    target.current?.focus({ preventScroll: true })
  }, [covered, typing])

  const submit = (send: boolean) => {
    if (!available() || (send && !ready)) return
    active.current?.abort()
    useSimulator.getState().popDialog(d.id)
    if (send && value && value.length <= SCAN_LIMIT) d.resolve({ buttonIndex: 1, value })
    else d.resolve({ buttonIndex: 0, cancel: true })
  }
  const select = async (file: File) => {
    if (!available() || busy || typing) return
    active.current?.abort()
    const controller = new AbortController()
    active.current = controller
    setResult(null)
    setError(undefined)
    if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > MAX_SCAN_FILE) {
      setError('scan.unsupported')
      return
    }
    setBusy(true)
    try {
      const frame = await scanFrame(file, kinds)
      const hit = await readScan(guestId, documentId, frame, controller.signal)
      if (controller.signal.aborted) return
      if (hit) setResult(hit)
      else setError('scan.miss')
    } catch {
      if (!controller.signal.aborted) setError('scan.failed')
    } finally {
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  return (
    <div className="overlay" inert={covered}>
      <section
        role="dialog"
        aria-label={t('scan.title')}
        className="scanDialog"
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return
          if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            submit(false)
          } else if (e.key === 'Enter' && e.target === field.current) {
            e.preventDefault()
            submit(true)
          }
        }}
        onDragOver={(e) => {
          e.preventDefault()
          e.dataTransfer.dropEffect = 'copy'
        }}
        onDrop={(e) => {
          e.preventDefault()
          e.stopPropagation()
          const file = e.dataTransfer.files[0]
          if (file) void select(file)
        }}
        onPaste={(e) => {
          const file = e.clipboardData.files[0]
          if (file) {
            e.preventDefault()
            void select(file)
          }
        }}
      >
        <div className="scanBody">
          <h4>{t('scan.title')}</h4>
          <p className="scanSite">
            {t('scan.recipient')}
            <bdi dir="ltr">{origin}</bdi>
          </p>
          {typing ? (
            <input
              type="text"
              ref={field}
              className="scanInput"
              maxLength={SCAN_LIMIT}
              autoComplete="off"
              spellCheck={false}
              placeholder={t('scan.entry')}
              aria-label={t('scan.entry')}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          ) : (
            <>
              <input
                type="file"
                hidden
                ref={input}
                accept="image/png,image/jpeg,image/webp"
                onChange={(e) => {
                  const file = e.currentTarget.files?.[0]
                  e.currentTarget.value = ''
                  if (file) void select(file)
                }}
              />
              <button
                type="button"
                className="scanPick"
                ref={picker}
                aria-disabled={busy}
                aria-busy={busy}
                onClick={() => {
                  if (!busy && available()) input.current?.click()
                }}
              >
                <ScanIcon aria-hidden />
                <strong>
                  {t(busy ? 'scan.working' : result ? 'scan.replace' : 'scan.choose')}
                </strong>
                {!result && <span>{t('scan.paste')}</span>}
              </button>
              <p className="scanKinds">{kinds.map((k) => t(`scan.${k}`)).join(' · ')}</p>
              {error && (
                <p className="scanError" role="alert">
                  {t(error)}
                </p>
              )}
              {result && (
                <div className="scanReview" role="status" data-engine={result.source}>
                  <strong>
                    {t('scan.review')} · {t(`scan.${result.kind}`)}
                  </strong>
                  <pre dir="auto">{result.text}</pre>
                </div>
              )}
            </>
          )}
          {manual && !busy && (
            <button
              className="scanManual"
              type="button"
              onClick={() => {
                setTyping(!typing)
                setResult(null)
                setError(undefined)
                setText('')
              }}
            >
              {t(typing ? 'scan.image' : 'scan.manual')}
            </button>
          )}
          <p className="scanNote">{t('scan.note')}</p>
        </div>
        <div className="scanActions">
          <button type="button" className="scanCancel" onClick={() => submit(false)}>
            {t('common.cancel')}
          </button>
          <button type="button" className="scanSend" disabled={!ready} onClick={() => submit(true)}>
            {t('scan.send')}
          </button>
        </div>
      </section>
    </div>
  )
}
