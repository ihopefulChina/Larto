import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { JSAPI_TRACE_LIMIT, traceStates } from '@shared/jsapi-diagnostics'
import { summarizeCalls, type CallSummary, type CallGroup } from '@shared/jsapi-summary'
import type { RustSidecarClient } from './rust-sidecar'

const batch = z
  .array(
    z
      .strictObject({
        group: z.number().int().nonnegative(),
        state: z.enum(traceStates),
        durationMs: z.number().int().nonnegative().nullable(),
        callback: z.boolean()
      })
      .refine(
        (c) => c.state === 'ok' || c.state === 'failed' || (c.durationMs === null && !c.callback)
      )
  )
  .max(JSAPI_TRACE_LIMIT)
  .refine((calls) => {
    let next = 0
    for (const { group } of calls) {
      if (group > next) return false
      if (group === next) next++
    }
    return true
  })

export async function readCallSummary(
  input: unknown,
  client?: Pick<RustSidecarClient, 'request'>
): Promise<CallSummary> {
  const calls = batch.parse(input)
  const expected = summarizeCalls(calls)
  if (client) {
    try {
      const groups = await client.request<CallGroup[]>('jsapi.summary', { calls })
      if (isDeepStrictEqual(groups, expected)) return { groups, source: 'Rust' }
    } catch {
      // An older sidecar can still serve the regular JSAPI diagnostics.
    }
  }
  return { groups: expected, source: 'TypeScript' }
}
