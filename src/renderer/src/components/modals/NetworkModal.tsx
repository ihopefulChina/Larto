import '../../styles/network.css'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  networkProfiles,
  networkLimitLabel,
  type NetworkEntry,
  type NetworkPeak,
  type NetworkComparison,
  type NetworkBaseline,
  type NetworkSeries,
  type NetworkProfile,
  type NetworkReport
} from '@shared/network'
import { invoke, on } from '@/lib/bridge'
import {
  failedDocument,
  atPeak,
  networkHops,
  networkPhases,
  networkSelection,
  sharedTime,
  networkSummary,
  networkView,
  viewFilters,
  type NavigationScope,
  type ViewFilter
} from '@/lib/network-view'
import { useApp, useT } from '@/store/app'
import { useSimulator, simulatorActions } from '@/store/simulator'
import { ActivityLink, ActivityScope } from '../ActivityPanel'
import { NetworkPreparation } from '../NetworkPreparation'
import { Modal } from '../Modal'
import { NetworkLimitsEditor } from './NetworkLimits'
import { NetworkComparisonView, type ComparisonSample } from './NetworkComparison'
import { NetworkOrigins, type OriginGroup } from './NetworkOrigins'
import { PageTimingView } from './PageTimingView'
import { NetworkBuilder, NavigationFilter, SelectionTotals } from './NetworkFilters'
import { clearRequestIds, readablePath } from '@/lib/network-query'
import { TrashIcon } from '../icons'

const inspectionActions = {
  origin: {
    className: 'btn copyOrigin',
    copy: 'network.copyOrigin',
    back: 'network.originRequests'
  },
  series: { className: 'btn copySeries', copy: 'network.copyOverlap', back: 'network.seriesBack' },
  overlap: {
    className: 'btn copyOverlap',
    copy: 'network.copyOverlap',
    back: 'network.overlapBack'
  },
  peak: { className: 'btn copyPeak', copy: 'network.copyPeak', back: 'network.peakBack' }
} as const
const copiedMessages = {
  origin: 'network.originCopied',
  series: 'network.seriesCopied',
  overlap: 'network.overlapCopied',
  peak: 'network.peakCopied',
  chain: 'network.chainCopied',
  row: 'network.copied'
} as const

function elapsed(ms: number) {
  return ms >= 1000 ? (ms / 1000).toFixed(2) + ' s' : ms + ' ms'
}

