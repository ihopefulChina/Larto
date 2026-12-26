import { useLayoutEffect, useRef, useState } from 'react'
import { withoutLoginParameters } from '@shared/addresses'
import { isLocalPreviewUrl, isPreviewableUrl } from '@shared/url'
import type { PreviewQrResult, PreviewLanResult } from '@shared/ipc'
import { LARK_OPEN_SCHEMA } from '@shared/constants'
import { loginProgress } from '@/lib/login-progress'
import { invoke, on } from '@/lib/bridge'
import { cancelLogin, showLoginWindow, useApp, useT } from '@/store/app'
import { canPreview, useSimulator } from '@/store/simulator'
import { RefreshIcon, UserIcon } from '../icons'
import { Modal } from '../Modal'
import { PcPreviewFeedback, type PcFeedback } from '../PcPreviewFeedback'

type CopyKind = 'url' | 'qr' | 'link'

/** Official preview dialog (§6): Mobile tab = lark://client/web QR; PC tab = push_preview. */
export function PreviewModal() {
  const t = useT()
  // Keep only the current page's delivery state when another dialog takes focus.
  const active = useApp((s) => s.modal === 'preview')
  const ready = useSimulator(canPreview)
  const webContentsId = useSimulator((s) => s.webContentsId)
  const url = useSimulator((s) => s.url)
  const account = useApp((s) => s.account)
  const env = useApp((s) => s.settings.env)
  const brand = t(`preview.${env}` as const)
  const branded = (message: string) => message.replace('{brand}', brand)
  const documentId = useSimulator((s) => s.visibility?.documentId)
  const signedIn = account.status === 'signedIn' ? account.account : undefined
  const progress = loginProgress(account)
  const loginIssue = useApp((s) => s.loginIssue)
  const [tab, setTab] = useState<'mobile' | 'pc'>('mobile')
  const supported = ready && isPreviewableUrl(url)
  const local = supported && isLocalPreviewUrl(url)
  const [replaceLocal, setReplaceLocal] = useState(true)
  const useLanIp = local && replaceLocal
  const [preferred, setPreferred] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [qr, setQr] = useState<PreviewQrResult | null>(null)
  const [qrFailed, setQrFailed] = useState(false)
  const [large, setLarge] = useState(false)
  const [copied, setCopied] = useState<CopyKind | 'linkFallback' | null>(null)
  const [feedback, setFeedback] = useState<PcFeedback>()
  const pcIssue = feedback?.reason
  const [pending, setPending] = useState<'send' | 'open'>()
  const pcVisible = useRef(false)
  const copyRequest = useRef(0)
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const pcRequest = useRef(0)
  const submitting = useRef(false)
  const [lanResult, setLanResult] = useState<PreviewLanResult | 'checking'>()
  const checkSequence = useRef(0)
  const checking = useRef(false)

  // Retire the previous destination before paint, including same-document
  // redirects, and use the address list that produced this specific QR.
  useLayoutEffect(() => {
    setQr(null)
    setQrFailed(false)
    setLanResult(undefined)
    setLarge(false)
    setCopied(null)
    let cancelled = false
    if (!active) {
      setTab('mobile')
      setReplaceLocal(true)
      setPreferred('')
    } else if (supported && tab === 'mobile') {
      void invoke('preview:mobileQr', {
        url,
        useLanIp,
        ...(useLanIp && preferred ? { preferredLanIp: preferred } : {})
      })
        .then((result) => {
          if (!cancelled) setQr(result)
        })
        .catch(() => {
          if (!cancelled) setQrFailed(true)
        })
    }
    return () => {
      cancelled = true
      checkSequence.current++
      checking.current = false
      copyRequest.current++
      clearTimeout(copyTimer.current)
    }
  }, [active, tab, url, webContentsId, documentId, env, supported, useLanIp, preferred, refresh])

  const target = qr ? new URL(qr.schema).searchParams.get('url') : null
  const addresses = qr?.addresses ?? []
  const unavailable = !!(useLanIp && qr?.warnings.length)
  const selectedIp = useLanIp && target && !unavailable ? new URL(target).hostname : ''
  const adapter = qr?.adapters[addresses.indexOf(selectedIp)]
  const adapterHint = !adapter
    ? null
    : adapter.kind === 'virtual'
      ? 'preview.virtual'
      : adapter.kind === 'linkLocal'
        ? 'preview.linkLocal'
        : addresses.length > 1
          ? 'preview.chooseNetwork'
          : null
  const hasCode = !!qr?.dataUrl && !unavailable
  const expanded = large && hasCode
  const cells = qr?.modules ? qr.modules + 8 : 0
  const ratio = window.devicePixelRatio
  const width = cells
    ? (cells * Math.max(2, Math.ceil((240 * ratio) / cells), Math.floor((320 * ratio) / cells))) /
      ratio
    : 240
  // Enlarge dense symbols by whole modules. For the fixed 240px bitmap,
  // scale the entire padded image by a whole number of device pixels.
  const step = (cells || 240) / ratio
  const zoomWidth = `min(100%, max(${width}px, round(down, min(100%, 100vh - 80px), ${step}px)))`
  const copy = async (kind: CopyKind) => {
    const desktop = tab === 'pc' && kind === 'url'
    if (!desktop && (unavailable || (kind === 'qr' && !qr?.dataUrl))) return
    const request = ++copyRequest.current
    let result: CopyKind | 'linkFallback' = kind
    setCopied(null)
    try {
      if (desktop) await invoke('app:copyText', url)
      else if (!qr || !target) return
      else if (kind === 'link') await invoke('app:copyText', qr.schema)
      else if (kind === 'url') await invoke('app:copyText', target)
      else {
        try {
          // The shell permits data: images but blocks fetch(data:) via connect-src.
          const bytes = Uint8Array.from(atob(qr.dataUrl.slice(qr.dataUrl.indexOf(',') + 1)), (c) =>
            c.charCodeAt(0)
          )
          const blob = new Blob([bytes], { type: 'image/png' })
          await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })])
        } catch {
          if (request !== copyRequest.current) return
          await invoke('app:copyText', qr.schema)
          result = 'linkFallback'
        }
      }
    } catch {
      if (request === copyRequest.current) useApp.getState().showToast(t('preview.copyFailed'))
      return
    }
    if (request !== copyRequest.current) return
    clearTimeout(copyTimer.current)
    setCopied(result)
    copyTimer.current = setTimeout(() => setCopied(null), result === 'linkFallback' ? 5000 : 1500)
  }
  // Switching tabs must not turn a confirmed delivery into another Send button.
  useLayoutEffect(() => {
    pcVisible.current = active && tab === 'pc'
  }, [active, tab])
  useLayoutEffect(
    () =>
      on('guest:identityChanged', () => {
        checkSequence.current++
        checking.current = false
        setLanResult(undefined)
        pcRequest.current++
        submitting.current = false
        setFeedback(undefined)
        setPending(undefined)
      }),
    []
  )
  useLayoutEffect(() => {
    setFeedback(undefined)
    setPending(undefined)
    return () => {
      pcRequest.current++
      submitting.current = false
    }
  }, [url, webContentsId, documentId, env, account.status, signedIn?.tenant.id, signedIn?.user.id])
  if (!active) return null
  const openPc = async (action: 'send' | 'open') => {
    if (!supported || submitting.current || !signedIn || !webContentsId || !documentId) return
    submitting.current = true
    const request = ++pcRequest.current
    setPending(action)
    try {
      if (action === 'open') {
        // Fixed application scheme only. There is no web URL or second PUT here.
        await invoke('app:openExternal', LARK_OPEN_SCHEMA)
      } else {
        const result = await invoke('preview:pushPc', {
          url,
          target: {
            webContentsId,
            documentId,
            env,
            userId: signedIn.user.id,
            tenantId: signedIn.tenant.id
          }
        })
        if (request !== pcRequest.current) return
        if (!result.ok) {
          setFeedback(result)
          return
        }
      }
      if (request !== pcRequest.current) return
      if (action === 'send' || pcIssue === 'sent') setFeedback({ reason: 'opened' })
      if (pcVisible.current && useApp.getState().modal === 'preview')
        useApp.getState().openModal(null)
    } catch {
      if (request !== pcRequest.current) return
      if (action === 'send') setFeedback({ reason: 'unconfirmed' })
      else if (pcIssue === 'opened') setFeedback({ reason: 'sent' })
      else useApp.getState().showToast(t('preview.launchFailed'))
    } finally {
      if (request === pcRequest.current) {
        submitting.current = false
        setPending(undefined)
      }
    }
  }
  const launchOnly = pcIssue === 'sent' || pcIssue === 'opened'
  const uncertain = pcIssue === 'unconfirmed'
  const resend = uncertain || pcIssue === 'opened'
  const pcHint =
    progress?.hint ??
    (account.status === 'expired'
      ? 'preview.expired'
      : signedIn
        ? 'preview.pcHint'
        : 'preview.needLogin')
  const split =
    tab === 'mobile' && supported && !expanded && !(qrFailed || qr?.error || unavailable)
  const canCheck = tab === 'mobile' && selectedIp && adapter && webContentsId && documentId
  const checkLan = async () => {
    if (checking.current || !adapter || !webContentsId || !documentId || !selectedIp) return
    checking.current = true
    const sequence = ++checkSequence.current
    setLanResult('checking')
    try {
      const result = await invoke('preview:checkLan', {
        url,
        webContentsId,
        documentId,
        address: selectedIp,
        adapter: adapter.name
      })
      if (sequence !== checkSequence.current) return
      if (result.state === 'missing') {
        // Retire the old QR. Don't silently select a different network.
        setPreferred(selectedIp)
        setRefresh((v) => v + 1)
      } else setLanResult(result)
    } catch {
      if (sequence === checkSequence.current) setLanResult({ state: 'changed' })
    } finally {
      if (sequence === checkSequence.current) checking.current = false
    }
  }
  const targetField = (value: string) => (
    <div className="previewAddress">
      <div className="previewTargetHead">
        <label htmlFor="preview-url">{t('preview.target')}</label>
        {canCheck && (
          <button
            type="button"
            className="previewLanCheck"
            disabled={lanResult === 'checking'}
            onClick={() => void checkLan()}
            title={t('preview.checkHint')}
          >
            {t(
              lanResult === 'checking'
                ? 'preview.checking'
                : lanResult
                  ? 'preview.checkAgain'
                  : 'preview.check'
            )}
          </button>
        )}
      </div>
      <textarea
        id="preview-url"
        rows={value.length > 96 ? 4 : 2}
        wrap="soft"
        spellCheck={false}
        className="previewTarget"
        aria-label={t('preview.target')}
        readOnly
        value={value}
        onFocus={(e) => e.target.select()}
      />
      {withoutLoginParameters(value) !== value && (
        <div className="addressPrivacy" role="status">
          {t('address.loginPreview')}
        </div>
      )}
      {canCheck && lanResult && lanResult !== 'checking' && (
        <p
          className="previewCheckResult"
          role="status"
          data-state={lanResult.state}
          data-source={'source' in lanResult ? lanResult.source : undefined}
        >
          {t(`preview.check.${lanResult.state}` as const)}
        </p>
      )}
    </div>
  )
  return (
    <Modal
      title={t('preview.title')}
      chrome={expanded ? 'plain' : 'default'}
      className={expanded ? 'previewDialog previewExpanded' : 'previewDialog'}
      width={expanded ? 740 : split ? Math.max(720, width + 446) : 444}
      onClose={() => (expanded ? setLarge(false) : useApp.getState().openModal(null))}
    >
      {!expanded && (
        <div
          className="tabs"
          role="tablist"
          aria-label={t('preview.title')}
          onKeyDown={(event) => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
            event.preventDefault()
            const next =
              event.key === 'Home'
                ? 'mobile'
                : event.key === 'End'
                  ? 'pc'
                  : tab === 'mobile'
                    ? 'pc'
                    : 'mobile'
            setTab(next)
            event.currentTarget.querySelectorAll('button')[next === 'mobile' ? 0 : 1]?.focus()
          }}
        >
          {(['mobile', 'pc'] as const).map((key) => (
            <button
              type="button"
              key={key}
              role="tab"
              aria-selected={tab === key}
              tabIndex={tab === key ? 0 : -1}
              className={tab === key ? 'active' : ''}
              onClick={() => setTab(key)}
            >
              {t(`preview.${key}` as const)}
            </button>
          ))}
        </div>
      )}
      {!supported ? (
        <p className="previewIssue" role="alert">
          {t(ready ? 'preview.unsupported' : 'preview.inactive')}
        </p>
      ) : tab === 'mobile' ? (
        <div className={split ? 'previewSplit' : undefined}>
          {hasCode && qr ? (
            <button
              type="button"
              className="previewSymbol"
              data-source={qr.qrSource}
              aria-expanded={expanded}
              onClick={() => setLarge((v) => !v)}
            >
              <img
                className="qrWrap"
                src={qr.dataUrl}
                alt={t('preview.qrAlt')}
                style={{ width: expanded ? zoomWidth : width }}
              />
              <span>{t(expanded ? 'preview.shrink' : 'preview.enlarge')}</span>
            </button>
          ) : qrFailed || qr?.error || unavailable ? (
            <p role="alert" className="previewIssue">
              {branded(
                t(
                  unavailable
                    ? preferred && addresses.length
                      ? 'preview.missingAddress'
                      : 'preview.noLan'
                    : qr?.error === 'capacity'
                      ? 'preview.capacity'
                      : 'preview.qrFailed'
                )
              )}
              {!unavailable && (qrFailed || qr?.error === 'render') && (
                <button
                  type="button"
                  className="btn previewRetry"
                  onClick={() => setRefresh((v) => v + 1)}
                >
                  {t('preview.retry')}
                </button>
              )}
            </p>
          ) : (
            <div className="previewLoading">
              <span className="spinner" />
            </div>
          )}
          {!expanded && (
            <div className="previewOptions">
              {hasCode && <p className="previewLead">{branded(t('preview.scanHint'))}</p>}
              {local && (
                <div className="field previewLan">
                  <label>
                    <input
                      type="checkbox"
                      checked={useLanIp}
                      onChange={(event) => {
                        setPreferred('')
                        setReplaceLocal(event.target.checked)
                      }}
                    />
                    {t('preview.useLanIp')}
                  </label>
                  {useLanIp && (
                    <div className="previewAdapters">
                      {addresses.length > 0 && (
                        <select
                          aria-label={t('preview.address')}
                          value={selectedIp}
                          onChange={(event) => setPreferred(event.target.value)}
                        >
                          {unavailable && (
                            <option value="" disabled>
                              {t('preview.reselect')}
                            </option>
                          )}
                          {addresses.map((ip, index) => (
                            <option key={ip} value={ip}>
                              {ip}
                              {qr?.adapters[index]?.name ? ' · ' + qr.adapters[index]!.name : ''}
                            </option>
                          ))}
                        </select>
                      )}
                      <button
                        type="button"
                        className="tbtn icon refreshLan"
                        aria-label={t('preview.refresh')}
                        title={t('preview.refresh')}
                        onClick={() => setRefresh((v) => v + 1)}
                      >
                        <RefreshIcon aria-hidden />
                      </button>
                    </div>
                  )}
                </div>
              )}
              {adapterHint && (
                <p className="previewAdapterHint" role="status">
                  {t(adapterHint)}
                </p>
              )}
              {target && !unavailable && targetField(target)}
              {local && !replaceLocal && (
                <div className="previewIssue" role="status">
                  {t('preview.localOnly')}
                </div>
              )}
              {useLanIp && qr && !unavailable && (
                <p className="hint">{t(adapterHint ? 'preview.trusted' : 'preview.sameNetwork')}</p>
              )}
              <div className="previewActions">
                <button
                  type="button"
                  className="btn"
                  onClick={() => void copy('url')}
                  disabled={!target || unavailable}
                >
                  {copied === 'url' ? t('preview.copied') : t('preview.copyUrl')}
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => void copy('link')}
                  disabled={!target || unavailable}
                >
                  {branded(t(copied === 'link' ? 'preview.copiedLink' : 'preview.copyLink'))}
                </button>
                <button
                  type="button"
                  className="btn primary"
                  onClick={() => void copy('qr')}
                  disabled={!hasCode}
                >
                  {copied === 'qr' ? t('preview.copied') : t('preview.copyQr')}
                </button>
              </div>
              {copied === 'linkFallback' && (
                <p className="hint previewImageFallback" role="status">
                  {branded(t('preview.imageFallback'))}
                </p>
              )}
            </div>
          )}
        </div>
      ) : (
        <>
          {targetField(url)}
          <div className="previewAccount">
            <UserIcon aria-hidden />
            <div>
              <strong>{t(`settings.env.${env}` as const)}</strong>
              {signedIn && (
                <span>
                  <bdi>{signedIn.user.name}</bdi> · <bdi>{signedIn.tenant.name}</bdi>
                </span>
              )}
              {loginIssue && !signedIn && !progress ? (
                <p role="alert" className="loginError">
                  {t(`login.${loginIssue}`)}
                </p>
              ) : (
                <p role="status">{t(pcHint)}</p>
              )}
            </div>
          </div>
          {feedback && !pending && (
            <PcPreviewFeedback
              feedback={feedback}
              t={t}
              networkSettings={() => useApp.getState().openModal('settings', 'network')}
            />
          )}
          <div className="previewActions">
            <button type="button" className="btn" onClick={() => void copy('url')}>
              {copied === 'url' ? t('preview.copied') : t('preview.copyUrl')}
            </button>
            {progress?.cancel && (
              <button
                type="button"
                className="btn"
                data-action="cancel-login"
                onClick={cancelLogin}
              >
                {t('login.cancel')}
              </button>
            )}
            {!signedIn ? (
              <button
                type="button"
                className="btn primary"
                data-action="login"
                onClick={showLoginWindow}
                disabled={!!progress && !progress.focus}
              >
                {progress && <span className="spinner sm" aria-hidden />}
                {t(
                  progress?.focus
                    ? 'toolbar.resumeLogin'
                    : progress
                      ? 'login.busy'
                      : loginIssue
                        ? 'login.retry'
                        : 'toolbar.login'
                )}
              </button>
            ) : (
              <>
                {pcIssue !== 'sent' && (
                  <button
                    type="button"
                    className={resend ? 'btn' : 'btn primary'}
                    disabled={!!pending}
                    onClick={() => void openPc('send')}
                  >
                    {t(
                      pending === 'send'
                        ? 'preview.sending'
                        : resend
                          ? 'preview.resend'
                          : 'preview.openPc'
                    )}
                  </button>
                )}
                {(launchOnly || uncertain) && (
                  <button
                    type="button"
                    className="btn primary"
                    disabled={!!pending}
                    onClick={() => void openPc('open')}
                  >
                    {t(pending === 'open' ? 'preview.opening' : 'preview.launch')}
                  </button>
                )}
              </>
            )}
          </div>
        </>
      )}
    </Modal>
  )
}
