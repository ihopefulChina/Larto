import {
  filterNetwork,
  networkFilters,
  networkLimitLabel,
  type NetworkEntry,
  type NetworkPeak,
  type NetworkSeries,
  type NetworkReport
} from '@shared/network'

export const viewFilters = [...networkFilters, 'cached', 'redirect'] as const
export type ViewFilter = (typeof viewFilters)[number]

/** The sweep splits at every change of membership, including simultaneous handoffs. */
export function atPeak(row: NetworkEntry, peak: NetworkPeak) {
  return (
    row.offsetMs <= peak.offsetMs &&
    row.offsetMs + row.durationMs >= peak.offsetMs + peak.durationMs
  )
}

// Touching endpoints and zero-length requests have no measured overlap.
export function sharedTime(a: NetworkEntry, b: NetworkEntry) {
  const start = Math.max(a.offsetMs, b.offsetMs)
  const end = Math.min(a.offsetMs + a.durationMs, b.offsetMs + b.durationMs)
  return Math.max(0, end - start)
}

// An explicit choice survives refresh. Never transfer its details or copy action
// to another request when it ends, leaves a filter or drops out of the buffer.
export function networkSelection(all: NetworkEntry[], rows: NetworkEntry[], id?: number) {
  const selected = id === undefined ? rows[0] : rows.find((row) => row.id === id)
  const missing =
    id === undefined || selected
      ? undefined
      : all.some((row) => row.id === id)
        ? ('outside' as const)
        : ('expired' as const)
  return { selected, missing }
}

/** Text and paths stay in the local panel. Never send a search to the analyzer. */
export function networkView(
  report: NetworkReport | undefined,
  query: string,
  filter: ViewFilter,
  descending: boolean,
  firstId?: number,
  band?: NetworkPeak | NetworkEntry,
  series?: NetworkSeries
) {
  const needle = query.trim().toLowerCase()
  const byId = /^#\d+$/.test(needle)
  const matches = (report?.rows ?? []).filter(
    (r) =>
      !needle ||
      (byId
        ? r.id === Number(needle.slice(1))
        : [r.method, r.origin + r.path, r.type, r.status, r.error, r.state]
            .join(' ')
            .toLowerCase()
            .includes(needle))
  )
  const redirects = matches.filter((r) => r.state === 'redirect' || r.chain || r.earlierRedirect)
  const counts = {
    all: matches.length,
    failed: filterNetwork(matches, 'failed').length,
    slow: filterNetwork(matches, 'slow').length,
    pending: filterNetwork(matches, 'pending').length,
    xhr: filterNetwork(matches, 'xhr').length,
    redirect: redirects.length,
    cached: matches.filter((r) => r.cached).length
  }
  // Inspect a chain in request order even from a failed-only or ID search.
  // Keep the user's filters and sort intact for the return trip.
  const chain = firstId === undefined ? [] : networkHops(report?.rows ?? [], firstId)
  const inChain = chain.length > 0
  // A peak requires full coverage. A request comparison accepts partial intersections.
  const indexed = series && new Map(report?.rows.map((r) => [r.id, r]))
  const rows = inChain
    ? chain
    : series && indexed
      ? series.members.map((id) => indexed.get(id)).filter((r) => r !== undefined)
      : band
        ? (report?.rows ?? [])
            .filter((r) => ('id' in band ? sharedTime(r, band) > 0 : atPeak(r, band)))
            .sort((a, b) => a.offsetMs - b.offsetMs || a.id - b.id)
        : filter === 'redirect'
          ? redirects
          : filter === 'cached'
            ? matches.filter((r) => r.cached)
            : filterNetwork(matches, filter)
  if (descending && !inChain && !band && !series) rows.sort((a, b) => b.durationMs - a.durationMs)
  // Zoom in on filtered rows without changing the original offsets in the detail pane.
  const start = rows.length ? Math.min(...rows.map((r) => r.offsetMs)) : 0
  const span =
    !inChain && !band && !series && !needle && filter === 'all'
      ? (report?.timeline.spanMs ?? 0)
      : Math.max(0, ...rows.map((r) => r.offsetMs + r.durationMs - start))
  return { counts, rows, start, span, inChain }
}

export function networkHops(rows: NetworkEntry[], firstId: number) {
  return rows
    .filter((r) => r.chain?.firstId === firstId)
    .sort((a, b) => a.chain!.index - b.chain!.index)
}

type Phase = {
  kind: 'prepare' | 'wait' | 'receive'
  label: 'beforeSend' | 'waiting' | 'receiving' | 'toRedirect' | 'afterSend'
  ms: number
}

/** Keep missing response events distinct from a measured zero, including in copied text. */
export function networkPhases({ phases, state }: NetworkEntry): Phase[] {
  if (!phases) return []
  const { prepareMs, waitMs, receiveMs } = phases
  const waiting = receiveMs !== undefined || state === 'pending'
  const parts: Phase[] = [
    { kind: 'prepare', label: 'beforeSend', ms: prepareMs },
    {
      kind: 'wait',
      label: waiting ? 'waiting' : state === 'redirect' ? 'toRedirect' : 'afterSend',
      ms: waitMs
    }
  ]
  if (receiveMs !== undefined) parts.push({ kind: 'receive', label: 'receiving', ms: receiveMs })
  return parts
}

export function networkSummary(
  entry: NetworkEntry,
  label: (key: Phase['label']) => string = (key) => key
): string {
  const { id, method, origin, status, error, state, durationMs, cached, profile } = entry
  return [
    '#' + id,
    method,
    origin,
    status,
    error ?? state,
    durationMs + ' ms',
    ...networkPhases(entry).map((p) => label(p.label) + ' ' + p.ms + ' ms'),
    cached ? 'cached' : null,
    entry.custom ? networkLimitLabel(entry.custom) : profile
  ]
    .filter((v) => v != null)
    .join(' · ')
}

export function failedDocument(rows: NetworkEntry[], current: string, includePending = false) {
  const url = URL.parse(current)
  if (!url) return
  const latest = rows.find((r) => r.type === 'mainFrame')
  return latest?.origin === url.origin &&
    !latest.pathTruncated &&
    latest.path === url.pathname &&
    (latest.state === 'failed' || (includePending && latest.state === 'pending'))
    ? latest
    : undefined
}
