import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { NetworkComparison, NetworkEntry, NetworkSampleStats } from '@shared/network'
import { useT } from '@/store/app'
import { comparisonView, comparisonFilters, type ComparisonFilter } from '@/lib/network-comparison'

function ms(n: number | null, sign = false) {
  return n === null ? '—' : (sign && n > 0 ? '+' : '') + n + ' ms'
}

export type ComparisonSample = { row: NetworkEntry; side: 'first' | 'second' }
type Locate = (sample: ComparisonSample, button: HTMLButtonElement) => void

function Samples({
  rows,
  side,
  stats,
  locate,
  loading
}: {
  rows: NetworkEntry[]
  side: ComparisonSample['side']
  stats: NetworkSampleStats
  locate: Locate
  loading: boolean
}) {
  const t = useT()
  return (
    <section>
      <header>
        <b>
          {t(`comparison.${side}`)} · {rows.length}
        </b>
        {stats.medianAt.length > 0 && (
          <span className="diffContributors">
            {t('comparison.median')} {ms(stats.medianMs)}
            {stats.medianAt.map((i) => (
              <button
                key={i}
                type="button"
                title={t('comparison.medianHint')}
                onClick={(e) => {
                  const row = e.currentTarget
                    .closest('section')
                    ?.querySelector<HTMLButtonElement>('[data-sample="' + rows[i]!.id + '"]')
                  row?.focus({ preventScroll: true })
                  row?.scrollIntoView({ block: 'center' })
                }}
              >
                #{rows[i]!.id}
              </button>
            ))}
          </span>
        )}
      </header>
      {rows.map((r, i) => (
        <button
          key={r.id}
          type="button"
          className="diffSample"
          data-sample={r.id}
          data-median={stats.medianAt.includes(i) || undefined}
          disabled={loading}
          onClick={(event) => locate({ row: r, side }, event.currentTarget)}
          title={t('comparison.inspect')}
          data-state={r.state}
        >
          <span>#{r.id}</span>
          <span>
            {r.error ?? r.status ?? t(`network.${r.state}`)}
            {r.cached ? ' · ' + t('network.cached') : ''}
          </span>
          <time>{ms(r.durationMs)}</time>
        </button>
      ))}
    </section>
  )
}

type Props = {
  data: NetworkComparison
  loading: boolean
  close: () => void
  refresh: () => void
  discard: () => void
  backRef: React.RefObject<HTMLButtonElement | null> | null
  hidden: boolean
  locate: (sample: ComparisonSample) => void
}
export function NetworkComparisonView({
  data,
  loading,
  close,
  refresh,
  discard,
  locate,
  backRef,
  hidden
}: Props) {
  const backTo = useRef<HTMLButtonElement | null>(null)
  const visit: Locate = (sample, button) => {
    backTo.current = button
    locate(sample)
  }
  useLayoutEffect(() => {
    if (hidden || !backTo.current) return
    backTo.current.focus({ preventScroll: true })
    backTo.current = null
  }, [hidden])
  const t = useT()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<ComparisonFilter>('all')
  const { groups, counts } = useMemo(
    () => comparisonView(data, query, filter),
    [data, query, filter]
  )
  const baseline = data.baseline
  return (
    <section
      className="networkView networkDiff"
      hidden={hidden}
      aria-label={t('comparison.compare')}
      data-source={data.source}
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
          type="button"
          ref={backRef}
          className="networkBack"
          autoFocus={!hidden}
          onClick={close}
        >
          ← {t('comparison.back')}
        </button>
        <span className="peakFrozen">{t('network.peakSnapshot')}</span>
        <button type="button" className="btn diffRefresh" disabled={loading} onClick={refresh}>
          {t(loading ? 'network.loading' : 'comparison.update')}
        </button>
        <button type="button" className="btn diffDiscard" onClick={discard}>
          {t('comparison.stop')}
        </button>
      </div>
      <div className="diffRange" aria-live="polite">
        <span>
          {t('comparison.first')} <b>{baseline.count}</b>{' '}
          <time>{new Date(baseline.time).toLocaleTimeString()}</time>
        </span>
        <span aria-hidden>→</span>
        <span>
          {t('comparison.second')} <b>{data.count}</b>{' '}
          <time>{new Date(data.time).toLocaleTimeString()}</time>
        </span>
      </div>
      {(baseline.partial || data.partial || data.skipped > 0) && (
        <div className="diffWarning" role="status">
          {(baseline.partial || data.partial) && t('comparison.partial')}{' '}
          {data.skipped > 0 && t('comparison.skipped').replace('{n}', String(data.skipped))}
        </div>
      )}
      {data.count > 0 && data.groups.length > 0 ? (
        <>
          <div className="networkTabs" role="group" aria-label={t('comparison.filter')}>
            {comparisonFilters.map((f) => (
              <button
                key={f}
                type="button"
                aria-pressed={filter === f}
                data-diff={f}
                onClick={() => setFilter(f)}
              >
                {t(`comparison.${f}`)} <span>{counts[f]}</span>
              </button>
            ))}
            <input
              type="search"
              spellCheck={false}
              autoComplete="off"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label={t('comparison.find')}
              placeholder={t('comparison.find')}
            />
          </div>
          <div className="diffRows">
            <div className="diffColumns diffHeader">
              <span>{t('network.address')}</span>
              <span>{t('comparison.calls')}</span>
              <span>{t('network.failed')}</span>
              <span>{t('comparison.median')}</span>
              <span>{t('comparison.delta')}</span>
            </div>
            {groups.map(({ method, origin, path, first, second, before, after, deltaMs }) => {
              const key = method + ' ' + origin + path
              return (
                <details key={key}>
                  <summary className="diffColumns">
                    <span className="diffPath" title={key}>
                      <span>
                        {method}{' '}
                        <span>
                          <bdi dir="ltr">{path}</bdi>
                        </span>
                      </span>
                      <small>
                        <bdi dir="ltr">{origin}</bdi>
                      </small>
                    </span>
                    <span>
                      {before.total} → {after.total}
                    </span>
                    <span data-up={after.failed > before.failed}>
                      {before.failed} → {after.failed}
                    </span>
                    <span className="diffMedian">
                      {ms(before.medianMs)} → {ms(after.medianMs)}
                    </span>
                    <span
                      className="diffDelta"
                      data-up={deltaMs !== null && deltaMs > 0}
                      data-down={deltaMs !== null && deltaMs < 0}
                    >
                      {ms(deltaMs, true)}
                    </span>
                  </summary>
                  <div className="diffDetails">
                    <code>{key}</code>
                    {(before.medianAt.length > 1 || after.medianAt.length > 1) && (
                      <div>{t('comparison.even')}</div>
                    )}
                    <div className="diffSamples">
                      <Samples
                        rows={first}
                        side="first"
                        stats={before}
                        locate={visit}
                        loading={loading}
                      />
                      <Samples
                        rows={second}
                        side="second"
                        stats={after}
                        locate={visit}
                        loading={loading}
                      />
                    </div>
                  </div>
                </details>
              )
            })}
            {!groups.length && <div className="networkEmpty">{t('network.noMatch')}</div>}
          </div>
          <div className="networkHint">{t('comparison.hint')}</div>
        </>
      ) : (
        <div className="networkEmpty">
          {t(data.count ? 'comparison.unmatched' : 'comparison.empty')}
        </div>
      )}
    </section>
  )
}
