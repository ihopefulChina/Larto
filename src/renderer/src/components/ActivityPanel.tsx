import '../styles/activity.css'
import {
  createContext,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode
} from 'react'
import {
  activitySources,
  planActivity,
  type ActivityReport,
  type ActivitySource
} from '@shared/activity'
import type { ConsoleStatus } from '@shared/page-console'
import { jsapiTrace } from '@/jsapi/trace'
import {
  activitySamples,
  activityBar,
  captureActivity,
  hasEnd,
  type ActivitySnapshot,
  type ActivityTarget
} from '@/lib/activity'
import { invoke, on } from '@/lib/bridge'
import { useApp, useT } from '@/store/app'
import { BackIcon } from './icons'
import { ActivityRecord } from './ActivityRecord'
import { ActivityShare } from './ActivityShare'
import { activityDraft, type ActivityDraft, type ActivityFilter } from '@/lib/activity-summary'

const ActivityContext = createContext<
  ((row: ActivityTarget, button: HTMLButtonElement) => void) | null
>(null)

export function ActivityLink(target: ActivityTarget) {
  const open = useContext(ActivityContext)
  const t = useT()
  return (
    open && (
      <button
        className="activityLink"
        type="button"
        onClick={(event) => open(target, event.currentTarget)}
      >
        {t('activity.title')}
      </button>
    )
  )
}

// Keep the source table mounted to preserve its search, occurrence and pause state.
export function ActivityScope({ children }: { children: (reading: boolean) => ReactNode }) {
  const [target, setTarget] = useState<ActivityTarget>()
  const opener = useRef<HTMLButtonElement>(null)
  const original = useRef<HTMLDivElement>(null)
  // A link from the API catalog or a failed page load takes precedence
  // over any snapshot left open on the destination tab.
  const requested = useApp(
    (s) =>
      (target?.source === 'network' && !!s.networkTarget) ||
      (target?.source === 'jsapi' && !!s.focusJsapiMethod)
  )
  useLayoutEffect(() => {
    if (!requested) return
    opener.current = null
    setTarget(undefined)
  }, [requested])
  useLayoutEffect(() => {
    if (target || !opener.current) return
    const button = opener.current
    opener.current = null
    const focus = button.isConnected
      ? button
      : original.current?.querySelector<HTMLElement>(
          '[aria-selected="true"], input, button:enabled'
        )
    focus?.focus({ preventScroll: true })
  }, [target])
  return (
    <ActivityContext.Provider
      value={(row, button) => {
        opener.current = button
        setTarget(row)
      }}
    >
      <div className="activityOriginal" hidden={!!target} ref={original}>
        {children(!!target)}
      </div>
      {target && <ActivityPanel target={target} close={() => setTarget(undefined)} />}
    </ActivityContext.Provider>
  )
}

