import { memo, useEffect, useEffectEvent, useRef, useState } from 'react'
import { DEBUG_PANELS as tabs } from '@shared/settings'
import type { IpcEvents, Rect } from '@shared/ipc'
import type { ConsoleStatus } from '@shared/page-console'
import { invoke, on } from '@/lib/bridge'
import { blocksWorkspace, useApp, useT } from '@/store/app'
import { useSimulator } from '@/store/simulator'
import { DockIcon, UndockIcon } from './icons'
import { ActivityScope } from './ActivityPanel'
import { JsapiInspector } from './JsapiInspector'
import { ConsolePanel } from './ConsolePanel'
import { RosettaHint } from './RosettaHint'
import { NetworkPanel } from './modals/NetworkModal'

// The log badge changes on every captured batch. Avoid rebuilding other
// diagnostic tables on that unrelated update.
const DockedJsapi = memo(JsapiInspector)
const DockedNetwork = memo(NetworkPanel)

const setActive = (debugTab: (typeof tabs)[number]) => useApp.setState({ debugTab })

function showLogs() {
  setActive('console')
  document.getElementById('tab-console')?.focus()
}

/**
 * Chromium, JSAPI, network and page logs share a dock. The main process overlays a
 * WebContentsView hosting the DevTools frontend at the placeholder's bounds
 * (see src/main/devtools-dock.ts for why a second <webview> cannot be used).
 *
 * Native views always paint above the DOM, so whenever something in the shell must appear on
 * top of DevTools (app modals, the account/history dropdowns) the overlay is hidden. To keep
 * that invisible to the user, a screenshot of the panel is painted into the placeholder first.
 */
