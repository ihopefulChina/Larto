import type { NetworkEntry } from './network'

export type OriginSample = Pick<NetworkEntry, 'state' | 'offsetMs' | 'durationMs'>
export interface OriginStats {
  failed: number
  pending: number
  busyMs: number
  /** Positions within one chronological group, never request IDs. */
  firstFailure?: number
  longest?: number
}
export interface OriginReport {
  source: 'Rust' | 'TypeScript'
  stats: OriginStats[]
}

// Keep exact URL.origin keys and the mapping to display IDs inside the panel.
// Different ports, protocols and redirects with a shared path must stay distinct.
export function groupOrigins(rows: NetworkEntry[]) {
  const groups = new Map<string, NetworkEntry[]>()
  for (const row of rows) {
    const group = groups.get(row.origin)
    if (group) group.push(row)
    else groups.set(row.origin, [row])
  }
  return Array.from(groups, ([origin, group]) => {
    group.sort((a, b) => a.offsetMs - b.offsetMs || a.id - b.id)
    const members = group.map((row) => row.id)
    const samples = group.map(({ offsetMs, durationMs, state }) => ({
      offsetMs,
      durationMs,
      state
    }))
    return { origin, members, samples }
  })
}

export function originStats(rows: OriginSample[]): OriginStats {
  const result: OriginStats = { busyMs: 0, failed: 0, pending: 0 }
  let through = 0
  for (const [i, row] of rows.entries()) {
    const end = row.offsetMs + row.durationMs
    if (!Number.isSafeInteger(end) || (i > 0 && row.offsetMs < rows[i - 1]!.offsetMs))
      throw new Error('invalid origin timing')
    // Merge overlapping intervals. Time already spent waiting or lost to a
    // cancellation counts as activity but is not a completed duration.
    result.busyMs += Math.max(0, end - Math.max(through, row.offsetMs))
    through = Math.max(through, end)
    if (row.state === 'failed') {
      result.failed++
      result.firstFailure ??= i
    }
    if (row.state === 'pending') result.pending++
    if (row.state === 'pending' || row.state === 'cancelled') continue
    if (result.longest === undefined || row.durationMs > rows[result.longest]!.durationMs)
      result.longest = i
  }
  return result
}
