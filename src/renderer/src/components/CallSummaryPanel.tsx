import '../styles/call-summary.css'
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { summarizeCalls, type CallGroup, type CallSummary } from '@shared/jsapi-summary'
import { traceCondition } from '@shared/jsapi-catalog'
import { callOrders, orderedGroups, type CallBatch, type CallOrder } from '@/jsapi/call-summary'
import type { TraceRow } from '@/jsapi/trace'
import { invoke } from '@/lib/bridge'
import { useT } from '@/store/app'
import { BackIcon } from './icons'
import { timestamp, useTraceLabels } from './TraceRecord'

function CallName({ row, group }: { row: TraceRow; group?: CallGroup }) {
  const t = useT()
  const { source } = useTraceLabels()
  const condition = traceCondition(row)
  const revision = row.pageRuleRevision ?? row.ruleRevision
  const label = [
    source(row),
    condition && ('enable' in condition ? 'enable = ' + condition.enable : 'icon = loading'),
    revision !== undefined && t('calls.ruleVersion') + ' ' + revision,
    !row.current && t('trace.pastLoad') + ' #' + (row.load + 1)
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <span className="callName">
      <code title={row.method}>{row.method}</code>
      <small title={label}>{label}</small>
      {group && (group.pending > 0 || group.interrupted > 0 || group.callbacks > 0) && (
        <small className="callIssues">
          {[
            group.pending && t('trace.state.pending') + ' ' + group.pending,
            group.interrupted && t('trace.state.interrupted') + ' ' + group.interrupted,
            group.callbacks && t('trace.callbacks') + ' ' + group.callbacks
          ]
            .filter(Boolean)
            .join(' · ')}
        </small>
      )}
    </span>
  )
}

function ms(value: number | null) {
  if (value === null) return '—'
  return value < 1000 ? value + ' ms' : (value / 1000).toFixed(2) + ' s'
}

type Subset = 'all' | 'failed' | 'callbacks' | 'pending' | 'interrupted'
type Locate = (row: TraceRow) => void

function moveBetweenRows(event: KeyboardEvent<HTMLDivElement>) {
  if (
    event.altKey ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.nativeEvent.isComposing
  )
    return
  if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
  if (!(event.target instanceof HTMLButtonElement)) return
  const current =
    event.target.closest('.callGroup')?.querySelector<HTMLButtonElement>('.callInspect') ??
    event.target
  const items = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>(
      '.callInspect, .callOccurrences > button'
    )
  )
  const index = items.indexOf(current)
  if (index === -1) return
  event.preventDefault()
  event.stopPropagation()
  const last = items.length - 1
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? last
        : index + (event.key === 'ArrowDown' ? 1 : -1)
  items[Math.max(0, Math.min(next, last))]?.focus()
}

function Occurrences({
  group,
  rows,
  locate
}: {
  group: CallGroup
  rows: TraceRow[]
  locate: Locate
}) {
  const t = useT()
  const { status } = useTraceLabels()
  const [subset, setSubset] = useState<Subset>('all')
  const indices = group.members.filter(
    (i) =>
      subset === 'all' ||
      (subset === 'callbacks' ? !!rows[i]!.callbackIssue : rows[i]!.state === subset)
  )
  const filter = (key: Subset, label: string, count: number) =>
    count > 0 && (
      <button
        type="button"
        aria-pressed={subset === key}
        data-subset={key}
        onClick={() => setSubset(key)}
      >
        {label} <b>{count}</b>
      </button>
    )
  return (
    <>
      <div className="callProfile">
        <CallName row={rows[group.members[0]!]!} />
        <div>
          {t('calls.timed').replace('{n}', String(group.timed))}
          <span>
            {t('comparison.median')} <b>{ms(group.medianMs)}</b>
          </span>
          <span>
            P95 <b>{ms(group.p95Ms)}</b>
          </span>
        </div>
      </div>
      <div className="callSubsets">
        {filter('all', t('trace.all'), group.members.length)}
        {filter('failed', t('trace.failed'), group.failed)}
        {filter('callbacks', t('trace.callbacks'), group.callbacks)}
        {filter('pending', t('trace.state.pending'), group.pending)}
        {filter('interrupted', t('trace.state.interrupted'), group.interrupted)}
      </div>
      <div className="callOccurrences" key={subset} onKeyDown={moveBetweenRows}>
        {indices.map((i) => {
          const row = rows[i]!
          return (
            <button
              type="button"
              key={row.id}
              data-id={row.id}
              data-state={row.state}
              onClick={() => locate(row)}
            >
              <time>{timestamp(row.time, true)}</time>
              <span>
                {status(row)} {row.errorCode}
                {row.callbackIssue && <small>{t('trace.callbacks')}</small>}
              </span>
              <span>
                {i === group.longest && <small>{t('calls.longest')}</small>}
                {ms(row.durationMs)}
              </span>
              <span aria-hidden>›</span>
            </button>
          )
        })}
      </div>
    </>
  )
}

