import type { NetworkAnalysisRow, NetworkPeak, NetworkReport } from './network'
import type { OriginSample } from './network-origins'

export interface SelectionStats {
  timeline: NetworkReport['timeline']
  peaks: NetworkPeak[]
  failed: number
  pending: number
  complete: number
  medianMs: number | null
  p95Ms: number | null
}
export interface SelectionReport {
  source: NetworkReport['source']
  stats: SelectionStats
}

// Only the main process asks for per-row overlaps on a newly created log.
// A panel selection must never overwrite the overlaps in the source report.
export function requestTimeline(samples: readonly OriginSample[], annotate?: NetworkAnalysisRow[]) {
  const points: [offset: number, delta: number][] = []
  const timeline = { spanMs: 0, busyMs: 0, peak: 0 }
  const peaks: NetworkPeak[] = []
  let first = Infinity
  for (const { offsetMs, durationMs } of samples) {
    const end = offsetMs + durationMs
    if (!Number.isSafeInteger(end)) throw Error('invalid request timing')
    first = Math.min(first, offsetMs)
    timeline.spanMs = Math.max(timeline.spanMs, end)
    if (durationMs) points.push([offsetMs, 1], [end, -1])
  }
  if (samples.length) timeline.spanMs -= first
  // Process endings before starts at a shared boundary. Concurrent time
  // counts once and idle gaps do not contribute to network activity.
  // Only retain endpoint totals. Members are resolved locally if a row is opened.
  const starts = new Map<number, { ended: number; sharedMs: number }>()
  const ends = new Map<number, { started: number; sharedMs: number }>()
  let started = 0
  let ended = 0
  let sharedMs = 0
  let active = 0
  let last = 0
  points.sort(([a, x], [b, y]) => a - b || x - y)
  for (const [offset, delta] of points) {
    // Count only positive spans between distinct timestamps. Several
    // requests can start or finish at the same millisecond.
    if (active && offset > last) {
      timeline.busyMs += offset - last
      if (active > 1) sharedMs += offset - last
      if (active > timeline.peak) {
        timeline.peak = active
        peaks.length = 0
      }
      if (active > 1 && active === timeline.peak) {
        peaks.push({ offsetMs: last, durationMs: offset - last })
      }
    }
    if (delta > 0) {
      starts.set(offset, { ended, sharedMs })
      started++
    } else {
      ends.set(offset, { started, sharedMs })
      ended++
    }
    active += delta
    last = offset
  }
  for (const row of annotate ?? []) {
    if (!row.durationMs) continue
    const start = starts.get(row.offsetMs)!
    const end = ends.get(row.offsetMs + row.durationMs)!
    const count = end.started - start.ended - 1
    if (count > 0) row.overlap = { count, sharedMs: end.sharedMs - start.sharedMs }
  }
  return { timeline, peaks }
}

export function selectionStats(rows: readonly OriginSample[]): SelectionStats {
  const completed = rows
    .filter((row) => row.state === 'complete')
    .map((row) => row.durationMs)
    .sort((a, b) => a - b)
  const n = completed.length
  const lo = completed[Math.floor((n - 1) / 2)] ?? 0
  const hi = completed[Math.floor(n / 2)] ?? 0
  return {
    ...requestTimeline(rows),
    failed: rows.filter((row) => row.state === 'failed').length,
    pending: rows.filter((row) => row.state === 'pending').length,
    complete: n,
    medianMs: n ? lo + Math.ceil((hi - lo) / 2) : null,
    p95Ms: completed[Math.ceil((n * 95) / 100) - 1] ?? null
  }
}
