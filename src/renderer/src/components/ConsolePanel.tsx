import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ConsoleLevel, ConsoleLine, ConsoleReport, ConsoleStatus } from '@shared/page-console'
import { ActivityLink } from './ActivityPanel'
import { invoke, on } from '@/lib/bridge'
import { mergeConsoleChanges } from '@shared/page-console'
import { useApp, useT } from '@/store/app'
import { consoleView, logLocation, matchesLog, type ConsoleScope } from '@/lib/console-view'
import { BackIcon, TrashIcon } from './icons'

const filters = ['all', 'error', 'warning', 'info', 'verbose'] as const
function time(ts: number) {
  const d = new Date(ts)
  return (
    [d.getHours(), d.getMinutes(), d.getSeconds()]
      .map((n) => String(n).padStart(2, '0'))
      .join(':') +
    '.' +
    String(d.getMilliseconds()).padStart(3, '0')
  )
}

async function readChanges(previous: ConsoleReport | undefined) {
  const last = previous?.rows.at(-1)
  const cursor = previous && last ? { epoch: previous.epoch, lastId: last.id } : undefined
  const update = await invoke('console:changes', cursor).catch(() => undefined)
  if (update === null) return null
  return (update && mergeConsoleChanges(previous, update)) ?? invoke('console:read')
}

