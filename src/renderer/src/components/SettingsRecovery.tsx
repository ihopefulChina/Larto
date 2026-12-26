import { useState } from 'react'
import type { AppInfo, SettingsCheck } from '@shared/ipc'
import { invoke } from '@/lib/bridge'
import { useApp, useT } from '@/store/app'

export function RecoveryMessage({ issue }: { issue: AppInfo['settingsIssue'] }) {
  const t = useT()
  return (
    <>
      <strong>{t(`settings.recovery.${issue ?? 'unavailable'}`)}</strong>
      {issue !== 'changed' && <> {t('settings.recovery.isolated')}</>}
    </>
  )
}

export function SettingsRecovery() {
  const t = useT()
  const info = useApp((s) => s.info)
  const [folderFailed, setFolderFailed] = useState(false)
  const [result, setResult] = useState<SettingsCheck | 'retry'>()
  const [busy, setBusy] = useState(false)
  if (!info?.settingsMemoryOnly) return null
  const ready = result === 'ready'
  const check = async () => {
    if (busy) return
    setBusy(true)
    try {
      if (ready) await invoke('app:relaunch', 'settings')
      else setResult(await invoke('settings:checkFile'))
    } catch {
      setResult(ready ? 'retry' : 'unavailable')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div
      className="settingsRecovery"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && ready && !busy) setResult(undefined)
      }}
    >
      <span role="status" aria-live="polite" aria-atomic="true">
        {result ? t(`settings.recovery.${result}`) : <RecoveryMessage issue={info.settingsIssue} />}
      </span>
      <div className="recoveryActions">
        {ready ? (
          <>
            <button
              type="button"
              className="btn primary"
              data-recovery="restart"
              disabled={busy}
              onClick={(e) => {
                if (e.detail <= 1) void check()
              }}
            >
              {t('settings.recovery.restart')}
            </button>
            <button
              type="button"
              className="btn"
              data-recovery="cancel"
              disabled={busy}
              onClick={() => setResult(undefined)}
            >
              {t('common.cancel')}
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className="btn"
              onClick={() =>
                void invoke('settings:openFolder').then(
                  () => setFolderFailed(false),
                  () => setFolderFailed(true)
                )
              }
            >
              {t('settings.openFolder')}
            </button>
            <button
              type="button"
              className="btn"
              data-recovery="check"
              disabled={busy}
              onClick={() => void check()}
            >
              {t('settings.recovery.check')}
            </button>
          </>
        )}
      </div>
      {folderFailed && !ready && <code>{info.userDataPath}</code>}
    </div>
  )
}