function PhaseBar({ row }: { row: NetworkEntry }) {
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

export function NetworkModal() {
  const t = useT()
  return (
    <Modal title={t('network.title')} width={860} className="networkPanel">
      <ActivityScope>{(reading) => <NetworkPanel active blocked={reading} />}</ActivityScope>
    </Modal>
  )
}

export function NetworkPanel({ active, blocked = false }: { active: boolean; blocked?: boolean }) {
  const t = useT()
  const profile = useSimulator((s) => s.networkProfile)
  const limits = useSimulator((s) => s.networkLimits)
  const [editing, setEditing] = useState(false)
  const editor = () => {
    const app = useApp.getState()
    if (app.modal === 'network') setEditing(true)
    else if (!app.modal) app.openModal('limits')
  }
  const needsReset = useSimulator((s) => s.networkNeedsReset)
  const pending = useSimulator((s) => s.changingNetwork)
  const modal = useApp((s) => s.modal === 'network')
  const mode = needsReset ? 'error' : limits ? 'custom' : profile
  const unavailable = useSimulator((s) => s.webContentsId === null || s.closed)
  const [report, setReport] = useState<NetworkReport>()
  const [baseline, setBaseline] = useState<NetworkBaseline>()
  const [diff, setDiff] = useState<NetworkComparison>()
  // Keep the frozen comparison mounted while inspecting a live request.
  const [sample, setSample] = useState<ComparisonSample>()
  const showingDiff = !!diff && !sample
  const [diffBusy, setDiffBusy] = useState(false)
  const [timing, setTiming] = useState(false)
  const timingButton = useRef<HTMLButtonElement>(null)
  const returnToTiming = useRef(false)
  const operation = useRef(0)
  const [failure, setFailure] = useState<'waiting' | 'lost'>()

  const [scope, setScope] = useState<NavigationScope>('all')
  const [filter, setFilter] = useState<ViewFilter>('all')
  const [query, setQuery] = useState('')
  const [builder, setBuilder] = useState(false)
  const builderButton = useRef<HTMLButtonElement>(null)
  const filtered = scope !== 'all' || !!query.trim() || filter !== 'all'
  const [focused, setFocused] = useState<number>()
  const [drill, setDrill] = useState<{ firstId: number; restore: number | undefined }>()
  const [origins, setOrigins] = useState(false)
  const originsButton = useRef<HTMLButtonElement>(null)
  const returnToOrigins = useRef(false)
  const [inspection, setInspection] = useState<
    | {
        kind: 'peak'
        index: number
        restore: number | undefined
        subset: NetworkPeak[] | undefined
      }
    | { kind: 'overlap'; from: number; restore: number | undefined }
    | { kind: 'origin'; group: OriginGroup; restore: number | undefined }
    | { kind: 'series'; from: number; group: NetworkSeries; restore: number | undefined }
  >()
  const comparison = inspection?.kind === 'series' ? inspection : undefined
  const origin = inspection?.kind === 'origin' ? inspection.group : undefined
  const group = origin ?? comparison?.group
  const showingOrigins = origins && !origin
  const peak = inspection?.kind === 'peak' ? inspection : undefined
  const anchor =
    inspection?.kind === 'overlap'
      ? report?.rows.find((row) => row.id === inspection.from)
      : undefined
  const frozen = !!inspection || !!drill || showingDiff || timing || origins
  const peaks = peak?.subset ?? report?.peaks ?? []
  const interval = peak && peaks[peak.index]
  const focusRow = useRef(false)
  const [paused, setPaused] = useState(false)
  const [descending, setDescending] = useState(false)
  const [problem, setProblem] = useState(false)
  const [generation, setGeneration] = useState(0)

  const list = useRef<HTMLDivElement>(null)
  const tracking = useRef(false)
  const reading = useRef<{ id: number; offset: number } | undefined>(undefined)
  const savedPosition = useRef<{ position: typeof reading.current; tracking: boolean } | null>(null)
  const revision = useRef(0)
  const locate = useRef<{ url: string; id?: number } | undefined>(undefined)
  function releaseFailure() {
    locate.current = undefined
    setFailure(undefined)
  }
  function closeDiff() {
    operation.current++
    setDiffBusy(false)
    setDiff(undefined)
    setSample(undefined)
  }
  async function changeBaseline(action: 'mark' | 'discard' | 'compare') {
    const ticket = ++operation.current
    setDiffBusy(true)
    try {
      if (action === 'mark') {
        const next = await invoke('network:mark')
        if (ticket !== operation.current) return
        if (!next) throw Error()
        setBaseline(next)
        setGeneration((n) => n + 1)
        useApp.getState().showToast(t('comparison.marked'))
      } else if (baseline && action === 'discard') {
        await invoke('network:unmark', baseline.id)
        if (ticket !== operation.current) return
        setBaseline(undefined)
        closeDiff()
        setGeneration((n) => n + 1)
      } else if (baseline) {
        const next = await invoke('network:compare', baseline.id)
        if (ticket !== operation.current) return
        if (!next) throw Error()
        setDiff(next)
      }
    } catch {
      if (ticket === operation.current) {
        closeDiff()
        setGeneration((n) => n + 1)
        useApp.getState().showToast(t('comparison.error'))
      }
    } finally {
      if (ticket === operation.current) setDiffBusy(false)
    }
  }
  const requested = useApp((s) => s.focusNetworkFailure)
  function refilter() {
    releaseFailure()
    reading.current = undefined
    tracking.current = focused !== undefined
  }
  function changeQuery(value: string) {
    refilter()
    setQuery(value)
  }
  function clearFilters() {
    setScope('all')
    changeQuery('')
    setFilter('all')
  }
  function follow() {
    focusRow.current = true
    releaseFailure()
    tracking.current = false
    reading.current = undefined
    setFocused(undefined)
    if (list.current) list.current.scrollTop = 0
  }
  function resetFilters() {
    setScope('all')
    setBuilder(false)
    setOrigins(false)
    savedPosition.current = null
    releaseFailure()
    reading.current = undefined
    setInspection(undefined)
    setDrill(undefined)
    tracking.current = false
    setQuery('')
    setFilter('all')
    setFocused(undefined)
  }

  useLayoutEffect(() => {
    const clear = on('network:cleared', () => {
      // Request IDs increase across clears. Keep paths and field filters.
      setQuery(clearRequestIds)
      setScope('all')
      setOrigins(false)
      savedPosition.current = null
      setTiming(false)
      revision.current++
      closeDiff()
      setBaseline(undefined)
      releaseFailure()
      tracking.current = false
      reading.current = undefined
      setReport(undefined)
      setInspection(undefined)
      setDrill(undefined)
      setFocused(undefined)
      setProblem(false)
      setGeneration((n) => n + 1)
    })
    const identity = on('guest:identityChanged', () => {
      setTiming(false)
      closeDiff()
      setBaseline(undefined)
      setEditing(false)
      resetFilters()
      setPaused(false)
      setDescending(false)
    })
    return () => {
      clear()
      identity()
    }
  }, [])

  useLayoutEffect(() => {
    if (!active || !requested) return
    useApp.setState({ focusNetworkFailure: false })
    setTiming(false)
    revision.current++
    closeDiff()
    resetFilters()
    locate.current = { url: useSimulator.getState().url }
    setFailure('waiting')
    setDescending(false)
    setPaused(false)
    setGeneration((n) => n + 1)
  }, [active, requested])

  useLayoutEffect(() => {
    if (paused || frozen || !active || blocked) return
    const current = ++revision.current
    let timer: ReturnType<typeof setTimeout>
    let since: number | undefined
    const refresh = async () => {
      try {
        const update = await invoke('network:poll', since)
        if (current !== revision.current) return
        if (update) {
          since = update.revision
          const next = update.report
          setBaseline(update.baseline)
          if (diff && diff.baseline.id !== update.baseline?.id) closeDiff()
          if (locate.current) {
            const target = locate.current
            const row = failedDocument(next.rows, target.url, true)
            if (
              !row ||
              (target.id !== undefined && target.id !== row.id) ||
              useSimulator.getState().url !== target.url
            ) {
              locate.current = undefined
              setFailure('lost')
            } else if (row.state === 'pending') {
              target.id = row.id
            } else {
              releaseFailure()
              setFocused(row.id)
              tracking.current = true
            }
          }
          setReport(next)
        }
        setProblem(false)
      } catch {
        if (current === revision.current) setProblem(true)
      }
      if (current === revision.current) timer = setTimeout(refresh, 750)
    }
    void refresh()
    return () => {
      revision.current++
      clearTimeout(timer)
    }
  }, [active, paused, generation, frozen, blocked])

  const band = anchor ?? interval
  const { scopeRows, navigation, expired, counts, rows, start, span, inChain, invalid } = useMemo(
    () =>
      networkView(
        report,
        query,
        filter,
        descending,
        drill?.firstId,
        band,
        group,
        !!peak?.subset,
        scope
      ),
    [report, query, filter, descending, drill, band, group, peak?.subset, scope]
  )
  const all = report?.rows ?? []
  const multipleScopes = report?.navigations?.[0]?.members.length !== all.length
  const root = navigation ? scopeRows.find((row) => row.id === navigation.id) : undefined
  const { selected, missing } = failure
    ? { selected: undefined, missing: undefined }
    : networkSelection(all, rows, focused)
  const series =
    selected && !frozen
      ? report?.series?.find((group) => group.members.includes(selected.id))
      : undefined
  const crossNavigation = useMemo(() => {
    if (!series || !selected) return false
    const ids = new Set(series.members)
    return all.some((row) => ids.has(row.id) && row.navigation !== selected.navigation)
  }, [all, series, selected])
  const seriesIndex =
    selected && comparison && !inChain ? comparison.group.members.indexOf(selected.id) : -1
  const previous = seriesIndex > 0 ? rows[seriesIndex - 1] : undefined
  const longest = group && !inChain ? rows.find((r) => r.id === group.longest) : undefined
  const timeline = report?.timeline
  const range =
    interval &&
    '+' +
      interval.offsetMs +
      ' – +' +
      (interval.offsetMs + interval.durationMs) +
      ' ms · ' +
      interval.durationMs +
      ' ms'
  const hops = selected?.chain ? networkHops(all, selected.chain.firstId) : []
  const hopList = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const track = hopList.current
    if (!active || !track) return
    const current = track.querySelector<HTMLButtonElement>('[aria-current=step]')
    if (!current) return
    const center = () => {
      track.scrollLeft = current.offsetLeft - (track.clientWidth - current.offsetWidth) / 2
    }
    center()
    const observer = new ResizeObserver(center)
    observer.observe(track)
    return () => observer.disconnect()
  }, [active, selected?.id, selected?.chain?.index, inChain])
  function revealSelection() {
    if (tracking.current)
      list.current
        ?.querySelector('.networkRows [aria-pressed=true]')
        ?.scrollIntoView({ block: 'nearest' })
  }
  useLayoutEffect(() => {
    if (!active || !list.current) return
    const observer = new ResizeObserver(revealSelection)
    observer.observe(list.current)
    return () => observer.disconnect()
  }, [active, showingDiff, timing, showingOrigins])
  // Rows have equal height. Keep the first visible request and the partial
  // offset when newer requests arrive, including after visiting another tab.
  function rememberPosition() {
    const table = list.current
    if (!table || tracking.current) return
    const y = table.scrollTop
    const height = table.querySelector<HTMLElement>('.networkRows button')?.offsetHeight
    const row = height && y > 0 ? rows[Math.floor(y / height)] : undefined
    reading.current = row && height ? { id: row.id, offset: y % height } : undefined
  }
  useLayoutEffect(() => {
    if (!active || !list.current) return
    const position = reading.current
    if (!tracking.current && position) {
      const index = rows.findIndex((row) => row.id === position.id)
      const height = list.current.querySelector<HTMLElement>('.networkRows button')?.offsetHeight
      if (index >= 0 && height) list.current.scrollTop = index * height + position.offset
      else rememberPosition()
    }
    if (returnToOrigins.current) {
      returnToOrigins.current = false
      originsButton.current?.focus({ preventScroll: true })
    }
    if (returnToTiming.current) {
      returnToTiming.current = false
      timingButton.current?.focus({ preventScroll: true })
    }
    if (focusRow.current) {
      // The same table can be scrolled to the end in chronological views.
      // On return, the automatic selection is the first visible result.
      if (!tracking.current && !position && focused === undefined) list.current.scrollTop = 0
      focusRow.current = false
      const row = list.current?.querySelector<HTMLButtonElement>('.networkRows [aria-pressed=true]')
      const search = list.current
        ?.closest('.networkView')
        ?.querySelector<HTMLInputElement>('input[type=search]')
      const target = row ?? search
      target?.focus({ preventScroll: true })
    }
    revealSelection()
  }, [active, selected, rows, inChain, band, showingDiff, timing, showingOrigins, focused])
  useLayoutEffect(() => {
    if (list.current && (!tracking.current || !selected)) list.current.scrollTop = 0
  }, [query, filter, descending, scope, navigation?.id])
  if (!active && !diff && !origins) return null

  const select = (id: number) => {
    releaseFailure()
    reading.current = undefined
    tracking.current = true
    setFocused(id)
  }
  const browse = () => {
    tracking.current = false
  }
  // Freeze this exact report. Capture continues in the main process and the user's
  // manual pause setting survives a peak, overlap or nested redirect.
  function freeze() {
    revision.current++
    // A lower-priority render for an earlier poll may already have been queued.
    // Commit the report that the user actually saw together with this action.
    setReport(report)
  }
  function showOrigins() {
    freeze()
    savedPosition.current = { position: reading.current, tracking: tracking.current }
    setOrigins(true)
  }
  function closeOrigins() {
    setOrigins(false)
    returnToOrigins.current = true
    savedPosition.current = null
  }
  function inspectOrigin(group: OriginGroup) {
    focusRow.current = true
    setInspection({ kind: 'origin', group, restore: focused })
    select(group.firstFailure ?? group.longest ?? group.members[0]!)
  }
  function showPeak(index: number, subset = peak?.subset) {
    releaseFailure()
    const next = (subset ?? peaks)[index]
    if (!next) return
    freeze()
    reading.current = undefined
    tracking.current = true
    focusRow.current = true
    setDrill(undefined)
    setInspection({ kind: 'peak', index, restore: peak ? peak.restore : focused, subset })
    setFocused(selected && atPeak(selected, next) ? selected.id : undefined)
  }
  function showOverlap(row: NetworkEntry) {
    freeze()
    focusRow.current = true
    setInspection({ kind: 'overlap', from: row.id, restore: focused })
    select(row.id)
  }
  function showSeries(row: NetworkEntry, group: NetworkSeries) {
    freeze()
    focusRow.current = true
    setInspection({ kind: 'series', from: row.id, group, restore: focused })
    select(row.id)
  }
  function changeScope(value: NavigationScope, returnToRows = false) {
    // Pin and reset remove their own buttons. Retain the keyboard path
    // through the table so Escape won't dismiss the whole network dialog.
    if (returnToRows || !report?.navigations?.length) focusRow.current = true
    refilter()
    setScope(value)
  }
  function focusRequest(id: number) {
    select(id)
    list.current?.querySelector<HTMLButtonElement>('[data-id="' + id + '"]')?.focus()
  }
  function recover() {
    focusRow.current = true
    if (missing === 'outside' && focused !== undefined) {
      resetFilters()
      select(focused)
    } else if (rows.length) select(rows[0]!.id)
    else resetFilters()
  }
  function back() {
    focusRow.current = true
    const restore = (drill ?? inspection)?.restore
    if (origin && !drill) {
      focusRow.current = false
      setInspection(undefined)
      setFocused(restore)
      reading.current = savedPosition.current?.position
      tracking.current = savedPosition.current?.tracking ?? false
      return
    }
    if (drill) setDrill(undefined)
    else setInspection(undefined)
    reading.current = undefined
    tracking.current = restore !== undefined
    setFocused(restore)
  }
  const jump = (row: NetworkEntry) => {
    if (!row.chain || !selected) return
    focusRow.current = true
    if (!inChain) {
      freeze()
      setDrill({ firstId: row.chain.firstId, restore: focused })
    }
    select(row.id)
  }
  const copy = async (kind: 'row' | 'chain' | 'peak' | 'overlap' | 'series' | 'origin' = 'row') => {
    if (!selected) return
    const group = kind !== 'row' && kind !== 'chain' ? rows : kind === 'chain' ? hops : [selected]
    const lines = group.map((row) => {
      let prefix = kind !== 'row' && kind !== 'chain' ? '+' + row.offsetMs + ' ms · ' : ''
      if (kind === 'overlap' && anchor && row !== anchor)
        prefix += t('network.shared') + ' ' + sharedTime(row, anchor) + ' ms · '
      return prefix + networkSummary(row, (key) => t(`network.${key}`))
    })
    if (group.some((row) => row.earlierRedirect || row.chain?.truncated))
      lines.unshift(t('network.earlierRedirect'))
    if (kind === 'origin' && origin)
      lines.unshift(
        [
          origin.origin,
          t('network.requestCount') + ' ' + rows.length,
          t('network.failed') + ' ' + origin.failed,
          t('network.activeTime') + ' ' + origin.busyMs + ' ms'
        ].join(' · ')
      )
    if (kind === 'series' && comparison)
      lines.unshift(
        t('network.samePath') +
          ' · ' +
          rows.length +
          ' · ' +
          t('network.failed') +
          ' ' +
          comparison.group.failed
      )
    if (kind === 'peak')
      lines.unshift(
        `${t(peak?.subset ? 'netFilter.peak' : 'network.peak')} ${rows.length} · ${range}`
      )
    if (kind === 'overlap' && anchor?.overlap)
      lines.unshift(
        '#' +
          anchor.id +
          ' · ' +
          t('network.concurrent') +
          ' ' +
          anchor.overlap.count +
          ' · ' +
          t('network.shared') +
          ' ' +
          anchor.overlap.sharedMs +
          ' ms'
      )
    try {
      await invoke('app:copyText', lines.join('\n'))
      useApp.getState().showToast(t(copiedMessages[kind]))
    } catch {
      useApp.getState().showToast(t('preview.copyFailed'))
    }
  }
  const diffView = diff && (
    <NetworkComparisonView
      key={diff.baseline.id}
      data={diff}
      loading={diffBusy}
      hidden={!active || !!sample}
      refresh={() => void changeBaseline('compare')}
      discard={() => void changeBaseline('discard')}
      close={() => {
        focusRow.current = true
        closeDiff()
      }}
      locate={(selectedSample) => {
        setSample(selectedSample)
        resetFilters()
        focusRow.current = true
        select(selectedSample.row.id)
      }}
    />
  )
  const originView = origins && report && (
    <NetworkOrigins
      report={report}
      hidden={!active || !showingOrigins}
      open={inspectOrigin}
      close={closeOrigins}
    />
  )
  if (showingDiff || showingOrigins || !active)
    return (
      <>
        {diffView}
        {originView}
      </>
    )
  if (timing)
    return (
      <>
        {diffView}
        <PageTimingView
          blocked={blocked}
          back={() => {
            returnToTiming.current = true
            setTiming(false)
          }}
        />
      </>
    )
  function resumeComparison() {
    revision.current++
    setSample(undefined)
  }
  const content = (
    <section
      className="networkView"
      aria-label={t('network.title')}
      data-source={report?.source}
      data-escape-scope={frozen || !!sample || builder || !!query || scope !== 'all' || undefined}
      onKeyDown={(event) => {
        if (
          (frozen || sample || builder || query || scope !== 'all') &&
          !editing &&
          event.key === 'Escape' &&
          !event.nativeEvent.isComposing &&
          event.keyCode !== 229
        ) {
          event.preventDefault()
          event.stopPropagation()
          if (frozen) back()
          else if (builder) {
            setBuilder(false)
            builderButton.current?.focus()
          } else if (scope !== 'all' && !(query && event.target instanceof HTMLInputElement))
            changeScope('all', true)
          else if (query) changeQuery('')
          else resumeComparison()
        }
      }}
    >
      {modal && !editing && <NetworkPreparation />}
      {editing && <NetworkLimitsEditor close={() => setEditing(false)} />}
      <div className="networkActions">
        {frozen ? (
          <>
            <button type="button" className="networkBack" onClick={back}>
              ←{' '}
              {t(
                inChain && inspection
                  ? inspectionActions[inspection.kind].back
                  : origin
                    ? 'network.originsBack'
                    : 'network.back'
              )}
            </button>
            <span className="peakFrozen">{t('network.peakSnapshot')}</span>
            {!inChain && inspection && (
              <button
                type="button"
                className={inspectionActions[inspection.kind].className}
                title={t('network.copyHint')}
                onClick={() => void copy(inspection.kind)}
              >
                {t(inspectionActions[inspection.kind].copy)}
              </button>
            )}
          </>
        ) : (
          <>
            <input
              type="search"
              aria-label={t('network.find')}
              placeholder={t('network.find')}
              value={query}
              aria-invalid={!!invalid}
              onChange={(e) => changeQuery(e.target.value)}
              autoComplete="off"
              spellCheck={false}
            />
            <select
              aria-label={t('network.simulate')}
              title={t('network.scope')}
              disabled={unavailable || !!pending || editing}
              value={mode}
              data-network={needsReset ? 'error' : limits ? 'custom' : profile}
              onChange={(event) => {
                if (event.target.value === 'custom') editor()
                else void simulatorActions.setNetworkProfile(event.target.value as NetworkProfile)
              }}
            >
              {needsReset && (
                <option value="error" disabled>
                  {t('network.resetNeeded')}
                </option>
              )}
              {networkProfiles.map((key) => (
                <option key={key} value={key}>
                  {t(`network.profile.${key}` as const)}
                </option>
              ))}
              <option value="custom">
                {t(mode === 'custom' ? 'limits.active' : 'limits.title')}
                {mode === 'custom' ? '' : '…'}
              </option>
            </select>
            <button
              className="btn"
              type="button"
              aria-pressed={paused}
              onClick={() => {
                if (!paused) freeze()
                setPaused(!paused)
              }}
              title={paused ? t('network.paused') : t('network.pause')}
            >
              {t(paused ? 'network.resume' : 'network.pause')}
            </button>
          </>
        )}
        <button
          type="button"
          disabled={!all.length && !baseline}
          className="btn networkClear"
          aria-label={t(baseline ? 'comparison.clear' : 'network.clear')}
          title={t(baseline ? 'comparison.clear' : 'network.clear')}
          onClick={() =>
            void invoke('network:clear').catch(() =>
              useApp.getState().showToast(t('network.clearFailed'))
            )
          }
        >
          <TrashIcon aria-hidden />
        </button>
      </div>
      <div className="networkTabs" role="group" aria-label={t('network.title')}>
        {inChain && drill ? (
          <span>
            {t('network.chain')} · {rows.length}
          </span>
        ) : group ? (
          <div className="seriesSummary">
            {comparison && (
              <button
                type="button"
                className="seriesOriginal"
                onClick={() => focusRequest(comparison.from)}
              >
                {t('network.anchor')} #{comparison.from}
              </button>
            )}
            <b className={origin ? 'originName' : undefined}>
              {origin?.origin ?? t('network.samePath')} · {rows.length}
            </b>
            {group.firstFailure !== undefined && (
              <button
                type="button"
                className="seriesFailed"
                title={t('network.firstFailure')}
                onClick={() => focusRequest(group.firstFailure!)}
              >
                {t('network.failed')} {group.failed} · #{group.firstFailure}
              </button>
            )}
            {longest && (
              <button
                type="button"
                className="seriesLongest"
                title={t('network.longestHint')}
                onClick={() => focusRequest(longest.id)}
              >
                {t('network.longest')} {elapsed(longest.durationMs)} · #{longest.id}
              </button>
            )}
          </div>
        ) : anchor?.overlap ? (
          <div className="overlapSummary" data-anchor={anchor.id}>
            <button
              type="button"
              title={anchor.method + ' ' + anchor.origin + anchor.path}
              onClick={() => {
                focusRequest(anchor.id)
              }}
            >
              {t('network.anchor')} #{anchor.id}
            </button>
            <b>
              {t('network.concurrent')} {anchor.overlap.count}
            </b>
            <span>
              {t('network.shared')} {elapsed(anchor.overlap.sharedMs)} /{' '}
              {elapsed(anchor.durationMs)}
            </span>
          </div>
        ) : peak && interval ? (
          <div className="peakIntervals">
            <b>
              {t(peak.subset ? 'netFilter.peak' : 'network.peak')} {rows.length}
            </b>
            {peaks.length > 1 && (
              <>
                <button
                  type="button"
                  aria-label={t('network.peakPrevious')}
                  disabled={!peak.index}
                  onClick={() => showPeak(peak.index - 1)}
                >
                  ‹
                </button>
                <select
                  aria-label={t('network.peakRange')}
                  value={peak.index}
                  onChange={(e) => showPeak(Number(e.target.value))}
                >
                  {peaks.map((_, i) => (
                    <option key={i} value={i}>
                      {i + 1} / {peaks.length}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  aria-label={t('network.peakNext')}
                  disabled={peak.index + 1 === peaks.length}
                  onClick={() => showPeak(peak.index + 1)}
                >
                  ›
                </button>
              </>
            )}
            <time aria-live="polite">{range}</time>
          </div>
        ) : (
          viewFilters.map((f) => (
            <button
              key={f}
              type="button"
              data-filter={f}
              aria-pressed={filter === f}
              onClick={() => {
                if (f === filter) return
                refilter()
                setFilter(f)
              }}
            >
              {t(f === 'redirect' ? 'network.redirectFilter' : (`network.${f}` as const))}{' '}
              <span>{counts[f]}</span>
            </button>
          ))
        )}
        {!frozen && (
          <>
            <NavigationFilter
              rows={all}
              groups={report?.navigations}
              scope={scope}
              expired={expired}
              change={changeScope}
            />
            <button
              type="button"
              ref={builderButton}
              className="netToggle"
              aria-expanded={builder}
              onClick={() => setBuilder(!builder)}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <path d="M2 4h12M4.5 8h7M7 12h2" />
              </svg>
              {t('netFilter.title')}
            </button>
            {focused !== undefined && !sample && (
              <button type="button" className="netFollow" onClick={follow}>
                {t(descending ? 'netFilter.followFirst' : 'netFilter.follow')}
              </button>
            )}
          </>
        )}
      </div>
      {!frozen && scope !== 'all' && (
        <div className="networkLoadBar" title={t('netLoad.hint')}>
          {navigation && <strong>#{navigation.id}</strong>}
          <span title={root && root.origin + root.path + (root.pathTruncated ? '…' : '')}>
            {expired
              ? t('netLoad.gone')
              : scope === 0
                ? t('netLoad.unassigned')
                : !navigation
                  ? t('netLoad.wait')
                  : root
                    ? new Date(root.startMs).toTimeString().slice(0, 8) +
                      ' · ' +
                      readablePath(root.path) +
                      (root.pathTruncated ? '…' : '') +
                      ' · ' +
                      root.origin
                    : t('netLoad.partial')}
          </span>
          {navigation?.firstFailure !== undefined && !query.trim() && filter === 'all' && (
            <button
              type="button"
              className="networkLoadFailure"
              onClick={() => focusRequest(navigation.firstFailure!)}
            >
              {t('netLoad.failure')} #{navigation.firstFailure}
            </button>
          )}
          <button
            type="button"
            className="networkLoadReset"
            onClick={() => changeScope('all', true)}
          >
            {t('netLoad.reset')}
          </button>
        </div>
      )}
      {!frozen && builder && (
        <NetworkBuilder rows={scopeRows} query={query} change={changeQuery} clear={clearFilters} />
      )}
      {!frozen && (
        <div className="networkOverview">
          <span className="networkMode" role="status">
            {pending
              ? t('network.applying')
              : needsReset
                ? t('network.resetHint')
                : limits
                  ? networkLimitLabel(limits)
                  : t(`network.detail.${profile}` as const)}
          </span>
          {limits && !needsReset && !editing && (
            <button
              className="changeLimits"
              type="button"
              disabled={!!pending || unavailable}
              onClick={editor}
            >
              {t('limits.edit')}
            </button>
          )}
          {paused && <span className="networkPaused">{t('network.paused')}</span>}
          {sample && !editing && (
            <span className="networkBaseline diffVisit">
              <button type="button" className="diffOpen diffReturn" onClick={resumeComparison}>
                ← {t('comparison.return')}
              </button>
              <span>
                {t('comparison.snapshot')} · {t(`comparison.${sample.side}`)} #{sample.row.id} ·{' '}
                {sample.row.error ?? sample.row.status ?? t(`network.${sample.row.state}`)} ·{' '}
                {elapsed(sample.row.durationMs)}
              </span>
            </span>
          )}
          {!sample && !paused && !editing && (
            <span className="networkBaseline">
              <button
                type="button"
                className="timingOpen"
                ref={timingButton}
                disabled={unavailable || diffBusy}
                onClick={() => setTiming(true)}
              >
                {t('timing.title')}
              </button>
              {baseline ? (
                <>
                  <span>
                    {t('comparison.first')} {baseline.count}
                  </span>
                  <button
                    type="button"
                    className="diffOpen"
                    disabled={diffBusy}
                    onClick={() => void changeBaseline('compare')}
                  >
                    {t('comparison.compare')}
                  </button>
                  <button
                    type="button"
                    className="diffDiscard"
                    onClick={() => void changeBaseline('discard')}
                  >
                    {t('comparison.stop')}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="diffMark"
                  disabled={diffBusy || !all.length}
                  onClick={() => void changeBaseline('mark')}
                  title={t('comparison.markHint')}
                >
                  {t('comparison.mark')}
                </button>
              )}
            </span>
          )}
        </div>
      )}
      <div
        className="networkTable"
        ref={list}
        onScroll={rememberPosition}
        onWheel={browse}
        onTouchStart={browse}
        onPointerDown={browse}
      >
        <div className="networkLine networkHeader">
          <span>#</span>
          <span>{t('network.method')}</span>
          <span>{t('network.address')}</span>
          <span>{t('network.type')}</span>
          <span>{t('network.status')}</span>
          <button
            type="button"
            aria-pressed={descending && !frozen}
            disabled={frozen}
            onClick={() => {
              refilter()
              setDescending(!descending)
            }}
          >
            {t('network.duration')} {frozen ? '' : descending ? '↓' : '↕'}
          </button>
          <span className="waterfallHead" title={t('network.timelineHint')}>
            {t('network.timeline')} <small>{elapsed(span)}</small>
          </span>
        </div>
        <div className="networkRows">
          {rows.map((row, index) => (
            <button
              type="button"
              className="networkLine"
              key={row.id}
              data-state={row.state}
              aria-pressed={selected?.id === row.id}
              data-id={row.id}
              data-navigation={row.navigation}
              data-anchor={
                (!inChain && (row === anchor || row.id === comparison?.from)) || undefined
              }
              tabIndex={selected ? (selected.id === row.id ? 0 : -1) : index === 0 ? 0 : -1}
              onClick={() => select(row.id)}
              onKeyDown={(event) => {
                if (peak && !inChain && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
                  event.preventDefault()
                  showPeak(peak.index + (event.key === 'ArrowLeft' ? -1 : 1))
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
                          ? rows.length - 1
                          : null
                if (target === null) return
                event.preventDefault()
                const next = rows[target]
                if (next) {
                  select(next.id)
                  list.current
                    ?.querySelector<HTMLButtonElement>('[data-id="' + next.id + '"]')
                    ?.focus()
                }
              }}
            >
              <span>{row.id}</span>
              <span>{row.method}</span>
              <span className="networkAddress" title={row.origin + row.path}>
                <span>
                  {readablePath(row.path)}
                  {row.pathTruncated && '…'}
                </span>
                <small>
                  <b>{row.method} · </b>
                  {row.navigation !== undefined && multipleScopes && (
                    <em className="networkLoadTag">#{row.navigation} · </em>
                  )}
                  {row.origin}
                </small>
              </span>
              <span>{row.type}</span>
              <span title={row.error ?? undefined}>
                {row.error
                  ? t(`network.${row.state}` as const)
                  : (row.status ?? t(`network.${row.state}` as const))}
              </span>
              <span className="networkDuration" data-slow={row.slow}>
                {elapsed(row.durationMs)}
              </span>
              <span
                className="waterfall"
                data-slow={row.slow}
                data-cache={row.cached}
                title={[
                  '+' + elapsed(row.offsetMs) + ' · ' + elapsed(row.durationMs),
                  ...(anchor && !inChain && anchor !== row
                    ? [t('network.shared') + ' ' + sharedTime(row, anchor) + ' ms']
                    : []),
                  ...networkPhases(row).map((p) => t(`network.${p.label}`) + ' ' + p.ms + ' ms')
                ].join('\n')}
              >
                {band && !inChain && (
                  <span
                    className="networkPeakBand"
                    aria-hidden
                    style={{
                      left: (100 * (band.offsetMs - start)) / Math.max(1, span) + '%',
                      width: (100 * band.durationMs) / Math.max(1, span) + '%'
                    }}
                  />
                )}
                <i
                  style={{
                    left:
                      'min(100% - 3px, ' +
                      (100 * (row.offsetMs - start)) / Math.max(1, span) +
                      '%)',
                    width: (100 * row.durationMs) / Math.max(1, span) + '%'
                  }}
                >
                  {row.state === 'complete' && <PhaseBar row={row} />}
                </i>
              </span>
            </button>
          ))}
          {!rows.length && (
            <div className="networkEmpty">
              {expired
                ? t('netLoad.gone')
                : invalid
                  ? t('netFilter.invalid').replace('{field}', invalid)
                  : problem && !paused
                    ? t('network.unavailable')
                    : !report && !paused
                      ? t('network.loading')
                      : all.length
                        ? t('network.noMatch')
                        : t(paused ? 'network.wait' : 'network.empty')}
              {filtered && !expired && (
                <button
                  className="btn"
                  type="button"
                  onClick={() => {
                    focusRow.current = true
                    clearFilters()
                  }}
                >
                  {t('network.noMatches')}
                </button>
              )}
            </div>
          )}
        </div>
      </div>
      {filtered && !frozen && !!all.length && !invalid && (
        <SelectionTotals
          rows={rows}
          total={all.length}
          active={active && !blocked && !editing}
          inspect={(windows) => {
            const match = selected ? windows.findIndex((w) => atPeak(selected, w)) : -1
            showPeak(Math.max(match, 0), windows)
          }}
        />
      )}
      {timeline && !!all.length && !origin && (
        <div className="networkTotals" title={t('network.timelineHint')}>
          <span>
            {t('network.all')} <b>{all.length}</b>{' '}
            {!frozen && !sample && !editing && (
              <button
                type="button"
                className="networkOriginsOpen"
                ref={originsButton}
                title={t('network.openOrigins')}
                disabled={diffBusy || !!failure}
                onClick={showOrigins}
              >
                {t('network.origins')} <span aria-hidden>›</span>
              </button>
            )}
          </span>
          <span>
            {t('network.span')} <b>{elapsed(timeline.spanMs)}</b>
          </span>
          <span title={t('network.busyHint')}>
            {t('network.busy')} <b>{elapsed(timeline.busyMs)}</b>
          </span>
          {peaks.length && !frozen ? (
            <button
              type="button"
              className="networkPeakOpen"
              title={t('network.openPeak')}
              onClick={() =>
                showPeak(
                  selected
                    ? Math.max(
                        0,
                        peaks.findIndex((p) => atPeak(selected, p))
                      )
                    : 0
                )
              }
            >
              {t('network.peak')} <b>{timeline.peak}</b> <span aria-hidden>›</span>
            </button>
          ) : (
            <span>
              {t('network.peak')} <b>{timeline.peak || '—'}</b>
            </span>
          )}
        </div>
      )}
      {failure && (
        <div className="networkMissing" role="status" data-reason={failure}>
          <span>{t(failure === 'lost' ? 'comparison.lost' : 'comparison.waiting')}</span>
          <button className="btn" type="button" onClick={releaseFailure}>
            {t('comparison.follow')}
          </button>
        </div>
      )}
      {missing && (
        <div className="networkMissing" role="status" data-reason={missing}>
          <span>
            #{focused} · {t(missing === 'expired' ? 'network.expired' : 'network.outside')}
          </span>
          <button className="btn" type="button" onClick={recover}>
            {t(
              missing === 'outside'
                ? 'network.locate'
                : rows.length
                  ? 'network.first'
                  : 'network.noMatches'
            )}
          </button>
        </div>
      )}
      {selected && (
        <div className="networkDetail" key={selected.id}>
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
            {!frozen && selected.navigation !== undefined && scope !== selected.navigation && (
              <button
                className="networkLoadPin"
                type="button"
                title={t('netLoad.hint')}
                onClick={() => changeScope(selected.navigation!, true)}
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
            <ActivityLink source="network" id={selected.id} at={selected.startMs} />
            {selected.cached && <span>{t('network.cache')}</span>}
            {selected.profile && (
              <span className="networkRecordedProfile">
                {selected.custom
                  ? networkLimitLabel(selected.custom)
                  : t(`network.profile.${selected.profile}` as const)}
              </span>
            )}
          </div>
          {series && (
            <button
              type="button"
              className="networkSeriesOpen"
              title={t('network.seriesHint')}
              onClick={() => showSeries(selected, series)}
            >
              {t('network.samePath')} {series.members.length}
              {crossNavigation && <span className="networkCross"> · {t('netLoad.cross')}</span>}
              {series.failed > 0 && (
                <>
                  {' '}
                  · {t('network.failed')} {series.failed}
                </>
              )}{' '}
              <span aria-hidden>›</span>
            </button>
          )}
          {comparison && seriesIndex >= 0 && (
            <p className="networkPair seriesGap">
              {seriesIndex + 1} / {rows.length}
              {previous && (
                <>
                  {' '}
                  · {t('network.gap')} {elapsed(selected.offsetMs - previous.offsetMs)}
                </>
              )}
            </p>
          )}
          {!frozen && selected.overlap && (
            <button
              type="button"
              className="networkOverlapOpen"
              title={t('network.overlapHint')}
              onClick={() => showOverlap(selected)}
            >
              {t('network.concurrent')} {selected.overlap.count} · {t('network.shared')}{' '}
              {elapsed(selected.overlap.sharedMs)} <span aria-hidden>›</span>
            </button>
          )}
          {anchor && !inChain && anchor !== selected && (
            <p className="networkPair">
              {t('network.sharedWith').replace('{id}', String(anchor.id))}{' '}
              {elapsed(sharedTime(selected, anchor))}
            </p>
          )}
          {selected.earlierRedirect && (
            <p className="networkLostHop">{t('network.earlierRedirect')}</p>
          )}
          {selected.chain && (
            <section className="networkChain" aria-label={t('network.chain')}>
              <header>
                <button
                  type="button"
                  className="chainSummary"
                  onClick={() => jump(selected)}
                  title={t('network.chainHint')}
                  disabled={inChain}
                >
                  {t('network.chain')} · {selected.chain.index + 1}/{selected.chain.count}
                  {selected.chain.spanMs !== undefined && ' · ' + elapsed(selected.chain.spanMs)}
                </button>
                <button
                  type="button"
                  className="copyChain"
                  onClick={() => void copy('chain')}
                  title={t('network.copyHint')}
                >
                  {t('network.copyChain')}
                </button>
              </header>
              <div ref={hopList} className="networkHops">
                {hops.map((row, i) => {
                  const status = row.error
                    ? t(`network.${row.state}` as const)
                    : (row.status ?? t(`network.${row.state}` as const))
                  const title =
                    '#' +
                    row.id +
                    ' · ' +
                    row.method +
                    ' ' +
                    row.origin +
                    row.path +
                    ' · ' +
                    (row.error ?? status)
                  return (
                    <button
                      key={row.id}
                      type="button"
                      data-hop={row.id}
                      data-state={row.state}
                      title={title}
                      aria-label={title}
                      aria-current={selected.id === row.id ? 'step' : undefined}
                      onClick={() => jump(row)}
                    >
                      {i > 0 && <span aria-hidden>→</span>}
                      <b>
                        #{row.id} · {status}
                      </b>
                    </button>
                  )
                })}
              </div>
              {selected.chain.truncated && <small>{t('network.truncated')}</small>}
            </section>
          )}
          {selected.state === 'redirect' &&
            (!selected.chain || selected.chain.index === selected.chain.count - 1) && (
              <p>{t('network.noNext')}</p>
            )}
          <PhaseDetail row={selected} />
          {selected.issue && <p>{t(`network.issue.${selected.issue}` as const)}</p>}
        </div>
      )}
      <p className="networkHint">
        {!!report?.omitted && (
          <span className="networkOmitted" title={t('network.hint')}>
            {t('network.omitted')
              .replace('{kept}', String(all.length))
              .replace('{count}', String(report.omitted))}
          </span>
        )}
        {origin && !inChain ? (
          t('network.originDetail')
        ) : comparison && !inChain ? (
          t('network.seriesHint')
        ) : anchor && !inChain ? (
          t('network.overlapHint')
        ) : peak && !inChain ? (
          t('network.peakHint')
        ) : problem && !paused && all.length ? (
          t('network.unavailable')
        ) : (
          <span className="networkPolicy">{t('network.hint')}</span>
        )}
      </p>
    </section>
  )
  return (
    <>
      {diffView}
      {originView}
      {content}
    </>
  )
}