export function ConsolePanel({
  active,
  status
}: {
  active: boolean
  status: ConsoleStatus | undefined
}) {
  const t = useT()
  const [snapshot, setSnapshot] = useState<ConsoleReport>()
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const [paused, setPaused] = useState(false)
  const [grouped, setGrouped] = useState(true)
  const [scope, setScope] = useState<ConsoleScope>('current')
  const [filter, setFilter] = useState<ConsoleLevel | 'all'>('all')
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<number>()
  const [anchor, setAnchor] = useState<number>()
  const restoreSelection = useRef<number | undefined>(undefined)
  const reveal = useRef<'focus' | 'scroll' | 'retain' | null>(null)
  const pauseRef = useRef(false)
  const list = useRef<HTMLDivElement>(null)
  useLayoutEffect(
    () =>
      on('guest:identityChanged', () => {
        setQuery('')
        setFilter('all')
      }),
    []
  )
  // One read in flight. Keep up even if the page is noisier than the sidecar.
  // A clear/replacement invalidates the visible snapshot even while paused.
  const report = snapshot && (!status || snapshot.epoch >= status.epoch) ? snapshot : undefined
  const reset = () => {
    setSnapshot(undefined)
    setSelected(undefined)
    setAnchor(undefined)
    setScope('current')
    setFailed(false)
    reveal.current = null
  }
  useEffect(() => {
    if (snapshot && status && status.epoch > snapshot.epoch) {
      reset()
      return
    }
    if (!active || status?.size === 0) return
    if (loading || paused || failed || (snapshot && snapshot.revision >= (status?.revision ?? 0)))
      return
    setLoading(true)
    void readChanges(report)
      .then((value) => {
        if (value && !pauseRef.current) {
          // Eviction may remove a group's first DOM node while the selected
          // occurrence remains. Restore only the keyboard focus we held.
          if (list.current?.contains(document.activeElement)) reveal.current ??= 'retain'
          setSnapshot(value)
        }
      })
      .catch(() => setFailed(true))
      .finally(() => setLoading(false))
  }, [active, loading, paused, failed, status, snapshot])
  const currentDoc = Math.max(status?.document ?? 0, snapshot?.document ?? 0)
  const {
    items,
    focus,
    counts,
    omitted,
    total,
    hasLogs,
    context,
    expired,
    hidden,
    loads,
    missingLoad,
    errors,
    errorIndex,
    previousError,
    nextError,
    firstError
  } = useMemo(
    () =>
      consoleView(report, {
        grouped,
        scope,
        currentDoc,
        filter,
        query,
        selected,
        anchor
      }),
    [report, grouped, scope, currentDoc, filter, query, selected, anchor]
  )
  const baseline = report?.epoch === status?.epoch ? report : undefined
  const received = paused && status ? Math.max(0, status.received - (baseline?.received ?? 0)) : 0
  const receivedErrors =
    paused && status ? Math.max(0, status.receivedErrors - (baseline?.receivedErrors ?? 0)) : 0
  const dropped = received > (status?.size ?? 0)
  const previous = focus && focus.occurrences[focus.position - 1]
  const next = focus && focus.occurrences[focus.position + 1]
  const locate = (row: ConsoleLine) => {
    reveal.current = 'focus'
    if (scope !== 'all' && (scope === 'current' ? currentDoc : scope) !== row.document)
      setScope(row.document === currentDoc ? 'current' : row.document)
    if (filter !== 'all' && filter !== row.level) setFilter('all')
    if (!matchesLog(row, query.trim().toLowerCase())) setQuery('')
    setSelected(row.id)
  }
  const showLatest = () => {
    reveal.current = 'focus'
    if (missingLoad) setScope('current')
    setSelected(undefined)
  }
  const jumpError = (row: ConsoleLine) => {
    if (selected === row.id) {
      const target = list.current?.querySelector<HTMLButtonElement>('[aria-selected=true]')
      target?.focus({ preventScroll: true })
      target?.scrollIntoView({ block: 'center' })
      return
    }
    reveal.current = 'focus'
    setSelected(row.id)
  }
  const enterContext = () => {
    if (!focus) return
    reveal.current = 'focus'
    restoreSelection.current = selected
    setAnchor(focus.row.id)
    setSelected(focus.row.id)
  }
  const returnToList = () => {
    reveal.current = 'focus'
    setSelected(restoreSelection.current)
    setAnchor(undefined)
  }
  useLayoutEffect(() => {
    if (anchor !== undefined && !context) setAnchor(undefined)
    const action = reveal.current
    reveal.current = null
    if (!active || !action) return
    const target = list.current?.querySelector<HTMLButtonElement>('[aria-selected=true]')
    if (action === 'retain') {
      if (document.activeElement === document.body) target?.focus()
      return
    }
    if (action === 'focus') target?.focus({ preventScroll: true })
    target?.scrollIntoView({ block: 'center' })
  }, [active, anchor, context, grouped, selected, snapshot, scope, filter, query, focus?.row.id])
  const clear = async () => {
    try {
      await invoke('console:clear')
      reset()
    } catch {
      useApp.getState().showToast(t('console.clearFailed'))
    }
  }
  const copy = async (row: ConsoleLine) => {
    try {
      await invoke(
        'app:copyText',
        [time(row.ts), row.level, row.message, logLocation(row)].filter(Boolean).join(' ')
      )
      useApp.getState().showToast(t('preview.copied'))
    } catch {
      useApp.getState().showToast(t('preview.copyFailed'))
    }
  }
  const levelLabel = (level: ConsoleLevel) => t(`console.${level}`)
  const buttons = useMemo(
    () =>
      items.map(({ key, row, occurrences, position }, index) => {
        const picked = focus?.row.id === row.id
        return (
          <button
            key={key}
            data-id={row.id}
            data-anchor={context && context.id === row.id}
            type="button"
            role="option"
            aria-selected={picked}
            tabIndex={picked || (!focus && index === 0) ? 0 : -1}
            className="consoleRow"
            data-level={row.level}
            data-current={row.document === currentDoc}
            onClick={() => setSelected(row.id)}
            onKeyDown={(event) => {
              if (
                occurrences.length > 1 &&
                (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
              ) {
                event.preventDefault()
                const entry = occurrences[position + (event.key === 'ArrowLeft' ? -1 : 1)]
                if (entry) setSelected(entry.id)
                return
              }
              const target =
                event.key === 'ArrowUp'
                  ? index - 1
                  : event.key === 'ArrowDown'
                    ? index + 1
                    : event.key === 'Home'
                      ? 0
                      : event.key === 'End'
                        ? items.length - 1
                        : null
              if (target === null) return
              event.preventDefault()
              const item = items[target]
              if (!item) return
              setSelected(item.row.id)
              list.current?.querySelectorAll<HTMLButtonElement>('.consoleRow')[target]?.focus()
            }}
          >
            <span className="consoleTime">{time(row.ts)}</span>
            <span className="consoleLevel">{levelLabel(row.level)}</span>
            <span className="consoleText">{row.message.slice(0, 240)}</span>
            {occurrences.length > 1 && <span className="consoleRepeat">×{occurrences.length}</span>}
            {scope === 'all' && !context && <span className="consoleEarlier">#{row.document}</span>}
          </button>
        )
      }),
    [items, focus, currentDoc, context, scope, t]
  )
  return (
    <section
      className="consolePanel"
      data-source={report?.source}
      aria-label={t('console.title')}
      onKeyDown={(e) => {
        if (context && e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          returnToList()
        }
      }}
    >
      <div className="traceActions consoleToolbar">
        {context ? (
          <button className="consoleBack" type="button" onClick={returnToList}>
            <BackIcon aria-hidden />
            {t('console.back')}
          </button>
        ) : (
          <input
            type="search"
            spellCheck={false}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('console.search')}
            aria-label={t('console.search')}
          />
        )}
        <button
          type="button"
          className="consolePause"
          aria-pressed={paused}
          onClick={() => {
            pauseRef.current = !paused
            setPaused(!paused)
          }}
        >
          <span aria-hidden />
          {t(paused ? 'network.resume' : 'network.pause')}
        </button>
        <button
          className="consoleClear"
          type="button"
          aria-label={t('console.clear')}
          title={t('console.clear')}
          onClick={() => void clear()}
        >
          <TrashIcon aria-hidden />
        </button>
      </div>
      {context ? (
        <div className="consoleContext">
          <span>
            {t('console.contextTitle')} #{context.document}
          </span>
          <button
            type="button"
            onClick={() => {
              setSelected(context.id)
              const target = list.current?.querySelector<HTMLButtonElement>('[data-anchor=true]')
              target?.focus({ preventScroll: true })
              target?.scrollIntoView({ block: 'center' })
            }}
          >
            {t('console.locate')} · {time(context.ts)}
          </button>
        </div>
      ) : (
        <>
          <div className="traceFilters consoleFilters">
            {filters.map((level) => (
              <button
                type="button"
                key={level}
                data-level={level}
                aria-pressed={filter === level}
                onClick={() => setFilter(level)}
              >
                {level === 'all' ? t('trace.all') : levelLabel(level)}
                <span>{level === 'all' ? total : counts[level]}</span>
              </button>
            ))}
          </div>
          <div className="consoleOptions">
            <select
              value={scope}
              aria-label={t('console.scope')}
              title={t('console.scope')}
              onChange={(e) => {
                const value = e.target.value
                setScope(value === 'current' || value === 'all' ? value : Number(value))
              }}
            >
              <option value="current">
                {t('console.current')} #{currentDoc}
              </option>
              <option value="all">{t('console.history')}</option>
              {missingLoad && (
                <option value={scope} disabled>
                  #{scope} · {t('console.loadGone')}
                </option>
              )}
              {loads.toReversed().map(
                ({ document, ts, counts: levels }) =>
                  document !== currentDoc && (
                    <option key={document} value={document}>
                      #{document} · {time(ts).slice(0, 8)} · {t('console.error')} {levels.error}
                    </option>
                  )
              )}
            </select>
            <label>
              <input
                type="checkbox"
                checked={grouped}
                onChange={(e) => {
                  reveal.current = 'scroll'
                  setGrouped(e.target.checked)
                }}
              />
              {t('console.group')}
            </label>
            {firstError && (
              <div className="consoleErrorNav" role="group" aria-label={t('console.errors')}>
                <button
                  type="button"
                  className="consoleFirstError"
                  onClick={() => jumpError(firstError)}
                >
                  {t(omitted?.errors ? 'console.firstRetainedError' : 'console.firstError')}
                </button>
                {errors.length > 1 && (
                  <>
                    <button
                      type="button"
                      className="consolePrevError"
                      disabled={!previousError}
                      aria-label={t('console.prevError')}
                      title={t('console.prevError')}
                      onClick={() => previousError && jumpError(previousError)}
                    >
                      <BackIcon aria-hidden />
                    </button>
                    <span>
                      {errorIndex < 0 ? '–' : errorIndex + 1} / {errors.length}
                    </span>
                    <button
                      type="button"
                      className="consoleNextError"
                      disabled={!nextError}
                      aria-label={t('console.nextError')}
                      title={t('console.nextError')}
                      onClick={() => nextError && jumpError(nextError)}
                    >
                      <BackIcon aria-hidden />
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        </>
      )}
      <div ref={list} className="consoleList" role="listbox" aria-label={t('console.title')}>
        {buttons}
        {failed ? (
          <div className="consoleEmpty" role="alert">
            {t('console.failed')}{' '}
            <button type="button" onClick={() => setFailed(false)}>
              {t('toolbar.refresh')}
            </button>
          </div>
        ) : (
          !items.length &&
          !missingLoad && (
            <div className="consoleEmpty">
              {!report && loading
                ? t('toolbar.loading')
                : t(hasLogs ? 'console.noMatch' : 'console.empty')}
            </div>
          )
        )}
      </div>
      {(hidden || expired || missingLoad) && (
        <div className="consoleContext" role="status">
          <span>
            {t(missingLoad ? 'console.loadGone' : hidden ? 'console.hidden' : 'console.expired')}
          </span>
          {hidden && (
            <button type="button" className="consoleLocate" onClick={() => locate(hidden)}>
              {t('console.locate')}
            </button>
          )}
          {(items.length > 0 || missingLoad) && (
            <button type="button" className="consoleLatest" onClick={showLatest}>
              {t(missingLoad ? 'console.current' : 'console.latest')}
            </button>
          )}
        </div>
      )}
      {focus && (
        <div className="consoleDetail" data-level={focus.row.level}>
          <div>
            <span className="consoleLevel">{levelLabel(focus.row.level)}</span>
            <time>{time(focus.row.ts)}</time>
            <span>#{focus.row.document}</span>
            <button type="button" onClick={() => void copy(focus.row)}>
              {t('console.copy')}
            </button>
            <ActivityLink source="console" id={focus.row.id} at={focus.row.ts} />
          </div>
          {!context && (focus.occurrences.length > 1 || query.trim() || filter !== 'all') && (
            <div className="consoleNavigation">
              {focus.occurrences.length > 1 && (
                <>
                  <div className="consoleStep" role="group" aria-label={t('console.occurrences')}>
                    <button
                      type="button"
                      aria-label={t('console.older')}
                      title={t('console.older')}
                      disabled={!previous}
                      onClick={() => previous && setSelected(previous.id)}
                    >
                      <BackIcon aria-hidden />
                    </button>
                    <span aria-live="polite">
                      {focus.position + 1} / {focus.occurrences.length}
                    </span>
                    <button
                      type="button"
                      aria-label={t('console.newer')}
                      title={t('console.newer')}
                      disabled={!next}
                      onClick={() => next && setSelected(next.id)}
                    >
                      <BackIcon aria-hidden />
                    </button>
                  </div>
                  {previous && focus.row.ts >= previous.ts && (
                    <span>
                      {t('console.gap')} {focus.row.ts - previous.ts} ms
                    </span>
                  )}
                </>
              )}
              <button className="consoleShowContext" type="button" onClick={enterContext}>
                {t('console.showContext')}
              </button>
            </div>
          )}
          <pre dir="auto">{focus.row.message}</pre>
          {focus.row.source && <code>{logLocation(focus.row)}</code>}
        </div>
      )}
      <footer>
        {received > 0 ? (
          <span className="consoleArrivals" title={t('console.paused')}>
            {t('console.added').replace('{count}', String(received))}
            {receivedErrors > 0 && (
              <strong>
                {' '}
                · {t('console.error')} {receivedErrors}
              </strong>
            )}
            {dropped && <> · {t('console.dropped')}</>}
          </span>
        ) : omitted ? (
          <span className="consoleOmitted" title={t('console.omittedHint')}>
            {t('console.omitted').replace('{count}', String(omitted.total))}
            {omitted.errors > 0 && (
              <strong>
                {' '}
                ·{' '}
                {omitted.errors === 1
                  ? t('console.omittedOneError')
                  : t('console.omittedErrors').replace('{count}', String(omitted.errors))}
              </strong>
            )}
          </span>
        ) : (
          <span>{t(paused ? 'console.paused' : 'console.recent')}</span>
        )}
        {focus && !context && selected !== undefined && (
          <button type="button" className="consoleLatest" onClick={showLatest}>
            {t('trace.follow')}
          </button>
        )}
        <span>{report?.source}</span>
      </footer>
    </section>
  )
}
