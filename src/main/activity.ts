import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import {
  activitySources,
  planActivity,
  type ActivityReport,
  type ActivityPlan
} from '@shared/activity'
import { JSAPI_TRACE_LIMIT } from '@shared/jsapi-diagnostics'
import { NETWORK_LIMIT } from '@shared/network'
import { CONSOLE_LIMIT } from '@shared/page-console'
import type { RustSidecarClient } from './rust-sidecar'

const limits = { jsapi: JSAPI_TRACE_LIMIT, network: NETWORK_LIMIT, console: CONSOLE_LIMIT }
const batch = z
  .array(
    z
      .strictObject({
        source: z.enum(activitySources),
        offsetMs: z.number().int(),
        durationMs: z.number().int().nonnegative(),
        problem: z.boolean()
      })
      .refine(
        (e) =>
          Number.isSafeInteger(e.offsetMs + e.durationMs) &&
          (e.source !== 'console' || e.durationMs === 0)
      )
  )
  .max(CONSOLE_LIMIT + NETWORK_LIMIT + JSAPI_TRACE_LIMIT)
  .refine((events) => {
    const remaining = { ...limits }
    return events.every(({ source }) => --remaining[source] >= 0)
  })

export async function analyzeActivity(
  input: unknown,
  client?: Pick<RustSidecarClient, 'request'>
): Promise<ActivityReport> {
  const events = batch.parse(input)
  const expected = planActivity(events)
  if (client) {
    try {
      const result = await client.request<ActivityPlan>('activity.timeline', { events })
      if (isDeepStrictEqual(result, expected)) return { ...result, source: 'Rust' }
    } catch {
      // Existing diagnostic panels remain available with older sidecars.
    }
  }
  return { ...expected, source: 'TypeScript' }
}
