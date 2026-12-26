import type {
  AccountCleanup,
  AccountRestoreIssue,
  AccountSaveIssue,
  LoginIssue
} from '@shared/account'
import type { I18nKey } from '@shared/i18n'
import { useState } from 'react'
import { CloseIcon } from './icons'

interface Props {
  problem: AccountCleanup | AccountRestoreIssue | AccountSaveIssue | 'sync'
  syncFailed: boolean
  issue: LoginIssue | null
  t: (key: I18nKey) => string
  login: () => void
  sync: () => void
  retry: (kind: 'restore' | 'save') => Promise<void>
}

export function SessionNotice({ problem, issue, syncFailed, t, login, sync, retry }: Props) {
  const saving = problem === 'memoryOnly' || problem === 'stale'
  const restoring = problem === 'unreadable' || problem === 'locked' || problem === 'unprotected'
  const [busy, setBusy] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const title = saving
    ? 'login.saveTitle'
    : restoring
      ? 'login.restoreTitle'
      : problem === 'sync'
        ? 'login.syncTitle'
        : 'login.incomplete'
  const retryLocal = async () => {
    setBusy(true)
    try {
      await retry(saving ? 'save' : 'restore')
    } finally {
      setBusy(false)
    }
  }
  if (collapsed)
    return (
      <button
        type="button"
        className="loginNotice folded"
        aria-expanded="false"
        onClick={() => setCollapsed(false)}
      >
        {t(title)}
      </button>
    )
  return (
    <div className="loginNotice" role="alert">
      <strong>{t(title)}</strong>
      <button
        type="button"
        className="tbtn icon"
        aria-expanded="true"
        aria-label={t('login.fold')}
        onClick={() => setCollapsed(true)}
      >
        <CloseIcon aria-hidden />
      </button>
      <span>
        {saving
          ? t(`login.save.${problem}`)
          : restoring
            ? t(`login.restore.${problem}`)
            : t(`login.cleanup.${problem}`)}
      </span>
      {saving && syncFailed && <span>{t('login.cleanup.sync')}</span>}
      {issue && <span>{t(`login.${issue}`)}</span>}
      <div className="restoreActions">
        {(saving || (restoring && problem !== 'unprotected')) && (
          <button
            type="button"
            className="linkBtn"
            disabled={busy}
            data-action={saving ? 'retry-save' : 'retry-restore'}
            onClick={() => void retryLocal()}
          >
            {t(saving ? 'login.saveAgain' : 'login.restoreAgain')}
          </button>
        )}
        {restoring && (
          <button type="button" className="linkBtn" disabled={busy} onClick={login}>
            {t('login.retry')}
          </button>
        )}
        {((!restoring && !saving) || syncFailed) && (
          <button
            type="button"
            className="linkBtn"
            disabled={busy}
            data-action="retry-cleanup"
            onClick={sync}
          >
            {t(syncFailed ? 'login.syncAgain' : 'login.clearAgain')}
          </button>
        )}
      </div>
    </div>
  )
}
