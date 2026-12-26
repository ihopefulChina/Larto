import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { AccessConsentPrompt } from '@shared/ipc'
import { invoke } from '@/lib/bridge'
import { useApp, useT } from '@/store/app'
import { Modal } from '../Modal'
import { CodeIcon, UserIcon } from '../icons'

const PREVIEW_COUNT = 3

export function ConsentModal() {
  const prompt = useApp((s) => s.consent)
  if (!prompt) return null
  return (
    <ConsentDialog
      prompt={prompt}
      submit={async (accept) => {
        await invoke('jsapi:consentDecision', { id: prompt.id, accept })
        useApp.getState().finishConsent(prompt.id)
      }}
    />
  )
}

function ConsentIcon({ src, children }: { src: string; children: ReactNode }) {
  const [failed, setFailed] = useState(false)
  return (
    <span className="consent-icon" aria-hidden>
      {!failed && /^https:\/\//i.test(src) ? (
        <img src={src} referrerPolicy="no-referrer" alt="" onError={() => setFailed(true)} />
      ) : (
        children
      )}
    </span>
  )
}

/** The owner keys this dialog by request ID. A retry always needs another user action. */
export function ConsentDialog({
  prompt,
  submit
}: {
  prompt: AccessConsentPrompt
  submit: (accept: boolean) => Promise<void>
}) {
  const t = useT()
  const brand = useApp((s) => s.settings.env)
  const english = useApp((s) => s.lang === 'en-US')
  const [expanded, setExpanded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const sending = useRef(false)
  const { info, expiresAt, origin } = prompt
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const seconds = Math.max(0, Math.ceil((expiresAt - now) / 1000))
  const time = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
  const decide = async (accept: boolean) => {
    if (sending.current || (accept && Date.now() >= expiresAt)) return
    sending.current = true
    setBusy(true)
    setFailed(false)
    try {
      await submit(accept)
    } catch {
      sending.current = false
      setBusy(false)
      setFailed(true)
    }
  }
  const scopes = expanded ? info.scopes : info.scopes.slice(0, PREVIEW_COUNT)
  const title = t('consent.title').replace('{appName}', () => info.appName)

  return (
    <Modal
      title={t('consent.heading')}
      className="consent-dialog"
      width={430}
      onClose={() => void decide(false)}
      footer={
        <>
          {failed && <div role="alert">{t('consent.retry')}</div>}
          <span className="consent-time" role="timer">
            {t('consent.remaining').replace('{time}', time)}
          </span>
          <button className="btn" disabled={busy} onClick={() => void decide(false)}>
            {t('common.cancel')}
          </button>
          <button
            className="btn primary"
            disabled={busy || !seconds}
            onClick={() => void decide(true)}
          >
            {t('consent.authorize')}
          </button>
        </>
      }
    >
      <div className="consent">
        <div className="consent-icons">
          <ConsentIcon src={info.appIconUrl}>
            <CodeIcon />
          </ConsentIcon>
          <span aria-hidden>⇄</span>
          <ConsentIcon src={info.suiteIconUrl}>
            {brand === 'lark' ? 'L' : english ? 'F' : '飞'}
          </ConsentIcon>
        </div>
        <strong>{title}</strong>
        {origin && (
          <div className="consent-site">
            {t('consent.origin')} <bdi>{origin}</bdi>
          </div>
        )}
        <div className="consent-user">
          <ConsentIcon src={info.tenantIconUrl}>
            <UserIcon />
          </ConsentIcon>
          <div>
            <span>{t('consent.account')}</span>
            <div>
              <bdi>{info.userName}</bdi> ·{' '}
              {t(brand === 'lark' ? 'settings.env.lark' : 'settings.env.feishu')}
            </div>
          </div>
        </div>
        {info.scopes.length ? (
          <>
            <div>
              {t('consent.scopes')} ({info.scopes.length})
            </div>
            <ul className="consent-scopes" id="consent-scopes">
              {scopes.map((scope, index) => (
                <li key={index}>
                  <bdi>{scope.desc}</bdi>
                </li>
              ))}
            </ul>
            {info.scopes.length > PREVIEW_COUNT && (
              <button
                className="linkBtn"
                aria-expanded={expanded}
                aria-controls="consent-scopes"
                onClick={() => setExpanded(!expanded)}
              >
                {expanded
                  ? t('consent.less')
                  : t('consent.more') + ' (+' + (info.scopes.length - PREVIEW_COUNT) + ')'}
              </button>
            )}
          </>
        ) : (
          <div>{t('consent.noScopes')}</div>
        )}
      </div>
    </Modal>
  )
}
