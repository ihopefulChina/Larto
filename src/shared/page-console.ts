export const CONSOLE_LIMIT = 500
export type ConsoleLevel = 'verbose' | 'info' | 'warning' | 'error'

/** Preserve the flat, chronological get_console contract. */
export interface ConsoleEntry {
  ts: number
  level: ConsoleLevel
  message: string
  source: string
  line: number
}
export interface ConsoleLine extends ConsoleEntry {
  id: number
  document: number
}
export interface ConsoleStatus {
  size: number
  revision: number
  epoch: number
  document: number
  errors: number
  /** Monotonic since clear, including lines later evicted by either limit. */
  received: number
  receivedErrors: number
}
export interface ConsoleGroup {
  first: number
  last: number
  count: number
  /** Chronological indices into this snapshot. Omitted for single entries. */
  members?: number[]
}
export interface ConsoleTotals {
  total: number
  errors: number
}
export interface ConsoleLoad {
  /** Earlier entries from this page load that have left the buffer. */
  omitted?: ConsoleTotals
  first: number
  last: number
  counts: Record<ConsoleLevel, number>
  firstError: number | null
}
export interface ConsoleAnalysis {
  /** Entries evicted across all loads since the last clear. */
  omitted?: ConsoleTotals
  /** Indexes into chronological rows before searches or grouping. */
  errorRows?: number[]
  all: Record<ConsoleLevel, number>
  current: Record<ConsoleLevel, number>
  groups: ConsoleGroup[]
  /** Non-empty loads in chronological order, relative to this snapshot only. */
  loads: ConsoleLoad[]
}
export interface ConsoleReport extends ConsoleStatus, ConsoleAnalysis {
  rows: ConsoleLine[]
  source: 'Rust' | 'TypeScript'
}
export interface ConsoleCursor {
  epoch: number
  lastId: number
}
/** Analysis always describes the full snapshot. Only new text crosses IPC. */
export interface ConsoleChanges extends ConsoleReport {
  reuse?: { firstId: number; lastId: number; count: number }
}

export function mergeConsoleChanges(
  previous: ConsoleReport | undefined,
  update: ConsoleChanges
): ConsoleReport | undefined {
  const { reuse, ...report } = update
  if (!reuse) return report.size === report.rows.length ? report : undefined
  if (
    !previous ||
    report.epoch !== previous.epoch ||
    reuse.count > previous.rows.length ||
    reuse.count < 1 ||
    reuse.count + report.rows.length !== report.size
  )
    return
  const kept = previous.rows.slice(-reuse.count)
  if (kept[0]?.id !== reuse.firstId || kept.at(-1)?.id !== reuse.lastId) return
  return { ...report, rows: kept.concat(report.rows) }
}