function ActivityPanel({ target, close }: { target: ActivityTarget; close: () => void }) {
  const t = useT()
  const back = useRef<HTMLButtonElement>(null)
  const [data, setData] = useState<ActivitySnapshot | null>()
  const [radius, setRadius] = useState(2000)
  const [expanded, setExpanded] = useState(false)
  const [draft, setDraft] = useState<ActivityDraft>()
  const shareButton = useRef<HTMLButtonElement>(null)
  const sharing = useRef(false)
  const goBack = () => (draft ? setDraft(undefined) : close())
  useLayoutEffect(() => {
    if (draft) back.current?.focus()
    else if (sharing.current) shareButton.current?.focus({ preventScroll: true })
    sharing.current = !!draft
  }, [draft])
  const list = useRef<HTMLDivElement>(null)
  function showRecord(open: boolean) {
    setExpanded(open)
    list.current?.focus({ preventScroll: true })
  }
  useLayoutEffect(() => {
    back.current?.focus()
    let live = true
    type Boundary = Pick<ConsoleStatus, 'epoch' | 'document'>
    let status: Boundary | undefined
    const invalidate = () => {
      if (!live) return
      live = false
      setData(null)
      setExpanded(false)
      setDraft(undefined)
      if (back.current?.closest('.activityPanel')?.contains(document.activeElement))
        back.current.focus()
    }
    const different = (a: Boundary, b: Boundary) => a.epoch !== b.epoch || a.document !== b.document
    const cleanup = [
      on('network:cleared', invalidate),
      on('guest:identityChanged', invalidate),
      jsapiTrace.onReset(invalidate),
      on('console:changed', (next) => {
        if (status && different(status, next)) invalidate()
        status = next
      })
    ]
    const calls = jsapiTrace.read()
    const dropped = jsapiTrace.addedSince(0).dropped
    const now = Date.now()
    void Promise.all([invoke('console:read'), invoke('network:poll')])
      .then(([logs, network]) => {
        if (!live) return
        if (!logs || !network || (status && different(status, logs))) return invalidate()
        status = { epoch: logs.epoch, document: logs.document }
        setData(captureActivity(target, logs, network.report, calls, dropped, now))
      })
      .catch(invalidate)
    return () => {
      live = false
      cleanup.forEach((off) => off())
    }
  }, [target])
  return (
    <section
      className="activityPanel"
      aria-label={t('activity.title')}
      data-escape-scope
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.nativeEvent.isComposing || e.keyCode === 229) return
        e.stopPropagation()
        e.preventDefault()
        if (!draft && expanded) showRecord(false)
        else goBack()
      }}
    >
      <div className="activityHead">
        <button
          ref={back}
          className="activityBack"
          type="button"
          onClick={goBack}
          title={t('activity.back') + ' (Esc)'}
          aria-label={t('activity.back')}
        >
          <BackIcon aria-hidden />
        </button>
        <strong>{t(draft ? 'activity.share' : 'activity.title')}</strong>
        {data && !draft && (
          <>
            <span>{t('activity.frozen')}</span>
            <select
              aria-label={t('activity.radius')}
              value={radius}
              onChange={(e) => setRadius(Number(e.target.value))}
            >
              {[500, 2000, 10000].map((value) => (
                <option value={value} key={value}>
                  ± {value / 1000} s
                </option>
              ))}
            </select>
          </>
        )}
      </div>
      {data ? (
        <>
          <div className="activityContent" hidden={!!draft}>
            <ActivityTable
              data={data}
              radius={radius}
              list={list}
              expanded={expanded}
              showRecord={showRecord}
              shareButton={shareButton}
              share={setDraft}
            />
          </div>
          {draft && <ActivityShare draft={draft} />}
        </>
      ) : (
        <p className="activityEmpty" role="status">
          {t(data === null ? 'activity.expired' : 'activity.loading')}
        </p>
      )}
    </section>
  )
}

function clock(at: number) {
  const d = new Date(at)
  return d.toTimeString().slice(0, 8) + '.' + String(d.getMilliseconds()).padStart(3, '0')
}

