import { traceCondition } from '@shared/jsapi-catalog'
import { openMethods, useMethodCatalog } from '@/jsapi/catalog'
import { networkLimitLabel, networkProfiles } from '@shared/network'
import {
  TraceRecord,
  readTraceReport,
  traceControls,
  timestamp,
  useTraceLabels
} from './TraceRecord'
import { BacklightControl } from '@/components/BacklightControl'
import { AccelerometerControl } from './AccelerometerControl'
import { CompassControl } from '@/components/CompassControl'
import '../styles/inspector.css'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  analyzeJsapi,
  traceFilters,
  type TraceFilter,
  type TraceReport
} from '@shared/jsapi-diagnostics'
import {
  jsapiTrace,
  onlyEventCountsChanged,
  traceObservations,
  retainSnapshot,
  type TraceHistory,
  type TraceLoss,
  type TraceRow
} from '@/jsapi/trace'
import { loginProgress } from '@/lib/login-progress'
import { ActivityLink } from './ActivityPanel'
import { CallSummaryPanel } from './CallSummaryPanel'
import { captureCalls, isInvocation, type CallBatch } from '@/jsapi/call-summary'
import { invoke, on } from '@/lib/bridge'
import { showLoginWindow, useApp, useT } from '@/store/app'
import { openPermissions } from './modals/SitePermissionsModal'
import { NETWORK_LISTENERS } from '@shared/jsapi'
import { findDeviceProfile } from '@shared/devices'
import { isScanMethod } from '@shared/scan'
import {
  canManageSite,
  currentMockOrigin,
  simulatorActions,
  toggleScan,
  toggleWebPreview,
  useSimulator
} from '@/store/simulator'
import { FolderIcon, TrashIcon } from './icons'
import { beginRule, useMockDraft } from '@/store/mock-editor'
import { canCreateRule, editableRuleIndex } from '@/jsapi/mock-editor'

import {
  traceView,
  traceQuery,
  simulated,
  type CodeChoice,
  type TraceContext,
  type CatalogFocus
} from '@/jsapi/trace-view'

interface Snapshot {
  cursor: number
  history: TraceHistory | undefined
  rows: TraceRow[]
  report: TraceReport
}

function NetworkControl({ pc, pin }: { pc: boolean; pin: () => void }) {
  const t = useT()
  const profile = useSimulator((s) => s.networkApplied)
  const limits = useSimulator((s) => s.appliedLimits)
  const pending = useSimulator((s) => s.changingNetwork)
  const reset = useSimulator((s) => s.networkNeedsReset)
  const listening = useSimulator((s) => s.networkListening)
  const unavailable = useSimulator((s) => s.closed || s.webContentsId === null)
  const wifi = useApp((s) => s.connectivity[profile].wifi)
  return (
    <section
      className="traceNetwork"
      aria-label={t('network.simulate')}
      onFocusCapture={pin}
      onClickCapture={pin}
    >
      <header>
        <strong>{t('network.current')}</strong>
        {!pc && (
          <span data-listening={listening}>
            {t(listening ? 'network.listening' : 'network.noListener')}
          </span>
        )}
      </header>
      <div role="group" aria-label={t('network.current')} aria-busy={!!pending}>
        {networkProfiles.map((key) => {
          const active = key === profile && !limits && !reset
          return (
            <button
              key={key}
              type="button"
              data-profile={key}
              disabled={unavailable || !!pending}
              aria-pressed={active}
              onClick={() => {
                if (!active) void simulatorActions.setNetworkProfile(key)
              }}
            >
              {key === 'normal' ? 'Wi-Fi' : t(`network.profile.${key}`)}
            </button>
          )
        })}
      </div>
      {limits && !reset && (
        <button
          className="changeLimits"
          disabled={!!pending || unavailable}
          type="button"
          onClick={() => useApp.getState().openModal('limits')}
        >
          {networkLimitLabel(limits)} · {t('limits.edit')}
        </button>
      )}
      <small role="status">
        {t(reset ? 'network.resetHint' : pending ? 'network.applying' : `network.wifi.${wifi}`)}
      </small>
    </section>
  )
}

