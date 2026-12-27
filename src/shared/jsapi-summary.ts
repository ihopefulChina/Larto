import type { TraceState } from './jsapi-diagnostics'

// Positions refer to this filtered snapshot in newest-first order.
export interface CallSample {
  group: number
  state: TraceState
  durationMs: number | null
  callback: boolean
}

export interface CallGroup {
  members: number[]
  failed: number
  pending: number
  interrupted: number
  callbacks: number
  timed: number
  medianMs: number | null
  p95Ms: number | null
  longest: number | null
}

export interface CallSummary {
  groups: CallGroup[]
  source: 'Rust' | 'TypeScript'
}

export function summarizeCalls(calls: readonly CallSample[]): CallGroup[] {
  const groups: CallGroup[] = []
  for (const [index, call] of calls.entries()) {
    if (call.group === groups.length)
      groups.push({
        members: [],
        failed: 0,
        pending: 0,
        interrupted: 0,
        callbacks: 0,
        timed: 0,
        medianMs: null,
        p95Ms: null,
        longest: null
      })
    const group = groups[call.group]!
    group.members.push(index)
    if (call.state !== 'ok') group[call.state]++
    if (call.callback) group.callbacks++
    if (
      call.durationMs !== null &&
      (group.longest === null || call.durationMs > calls[group.longest]!.durationMs!)
    )
      group.longest = index
  }
  for (const group of groups) {
    const times = group.members
      .map((i) => calls[i]!)
      .filter((c) => c.state === 'ok' && c.durationMs !== null)
      .map((c) => c.durationMs!)
      .sort((a, b) => a - b)
    const n = times.length
    if (!n) continue
    const lo = times[Math.floor((n - 1) / 2)]!
    const hi = times[Math.floor(n / 2)]!
    group.timed = n
    group.medianMs = lo + Math.ceil((hi - lo) / 2)
    group.p95Ms = times[Math.ceil((n * 95) / 100) - 1]!
  }
  return groups
}
