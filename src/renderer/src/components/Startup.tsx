import { useEffect, useRef, useState } from 'react'
import type { StartupStage } from '@shared/ipc'
import iconUrl from '@/assets/icon.png'
import { invoke, on } from '@/lib/bridge'
import { useApp, useT } from '@/store/app'

interface StartupProps {
  failed: boolean
  retry: () => void
}

// This timer only reveals recovery actions. The main process must still finish
// restoring cookies and applying the proxy before any page can open.
function StartupHelp({ stage, failed, retry }: StartupProps & { stage: StartupStage }) {
  const t = useT()
  const [slow, setSlow] = useState(false)
  const [opening, setOpening] = useState(false)
  const [restarting, setRestarting] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [error, setError] = useState<'app.logsError' | 'startup.restartError'>()
  const restartButton = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (failed) return
    const timer = setTimeout(() => setSlow(true), 8000)
    return () => clearTimeout(timer)
  }, [failed])

  if (!failed && !slow) return null
  async function openLogs() {
    setError(undefined)
    setOpening(true)
    try {
      await invoke('app:openLogFolder')
    } catch {
      setError('app.logsError')
    } finally {
      setOpening(false)
    }
  }
  async function restart() {
    if (restarting || useApp.getState().ready) return
    setRestarting(true)
    try {
      await invoke('app:relaunch', stage)
    } catch {
      setRestarting(false)
      setConfirm(false)
      setError('startup.restartError')
    }
  }
  function cancel() {
    if (restarting) return
    setConfirm(false)
    requestAnimationFrame(() => restartButton.current?.focus())
  }
  return (
    <div
      className="startupHelp"
      onKeyDown={(event) => {
        if (confirm && event.key === 'Escape') {
          event.preventDefault()
          cancel()
        }
      }}
    >
      {confirm ? (
        <>
          <p role="status">{t('startup.question')}</p>
          <div className="startupActions" key="confirm">
            <button className="btn" autoFocus disabled={restarting} onClick={cancel}>
              {t(failed ? 'common.cancel' : 'startup.wait')}
            </button>
            <button
              className="btn primary"
              data-action="confirm-restart"
              disabled={restarting}
              onClick={restart}
            >
              {t(restarting ? 'startup.restarting' : 'startup.confirm')}
            </button>
          </div>
        </>
      ) : (
        <>
          {!failed && <p role="status">{t(`startup.slow.${stage}` as const)}</p>}
          <div className="startupActions" key="actions">
            <button className="btn" data-action="logs" disabled={opening} onClick={openLogs}>
              {t('menu.openLogs')}
            </button>
            <button
              className="btn"
              ref={restartButton}
              data-action="restart"
              onClick={() => {
                setError(undefined)
                setConfirm(true)
              }}
            >
              {t('startup.restart')}
            </button>
            {failed && (
              <button className="btn primary" data-action="retry" onClick={retry}>
                {t('simulator.retry')}
              </button>
            )}
          </div>
          {error && (
            <p className="startupError" role="alert">
              {t(error)}
            </p>
          )}
        </>
      )}
    </div>
  )
}

export function Startup({ failed, retry }: StartupProps) {
  const t = useT()
  const [stage, setStage] = useState<StartupStage>('session')
  useEffect(() => {
    let active = true
    let advanced = false
    const off = on('app:startupStage', (next) => {
      advanced = true
      setStage(next)
    })
    void invoke('app:startup')
      .then((snapshot) => {
        if (!active || useApp.getState().ready) return
        if (!advanced) setStage(snapshot.stage)
        useApp.setState({ lang: snapshot.lang, dark: snapshot.dark })
      })
      .catch(() => undefined)
    return () => {
      active = false
      off()
    }
  }, [])
  return (
    <div className="main startup" data-stage={failed ? 'failed' : stage}>
      <div>
        <img src={iconUrl} alt="" draggable={false} />
        <strong>Larto</strong>
        <p role={failed ? 'alert' : 'status'}>
          {!failed && <span className="spinner sm" aria-hidden />}
          {failed ? t('app.startupFailed') : t(`app.startup.${stage}` as const)}
        </p>
        <StartupHelp key={stage + failed} stage={stage} failed={failed} retry={retry} />
      </div>
    </div>
  )
}
