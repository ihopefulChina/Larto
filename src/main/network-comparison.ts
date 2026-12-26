import { isDeepStrictEqual } from 'node:util'
import type {
  NetworkComparison,
  NetworkDifference,
  NetworkEntry,
  NetworkSampleStats
} from '@shared/network'
import type { RustSidecarClient } from './rust-sidecar'

type Sample = Pick<NetworkEntry, 'state' | 'durationMs' | 'cached'>
function stats(rows: Sample[]): NetworkSampleStats {
  const successes: number[] = []
  const result: NetworkSampleStats = {
    total: rows.length,
    failed: 0,
    pending: 0,
    cancelled: 0,
    redirects: 0,
    cached: 0,
    medianMs: null,
    medianAt: []
  }
  for (const [index, { state, cached }] of rows.entries()) {
    if (cached) result.cached++
    if (state === 'complete') successes.push(index)
    else if (state === 'redirect') result.redirects++
    else result[state]++
  }
  if (successes.length) {
    successes.sort((a, b) => rows[a]!.durationMs - rows[b]!.durationMs || a - b)
    const center = Math.floor(successes.length / 2)
    result.medianAt = successes.slice(Math.floor((successes.length - 1) / 2), center + 1)
    const lo = rows[result.medianAt[0]!]!.durationMs
    const hi = rows[result.medianAt.at(-1)!]!.durationMs
    result.medianMs = lo + Math.ceil((hi - lo) / 2)
  }
  return result
}

function sample({ state, durationMs, cached }: NetworkEntry): Sample {
  return { state, durationMs, cached }
}

export async function compareNetwork(
  first: NetworkEntry[],
  second: NetworkEntry[],
  client?: Pick<RustSidecarClient, 'request'>
): Promise<Pick<NetworkComparison, 'groups' | 'source' | 'skipped'>> {
  const byPath = new Map<
    string,
    Pick<NetworkComparison['groups'][number], 'method' | 'origin' | 'path' | 'first' | 'second'>
  >()
  let skipped = 0
  // The host retains actual requests for local inspection. Only send the two
  // lists of anonymous measurements per group, never a site or even a row ID.
  for (const side of ['first', 'second'] as const) {
    for (const row of side === 'first' ? first : second) {
      const { method, origin, path } = row
      if (row.pathTruncated || method === 'OTHER') {
        skipped++
        continue
      }
      const key = method + ' ' + origin + path
      let group = byPath.get(key)
      if (!group) {
        group = { method, origin, path, first: [], second: [] }
        byPath.set(key, group)
      }
      group[side].push(row)
    }
  }
  const details = [...byPath.values()]
  const groups = details.map(({ first, second }) => ({
    before: first.map(sample),
    after: second.map(sample)
  }))
  let values = groups.map(({ before: a, after: b }) => {
    const before = stats(a),
      after = stats(b)
    const deltaMs =
      before.medianMs === null || after.medianMs === null ? null : after.medianMs - before.medianMs
    const filters: NetworkDifference['filters'] = []
    if (after.failed > before.failed) filters.push('errors')
    if (deltaMs !== null && deltaMs > 0) filters.push('slower')
    if (!before.total) filters.push('added')
    if (!after.total) filters.push('absent')
    return { before, after, deltaMs, filters, rank: 0 }
  })
  const priority = (v: NetworkDifference) => Math.max(0, v.after.failed - v.before.failed)
  values
    .toSorted((a, b) => priority(b) - priority(a) || (b.deltaMs ?? 0) - (a.deltaMs ?? 0))
    .forEach((v, rank) => {
      v.rank = rank
    })
  let source: NetworkComparison['source'] = 'TypeScript'
  if (client) {
    try {
      const response = await client.request<NetworkDifference[]>('network.compare', { groups })
      if (isDeepStrictEqual(response, values)) {
        values = response
        source = 'Rust'
      }
    } catch {
      // Older sidecars can still handle network.analyze. Never replay a request.
    }
  }
  return {
    source,
    skipped,
    groups: details.map((group, index) => ({ ...group, ...values[index]! }))
  }
}
