import type { ReactNode } from 'react'
import { networkLimitLabel, type NetworkEntry } from '@shared/network'
import { networkPhases, networkSummary } from '@/lib/network-view'
import { invoke } from '@/lib/bridge'
import { useApp, useT } from '@/store/app'

export function elapsed(ms: number) {
  return ms >= 1000 ? (ms / 1000).toFixed(2) + ' s' : ms + ' ms'
}

export function PhaseBar({ row }: { row: NetworkEntry }) {
  if (!row.phases || !row.durationMs) return null
  return (
    <span className="phaseBar" aria-hidden="true">
      {networkPhases(row).map((p) => (
        <span key={p.kind} data-phase={p.kind} style={{ flex: p.ms }} />
      ))}
    </span>
  )
}

function PhaseDetail({ row }: { row: NetworkEntry }) {
  const t = useT()
  if (!row.phases) return null
  const parts = networkPhases(row)
  const live = row.state === 'pending'
  const hint = t(
    live
      ? 'network.phaseLive'
      : row.phases.receiveMs === undefined
        ? 'network.phaseIncomplete'
        : 'network.phaseHint'
  )
  return (
    <section className="networkPhases" aria-label={t('network.phases')} title={hint}>
      <PhaseBar row={row} />
      <ul>
        {parts.map((p, i) => (
          <li
            key={p.kind}
            data-phase={p.kind}
            data-active={live && i === parts.length - 1}
            title={
              t(`network.${p.label}`) +
              ' · ' +
              p.ms +
              ' ms' +
              (row.durationMs ? ' · ' + Math.round((p.ms * 100) / row.durationMs) + '%' : '') +
              '\n' +
              hint
            }
          >
            {t(`network.${p.label}`)}
            <b>{elapsed(p.ms)}</b>
          </li>
        ))}
      </ul>
    </section>
  )
}

export function NetworkRecord({
  selected,
  onPin,
  link,
  children
}: {
  selected: NetworkEntry
  onPin?: ((navigation: number) => void) | undefined
  link?: ReactNode
  children?: ReactNode
}) {
  const t = useT()
  const copy = async () => {
    const lines = [networkSummary(selected, (key) => t(`network.${key}`))]
    if (selected.earlierRedirect || selected.chain?.truncated)
      lines.unshift(t('network.earlierRedirect'))
    try {
      await invoke('app:copyText', lines.join('\n'))
      useApp.getState().showToast(t('network.copied'))
    } catch {
      useApp.getState().showToast(t('preview.copyFailed'))
    }
  }
  return (
    <div className="networkDetail">
      <button
        type="button"
        className="copyRequest"
        title={t('network.copyHint')}
        onClick={() => void copy()}
      >
        {t('network.copy')}
      </button>
      <code>
        #{selected.id} · {selected.method} {selected.origin}
        <wbr />
        {selected.path}
        {selected.pathTruncated && '…'}
      </code>
      <div>
        <time>{new Date(selected.startMs).toLocaleTimeString()}</time>
        <span>{selected.type}</span>
        {onPin && selected.navigation !== undefined && (
          <button
            className="networkLoadPin"
            type="button"
            title={t('netLoad.hint')}
            onClick={() => onPin(selected.navigation!)}
          >
            {t('netLoad.pin')} #{selected.navigation}
          </button>
        )}
        <span>{selected.status ?? t(`network.${selected.state}` as const)}</span>
        {selected.error && <span>{selected.error}</span>}
        <span>
          {t('network.start')} +{elapsed(selected.offsetMs)}
        </span>
        <span>{elapsed(selected.durationMs)}</span>
        {link}
        {selected.cached && <span>{t('network.cache')}</span>}
        {selected.profile && (
          <span className="networkRecordedProfile">
            {selected.custom
              ? networkLimitLabel(selected.custom)
              : t(`network.profile.${selected.profile}` as const)}
          </span>
        )}
      </div>
      {children}
      {selected.state === 'redirect' &&
        (!selected.chain || selected.chain.index === selected.chain.count - 1) && (
          <p>{t('network.noNext')}</p>
        )}
      <PhaseDetail row={selected} />
      {selected.issue && <p>{t(`network.issue.${selected.issue}` as const)}</p>}
    </div>
  )
}
