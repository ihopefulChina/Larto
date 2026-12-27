import { expect, it, vi } from 'vitest'
import { readCallSummary } from '../src/main/jsapi-summary'
import { RustSidecarClient } from '../src/main/rust-sidecar'
import { summarizeCalls, type CallSample } from '../src/shared/jsapi-summary'
import { captureCalls, orderedGroups } from '../src/renderer/src/jsapi/call-summary'
import { JsapiTrace, type TraceRow } from '../src/renderer/src/jsapi/trace'

function row(id: number, patch: Partial<TraceRow> = {}): TraceRow {
  return {
    id,
    time: 1000,
    method: 'private_call',
    load: 32,
    state: 'ok',
    current: true,
    route: 'shell',
    errorCode: null,
    durationMs: 0,
    ...patch
  }
}
const batch = captureCalls([
  row(83, { state: 'failed', durationMs: 90, callbackIssue: 'exception' }),
  row(82, { state: 'failed', route: 'event', durationMs: null }),
  row(81, { state: 'ok', route: 'page' }),
  row(79, { route: 'rule', ruleNumber: 12, ruleRevision: 2319, durationMs: null }),
  row(75, { state: 'pending', durationMs: null }),
  row(72, { durationMs: 90, callbackIssue: 'sameName' }),
  row(71, { durationMs: 3 }),
  row(65, { state: 'interrupted', load: 31, current: false, durationMs: 203 })
])
it('keeps exact position in filtered order, separates callbacks, skips events and page notices', () => {
  expect(batch.excluded).toBe(2)
  expect(batch.rows.map((r) => r.id)).toEqual([83, 79, 75, 72, 71, 65])
  expect(batch.calls.map((c) => c.group)).toEqual([0, 1, 0, 0, 0, 2])
  const groups = summarizeCalls(batch.calls)
  expect(groups[0]).toEqual({
    members: [0, 2, 3, 4],
    failed: 1,
    callbacks: 2,
    pending: 1,
    interrupted: 0,
    timed: 2,
    medianMs: 47,
    p95Ms: 90,
    longest: 0
  })
  expect(batch.rows[groups[0]!.longest!]!.id).toBe(83)
  expect(groups[1]).toMatchObject({ timed: 0, medianMs: null, p95Ms: null, longest: null })
  expect(groups[2]).toMatchObject({ interrupted: 1, failed: 0, timed: 0, longest: null })
})
it('excludes page notices intercepted by rules but keeps API registration calls', () => {
  const result = captureCalls([
    row(4, { route: 'pageRule', method: 'pageshow' }),
    row(3, { route: 'rule', method: 'visibilitychange' }),
    row(2, { route: 'pageRule', method: 'updateMeta' }),
    row(1, { route: 'rule', method: 'onNetworkStatusChange' })
  ])
  expect(result.rows.map((item) => item.id)).toEqual([1])
  expect(result.excluded).toBe(3)
})
it('distinguishes replacements of a page rule at the same position', () => {
  const log = new JsapiTrace()
  for (const pageRuleRevision of [1, 2, 2]) {
    log.rule({
      kind: 'ruleHit',
      documentId: 'current',
      method: 'getNetworkType',
      ruleNumber: 1,
      pageRule: true,
      pageRuleRevision,
      ok: pageRuleRevision === 1,
      errorCode: pageRuleRevision === 1 ? null : 104
    })
  }
  const { calls } = captureCalls(log.read().toReversed())
  expect(calls.map((call) => call.group)).toEqual([0, 0, 1])
  expect(summarizeCalls(calls).map((group) => group.failed)).toEqual([2, 0])
})
it('keeps stable SDK conditions, mock revisions and ambiguous prefixes apart', () => {
  const toast = { method: 'showToast' }
  const motion = { method: 'enableAccelerometer' }
  const rule = { route: 'rule', ruleNumber: 2, durationMs: null } as const
  const long = { method: 'x'.repeat(120) }
  const { calls } = captureCalls([
    row(11, toast),
    row(10, { ...toast, loading: true }),
    row(9, { ...motion, acceleration: 'start' }),
    row(8, { ...motion, acceleration: 'stop' }),
    row(7, { ...rule, ruleRevision: 1 }),
    row(6, { ...rule, ruleRevision: 2 }),
    row(5, { ...rule, ruleRevision: 2 }),
    row(4, long),
    row(3, long),
    row(2, toast),
    row(1, { ...rule, route: 'pageRule' })
  ])
  expect(calls.map((c) => c.group)).toEqual([0, 1, 2, 3, 4, 5, 5, 6, 7, 0, 8])
})
it('orders ties by recency and sorts a measured zero ahead of missing times', () => {
  const input = captureCalls([
    row(5, { route: 'fixed', durationMs: null }),
    row(4),
    row(3, { route: 'main', state: 'failed', durationMs: 30 }),
    row(2)
  ])
  const groups = summarizeCalls(input.calls)
  expect(orderedGroups(groups, input, 'failed')).toEqual([groups[2], groups[0], groups[1]])
  expect(orderedGroups(groups, input, 'duration')).toEqual([groups[2], groups[1], groups[0]])
  expect(orderedGroups(groups, input, 'count')).toEqual([groups[1], groups[0], groups[2]])
  expect(orderedGroups(groups, input, 'recent')).toEqual(groups)
  expect(groups[1]).toMatchObject({ timed: 2, medianMs: 0, p95Ms: 0, longest: 1 })
})
it('sends no raw labels, document IDs, timestamps or rule fields and validates the entire reply', async () => {
  const groups = summarizeCalls(batch.calls)
  const request = vi.fn().mockResolvedValue(groups)
  expect(await readCallSummary(batch.calls, { request })).toEqual({ source: 'Rust', groups })
  expect(request).toHaveBeenCalledWith('jsapi.summary', { calls: batch.calls })
  for (const call of request.mock.calls[0]![1].calls)
    expect(Object.keys(call).sort()).toEqual(['callback', 'durationMs', 'group', 'state'])
  const local = { source: 'TypeScript', groups }
  expect(await readCallSummary(batch.calls)).toEqual(local)
  for (const bad of [
    undefined,
    {},
    groups.slice(1),
    groups.toReversed(),
    [{ ...groups[0], longest: 3 }, ...groups.slice(1)]
  ]) {
    request.mockResolvedValueOnce(bad)
    expect(await readCallSummary(batch.calls, { request })).toEqual(local)
  }
  request.mockRejectedValueOnce(new Error('method not found'))
  expect(await readCallSummary(batch.calls, { request })).toEqual(local)
})
it('rejects invalid or identifying input before calling Rust', async () => {
  const request = vi.fn()
  const valid = batch.calls[0]!
  for (const patch of [
    { group: 1 },
    { group: -1 },
    { method: 'private' },
    { durationMs: -1 },
    { durationMs: 0.5 },
    { durationMs: 2 ** 53 },
    { state: 'pending' },
    { state: 'interrupted', durationMs: null },
    { callback: 1 }
  ]) {
    await expect(readCallSummary([{ ...valid, ...patch }], { request })).rejects.toThrow()
  }
  await expect(readCallSummary(Array(301).fill(valid), { request })).rejects.toThrow()
  expect(request).not.toHaveBeenCalled()
})
it.runIf(process.env.LARTO_TEST_SIDECAR)(
  'agrees with the packaged native summary for full, empty and partially measured batches',
  async () => {
    const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR! })
    try {
      const sample = (group: number, durationMs: number | null): CallSample => ({
        group,
        state: 'ok',
        durationMs,
        callback: false
      })
      const full = Array.from({ length: 300 }, (_, i) => sample(i % 9, i % 5 ? i : null))
      for (const calls of [
        [],
        batch.calls,
        full,
        full.map((call, group) => ({ ...call, group })),
        [sample(0, Number.MAX_SAFE_INTEGER), sample(0, 0)]
      ]) {
        expect(await readCallSummary(calls, client)).toEqual({
          source: 'Rust',
          groups: summarizeCalls(calls)
        })
      }
      await expect(
        client.request('jsapi.summary', { calls: [{ ...sample(0, 0), id: 32 }] })
      ).rejects.toThrow()
    } finally {
      await client.close()
    }
  }
)
