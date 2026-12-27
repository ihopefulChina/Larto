export const activitySources = ['console', 'network', 'jsapi'] as const
export type ActivitySource = (typeof activitySources)[number]
export interface ActivitySample {
  source: ActivitySource
  offsetMs: number
  durationMs: number
  problem: boolean
}
export interface ActivityWindow {
  radiusMs: number
  rows: number[]
  problems: number[]
  counts: number[]
}

export interface ActivityPlan {
  windows: ActivityWindow[]
  crossing: number[]
}

export type ActivityReport = ActivityPlan & { source: 'Rust' | 'TypeScript' }

// Ties keep their input order. A point on a boundary is visible, but a span
// touching the reference time at either end does not cross it.
export function planActivity(events: readonly ActivitySample[]): ActivityPlan {
  const order = events.map((_, i) => i).sort((a, b) => events[a]!.offsetMs - events[b]!.offsetMs)
  const crossing = order.filter((i) => {
    const { offsetMs, durationMs } = events[i]!
    return offsetMs < 0 && offsetMs + durationMs > 0
  })
  const windows = [500, 2000, 10000].map((radiusMs) => {
    const rows = order.filter((i) => {
      const { offsetMs, durationMs } = events[i]!
      return offsetMs <= radiusMs && offsetMs + durationMs >= -radiusMs
    })
    const problems = rows.filter((i) => events[i]!.problem)
    const counts = activitySources.map(
      (source) => rows.filter((i) => events[i]!.source === source).length
    )
    return { radiusMs, rows, problems, counts }
  })
  return { windows, crossing }
}

/** Indices are scoped to the current filter. It may hide the reference row. */
export interface ActivitySelection {
  events: ActivitySample[]
  selected: number
  reference: number | null
}
export interface ActivitySummary {
  keyRows: number[]
  counts: number[]
  problems: number
  crossing: number
}
export type ActivitySummaryReport = ActivitySummary & { source: ActivityReport['source'] }

export function summarizeActivity({
  events,
  selected,
  reference
}: ActivitySelection): ActivitySummary {
  const limit = 16
  const keep = new Set([0, events.length - 1])
  for (const index of [selected, reference]) {
    if (index === null) continue
    for (let i = Math.max(0, index - 1); i <= Math.min(index + 1, events.length - 1); i++)
      keep.add(i)
  }
  const counts = activitySources.map((source) => {
    let count = 0
    let first: number | undefined
    let last: number | undefined
    let longest: number | undefined
    events.forEach((row, i) => {
      if (row.source !== source) return
      count++
      if (row.problem) {
        first ??= i
        last = i
      }
      if (row.durationMs > (longest === undefined ? 0 : events[longest]!.durationMs)) longest = i
    })
    for (const i of [first, last, longest]) if (i !== undefined) keep.add(i)
    return count
  })
  const distance = ({ offsetMs, durationMs }: ActivitySample) =>
    Math.max(0, offsetMs, -(offsetMs + durationMs))
  if (keep.size < limit) {
    const rest = events
      .map((_, i) => i)
      .filter((i) => !keep.has(i))
      .sort(
        (a, b) =>
          Number(events[b]!.problem) - Number(events[a]!.problem) ||
          distance(events[a]!) - distance(events[b]!)
      )
    for (const i of rest.slice(0, limit - keep.size)) keep.add(i)
  }
  return {
    keyRows: [...keep].sort((a, b) => a - b),
    counts,
    problems: events.filter((row) => row.problem).length,
    crossing: events.filter((row) => row.offsetMs < 0 && row.offsetMs + row.durationMs > 0).length
  }
}
