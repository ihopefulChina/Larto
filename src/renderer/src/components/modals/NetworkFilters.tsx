import { useEffect, useMemo, useState } from 'react'
import type { NetworkEntry, NetworkPeak, NetworkNavigation } from '@shared/network'
import { selectionStats, type SelectionReport } from '@shared/network-selection'
import { selectionSample, advanceSelection } from '@shared/network-clock'
import type { NavigationScope } from '@/lib/network-view'
import { queryFields, queryStates, setQueryField, type QueryField } from '@/lib/network-query'
import { invoke } from '@/lib/bridge'
import { useT } from '@/store/app'

export function NavigationFilter({
  rows,
  groups,
  scope,
  expired,
  change
}: {
  rows: NetworkEntry[]
  groups: NetworkNavigation[] | undefined
  scope: NavigationScope
  expired: boolean
  change: (value: NavigationScope) => void
}) {
  const t = useT()
  if (!groups?.length && scope === 'all') return null
  const byId = new Map(rows.map((r) => [r.id, r]))
  const unassigned = rows.some((row) => row.navigation === undefined)
  return (
    <select
      className="networkLoads"
      value={scope}
      aria-label={t('netLoad.label')}
      title={t('netLoad.hint')}
      data-filtered={scope !== 'all' || undefined}
      onChange={(e) => {
        const value = e.target.value
        change(value === 'all' || value === 'latest' ? value : Number(value))
      }}
    >
      <option value="all">{t('netLoad.all')}</option>
      <option value="latest">{t('netLoad.latest')}</option>
      {expired && (
        <option value={scope} disabled>
          {t('netLoad.gone')}
        </option>
      )}
      {groups?.map((group) => {
        const start = byId.get(group.id)
        const labels = [
          '#' + group.id,
          start ? new Date(start.startMs).toTimeString().slice(0, 8) : t('netLoad.partial'),
          t('network.all') + ' ' + group.members.length
        ]
        if (group.failed) labels.push(t('network.failed') + ' ' + group.failed)
        if (group.pending) labels.push(t('network.pending') + ' ' + group.pending)
        if (start)
          labels.push(start.origin + start.path.slice(0, 60) + (start.path.length > 60 ? '…' : ''))
        return (
          <option key={group.id} value={group.id}>
            {labels.join(' · ')}
          </option>
        )
      })}
      {unassigned && <option value="0">{t('netLoad.unassigned')}</option>}
    </select>
  )
}

function valuesFor(rows: NetworkEntry[], field: QueryField) {
  const distinct = (values: string[]) => [...new Set(values)].sort()
  switch (field) {
    case 'status-code':
      return [
        ...distinct(rows.flatMap((r) => (r.status === null ? [] : [String(r.status)]))),
        '2xx',
        '3xx',
        '4xx',
        '5xx'
      ]
    case 'type':
      return distinct(rows.map((r) => r.type))
    case 'domain':
      return distinct(rows.map((r) => URL.parse(r.origin)?.host ?? '').filter(Boolean))
    case 'method':
      return distinct(rows.map((r) => r.method))
    case 'duration':
      return ['<100ms', '>=100ms', '>=300ms', '>=500ms', '>=1s', '>=3s', '>=5s']
    case 'is':
      return queryStates
  }
}