export function DevToolsPane() {
  const t = useT()
  const active = useApp((s) => s.debugTab)
  const inactive = active !== 'devtools'
  const recording = useSimulator((s) => s.recordingSockets)
  const [status, setStatus] = useState<ConsoleStatus>()
  useEffect(() => {
    const update = (next: ConsoleStatus) =>
      setStatus((old) => (old && old.revision >= next.revision ? old : next))
    const off = on('console:changed', update)
    void invoke('console:status')
      .then(update)
      .catch(() => undefined)
    return off
  }, [])
  const ref = useRef<HTMLDivElement>(null)
  const guestId = useSimulator((s) => s.webContentsId ?? s.preparingDock?.id ?? null)
  // Other panels collect their own data. Start the native frontend on first
  // demand, then keep it attached across tabs so breakpoints and filters survive.
  const [requestedFor, setRequestedFor] = useState<number | null>(null)
  const requested = guestId !== null && (!inactive || requestedFor === guestId)

  const attachIssue = useSimulator((s) => s.attachIssue)
  const blocked = useApp(blocksWorkspace)
  const popover = useApp((s) => s.devtoolsCovers > 0)
  const covered = blocked || popover
  const openedFor = useRef<number | null>(null)
  const [phase, setPhase] = useState<IpcEvents['guest:devToolsFrontend']['phase']>('loading')
  const [attempt, setAttempt] = useState(0)
  const [moving, setMoving] = useState(false)
  const [slow, setSlow] = useState(false)
  // The same attempt can advance from loading to connecting. Do not hide
  // an existing retry action or restart its ten-second wait at that boundary.
  const starting = phase === 'loading' || phase === 'connecting'
  useEffect(() => {
    setSlow(false)
    if (!starting || !requested) return
    const timer = setTimeout(() => setSlow(true), 10000)
    return () => clearTimeout(timer)
  }, [guestId, starting, attempt, requested])
  const [detachedFor, setDetachedFor] = useState<number | null>(null)
  const detached = guestId !== null && detachedFor === guestId
  // Show readiness only when the user waited on another tab. A normal
  // switch away from an already connected inspector needs no notification.
  const background = requested && inactive && !detached
  const [waitingFor, setWaitingFor] = useState<number | null>(null)
  useEffect(() => {
    if (!background) setWaitingFor(null)
    else if (starting) setWaitingFor(guestId)
  }, [background, guestId, starting])
  const indicator =
    !background || (phase === 'ready' && waitingFor !== guestId)
      ? undefined
      : starting && slow
        ? 'slow'
        : phase
  const hint = indicator && t(`dock.${indicator}`)

  const moveRevision = useRef(0)
  const move = async (action: 'dock' | 'detach' | 'focus') => {
    if (guestId === null || blocksWorkspace(useApp.getState())) return
    if (moving) return
    const revision = ++moveRevision.current
    setMoving(true)
    const moved = await invoke('guest:devToolsWindow', { id: guestId, action }).catch(() => false)
    if (revision !== moveRevision.current) return
    setMoving(false)
    if (!moved && useSimulator.getState().webContentsId === guestId)
      useApp.getState().showToast(t('dock.failed'))
  }
  useEffect(
    () =>
      on('guest:devToolsPlacement', ({ id, detached }) => {
        if (id !== guestId || !useApp.getState().settings.showDevTools) return
        setDetachedFor(detached ? id : null)
        if (!detached) setActive('devtools')
        else if (useApp.getState().debugTab === 'devtools') setActive('jsapi')
      }),
    [guestId]
  )

  const overlayVisible = (): boolean => {
    const s = useApp.getState()
    return ref.current?.dataset.active === 'true' && !blocksWorkspace(s) && s.devtoolsCovers === 0
  }

  const selectInspector = useEffectEvent(() => {
    setActive('devtools')
    if (detached) void move('focus')
  })
  useEffect(() => {
    const unsubscribe = on('shell:command', (cmd) => {
      if (cmd.type === 'selectDevTools') selectInspector()
    })
    return () => {
      unsubscribe()
      // Reopening the debugger should bring back the native inspector.
      if (!useApp.getState().settings.showDevTools) setActive('devtools')
    }
  }, [])

  // A retry replaces the current view in the main process. Closing it in
  // the attempt cleanup races Electron's asynchronous devtools-closed event.
  useEffect(() => {
    if (!requested) return
    return () => {
      void invoke('guest:closeDevTools').catch(() => undefined)
    }
  }, [guestId, requested])

  useEffect(() => {
    const el = ref.current
    if (!el || guestId === null) return
    if (!requested) {
      // A tab switch can race the initial safe-area barrier.
      const pending = useSimulator.getState().preparingDock
      if (pending?.id === guestId) {
        pending.done()
        useSimulator.setState({ preparingDock: null })
      }
      return
    }
    setRequestedFor(guestId)
    setMoving(false)
    el.style.backgroundImage = ''
    setPhase('loading')
    setSlow(false)
    setDetachedFor(null)
    const unsubscribe = on('guest:devToolsFrontend', ({ id, phase }) => {
      if (id !== guestId) return
      setPhase(phase)
      if (phase !== 'ready') {
        moveRevision.current++
        setMoving(false)
        setDetachedFor(null)
        el.style.backgroundImage = ''
      }
    })
    const bounds = (): Rect => {
      const r = el.getBoundingClientRect()
      return { x: r.left, y: r.top, width: r.width, height: r.height }
    }
    let alive = true
    // Main ignores bounds updates while no view exists, so reporting early is harmless; the
    // post-open report matters: the first layout pass may have observed a 0-width column.
    const report = () => {
      if (!alive) return
      void invoke('guest:setDevToolsBounds', {
        bounds: bounds(),
        visible: overlayVisible(),
        inactive: el.dataset.active !== 'true'
      })
    }
    const preparing = useSimulator.getState().preparingDock
    // Opening is sent before any visibility update. The IPC reply waits
    // for emulation, but other panels must be able to hide the view now.
    openedFor.current = guestId
    void invoke('guest:openDevTools', {
      guestWebContentsId: guestId,
      retry: attempt > 0,
      bounds: bounds(),
      inactive: el.dataset.active !== 'true'
    })
      .then(() => {
        if (!alive) return
        report()
      })
      .catch(() => {
        if (alive) setPhase('lost')
      })
      .finally(() => preparing?.done())
    const ro = new ResizeObserver(report)
    ro.observe(el)
    window.addEventListener('resize', report)
    return () => {
      alive = false
      moveRevision.current++
      unsubscribe()
      el.style.backgroundImage = ''
      preparing?.done()
      if (preparing && useSimulator.getState().preparingDock === preparing)
        useSimulator.setState({ preparingDock: null })
      ro.disconnect()
      window.removeEventListener('resize', report)
      openedFor.current = null
    }
  }, [guestId, attempt, requested])

  useEffect(() => {
    const el = ref.current
    if (!el || openedFor.current === null) return
    const rect = (): Rect => {
      const r = el.getBoundingClientRect()
      return { x: r.left, y: r.top, width: r.width, height: r.height }
    }
    let cancelled = false
    if (inactive || detached || phase === 'lost') {
      el.style.backgroundImage = ''
      void invoke('guest:setDevToolsBounds', { bounds: rect(), visible: false, inactive: true })
      return
    }
    if (covered) {
      // An unresponsive compositor cannot be allowed to cover the dialog.
      const hide = () => {
        if (!cancelled)
          void invoke('guest:setDevToolsBounds', {
            bounds: rect(),
            visible: false,
            inactive: false
          })
      }
      if (phase !== 'ready') {
        hide()
        return
      }
      const timeout = setTimeout(() => {
        hide()
        cancelled = true
      }, 100)
      void invoke('guest:snapshotDevTools')
        .catch(() => null)
        .then((dataUrl) => {
          if (cancelled) return
          if (dataUrl) el.style.backgroundImage = `url(${dataUrl})`
          clearTimeout(timeout)
          hide()
        })
      return () => {
        clearTimeout(timeout)
        cancelled = true
      }
    }
    void invoke('guest:setDevToolsBounds', { bounds: rect(), visible: true, inactive: false })
    // Leave the snapshot behind the (now visible) view for a moment: a re-shown view needs a
    // frame or two before it paints again.
    const timer = setTimeout(() => {
      el.style.backgroundImage = ''
    }, 400)
    return () => clearTimeout(timer)
  }, [guestId, attempt, phase, covered, inactive, detached])

  return (
    <div className="debugWorkspace">
      <button
        type="button"
        className="debugPlacement"
        data-detached={detached}
        title={t(detached ? 'dock.attach' : 'dock.detach')}
        aria-label={t(detached ? 'dock.attach' : 'dock.detach')}
        disabled={!requested || phase !== 'ready' || moving}
        onClick={() => void move(detached ? 'dock' : 'detach')}
      >
        {detached ? <DockIcon aria-hidden /> : <UndockIcon aria-hidden />}
      </button>
      <span className="debugAnnouncement" role="status">
        {hint}
      </span>
      <div className="debugTabs" role="tablist" aria-label={t('toolbar.devtools')}>
        {tabs.map((tab, index) => {
          const selected = active === tab
          return (
            <button
              type="button"
              key={tab}
              id={'tab-' + tab}
              data-startup={tab === 'devtools' ? indicator : undefined}
              title={tab === 'devtools' ? hint : undefined}
              aria-label={tab === 'devtools' ? hint : undefined}
              role="tab"
              tabIndex={selected ? 0 : -1}
              aria-selected={selected}
              aria-controls={'panel-' + tab}
              onClick={() => {
                setActive(tab)
                if (tab === 'devtools' && detached) void move('focus')
              }}
              onKeyDown={(event) => {
                if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
                event.preventDefault()
                const move = event.key === 'ArrowRight' ? 1 : -1
                const next =
                  event.key === 'Home'
                    ? tabs[0]
                    : event.key === 'End'
                      ? tabs[tabs.length - 1]!
                      : tabs[(index + move + tabs.length) % tabs.length]!
                setActive(next)
                document.getElementById('tab-' + next)?.focus()
              }}
            >
              {tab === 'devtools'
                ? 'DevTools'
                : t(
                    tab === 'jsapi'
                      ? 'trace.title'
                      : tab === 'network'
                        ? 'network.short'
                        : 'console.title'
                  )}
              {tab === 'network' && recording && (
                <span
                  className="socketDot"
                  role="img"
                  aria-label={t('socket.active')}
                  title={t('socket.active')}
                />
              )}
              {tab === 'console' && !!status?.errors && (
                <span className="errorCount" aria-label={t('console.error') + ' ' + status.errors}>
                  {status.errors > 99 ? '99+' : status.errors}
                </span>
              )}
            </button>
          )
        })}
      </div>
      <div
        ref={ref}
        className="devtoolsColumn"
        data-active={!inactive}
        role="tabpanel"
        id="panel-devtools"
        aria-labelledby="tab-devtools"
        aria-hidden={inactive}
      >
        {guestId === null && !inactive && (
          <div className="debugSeparate debugStartup" role="status" data-phase="waiting">
            <DockIcon aria-hidden />
            <strong>{t('dock.waiting')}</strong>
            <p>
              {t(
                !attachIssue
                  ? 'dock.preparing'
                  : attachIssue === 'proxy'
                    ? 'dock.waitProxy'
                    : 'dock.waitEmulation'
              )}
            </p>
            {!attachIssue && (
              <button type="button" className="btn" onClick={showLogs}>
                {t('dock.logs')}
              </button>
            )}
          </div>
        )}
        {!detached && requested && phase !== 'ready' && (
          <div className="debugSeparate debugStartup" role="status" data-phase={phase}>
            {phase === 'lost' ? <DockIcon aria-hidden /> : <span className="spinner" aria-hidden />}
            <strong>
              {t(
                phase === 'lost'
                  ? 'dock.lost'
                  : phase === 'connecting'
                    ? 'dock.connecting'
                    : 'dock.loading'
              )}
            </strong>
            <p>
              {t(
                phase === 'lost' ? 'dock.reconnectHint' : slow ? 'dock.slowHint' : 'dock.startHint'
              )}
            </p>
            {slow && starting && <RosettaHint />}
            <div>
              {(phase === 'lost' || slow) && (
                <button
                  type="button"
                  id="dock-retry"
                  className="btn primary"
                  onClick={() => {
                    setSlow(false)
                    setPhase('loading')
                    setAttempt((n) => n + 1)
                  }}
                >
                  {t('dock.reconnect')}
                </button>
              )}
              <button type="button" className="btn" onClick={showLogs}>
                {t('dock.logs')}
              </button>
            </div>
          </div>
        )}
        {detached && (
          <div className="debugSeparate">
            <UndockIcon aria-hidden />
            <strong>{t('dock.title')}</strong>
            <p>{t('dock.tip')}</p>
            <div>
              <button className="btn primary" type="button" onClick={() => void move('focus')}>
                {t('dock.focus')}
              </button>
              <button className="btn" type="button" onClick={() => void move('dock')}>
                {t('dock.attach')}
              </button>
            </div>
          </div>
        )}
      </div>
      <div role="tabpanel" hidden={active !== 'jsapi'} id="panel-jsapi" aria-labelledby="tab-jsapi">
        <ActivityScope>
          {(reading) => <DockedJsapi active={active === 'jsapi' && !blocked && !reading} />}
        </ActivityScope>
      </div>
      <div
        role="tabpanel"
        hidden={active !== 'network'}
        id="panel-network"
        aria-labelledby="tab-network"
      >
        <ActivityScope>
          {(reading) => (
            <DockedNetwork active={active === 'network'} blocked={blocked || reading} />
          )}
        </ActivityScope>
      </div>
      <div
        role="tabpanel"
        hidden={active !== 'console'}
        id="panel-console"
        aria-labelledby="tab-console"
      >
        <ActivityScope>
          {(reading) => (
            <ConsolePanel active={active === 'console' && !blocked && !reading} status={status} />
          )}
        </ActivityScope>
      </div>
    </div>
  )
}
