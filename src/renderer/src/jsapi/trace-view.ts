import { matchingEvents, matchesSdkTrace, sdkTarget, type MethodEntry } from '@shared/jsapi-catalog'
import { type TraceFilter, type TraceReport } from '@shared/jsapi-diagnostics'
import { accessTargets, contactTarget } from './method-search'
import type { TraceRow } from './trace'

export const simulated = (row: TraceRow) =>
  !!row.access && row.route === 'fixed' && row.state === 'ok'
export function traceStatus(row: TraceRow) {
  if (simulated(row)) return 'access.mocked'
  if (row.event && row.state === 'ok') return 'trace.sent'
  return `trace.state.${row.state}` as const
}

export type CatalogFocus = 'method' | 'event'
export interface TraceContext {
  // The row that opened this view can leave the ring before the selected row.
  load: number
  mode: 'all' | 'auth' | 'access'
}
interface Options {
  filter: TraceFilter | 'callbacks'
  query: string
  origin: CatalogFocus | undefined
  selected: number | undefined
  context: TraceContext | undefined
}

/** Positions are valid only for this snapshot. Keep text, IDs and document
 * boundaries in the shell. Search never causes another diagnostics RPC. */
export function traceView(
  rows: TraceRow[],
  report: Pick<TraceReport, 'byFilter' | 'accessReview' | 'callbackNotes'> | undefined,
  entries: MethodEntry[],
  { query, filter, origin, selected, context }: Options
) {
  const needle = query.trim().toLowerCase()
  const sdk = sdkTarget(entries, needle)
  const contact = contactTarget(entries, needle)
  const access = new Set(accessTargets(entries, needle).map((row) => row.method))
  const events = matchingEvents(entries, needle)
  const matches = rows.map((row) => {
    if (context) return row.load === context.load
    // Registration and dispatch can share the same bridge name. Catalog
    // links refer to just one of them, even after switching categories.
    if (origin === 'event') return !!row.event && row.method === query
    if (origin === 'method')
      return !row.event && (sdk ? matchesSdkTrace(sdk, row) : row.method === query)
    if (access.size) return !row.event && access.has(row.method)
    if (row.event) return events.has(row.event.name) || String(row.errorCode ?? '').includes(needle)
    return (
      !needle ||
      matchesSdkTrace(sdk, row) ||
      row.method === contact ||
      row.method.toLowerCase().includes(needle) ||
      String(row.errorCode ?? '').includes(needle)
    )
  })
  const group = (key: Exclude<TraceFilter, 'all'>) =>
    (report?.byFilter[key] ?? []).filter((i) => matches[i]).map((i) => rows[i]!)
  const groups = {
    all: rows.filter((_, i) => matches[i]),
    access: (report?.accessReview ?? []).filter((i) => matches[i]).map((i) => rows[i]!),
    failed: group('failed'),
    callbacks: (report?.callbackNotes ?? []).filter(([i]) => matches[i]).map(([i]) => rows[i]!),
    auth: group('auth'),
    mocked: group('mocked'),
    pages: group('pages'),
    events: group('events')
  }
  const visible = context ? groups[context.mode] : groups[filter].slice().reverse()
  const pinned =
    selected === undefined
      ? undefined
      : (context ? groups.all : rows).find((row) => row.id === selected)
  const expired = selected !== undefined && !pinned
  const hidden = !expired && pinned && !visible.includes(pinned) ? pinned : undefined
  const chosen = expired || hidden ? undefined : (pinned ?? visible[0])
  return { groups, visible, chosen, expired, hidden }
}
