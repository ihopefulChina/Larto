import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { NETWORK_LIMIT } from '@shared/network'
import {
  selectionStats,
  type SelectionReport,
  type SelectionStats
} from '@shared/network-selection'
import { originStats, type OriginReport, type OriginStats } from '@shared/network-origins'
import type { RustSidecarClient } from './rust-sidecar'

const sample = z.strictObject({
  offsetMs: z.number().int().nonnegative(),
  durationMs: z.number().int().nonnegative(),
  state: z.enum(['pending', 'cancelled', 'failed', 'redirect', 'complete'])
})
const batch = z
  .array(z.array(sample).min(1).max(NETWORK_LIMIT))
  .max(NETWORK_LIMIT)
  .refine((groups) => groups.reduce((sum, group) => sum + group.length, 0) <= NETWORK_LIMIT)

export async function analyzeOrigins(
  input: unknown,
  client?: Pick<RustSidecarClient, 'request'>
): Promise<OriginReport> {
  const groups = batch.parse(input)
  const stats = groups.map(originStats)
  if (client) {
    try {
      const reply = await client.request<OriginStats[]>('network.origins', { groups })
      if (isDeepStrictEqual(reply, stats)) return { stats: reply, source: 'Rust' }
    } catch {
      // This optional operation must not affect ordinary network.analyze calls.
    }
  }
  return { stats, source: 'TypeScript' }
}

export async function analyzeSelection(
  input: unknown,
  client?: Pick<RustSidecarClient, 'request'>
): Promise<SelectionReport> {
  const rows = z.array(sample).max(NETWORK_LIMIT).parse(input)
  const stats = selectionStats(rows)
  if (client) {
    try {
      const reply = await client.request<SelectionStats>('network.selection', { rows })
      if (isDeepStrictEqual(reply, stats)) return { stats: reply, source: 'Rust' }
    } catch {
      // Older sidecars still serve the global timeline.
    }
  }
  return { stats, source: 'TypeScript' }
}