function ActivityTable({
  data,
  radius,
  list,
  expanded,
  showRecord,
  shareButton,
  share
}: {
  data: ActivitySnapshot
  radius: number
  list: React.RefObject<HTMLDivElement | null>
  expanded: boolean
  showRecord: (open: boolean) => void
  shareButton: React.RefObject<HTMLButtonElement | null>
  share: (draft: ActivityDraft) => void
}) {
  const t = useT()
  const { items, anchor } = data
  const [base, setBase] = useState(anchor)
  const reference = items[base]!
  const [end, setEnd] = useState(() => hasEnd(reference))
  const center = reference.at + (end ? reference.durationMs : 0)
  const [filter, setFilter] = useState<ActivityFilter>('all')
  const [selected, setSelected] = useState(base)
  const [analysis, setAnalysis] = useState<{ center: number; report: ActivityReport }>()
  const sourceName = (source: ActivitySource) =>
    source === 'jsapi' ? 'JSAPI' : t(`activity.${source}`)
  const pivot = (index: number) => {
    setBase(index)
    setEnd(hasEnd(items[index]!))
    setFilter('all')
    setSelected(index)
    list.current?.focus()
  }
  useLayoutEffect(() => {
    let live = true
    const samples = activitySamples(items, center)
    void invoke('activity:timeline', samples)
      .catch((): ActivityReport => ({ ...planActivity(samples), source: 'TypeScript' }))
      .then((report) => {
        if (live) setAnalysis({ center, report })
      })
    return () => {
      live = false
    }
  }, [items, center])
  const report = analysis?.center === center ? analysis.report : undefined
  const range = report?.windows.find((w) => w.radiusMs === radius)
  const rows = range
    ? filter === 'all'
      ? range.rows
      : filter === 'problems'
        ? range.problems
        : range.rows.filter((i) => items[i]!.source === filter)
    : []
  const index = rows.includes(selected) ? selected : rows.includes(base) ? base : rows[0]
  const current = index === undefined ? undefined : items[index]
  const crossing = new Set(report?.crossing)
  const activeRow = useRef<HTMLDivElement>(null)
  const previousView = useRef<{ key: string; top: number } | null>(null)
  useLayoutEffect(() => {
    if (range && index === undefined && expanded) {
      showRecord(false)
      return
    }
    const view = [filter, radius, base, center, index].join('/')
    if (list.current) {
      const saved = previousView.current
      if (expanded && !saved) previousView.current = { key: view, top: list.current.scrollTop }
      if (!expanded) {
        previousView.current = null
        if (saved?.key === view) {
          list.current.scrollTop = saved.top
          return
        }
      }
    }
    activeRow.current?.scrollIntoView({ block: 'nearest' })
  }, [index, filter, radius, base, center, expanded, range])
  const chip = (key: ActivityFilter, title: string, count: number) => (
    <button
      key={key}
      data-filter={key}
      type="button"
      aria-pressed={filter === key}
      onClick={() => setFilter(key)}
    >
      {title} <b>{count}</b>
    </button>
  )
  const id = useId()
  const key = (i: number) => id + '-' + i
  return (
    <>
      <div className="activityAnchor">
        <strong title={t('activity.reference')}>{clock(center)}</strong>
        <code title={reference.label} dir="auto">
          {reference.label}
        </code>
        {hasEnd(reference) && (
          <div>
            {[false, true].map((value) => (
              <button
                type="button"
                key={String(value)}
                aria-pressed={end === value}
                onClick={() => setEnd(value)}
              >
                {t(value ? 'activity.end' : 'activity.start')}
              </button>
            ))}
          </div>
        )}
        {base !== anchor && (
          <button type="button" className="activityReset" onClick={() => pivot(anchor)}>
            {t('activity.reset')}
          </button>
        )}
      </div>
      {range && (
        <div className="activityFilters">
          {chip('all', t('trace.all'), range.rows.length)}
          {chip('problems', t('activity.problems'), range.problems.length)}
          {activitySources.map((source, i) => chip(source, sourceName(source), range.counts[i]!))}
        </div>
      )}
      <div
        className="activityList"
        ref={list}
        role="listbox"
        aria-label={t('activity.title')}
        aria-activedescendant={index !== undefined ? key(index) : undefined}
        tabIndex={0}
        data-source={report?.source}
        onKeyDown={(e) => {
          if (
            index === undefined ||
            e.nativeEvent.isComposing ||
            e.keyCode === 229 ||
            e.altKey ||
            e.metaKey ||
            e.ctrlKey
          )
            return
          if (e.key === 'Enter') {
            e.preventDefault()
            e.stopPropagation()
            if (!e.repeat) showRecord(!expanded)
            return
          }
          const pos = rows.indexOf(index)
          const next =
            e.key === 'ArrowDown'
              ? pos + 1
              : e.key === 'ArrowUp'
                ? pos - 1
                : e.key === 'Home'
                  ? 0
                  : e.key === 'End'
                    ? rows.length - 1
                    : null
          if (next === null) return
          e.preventDefault()
          e.stopPropagation()
          setSelected(rows[next] ?? index)
        }}
      >
        {rows.map((i) => {
          const item = items[i]!
          const delta = item.at - center
          const relative = (delta > 0 ? '+' : '') + delta + ' ms'
          return (
            <div
              role="option"
              id={key(i)}
              aria-selected={i === index}
              ref={i === index ? activeRow : undefined}
              key={i}
              className="activityRow"
              data-kind={item.source}
              data-anchor={i === base || undefined}
              data-problem={item.problem || undefined}
              data-crossing={crossing.has(i) || undefined}
              onDoubleClick={() => {
                setSelected(i)
                showRecord(true)
              }}
              onClick={() => {
                setSelected(i)
                list.current?.focus({ preventScroll: true })
              }}
            >
              <time title={clock(item.at) + ' · ' + relative}>{relative}</time>
              <span>{sourceName(item.source)}</span>
              <code dir="auto">{item.label.slice(0, 220)}</code>
              <div className="activityTrack" aria-hidden>
                <i style={activityBar(delta, item.durationMs, radius)} />
              </div>
              <b>{item.callback ? t('activity.callback') : (item.code ?? t(item.status))}</b>
            </div>
          )
        })}
        {!rows.length && (
          <p role="status" className="activityEmpty">
            {t(range ? 'activity.empty' : 'activity.loading')}
          </p>
        )}
      </div>
      {current && index !== undefined && (
        <div
          key={index}
          className="activityDetail"
          data-kind={current.source}
          data-expanded={expanded}
        >
          <div className="activitySummary">
            <strong>{sourceName(current.source)}</strong> <time>{clock(current.at)}</time>
            {current.navigation !== undefined && (
              <span>
                {t('activity.navigation')} #{current.navigation}
              </span>
            )}
            <span>
              {t(current.status)} {current.code}
            </span>
            {(current.durationMs > 0 || current.pending) && <span>{current.durationMs} ms</span>}
            {current.callback && <b>{t('activity.callback')}</b>}
            {current.previous && <span>{t('trace.previous')}</span>}
            {current.count && current.count > 1 && (
              <span>
                {current.count} {t('activity.grouped')}
              </span>
            )}
            {crossing.has(index) && <strong>{t('activity.crosses')}</strong>}
            {base === index ? (
              <strong>{t('activity.reference')}</strong>
            ) : (
              <button className="activityPivot" type="button" onClick={() => pivot(index)}>
                {t('activity.center')}
              </button>
            )}
            <button
              className="activityOpen"
              type="button"
              aria-expanded={expanded}
              title={
                t(expanded ? 'activity.collapse' : 'activity.open') +
                (expanded ? ' (Esc)' : ' (Enter)')
              }
              onClick={() => showRecord(!expanded)}
            >
              {t(expanded ? 'activity.collapse' : 'activity.open')}
            </button>
          </div>
          {expanded ? (
            <ActivityRecord
              target={current}
              focusList={() => list.current?.focus({ preventScroll: true })}
            />
          ) : (
            <>
              <pre dir="auto">{current.label}</pre>
              {current.detail && <code>{current.detail}</code>}
            </>
          )}
        </div>
      )}
      <div className="activityFoot">
        <span>
          {t('activity.hint')}
          {data.omitted > 0 && ' · ' + t('activity.omitted') + ' ' + data.omitted}
        </span>
        <button
          type="button"
          className="activityShareOpen"
          ref={shareButton}
          disabled={index === undefined}
          title={t('activity.shareHint')}
          onClick={() => {
            if (index !== undefined)
              share(activityDraft(data, rows, index, base, end, radius, filter))
          }}
        >
          {t('activity.share')}
        </button>
      </div>
    </>
  )
}