function LossNotice({ loss, load }: { loss: TraceLoss; load: boolean }) {
  const t = useT()
  return (
    <div className="traceLoss" title={t('trace.lossHelp')}>
      <strong>
        {t(load ? 'trace.loadOmitted' : 'trace.omitted').replace('{n}', String(loss.total))}
      </strong>
      {loss.failed > 0 && (
        <span className="lostFailures">
          {t('trace.failed')} {loss.failed}
        </span>
      )}
      {loss.auth > 0 && (
        <span>
          {t('trace.auth')} {loss.auth}
        </span>
      )}
      {loss.unfinished > 0 && (
        <span>
          {t('trace.unfinished')} {loss.unfinished}
        </span>
      )}
    </div>
  )
}

function CodePicker({
  codes,
  http,
  onSelect
}: {
  codes: CodeChoice[]
  http: CodeChoice[]
  onSelect: (token: string) => void
}) {
  const t = useT()
  const options = (items: CodeChoice[], http: boolean) => {
    if (!items.length) return null
    return (
      <optgroup label={t(http ? 'trace.httpGroup' : 'trace.codeGroup')}>
        {items.map(({ code, count }) => (
          <option key={code} value={(http ? 'status-code:' : 'code:') + code}>
            {http ? 'HTTP ' : ''}
            {code} ({count})
          </option>
        ))}
      </optgroup>
    )
  }
  if (!codes.length && !http.length) return null
  return (
    <select
      className="traceCodes"
      value=""
      title={t('trace.codeHelp')}
      aria-label={t('trace.codes')}
      onChange={(event) => onSelect(event.target.value)}
    >
      <option value="" disabled>
        {t('trace.codes')}
      </option>
      {options(codes, false)}
      {options(http, true)}
    </select>
  )
}

// Only the footer needs to update while the user reads a frozen list.
function QueuedCalls({ since }: { since: number }) {
  const t = useT()
  const [count, setCount] = useState(() => jsapiTrace.addedSince(since))
  useEffect(() => {
    const check = () => {
      const next = jsapiTrace.addedSince(since)
      setCount((old) => (old.total === next.total && old.dropped === next.dropped ? old : next))
    }
    check()
    const timer = setInterval(check, 250)
    return () => clearInterval(timer)
  }, [since])
  return count.total ? (
    <span className="traceQueued">
      {t('trace.queued').replace('{count}', String(count.total))}
      {count.dropped > 0 && (
        <span className="traceDropped">
          {' '}
          · {t('trace.dropped').replace('{count}', String(count.dropped))}
        </span>
      )}
    </span>
  ) : null
}

