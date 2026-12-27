import { useEffect, useState } from 'react'
import type { NetworkIssue } from '@shared/network'
import { invoke } from '@/lib/bridge'
import { useApp, useT } from '@/store/app'
import { simulatorActions, useSimulator } from '@/store/simulator'
import { NetworkIcon } from './icons'

export type PageProblem =
  { kind: 'network'; origin: string; code: string } | { kind: 'gone'; memory: boolean }

interface Props {
  focusUrl: () => void
  problem: PageProblem | null
  firstRequest: string | null
  loading: boolean
}

export function PageRecovery({ problem, firstRequest, loading, focusUrl }: Props) {
  const t = useT()
  const offline = useSimulator((s) => s.networkProfile === 'offline')
  const changingNetwork = useSimulator((s) => !!s.changingNetwork)
  const [waiting, setWaiting] = useState(false)
  const [diagnosis, setDiagnosis] = useState<{ code: string; issue: NetworkIssue }>()
  const code = problem?.kind === 'network' ? problem.code : null

  useEffect(() => {
    if (!loading || !firstRequest) return
    const timer = setTimeout(() => setWaiting(true), 1200)
    return () => {
      clearTimeout(timer)
      setWaiting(false)
    }
  }, [loading, firstRequest])

  useEffect(() => {
    if (!code) return
    let retired = false
    void invoke('network:loadIssue', code)
      .then((issue) => {
        if (issue && !retired) setDiagnosis({ code, issue })
      })
      .catch(() => undefined)
    return () => {
      retired = true
    }
  }, [code])

  if (loading && (!waiting || !firstRequest)) return null
  const origin =
    problem?.kind === 'network' ? problem.origin : firstRequest && new URL(firstRequest).origin
  const gone = problem?.kind === 'gone'
  const issue = diagnosis?.code === code ? diagnosis.issue : null
  const blockedPort = issue === 'restrictedPort'
  let title = t('simulator.stopped')
  let hint = t('simulator.stoppedHint')
  if (loading) {
    title = t('simulator.waiting')
    hint = ''
  } else if (gone) {
    title = t('simulator.gone')
    hint = t(problem.memory ? 'simulator.oomHint' : 'simulator.goneHint')
  } else if (problem) {
    title = t(offline && !blockedPort ? 'network.offlineTitle' : 'toolbar.navFailed')
    hint = issue
      ? t(`network.issue.${offline && issue === 'offline' ? 'simulatedOffline' : issue}`)
      : ''
  }

  return (
    <div
      className="guestAttachError guestLoadError"
      role={loading ? 'status' : 'alert'}
      data-state={loading ? 'waiting' : (problem?.kind ?? 'stopped')}
    >
      {loading ? (
        <i className="spinner" aria-hidden />
      ) : (
        <NetworkIcon className="recoveryIcon" aria-hidden />
      )}
      <strong>{title}</strong>
      {origin && <span className="recoveryOrigin">{origin}</span>}
      {hint && <span>{hint}</span>}
      {code && !loading && <code>{code}</code>}
      <div>
        {problem?.kind === 'network' && !blockedPort && (
          <button
            type="button"
            className="btn"
            onClick={() => useApp.getState().openNetwork('failure')}
          >
            {t('network.title')}
          </button>
        )}
        {loading ? (
          <button type="button" className="btn" onClick={() => simulatorActions.stop()}>
            {t('toolbar.stop')}
          </button>
        ) : blockedPort ? (
          <button type="button" className="btn primary" onClick={focusUrl}>
            {t('simulator.editAddress')}
          </button>
        ) : (
          <button
            type="button"
            className="btn primary"
            disabled={changingNetwork}
            onClick={() =>
              offline ? void simulatorActions.reconnectAndRetry() : simulatorActions.reload()
            }
          >
            {t(offline ? 'network.retry' : gone ? 'simulator.reloadPage' : 'simulator.retry')}
          </button>
        )}
      </div>
    </div>
  )
}
