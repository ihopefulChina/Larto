import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import {
  activitySources,
  planActivity,
  summarizeActivity,
  type ActivitySummary,
  type ActivitySummaryReport,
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

const selection = z
  .strictObject({
    events: batch,
    selected: z.number().int().nonnegative(),
    reference: z.number().int().nonnegative().nullable()
  })
  .refine(({ events, selected, reference }) => {
    if (
      selected >= events.length ||
      events.some((row, i) => i > 0 && row.offsetMs < events[i - 1]!.offsetMs)
    )
      return false
    if (reference === null) return true
    const row = events[reference]
    return !!row && (row.offsetMs === 0 || row.offsetMs + row.durationMs === 0)
  })

export async function readActivitySummary(
  input: unknown,
  client?: Pick<RustSidecarClient, 'request'>
): Promise<ActivitySummaryReport> {
  const request = selection.parse(input)
  const expected = summarizeActivity(request)
  if (client) {
    try {
      const result = await client.request<ActivitySummary>('activity.summary', request)
      if (isDeepStrictEqual(result, expected)) return { ...result, source: 'Rust' }
    } catch {
      // An older sidecar may support the timeline but not the selected summary.
    }
  }
  return { ...expected, source: 'TypeScript' }
}
