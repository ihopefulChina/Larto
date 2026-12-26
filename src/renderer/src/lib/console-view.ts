import type { ConsoleGroup, ConsoleLevel, ConsoleLine, ConsoleReport } from '@shared/page-console'

export function logLocation(row: ConsoleLine) {
  return row.source + (row.source && row.line > 0 ? ':' + row.line : '')
}

export type ConsoleScope = 'current' | 'all' | number

export function matchesLog(row: ConsoleLine, needle: string) {
  return (
    row.message.toLowerCase().includes(needle) || logLocation(row).toLowerCase().includes(needle)
  )
}

interface LogView {
  grouped: boolean
  scope: ConsoleScope
  currentDoc: number
  filter: ConsoleLevel | 'all'
  query: string
  selected: number | undefined
  anchor: number | undefined
}

// IDs survive a refresh or eviction at the head of the buffer. Group indices
// are only valid for the snapshot that supplied them.
export function consoleView(report: ConsoleReport | undefined, options: LogView) {
  const { grouped, scope, currentDoc, filter, selected, anchor } = options
  const rows = report?.rows ?? []
  // The latest status can be newer than a paused (or still pending) snapshot.
  const loads =
    report?.loads.map((load) => {
      const { document, ts } = rows[load.first]!
      return { ...load, document, ts }
    }) ?? []
  const target = scope === 'current' ? currentDoc : scope
  const load = loads.find((entry) => entry.document === target)
  const missingLoad = typeof scope === 'number' && !!report && !load
  const included = (row: ConsoleLine) => target === 'all' || row.document === target
  const context =
    anchor === undefined ? undefined : rows.find((r) => r.id === anchor && included(r))
  // Counts describe the selected load before filtering. Dropped text cannot
  // be searched, and a context drill-down always shows just one load.
  const omitted = context
    ? loads.find((entry) => entry.document === context.document)?.omitted
    : scope === 'all'
      ? report?.omitted
      : load?.omitted
  const needle = context ? '' : options.query.trim().toLowerCase()
  const matches = { verbose: 0, info: 0, warning: 0, error: 0 }
  const counts =
    needle || context ? matches : ((scope === 'all' ? report?.all : load?.counts) ?? matches)
  const groups: ConsoleGroup[] =
    grouped && !context
      ? (report?.groups ?? [])
      : rows.map((_, i) => ({ first: i, last: i, count: 1 })).reverse()
  let hasLogs = false
  const items = groups.flatMap(({ first, last, count, members }) => {
    const latest = rows[last]!
    if (context ? latest.document !== context.document : !included(latest)) return []
    hasLogs = true
    if (needle && !matchesLog(latest, needle)) return []
    if (counts === matches) matches[latest.level] += count
    if (!context && filter !== 'all' && filter !== latest.level) return []
    const occurrences = members?.map((i) => rows[i]!) ?? [latest]
    const index = selected === undefined ? -1 : occurrences.findIndex((r) => r.id === selected)
    const position = index >= 0 ? index : occurrences.length - 1
    return [{ key: rows[first]!.id, row: occurrences[position]!, occurrences, position }]
  })
  // Only follow the newest visible row until the user explicitly chooses one.
  const focus = selected === undefined ? items[0] : items.find((item) => item.row.id === selected)
  const hidden = selected !== undefined && !focus ? rows.find((r) => r.id === selected) : undefined
  const expired = !!report && selected !== undefined && !focus && !hidden
  // Navigate individual occurrences in time order, even inside collapsed groups.
  // Full reads from older hosts do not include the optional error index.
  const errors =
    !context && (filter === 'all' || filter === 'error')
      ? (
          report?.errorRows?.map((i) => rows[i]!) ?? rows.filter((row) => row.level === 'error')
        ).filter((row) => included(row) && (!needle || matchesLog(row, needle)))
      : []
  const firstError = errors[0]
  const errorIndex = errors.findIndex((row) => row.id === focus?.row.id)
  const previousError = focus && errors.findLast((row) => row.id < focus.row.id)
  const nextError = focus && errors.find((row) => row.id > focus.row.id)
  const total = counts.info + counts.verbose + counts.warning + counts.error
  return {
    items,
    omitted,
    focus,
    counts,
    total,
    hasLogs,
    context,
    expired,
    hidden,
    loads,
    missingLoad,
    errors,
    errorIndex,
    previousError,
    nextError,
    firstError
  }
}
