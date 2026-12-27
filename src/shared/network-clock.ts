import type { NetworkBaseline, NetworkReport, NetworkPeak } from './network'
import type { SelectionStats } from './network-selection'
import type { OriginSample } from './network-origins'

// The analyzer numbers observations in capture order. Panel rows are reversed.
// Positions are tied to one snapshot, never to Chromium request IDs.
export interface NetworkClock {
  atMs: number
  pending: number[]
  chainRows: number[]
  extendPeak: boolean
}

export interface NetworkCursor {
  revision: number
  atMs?: number
}

export interface NetworkFrame {
  revision: number
  report: NetworkReport
  baseline?: NetworkBaseline
  clock?: NetworkClock
  /** Panel only. How far its running rows have moved since the last full sample. */
  advancedMs?: number
}

export type NetworkRefresh = NetworkFrame | { revision: number; nowMs: number }

export function networkCursor(frame: NetworkFrame | undefined): NetworkCursor | undefined {
  if (!frame) return
  return { revision: frame.revision, ...(frame.clock && { atMs: frame.clock.atMs }) }
}

function extendTimeline(timeline: NetworkReport['timeline'], delta: number) {
  return { ...timeline, busyMs: timeline.busyMs + delta, spanMs: timeline.spanMs + delta }
}

function extendLast(peaks: NetworkPeak[], delta: number) {
  const last = peaks.at(-1)!
  return peaks.with(-1, { ...last, durationMs: last.durationMs + delta })
}

// Filter by the current duration first, then project those matches at the last
// full sample. An unchanged set of matches only needs one network.selection.
export function selectionSample(rows: readonly OriginSample[], advancedMs: number) {
  return rows.map(({ offsetMs, durationMs, state }) => ({
    offsetMs,
    state,
    durationMs: state === 'pending' ? durationMs - advancedMs : durationMs
  }))
}

export function advanceSelection(stats: SelectionStats, advancedMs: number): SelectionStats {
  if (!advancedMs || !stats.pending) return stats
  return {
    ...stats,
    timeline: extendTimeline(stats.timeline, advancedMs),
    peaks:
      stats.pending > 1 && stats.pending === stats.timeline.peak
        ? extendLast(stats.peaks, advancedMs)
        : stats.peaks
  }
}

// A tick is valid only while the original endpoints and the set of active
// requests are unchanged. Copy just the running rows and their redirect hops.
// Frozen comparisons, inspected peaks and other panels retain their own times.
export function advanceNetwork(
  frame: NetworkFrame | undefined,
  update: NetworkRefresh
): NetworkFrame | undefined {
  if ('report' in update) return update
  if (!frame?.clock || update.revision !== frame.revision) return
  const { report, clock } = frame
  const { pending, chainRows, atMs, extendPeak } = clock
  const delta = update.nowMs - atMs
  if (
    !Number.isSafeInteger(update.nowMs) ||
    delta < 0 ||
    !pending.length ||
    pending.length !== report.summary.pending
  )
    return
  if (!delta) return frame

  const rows = report.rows.slice()
  const summary = { ...report.summary }
  const timeline = extendTimeline(report.timeline, delta)
  for (const position of pending) {
    const i = rows.length - 1 - position
    const old = rows[i]
    if (!old || old.state !== 'pending' || old.startMs + old.durationMs !== atMs) return
    const row = { ...old, durationMs: old.durationMs + delta }
    rows[i] = row
    if (!row.slow && row.durationMs >= 1000) {
      row.slow = true
      summary.slow++
    }
    if (row.phases) {
      const phases = { ...row.phases }
      row.phases = phases
      if (phases.receiveMs === undefined) phases.waitMs += delta
      else phases.receiveMs += delta
    }
    if (pending.length > 1) {
      if (!row.overlap) return
      row.overlap = { ...row.overlap, sharedMs: row.overlap.sharedMs + delta }
    }
  }
  for (const position of chainRows) {
    const i = rows.length - 1 - position
    const row = rows[i]
    if (row?.chain?.spanMs === undefined) return
    rows[i] = { ...row, chain: { ...row.chain, spanMs: row.chain.spanMs + delta } }
  }
  const next = { ...report, rows, summary, timeline }
  if (extendPeak) {
    const { peaks } = report
    if (!peaks) return
    const last = peaks.at(-1)
    if (!last || last.offsetMs + last.durationMs !== report.timeline.spanMs) return
    next.peaks = extendLast(peaks, delta)
  }
  return {
    ...frame,
    report: next,
    clock: { ...clock, atMs: update.nowMs },
    advancedMs: (frame.advancedMs ?? 0) + delta
  }
}