export function CallSummaryPanel({
  batch,
  notice,
  close,
  locate,
  children
}: {
  batch: CallBatch
  notice: ReactNode
  close: () => void
  locate: Locate
  children: ReactNode
}) {
  const t = useT()
  const [report, setReport] = useState<CallSummary>()
  const [order, setOrder] = useState<CallOrder>('failed')
  const [detail, setDetail] = useState<CallGroup>()
  const back = useRef<HTMLButtonElement>(null)
  const restore = useRef<HTMLButtonElement>(null)
  const { calls, rows, excluded } = batch
  useLayoutEffect(() => {
    let live = true
    void invoke('jsapi:summary', calls)
      .catch((): CallSummary => ({ groups: summarizeCalls(calls), source: 'TypeScript' }))
      .then((next) => {
        if (live) setReport(next)
      })
    return () => {
      live = false
    }
  }, [calls])
  useLayoutEffect(() => {
    if (!detail && restore.current) {
      restore.current.focus({ preventScroll: true })
      restore.current = null
    } else back.current?.focus({ preventScroll: true })
  }, [detail])
  const goBack = () => (detail ? setDetail(undefined) : close())
  const groups = report && orderedGroups(report.groups, batch, order)
  const largest = Math.max(1, ...(groups ?? []).map((group) => group.members.length))
  return (
    <section
      className="tracePanel callSummary"
      aria-label={t('calls.title')}
      data-source={report?.source}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229 || event.key !== 'Escape') return
        event.preventDefault()
        event.stopPropagation()
        goBack()
      }}
    >
      <div className="callBar">
        <button
          ref={back}
          type="button"
          className="callBack"
          onClick={goBack}
          aria-label={t(detail ? 'calls.title' : 'trace.back')}
          title={t(detail ? 'calls.title' : 'trace.back') + ' (Esc)'}
        >
          <BackIcon aria-hidden />
        </button>
        <strong>{t(detail ? 'calls.occurrences' : 'calls.title')}</strong>
        <span>{t('activity.frozen')}</span>
        {!detail && (
          <select
            aria-label={t('calls.sort')}
            value={order}
            onChange={(e) => setOrder(e.target.value as CallOrder)}
          >
            {callOrders.map((item) => (
              <option key={item} value={item}>
                {t(`calls.sort.${item}`)}
              </option>
            ))}
          </select>
        )}
      </div>
      {notice}
      {!groups ? (
        <p className="callWaiting" role="status">
          {t('activity.loading')}
        </p>
      ) : (
        <>
          <div className="callOverview" hidden={!!detail}>
            <div className="callTotals">
              <strong>{t('calls.total').replace('{n}', String(rows.length))}</strong>
              <span>{t('calls.groups').replace('{n}', String(groups.length))}</span>
              {excluded > 0 && <span>{t('calls.excluded').replace('{n}', String(excluded))}</span>}
            </div>
            <div className="callGrid callColumns">
              <span>
                {t('trace.method')} · {t('trace.source')}
              </span>
              <span>{t('calls.count')}</span>
              <span>{t('trace.failed')}</span>
              <span className="callMedian">{t('comparison.median')}</span>
              <span>{t('calls.longest')}</span>
            </div>
            <div className="callGroups" key={order} onKeyDown={moveBetweenRows}>
              {groups.map((group) => {
                const first = rows[group.members[0]!]!
                const failure = group.members.find((i) => rows[i]!.state === 'failed')
                const longest = group.longest === null ? undefined : rows[group.longest]
                return (
                  <div className="callGrid callGroup" key={first.id}>
                    <button
                      type="button"
                      className="callInspect"
                      onClick={(event) => {
                        restore.current = event.currentTarget
                        setDetail(group)
                      }}
                    >
                      <CallName row={first} group={group} />
                      <span className="callCount">
                        {group.members.length}
                        <i
                          aria-hidden
                          style={{ width: (group.members.length / largest) * 100 + '%' }}
                        />
                      </span>
                    </button>
                    {failure === undefined ? (
                      <span>0</span>
                    ) : (
                      <button
                        type="button"
                        className="callFailure"
                        title={t('calls.openFailure')}
                        aria-label={
                          first.method + ' · ' + group.failed + ' · ' + t('calls.openFailure')
                        }
                        onClick={() => locate(rows[failure]!)}
                      >
                        {group.failed}
                      </button>
                    )}
                    <span
                      className="callMedian"
                      title={t('calls.timed').replace('{n}', String(group.timed))}
                    >
                      {ms(group.medianMs)}
                    </span>
                    {longest ? (
                      <button
                        type="button"
                        className="callLongest"
                        title={t('calls.openLongest') + ' · ' + longest.durationMs + ' ms'}
                        aria-label={
                          first.method +
                          ' · ' +
                          ms(longest.durationMs) +
                          ' · ' +
                          t('calls.openLongest')
                        }
                        onClick={() => locate(longest)}
                      >
                        {ms(longest.durationMs)}
                      </button>
                    ) : (
                      <span>—</span>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
          {detail && <Occurrences group={detail} rows={rows} locate={locate} />}
        </>
      )}
      <footer>
        <span>
          {!detail && t('calls.guidance') + ' '}
          {t('calls.timing')}
        </span>
        {children}
      </footer>
    </section>
  )
}
