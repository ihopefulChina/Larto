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
