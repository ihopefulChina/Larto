import { shortcutAria, shortcutLabel } from '@shared/shortcuts'
import { isMac } from '@/lib/bridge'
import { showLoginWindow, useApp, useShortcuts, useT } from '@/store/app'
import { simulatorActions, useSimulator } from '@/store/simulator'
import { CloseIcon, SearchIcon, FillAddressIcon } from './icons'
import '../styles/start.css'

export function PreparingPage({ focusUrl }: { focusUrl: () => void }) {
  const t = useT()
  const queued = useSimulator((s) => !!s.queuedAddress)
  return (
    <section className="preparingPage" aria-labelledby="preparing-title">
      <div className="startBody">
        <span className="spinner" aria-hidden />
        <h2 id="preparing-title">{t('start.preparing')}</h2>
        <p aria-live="polite">{t(queued ? 'start.queued' : 'start.prepareHint')}</p>
        <div className="startActions">
          <button type="button" onClick={focusUrl} data-prepare="address">
            <FillAddressIcon aria-hidden />
            <span>{t(queued ? 'start.replace' : 'start.address')}</span>
            <kbd>{isMac ? '⌘L' : 'Ctrl+L'}</kbd>
          </button>
          {queued && (
            <button type="button" data-prepare="cancel" onClick={() => simulatorActions.stop()}>
              <CloseIcon aria-hidden fill="currentColor" />
              <span>{t('start.cancel')}</span>
            </button>
          )}
        </div>
      </div>
    </section>
  )
}

/** Shell controls over the initial blank guest, never injected into the page. */
export function StartPage({ focusUrl }: { focusUrl: () => void }) {
  const t = useT()
  const waiting = useSimulator((s) => !!s.waitingNavigation)
  const hasAddresses = useApp(
    (s) => !!(s.settings.bookmarks.length || s.settings.urlHistory.length)
  )
  const login = useApp(
    (s) =>
      s.account.status === 'signedOut' &&
      !s.account.cleanup &&
      !s.account.restoreIssue &&
      !s.loginIssue
  )
  const { quickActions } = useShortcuts()
  return (
    <section className="localStart" aria-labelledby="start-title">
      <div className="startBody">
        <svg
          aria-hidden
          className="startArt"
          viewBox="0 0 180 104"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <ellipse cx="88" cy="93" rx="77" ry="6" fill="currentColor" opacity=".09" stroke="none" />
          <path d="M12 42h10m-5-5v10M147 15h8m-4-4v8M161 67h6m-3-3v6" opacity=".53" />
          <rect x="32" y="12" width="100" height="74" rx="9" fill="var(--command-bg)" />
          <path d="M33 31h98" />
          <path d="M43 22h.1M50 22h.1M57 22h.1" strokeWidth="3.5" />
          <path d="m65 49-10 9 10 9m24-18 10 9-10 9m-9-22-7 26" strokeWidth="3.5" />
          <rect
            x="110"
            y="38"
            width="36"
            height="56"
            rx="7"
            fill="var(--sim-bg)"
            strokeWidth="2.6"
          />
          <path d="M124 44h8m-8 44h8m-12-24 6 6 11-12" strokeWidth="2.6" />
        </svg>
        <h2 id="start-title" aria-live="polite">
          {t(waiting ? 'start.waiting' : 'start.title')}
        </h2>
        <p>{t(waiting ? 'start.waitHint' : hasAddresses ? 'start.savedHint' : 'start.hint')}</p>
        <div className="startActions">
          <button
            type="button"
            data-start="address"
            onClick={focusUrl}
            aria-keyshortcuts={isMac ? 'Meta+L' : 'Control+L'}
          >
            <FillAddressIcon aria-hidden />
            <span>
              {t(waiting ? 'start.replace' : hasAddresses ? 'start.pick' : 'start.address')}
            </span>
            <kbd>{isMac ? '⌘L' : 'Ctrl+L'}</kbd>
          </button>
          {waiting ? (
            <button type="button" data-start="cancel" onClick={() => simulatorActions.stop()}>
              <CloseIcon aria-hidden fill="currentColor" />
              <span>{t('start.cancel')}</span>
            </button>
          ) : (
            <button
              type="button"
              data-start="quick"
              aria-haspopup="dialog"
              aria-keyshortcuts={shortcutAria(quickActions)}
              onClick={() => useApp.getState().openQuickActions()}
            >
              <SearchIcon aria-hidden />
              <span>{t('quick.title')}</span>
              {quickActions[0] && <kbd>{shortcutLabel(quickActions[0])}</kbd>}
            </button>
          )}
        </div>
        {!waiting && login && (
          <footer>
            {t('start.login')}{' '}
            <button type="button" data-start="login" onClick={showLoginWindow}>
              {t('toolbar.login')}
            </button>
          </footer>
        )}
      </div>
    </section>
  )
}
