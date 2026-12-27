import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { NetworkReport, NetworkSeries } from '@shared/network'
import { groupOrigins, originStats, type OriginReport } from '@shared/network-origins'
import { invoke } from '@/lib/bridge'
import { useT } from '@/store/app'

export interface OriginGroup extends NetworkSeries {
  origin: string
  busyMs: number
  pending: number
}

type Sort = 'failed' | 'busyMs' | 'count' | 'pending'
const columns = ['count', 'failed', 'pending', 'busyMs'] as const
const labels = {
  count: 'network.requestCount',
  failed: 'network.failed',
  pending: 'network.pending',
  busyMs: 'network.activeTime'
} as const

export function NetworkOrigins({
  report,
  backRef,
  hidden,
  open,
  close
}: {
  report: NetworkReport
  backRef: React.RefObject<HTMLButtonElement | null> | null
  hidden: boolean
  open: (group: OriginGroup) => void
  close: () => void
}) {
  const t = useT()
  const grouped = useMemo(() => groupOrigins(report.rows), [report.rows])
  const [analysis, setAnalysis] = useState<OriginReport>()
  const [sort, setSort] = useState<Sort>('failed')
  const [query, setQuery] = useState('')
  const backTo = useRef<HTMLButtonElement | null>(null)
  const scroller = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let active = true
    const groups = grouped.map((group) => group.samples)
    void invoke('network:origins', groups).then(
      (value) => {
        if (active) setAnalysis(value)
      },
      () => {
        if (active) setAnalysis({ source: 'TypeScript', stats: groups.map(originStats) })
      }
    )
    return () => {
      active = false
    }
  }, [grouped])

  useLayoutEffect(() => {
    if (hidden || !backTo.current) return
    backTo.current.focus({ preventScroll: true })
    backTo.current.scrollIntoView({ block: 'nearest' })
    backTo.current = null
  }, [hidden])

  const summary = useMemo(
    () =>
      grouped.flatMap(({ origin, members }, i): OriginGroup[] => {
        const stat = analysis?.stats[i]
        if (!stat) return []
        return [
          {
            origin,
            members,
            failed: stat.failed,
            pending: stat.pending,
            busyMs: stat.busyMs,
            ...(stat.firstFailure !== undefined && { firstFailure: members[stat.firstFailure]! }),
            ...(stat.longest !== undefined && { longest: members[stat.longest]! })
          }
        ]
      }),
    [analysis, grouped]
  )
  const needle = query.trim().toLowerCase()
  const metric = (group: OriginGroup) => (sort === 'count' ? group.members.length : group[sort])
  const rows = summary
    .filter((group) => group.origin.toLowerCase().includes(needle))
    .sort(
      (a, b) =>
        metric(b) - metric(a) ||
        b.failed - a.failed ||
        b.busyMs - a.busyMs ||
        a.members[0]! - b.members[0]!
    )
  const maxMs = Math.max(1, ...summary.map((row) => row.busyMs))

  return (
    <section
      className="networkView networkOrigins"
      hidden={hidden}
      aria-label={t('network.origins')}
      data-source={analysis?.source}
      data-escape-scope
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.nativeEvent.isComposing || e.keyCode === 229) return
        e.preventDefault()
        e.stopPropagation()
        if (query) setQuery('')
        else close()
      }}
    >
      <div className="networkActions">
        <button
          ref={backRef}
          className="networkBack"
          type="button"
          autoFocus={!hidden}
          onClick={close}
        >
          ← {t('network.back')}
        </button>
        <span className="peakFrozen">{t('network.peakSnapshot')}</span>
      </div>
      <div className="originTitle">
        <strong>
          {t('network.origins')} · {grouped.length}
        </strong>
        <input
          type="search"
          value={query}
          placeholder={t('network.findOrigin')}
          aria-label={t('network.findOrigin')}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => {
            setQuery(e.target.value)
            if (scroller.current) scroller.current.scrollTop = 0
          }}
        />
      </div>
      <div className="originRows" ref={scroller}>
        <div className="originLine originHeader">
          <span>{t('network.origin')}</span>
          {columns.map((column) => (
            <button
              key={column}
              type="button"
              data-sort={column}
              aria-pressed={sort === column}
              title={column === 'busyMs' ? t('network.originTimeHint') : t(labels[column])}
              onClick={() => {
                setSort(column)
                if (scroller.current) scroller.current.scrollTop = 0
              }}
            >
              {t(labels[column])}
              {sort === column && ' ↓'}
            </button>
          ))}
        </div>
        {rows.map((group) => (
          <button
            key={group.origin}
            className="originLine originRow"
            type="button"
            title={group.origin}
            aria-label={[
              group.origin,
              t('network.requestCount') + ' ' + group.members.length,
              t('network.failed') + ' ' + group.failed,
              t('network.pending') + ' ' + group.pending,
              t('network.activeTime') + ' ' + group.busyMs + ' ms'
            ].join(' · ')}
            onClick={(event) => {
              backTo.current = event.currentTarget
              open(group)
            }}
            onKeyDown={(event) => {
              if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
              event.preventDefault()
              const row = event.currentTarget
              const target =
                event.key === 'ArrowUp' ? row.previousElementSibling : row.nextElementSibling
              if (target instanceof HTMLButtonElement) target.focus()
            }}
          >
            <span>{group.origin}</span>
            <span>{group.members.length}</span>
            <span data-failed={group.failed > 0}>{group.failed}</span>
            <span>{group.pending}</span>
            <span className="originDuration">
              <i aria-hidden>
                <i style={{ width: (group.busyMs / maxMs) * 100 + '%' }} />
              </i>
              <span>{group.busyMs} ms</span>
            </span>
          </button>
        ))}
        {!rows.length && (
          <div className="networkEmpty" role="status">
            {t(analysis ? 'network.noOrigin' : 'network.loading')}
          </div>
        )}
      </div>
      <p className="networkHint">
        {!!report.omitted && (
          <span className="networkOmitted">
            {t('network.omitted')
              .replace('{kept}', String(report.rows.length))
              .replace('{count}', String(report.omitted))}
          </span>
        )}
        <span>{t('network.originTimeHint')}</span>
      </p>
    </section>
  )
}