export function NetworkBuilder({
  rows,
  query,
  change,
  clear
}: {
  rows: NetworkEntry[]
  query: string
  change: (value: string) => void
  clear: () => void
}) {
  const t = useT()
  const [field, setField] = useState<QueryField>('status-code')
  const [exclude, setExclude] = useState(false)
  const values = useMemo(() => valuesFor(rows, field), [rows, field])
  return (
    <div className="networkBuilder" role="group" aria-label={t('netFilter.title')}>
      <select
        aria-label={t('netFilter.operator')}
        value={exclude ? 'exclude' : 'include'}
        onChange={(e) => setExclude(e.target.value === 'exclude')}
      >
        <option value="include">{t('netFilter.include')}</option>
        <option value="exclude">{t('netFilter.exclude')}</option>
      </select>
      <select
        className="netField"
        aria-label={t('netFilter.field')}
        value={field}
        onChange={(e) => setField(e.target.value as QueryField)}
      >
        {queryFields.map((key) => (
          <option key={key} value={key}>
            {t(`netFilter.${key}` as const)}
          </option>
        ))}
      </select>
      <select
        className="netValue"
        aria-label={t('netFilter.pick')}
        value=""
        onChange={(e) => change(setQueryField(query, field, e.target.value, exclude))}
      >
        <option disabled value="">
          {t('netFilter.pick')}
        </option>
        {values.map((value) => (
          <option key={value} value={value}>
            {field === 'is'
              ? t(`network.${value as (typeof queryStates)[number]}` as const)
              : value}
          </option>
        ))}
      </select>
      <button type="button" onClick={clear}>
        {t('network.noMatches')}
      </button>
      <small>
        {t('netFilter.example')} <code>method:POST status-code:5xx -is:cached</code>
      </small>
    </div>
  )
}

export function SelectionTotals({
  rows,
  advancedMs,
  total,
  inspect,
  active
}: {
  rows: NetworkEntry[]
  total: number
  advancedMs: number
  inspect: (peaks: NetworkPeak[]) => void
  active: boolean
}) {
  const t = useT()
  const [details, setDetails] = useState(false)
  const [report, setReport] = useState<{ key: string; data: SelectionReport }>()
  // Local matching is immediate. A late reply may only replace the exact same
  // timing sample, including after a pause, a new query or a live refresh.
  const samples = useMemo(() => selectionSample(rows, advancedMs), [rows, advancedMs])
  const key = JSON.stringify(samples)
  const local = useMemo(() => selectionStats(samples), [key])
  useEffect(() => {
    if (!active || !samples.length) return
    let current = true
    const timer = setTimeout(() => {
      void invoke('network:selection', samples)
        .then((data) => {
          if (current) setReport({ key, data })
        })
        .catch(() => {
          if (current) setReport(undefined)
        })
    }, 120)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [key, active])
  const result = report?.key === key ? report.data : undefined
  const { timeline, peaks, complete, failed, pending, medianMs, p95Ms } = advanceSelection(
    result?.stats ?? local,
    advancedMs
  )
  return (
    <section
      className="networkSubset"
      data-source={result?.source}
      aria-label={t('netFilter.results')}
    >
      <div>
        <button
          type="button"
          className="subsetToggle"
          onClick={() => setDetails(!details)}
          aria-expanded={details}
          title={t('netFilter.distribution')}
        >
          {t('netFilter.results')}{' '}
          <b>
            {rows.length}/{total}
          </b>{' '}
          <span aria-hidden>{details ? '▴' : '▾'}</span>
        </button>
        <span data-failed={failed > 0}>
          {t('network.failed')} <b>{failed}</b>
        </span>
        <span>
          {t('network.activeTime')} <b>{timeline.busyMs} ms</b>
        </span>
        {peaks.length > 0 ? (
          <button
            type="button"
            className="subsetPeak"
            title={t('netFilter.openPeak')}
            onClick={() => inspect(peaks)}
          >
            {t('network.peak')} <b>{timeline.peak}</b> <span aria-hidden>›</span>
          </button>
        ) : (
          <span>
            {t('network.peak')} <b>{timeline.peak || '—'}</b>
          </span>
        )}
      </div>
      {details && (
        <>
          <div className="subsetStats">
            <span>
              {t('network.complete')} <b>{complete}</b>
            </span>
            <span>
              {t('network.pending')} <b>{pending}</b>
            </span>
            <span>
              {t('network.span')} <b>{timeline.spanMs} ms</b>
            </span>
            <span>
              {t('netFilter.median')} <b>{medianMs === null ? '—' : medianMs + ' ms'}</b>
            </span>
            <span>
              P95 <b>{p95Ms === null ? '—' : p95Ms + ' ms'}</b>
            </span>
          </div>
          <p>{t('netFilter.statsHint')}</p>
        </>
      )}
    </section>
  )
}