export function JsapiInspector({ active }: { active: boolean }) {
  const t = useT()
  const activeSite = useSimulator(canManageSite)
  const pc = useApp(
    (s) => findDeviceProfile(s.deviceProfiles, s.settings.deviceId).device.platform === 'pc'
  )
  const scan = useSimulator((s) => s.scanEnabled)
  const webPreview = useSimulator((s) => s.webPreview)
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const [query, setQuery] = useState('')
  const [origin, setOrigin] = useState<CatalogFocus>()
  const [context, setContext] = useState<TraceContext>()
  const [filter, setFilter] = useState<TraceFilter | 'callbacks'>('all')
  const restoreSelection = useRef<number | undefined>(undefined)
  const reading = useRef<{ id: number; offset: number } | undefined>(undefined)
  const focusRow = useRef(false)
  const expiredButton = useRef<HTMLButtonElement>(null)
  const [selected, setSelected] = useState<number>()
  const [summary, setSummary] = useState<CallBatch>()
  const summaryButton = useRef<HTMLButtonElement>(null)
  const summaryReturn = useRef<number | null>(null)
  const search = useRef<HTMLInputElement>(null)
  const resetSummary = () => {
    setSummary(undefined)
    if (!document.activeElement?.closest('.callSummary')) summaryReturn.current = null
  }
  const focusMethod = useApp((s) => s.focusJsapiMethod)
  useLayoutEffect(() => {
    if (!active || !focusMethod) return
    setSummary(undefined)
    summaryReturn.current = null
    setFilter(typeof focusMethod === 'string' ? 'all' : 'events')
    setQuery(typeof focusMethod === 'string' ? focusMethod : focusMethod.event)
    setOrigin(typeof focusMethod === 'string' ? 'method' : 'event')
    setContext(undefined)
    setSelected(undefined)
    useApp.setState({ focusJsapiMethod: '' })
  }, [active, focusMethod])
  const list = useRef<HTMLDivElement>(null)
  const pinnedNetwork = useRef<number | undefined>(undefined)
  const browseRows = () => {
    pinnedNetwork.current = undefined
  }
  const [preserve, setPreserve] = useState(jsapiTrace.preserve)
  const [paused, setPaused] = useState(false)
  const openModal = useApp((s) => s.openModal)
  const account = useApp((s) => s.account)
  const progress = loginProgress(account)
  const rules = useApp((s) => s.settings.mockRules)
  const targets = useApp((s) => s.mockTargets)
  const hasDraft = useMockDraft((s) => !!(s.form || s.raw))
  useLayoutEffect(
    () =>
      on('guest:identityChanged', () => {
        resetSummary()
        setOrigin(undefined)
        setQuery('')
        setFilter('all')
        reading.current = undefined
        pinnedNetwork.current = undefined
      }),
    []
  )
  // Pausing freezes admission of new rows, never the identity of the page.
  // Reconcile only previously visible IDs, even while another tab is open.
  useLayoutEffect(
    () =>
      jsapiTrace.onReset((retained) => {
        resetSummary()
        if (!retained.length) {
          setFilter((value) => (value === 'callbacks' ? 'all' : value))
          reading.current = undefined
          pinnedNetwork.current = undefined
          setSnapshot(undefined)
          setContext(undefined)
          setSelected(undefined)
          return
        }
        setSnapshot((previous) => {
          if (!previous) return
          const { rows, history } = retainSnapshot(previous, retained)
          // A frozen comparison never polls again. Rebuild the same flags as a live batch.
          return {
            cursor: previous.cursor,
            history,
            rows,
            report: { ...analyzeJsapi(traceObservations(rows)), source: 'TypeScript' }
          }
        })
      }),
    []
  )
  const frozen = paused || !!context || !!summary
  useEffect(() => {
    if (frozen || !active) return
    let live = true
    let timeout: ReturnType<typeof setTimeout>
    // The row array is replaced for every change. Re-opening the tab or
    // leaving a comparison can reuse the exact last analyzed array.
    let previous = snapshot
    const read = async () => {
      const rows = jsapiTrace.read()
      if (rows.length && rows !== previous?.rows) {
        const generation = jsapiTrace.generation
        const history = jsapiTrace.history
        const report =
          previous && onlyEventCountsChanged(previous.rows, rows)
            ? previous.report
            : await readTraceReport(rows)
        if (!live) return
        if (jsapiTrace.generation === generation) {
          previous = { cursor: rows.at(-1)!.id, rows, report, history }
          setSnapshot(previous)
        }
      }
      timeout = setTimeout(read, 250)
    }
    void read()
    return () => {
      live = false
      clearTimeout(timeout)
    }
  }, [frozen, active])
  const rows = snapshot?.rows ?? []
  const report = snapshot?.report
  const config = report?.configIndex == null ? undefined : rows[report.configIndex]
  const firstLoss = snapshot?.history?.firstLoad
  const configLost = !config && rows[0]?.current && firstLoss?.config
  const loss = context
    ? context.load === rows[0]?.load
      ? firstLoss
      : undefined
    : snapshot?.history?.all
  const notice = loss && <LossNotice loss={loss} load={!!context} />
  const { entries } = useMethodCatalog()
  const { groups, visible, chosen, expired, hidden, codes, http } = traceView(
    rows,
    report,
    entries,
    {
      filter,
      query,
      origin,
      selected,
      context
    }
  )
  const pageOrigin = useSimulator(currentMockOrigin)
  const editable = chosen && editableRuleIndex(chosen, targets, rules, pageOrigin)
  // A frozen row can outlive the live log. The snapshot remains readable, but
  // editing a rule still requires the original hit and committed revision.
  const [retired, setRetired] = useState<number>()
  useEffect(() => {
    if (!active || !frozen || !chosen || editable == null) return
    const check = () => {
      if (!jsapiTrace.isCurrent(chosen.id)) setRetired(chosen.id)
    }
    check()
    const timer = setInterval(check, 250)
    return () => clearInterval(timer)
  }, [active, frozen, chosen, editable])
  function followLatest() {
    focusRow.current = true
    setContext(undefined)
    setSelected(undefined)
  }
  function locateHidden(row: TraceRow) {
    focusRow.current = true
    if (!groups.all.includes(row)) {
      setOrigin(undefined)
      setQuery('')
    }
    if (
      filter === 'callbacks'
        ? !row.callbackIssue
        : filter !== 'all' && !report?.byFilter[filter].includes(rows.indexOf(row))
    )
      setFilter('all')
  }
  function returnToResults() {
    focusRow.current = true
    setSelected(restoreSelection.current)
    setContext(undefined)
  }
  function showContext(mode: TraceContext['mode']) {
    const load = context?.load ?? chosen?.load
    if (load === undefined) return
    const candidates = groups[mode]
    const target = context
      ? (candidates.find((row) => row.id >= (selected ?? 0)) ?? candidates.at(-1))
      : chosen
    if (!target) return
    focusRow.current = true
    // Esc restores the original selection or live following, even after trimming.
    if (!context) restoreSelection.current = selected
    setSelected(target.id)
    setContext({ load, mode })
  }
  async function editHit(row: TraceRow, button: HTMLButtonElement) {
    // A settings event can be deferred by an MCP restart. Check the committed
    // rules too, so even two same-name candidates cannot be confused.
    const snapshot = await Promise.all([invoke('settings:get'), invoke('jsapi:mockTargets')]).catch(
      () => undefined
    )
    if (!snapshot || !button.isConnected) return
    if (!jsapiTrace.isCurrent(row.id)) {
      setRetired(row.id)
      useApp.getState().showToast(t('trace.expired'))
      return
    }
    const [saved, latest] = snapshot
    const state = useApp.getState()
    if (
      state.mockTargets?.revision !== latest.revision ||
      JSON.stringify(state.settings.mockRules) !== JSON.stringify(saved.mockRules)
    )
      return
    const original = editableRuleIndex(
      row,
      latest,
      saved.mockRules,
      currentMockOrigin(useSimulator.getState())
    )
    if (original !== null) beginRule(original, row.method)
  }
  const index = chosen ? rows.indexOf(chosen) : -1
  const hint = report?.hints[index]
  const fileQuota = hint === 'tempQuota' ? 'temporary' : hint === 'savedQuota' ? 'saved' : undefined
  const { updates, light, acceleration, compass } = traceControls(chosen)
  function rememberReading() {
    const el = list.current
    if (!el || !active || summary || pinnedNetwork.current !== undefined) return
    const height = el.querySelector<HTMLElement>('button[data-id]')?.offsetHeight
    const row = height && el.scrollTop > 0 ? visible[Math.floor(el.scrollTop / height)] : undefined
    reading.current = height && row ? { id: row.id, offset: el.scrollTop % height } : undefined
  }
  useLayoutEffect(() => {
    reading.current = undefined
  }, [selected, filter, query, origin, context])
  useLayoutEffect(() => {
    const el = list.current
    const position = reading.current
    if (!active || !el || !position || focusRow.current) return
    const index = visible.findIndex((row) => row.id === position.id)
    const height = el.querySelector<HTMLElement>('button[data-id]')?.offsetHeight
    if (index >= 0 && height) el.scrollTop = index * height + position.offset
    else rememberReading()
  }, [active, snapshot])
  useLayoutEffect(() => {
    if (!active || summary) return
    if (summaryReturn.current !== null) {
      if (list.current) list.current.scrollTop = summaryReturn.current
      summaryReturn.current = null
      const target = summaryButton.current?.disabled ? search.current : summaryButton.current
      if (document.activeElement === document.body) target?.focus({ preventScroll: true })
      return
    }
    if (expired) {
      if (focusRow.current || document.activeElement === document.body)
        expiredButton.current?.focus()
    } else if (reading.current && !focusRow.current) return
    else if (selected !== undefined || focusRow.current) {
      const target = list.current?.querySelector<HTMLButtonElement>('[aria-pressed=true]')
      if (focusRow.current) target?.focus({ preventScroll: true })
      target?.scrollIntoView({ block: 'nearest' })
    } else if (list.current) list.current.scrollTop = 0
    focusRow.current = false
  }, [
    active,
    summary,
    selected,
    filter,
    query,
    origin,
    context,
    expired,
    selected !== undefined && chosen?.id === selected
  ])
  // A network switch can immediately add several SDK calls above the
  // selection. Keep the originating row visible until the user browses the log.
  useLayoutEffect(() => {
    if (active && chosen && pinnedNetwork.current === chosen.id)
      list.current?.querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest' })
  }, [active, chosen, snapshot])
  const { source, elapsed, status } = useTraceLabels()
  const check = chosen?.authCheck
  if (summary)
    return (
      <CallSummaryPanel
        batch={summary}
        notice={notice}
        close={() => setSummary(undefined)}
        locate={(row) => {
          summaryReturn.current = null
          reading.current = undefined
          focusRow.current = true
          setSelected(row.id)
          setSummary(undefined)
        }}
      >
        {active && <QueuedCalls since={snapshot?.cursor ?? 0} />}
      </CallSummaryPanel>
    )
  return (
    <section
      className="tracePanel"
      data-source={report?.source}
      aria-label={t('trace.title')}
      onKeyDown={(event) => {
        if (context && event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          returnToResults()
        }
      }}
    >
      <div className="traceActions">
        {context ? (
          <>
            <button className="traceBack" type="button" onClick={returnToResults}>
              ← {t('trace.back')}
            </button>
            <span className="traceFrozen">{t('trace.frozen')}</span>
          </>
        ) : (
          <div className="traceSearch">
            <input
              type="search"
              ref={search}
              autoComplete="off"
              spellCheck={false}
              value={query}
              placeholder={t('trace.search')}
              title={t('trace.codeHelp')}
              aria-label={t('trace.search')}
              onChange={(e) => {
                setOrigin(undefined)
                setQuery(e.target.value)
              }}
            />
            <CodePicker
              codes={codes}
              http={http}
              onSelect={(token) => {
                const text = traceQuery(query, origin).text
                setQuery(text ? text + ' ' + token : token)
                setSelected(undefined)
                browseRows()
                search.current?.focus()
              }}
            />
          </div>
        )}
        <label>
          <input
            type="checkbox"
            checked={preserve}
            onChange={(e) => {
              jsapiTrace.preserve = e.target.checked
              setPreserve(e.target.checked)
            }}
          />
          {t('trace.preserve')}
        </label>
        {!context && (
          <>
            <button type="button" onClick={() => setPaused(!paused)} aria-pressed={paused}>
              {t(paused ? 'network.resume' : 'network.pause')}
            </button>
            <button
              type="button"
              className="traceMethods"
              title={t('methods.title')}
              onClick={() => openMethods(traceQuery(query, origin).text)}
            >
              {t('methods.short')}
            </button>
            <button
              className="traceFiles"
              type="button"
              title={t('catalog.title')}
              disabled={!activeSite}
              onClick={() => openModal('files')}
            >
              <FolderIcon aria-hidden /> {t('catalog.short')}
            </button>
          </>
        )}
        <button
          type="button"
          onClick={() => {
            void invoke('jsapi:clearLog').catch(() =>
              useApp.getState().showToast(t('trace.clearFailed'))
            )
          }}
          aria-label={t('network.clear')}
          title={t('network.clear')}
        >
          <TrashIcon aria-hidden />
        </button>
      </div>
      <div className="traceFilters" role="group" aria-label={t('trace.title')}>
        {context ? (
          <>
            <button
              type="button"
              className="traceLoad"
              aria-pressed={context.mode === 'all'}
              onClick={() => showContext('all')}
            >
              {t(groups.all[0]?.current ? 'trace.thisLoad' : 'trace.pastLoad')} #{context.load + 1}{' '}
              · <span>{groups.all.length}</span>
            </button>
            {groups.access.length > groups.auth.length && (
              <button
                type="button"
                className="traceLoadAccess"
                aria-pressed={context.mode === 'access'}
                onClick={() => showContext('access')}
              >
                {t('access.group')} <span>{groups.access.length}</span>
              </button>
            )}
            <button
              type="button"
              className="traceLoadAuth"
              aria-pressed={context.mode === 'auth'}
              disabled={!groups.auth.length}
              onClick={() => showContext('auth')}
            >
              {t('access.real')} <span>{groups.auth.length}</span>
            </button>
            <span className="traceOrder">{t('trace.ordered')}</span>
          </>
        ) : (
          <>
            {traceFilters.map((f) => (
              <button
                type="button"
                key={f}
                data-filter={f}
                aria-pressed={filter === f}
                onClick={() => setFilter(f)}
              >
                {t(`trace.${f}` as const)} <span>{groups[f].length}</span>
              </button>
            ))}
            {(report?.callbackNotes?.length || filter === 'callbacks') && (
              <button
                type="button"
                data-filter="callbacks"
                aria-pressed={filter === 'callbacks'}
                onClick={() => setFilter('callbacks')}
              >
                {t('trace.callbacks')} <span>{groups.callbacks.length}</span>
              </button>
            )}
            <button
              type="button"
              className="traceSummary"
              ref={summaryButton}
              disabled={!visible.some(isInvocation)}
              title={t('calls.open')}
              onClick={() => {
                browseRows()
                summaryReturn.current = list.current?.scrollTop ?? 0
                setSummary(captureCalls(visible))
              }}
            >
              {t('calls.title')}
            </button>
            <button
              type="button"
              className="configStatus"
              data-state={configLost ? 'evicted' : config?.state}
              disabled={!config}
              title={t(configLost ? 'trace.configLostHelp' : 'trace.config')}
              onClick={() => {
                setFilter('auth')
                setQuery('')
                setOrigin(undefined)
                setSelected(config?.id)
              }}
            >
              config ·{' '}
              {config ? status(config) : t(configLost ? 'trace.configLost' : 'trace.unseen')}
            </button>
          </>
        )}
      </div>
      {notice}
      <div className="traceLine traceHead">
        <span>{t('trace.time')}</span>
        <span>{t('trace.method')}</span>
        <span>{t('trace.source')}</span>
        <span>{t('network.status')}</span>
        <span>{t('network.duration')}</span>
      </div>
      <div
        className="traceRows"
        onScroll={rememberReading}
        ref={list}
        onWheelCapture={browseRows}
        onPointerDownCapture={browseRows}
        onKeyDownCapture={browseRows}
      >
        {visible.map((row) => (
          <button
            type="button"
            key={row.id}
            className="traceLine"
            data-id={row.id}
            data-state={row.state}
            data-route={row.route}
            data-current={row.current}
            title={!row.current ? t('trace.pastLoad') + ' #' + (row.load + 1) : undefined}
            aria-pressed={row === chosen}
            tabIndex={row === (chosen ?? visible[0]) ? 0 : -1}
            onKeyDown={(event) => {
              const el = event.currentTarget
              const next =
                event.key === 'ArrowUp'
                  ? el.previousElementSibling
                  : event.key === 'ArrowDown'
                    ? el.nextElementSibling
                    : event.key === 'Home'
                      ? el.parentElement?.firstElementChild
                      : event.key === 'End'
                        ? el.parentElement?.lastElementChild
                        : null
              if (next instanceof HTMLButtonElement) {
                event.preventDefault()
                next.focus()
                next.click()
              }
            }}
            onClick={() => setSelected(row.id)}
          >
            <span>{timestamp(row.time, !!context)}</span>
            <code title={row.method}>
              {row.callbackIssue && (
                <b
                  className="traceCallbackFlag"
                  title={t('trace.callbacks')}
                  aria-label={t('trace.callbacks')}
                >
                  !
                </b>
              )}
              {row.event && row.event.count > 1 && <b className="eventCount">×{row.event.count}</b>}
              {row.method}
            </code>
            <span title={source(row)}>{source(row)}</span>
            <span className="traceStatus" data-simulated={simulated(row) || undefined}>
              {row.notice?.state === 'hidden' || row.notice?.state === 'visible'
                ? t(`trace.page.${row.notice.state}` as const)
                : (row.errorCode ?? status(row))}
            </span>
            <span>{elapsed(row)}</span>
          </button>
        ))}
        {!visible.length && (
          <div className="traceEmpty" role="status">
            {t(rows.length ? 'trace.noMatch' : 'trace.empty')}
          </div>
        )}
      </div>
      {(expired || hidden) && (
        <div className="traceExpired" role="status">
          <span>{t(hidden ? 'trace.hidden' : 'trace.expired')}</span>
          {hidden && (
            <button type="button" className="traceLocate" onClick={() => locateHidden(hidden)}>
              {t('trace.locate')}
            </button>
          )}
          {visible.length > 0 && (
            <button
              ref={expiredButton}
              type="button"
              className="traceLatest"
              onClick={followLatest}
            >
              {t('console.latest')}
            </button>
          )}
        </div>
      )}
      {chosen && report && hint && (
        <TraceRecord
          rows={rows}
          chosen={chosen}
          report={report}
          login={
            chosen.current &&
            hint === 'login' &&
            account.status !== 'signedIn' && (
              <button
                type="button"
                className="traceLogin"
                onClick={showLoginWindow}
                disabled={!!progress && !progress.focus}
              >
                {t(
                  progress?.focus ? 'toolbar.resumeLogin' : (progress?.message ?? 'toolbar.login')
                )}
              </button>
            )
          }
          withoutAuth={context?.mode === 'access' && !groups.auth.length}
          header={
            <>
              {!context && (
                <button
                  className="traceContext"
                  type="button"
                  onClick={() => showContext(check ? 'auth' : chosen.access ? 'access' : 'all')}
                >
                  {t(check ? 'trace.authOrder' : chosen.access ? 'access.review' : 'trace.context')}{' '}
                  →
                </button>
              )}
              <ActivityLink source="jsapi" id={chosen.id} at={chosen.time} />
            </>
          }
        >
          {chosen.current && chosen.network && !(pc && NETWORK_LISTENERS.has(chosen.method)) && (
            <NetworkControl
              pc={pc}
              pin={() => {
                pinnedNetwork.current = chosen.id
                setSelected(chosen.id)
              }}
            />
          )}
          {acceleration && chosen.current && (
            <AccelerometerControl onInteract={() => setSelected(chosen.id)} />
          )}
          {compass && <CompassControl onInteract={() => setSelected(chosen.id)} />}
          {light && <BacklightControl onInteract={() => setSelected(chosen.id)} />}
          {chosen.method === 'openSchema' &&
            chosen.current &&
            (chosen.route === 'fixed' || chosen.route === 'main') && (
              <>
                {!chosen.previewIssue && <p>{t('schema.detail')}</p>}
                <button
                  type="button"
                  className="traceScan traceWebPreview"
                  aria-pressed={webPreview}
                  onClick={toggleWebPreview}
                >
                  {t(webPreview ? 'schema.disable' : 'schema.enable')}
                </button>
              </>
            )}
          {chosen.current &&
            (hint === 'authProxy' ||
              hint === 'previewProxy' ||
              hint === 'previewSetup' ||
              hint === 'previewSetupTimeout') && (
              <button
                type="button"
                className="tracePreviewNetwork"
                onClick={() => openModal('settings', 'network')}
              >
                {t('simulator.networkSettings')}
              </button>
            )}
          {isScanMethod(chosen.method) &&
            chosen.current &&
            !['pageRule', 'rule'].includes(chosen.route) && (
              <button type="button" className="traceScan" aria-pressed={scan} onClick={toggleScan}>
                {t(scan ? 'scan.disable' : 'scan.enable')}
              </button>
            )}
          {chosen.current && chosen.route === 'files' && activeSite && (
            <button
              type="button"
              className="traceFileDetails"
              onClick={() => {
                if (!jsapiTrace.read().some((row) => row.id === chosen.id && row.current)) return
                if (fileQuota) useApp.getState().openFileQuota(fileQuota)
                else openModal('files')
              }}
            >
              {t(
                fileQuota === 'temporary'
                  ? 'catalog.openTemporary'
                  : fileQuota === 'saved'
                    ? 'catalog.openSaved'
                    : 'catalog.open'
              )}
            </button>
          )}
          {hint === 'permission' && chosen.current && (
            <button
              type="button"
              className="tracePermissions"
              onClick={() => {
                if (jsapiTrace.read().some((row) => row.id === chosen.id && row.current))
                  openPermissions()
              }}
            >
              {t('permissions.open')}
            </button>
          )}
          {(chosen.current && chosen.route === 'location') || updates ? (
            <button
              type="button"
              className="traceLocation"
              onClick={() => openModal('settings', 'debug')}
            >
              {t('settings.location')}
            </button>
          ) : (
            ['rule', 'unsupported'].includes(hint) && (
              <button
                type="button"
                className="traceDebug"
                onClick={() => openModal('settings', 'debug')}
              >
                {t('trace.debug')}
              </button>
            )
          )}
          {chosen.current &&
            chosen.route === 'rule' &&
            chosen.ruleRevision !== undefined &&
            targets &&
            targets.revision !== chosen.ruleRevision && (
              <p className="traceStaleRule">{t('trace.ruleChanged')}</p>
            )}
          {editable != null && retired === chosen.id && (
            <p className="traceStaleRule">{t('trace.retiredRule')}</p>
          )}
          {editable != null && retired !== chosen.id && !hasDraft && (
            <button
              key={chosen.id}
              type="button"
              className="traceEditRule"
              onClick={(event) => void editHit(chosen, event.currentTarget)}
            >
              {t('trace.editRule').replace('{row}', String(editable + 1))}
            </button>
          )}
          {!chosen.event && canCreateRule(chosen.method) && (
            <button
              type="button"
              className="traceMockRule"
              onClick={() => beginRule(null, chosen.method, traceCondition(chosen))}
            >
              {t(hasDraft ? 'trace.resumeRule' : 'settings.mocks.create')}
            </button>
          )}
        </TraceRecord>
      )}
      <footer>
        <span>{t('trace.privacy')}</span>
        {active && frozen && (
          <QueuedCalls key={snapshot?.cursor ?? 0} since={snapshot?.cursor ?? 0} />
        )}
        {chosen && !context && selected !== undefined && (
          <button type="button" className="traceLatest" onClick={followLatest}>
            {t('trace.follow')}
          </button>
        )}
      </footer>
    </section>
  )
}
