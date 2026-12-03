import { useEffect, useRef, useState } from 'react'
import { isLocalPreviewUrl } from '@shared/url'
import type { PreviewQrResult } from '@shared/ipc'
import { invoke } from '@/lib/bridge'
import { useApp, useT } from '@/store/app'
import { useSimulator } from '@/store/simulator'
import { Modal } from '../Modal'

/** Official preview dialog (§6): Mobile tab = lark://client/web QR; PC tab = push_preview. */
export function PreviewModal() {
  const t = useT()
  const url = useSimulator((s) => s.url)
  const account = useApp((s) => s.account)
  const [tab, setTab] = useState<'mobile' | 'pc'>('mobile')
  const [useLanIp, setUseLanIp] = useState(() => isLocalPreviewUrl(url))
  const [qr, setQr] = useState<PreviewQrResult | null>(null)
  const [qrFailed, setQrFailed] = useState(false)
  const [copied, setCopied] = useState(false)
  const [pcMessage, setPcMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    setQr(null)
    setCopied(false)
    setQrFailed(false)
    if (!url) return
    let cancelled = false
    void invoke('preview:mobileQr', { url, useLanIp })
      .then((r) => {
        if (!cancelled) setQr(r)
      })
      .catch(() => {
        if (!cancelled) setQrFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [url, useLanIp])

  const copyRequest = useRef(0)
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(
    () => () => {
      copyRequest.current++
      clearTimeout(copyTimer.current)
    },
    [qr]
  )
  const copy = async () => {
    if (!qr) return
    const request = ++copyRequest.current
    // Copy the PNG through the renderer clipboard API (image) and fall back to the schema text.
    try {
      const blob = await (await fetch(qr.dataUrl)).blob()
      await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })])
    } catch {
      if (request !== copyRequest.current) return
      try {
        await invoke('app:copyText', qr.schema)
      } catch {
        if (request === copyRequest.current) useApp.getState().showToast(t('preview.copyFailed'))
        return
      }
    }
    if (request !== copyRequest.current) return
    clearTimeout(copyTimer.current)
    setCopied(true)
    copyTimer.current = setTimeout(() => setCopied(false), 1500)
  }

  const pcRequest = useRef(0)
  useEffect(() => {
    setPcMessage(null)
    return () => {
      pcRequest.current++
    }
  }, [url, tab])
  const openPc = async () => {
    const request = ++pcRequest.current
    setBusy(true)
    try {
      const r = await invoke('preview:pushPc', { url })
      if (request !== pcRequest.current) return
      if (r.ok) useApp.getState().openModal(null)
      else setPcMessage(r.message ?? 'failed')
    } catch (err) {
      if (request === pcRequest.current) setPcMessage(String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title={t('preview.title')} width={420}>
      <div className="tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'mobile'}
          className={tab === 'mobile' ? 'active' : ''}
          onClick={() => setTab('mobile')}
        >
          {t('preview.mobile')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'pc'}
          className={tab === 'pc' ? 'active' : ''}
          onClick={() => setTab('pc')}
        >
          {t('preview.pc')}
        </button>
      </div>
      {tab === 'mobile' ? (
        <>
          <div className="qrWrap">
            {qr ? (
              <img src={qr.dataUrl} alt={t('preview.qrAlt')} />
            ) : qrFailed ? (
              <span role="alert">{t('preview.qrFailed')}</span>
            ) : (
              <span className="spinner" />
            )}
          </div>
          <p className="hint">{t('preview.scanHint')}</p>
          <label className="field previewLan">
            <input
              type="checkbox"
              checked={useLanIp}
              onChange={(e) => setUseLanIp(e.target.checked)}
            />{' '}
            {t('preview.useLanIp')}
          </label>
          {qr?.warnings.map((w) => (
            <div key={w} className="warn">
              {w}
            </div>
          ))}
          <div className="previewActions">
            <button
              type="button"
              className="btn primary"
              onClick={() => void copy()}
              disabled={!qr}
            >
              {copied ? t('preview.copied') : t('preview.copyQr')}
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="hint">{t('preview.pcHint')}</p>
          {account.status !== 'signedIn' && <div className="warn">{t('preview.needLogin')}</div>}
          {pcMessage && <div className="warn">{pcMessage}</div>}
          <div className="previewActions">
            <button
              type="button"
              className="btn primary"
              disabled={account.status !== 'signedIn' || busy}
              onClick={() => void openPc()}
            >
              {t('preview.openPc')}
            </button>
          </div>
        </>
      )}
    </Modal>
  )
}
