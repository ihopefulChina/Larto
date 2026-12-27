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

type TraceIndex = Pick<
  TraceReport,
  'byFilter' | 'accessReview' | 'callbackNotes' | 'byCode' | 'byHttp'
>

const plainCode = /^-?\d+$/
const field = /^(code|status-code):(.*)$/i

export function traceQuery(query: string, origin?: CatalogFocus) {
  if (origin && !query.includes(' ')) return { text: query, conditions: [] }
  const value = query.trim()
  if (plainCode.test(value)) return { text: '', conditions: [{ key: 'byCode' as const, value }] }
  const conditions: { key: 'byCode' | 'byHttp'; value: string }[] = []
  const text = value
    .replace(/\S+/g, (token) => {
      const match = field.exec(token)
      if (!match) return token
      conditions.push({
        key: match[1]!.toLowerCase() === 'code' ? 'byCode' : 'byHttp',
        value: match[2]!
      })
      return ''
    })
    .trim()
  return { text, conditions }
}

function matchCodes(
  conditions: ReturnType<typeof traceQuery>['conditions'],
  report: TraceIndex | undefined
) {
  if (!conditions.length) return
  const indices = new Set<number[]>()
  for (const { key, value } of conditions) {
    const code = Number(value)
    const positions = Number.isSafeInteger(code) && String(code) === value && report?.[key]?.[code]
    if (!positions) return new Set<number>()
    indices.add(positions)
    if (indices.size > 2) return new Set<number>()
  }
  // Two different codes of the same kind cannot match one record.
  const [first, second] = indices
  const selected = new Set(first)
  return second ? new Set(second.filter((i) => selected.has(i))) : selected
}

export interface CodeChoice {
  code: number
  count: number
}

function choices(
  index: Record<number, number[]> | undefined,
  accepts: (i: number) => boolean
): CodeChoice[] {
  return Object.entries(index ?? {})
    .map(([key, positions]) => ({
      code: Number(key),
      count: positions.filter(accepts).length
    }))
    .filter((item) => item.count > 0)
    .sort((a, b) => a.code - b.code)
}

/** Positions are valid only for this snapshot. Keep text, IDs and document
 * boundaries in the shell. Search never causes another diagnostics RPC. */
export function traceView(
  rows: TraceRow[],
  report: TraceIndex | undefined,
  entries: MethodEntry[],
  { query, filter, origin, selected, context }: Options
) {
  const { text, conditions } = context ? { text: '', conditions: [] } : traceQuery(query, origin)
  const positions = matchCodes(conditions, report)
  const needle = text.trim().toLowerCase()
  const sdk = sdkTarget(entries, needle)
  const contact = contactTarget(entries, needle)
  const access = new Set(accessTargets(entries, needle).map((row) => row.method))
  const events = matchingEvents(entries, needle)
  const textMatches = rows.map((row) => {
    if (context) return row.load === context.load
    // Registration and dispatch can share the same bridge name. Catalog
    // links refer to just one of them, even after switching categories.
    if (origin === 'event') return !!row.event && row.method === text
    if (origin === 'method')
      return !row.event && (sdk ? matchesSdkTrace(sdk, row) : row.method === text)
    if (!needle) return true
    if (access.size) return !row.event && access.has(row.method)
    if (row.event) return events.has(row.event.name)
    return (
      matchesSdkTrace(sdk, row) ||
      row.method === contact ||
      row.method.toLowerCase().includes(needle)
    )
  })
  // Picking a code replaces only the numeric condition. Count options in
  // the same method, event and category scope that the new query will use.
  const scope =
    filter === 'all'
      ? undefined
      : new Set(
          filter === 'callbacks' ? report?.callbackNotes?.map(([i]) => i) : report?.byFilter[filter]
        )
  const accepts = (i: number) => !!textMatches[i] && (!scope || scope.has(i))
  const codes = context ? [] : choices(report?.byCode, accepts)
  const http = context ? [] : choices(report?.byHttp, accepts)
  const matches = positions ? textMatches.map((match, i) => match && positions.has(i)) : textMatches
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
  return { groups, visible, chosen, expired, hidden, codes, http }
}
