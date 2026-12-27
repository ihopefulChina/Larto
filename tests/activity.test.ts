import { it, expect, vi } from 'vitest'
import { analyzeActivity } from '../src/main/activity'
import { RustSidecarClient } from '../src/main/rust-sidecar'
import { activitySources, planActivity, type ActivitySample } from '../src/shared/activity'
import type { ConsoleReport } from '../src/shared/page-console'
import type { NetworkReport } from '../src/shared/network'
import type { TraceRow } from '../src/renderer/src/jsapi/trace'
import {
  activityBar,
  captureActivity,
  locateTraceActivity,
  activitySamples,
  hasEnd
} from '../src/renderer/src/lib/activity'

const sample: ActivitySample = {
  source: 'network',
  offsetMs: -12000,
  durationMs: 12100,
  problem: true
}
const batch: ActivitySample[] = [
  { source: 'console', offsetMs: 0, durationMs: 0, problem: true },
  sample,
  { ...sample, durationMs: 11500, problem: false },
  { ...sample, source: 'jsapi', offsetMs: 500, durationMs: 0 },
  { ...sample, offsetMs: 501 },
  { ...sample, durationMs: 12000 },
  { ...sample, offsetMs: 0 }
]
it('orders ties stably, retains touching intervals and counts only strict crossings', () => {
  const plan = planActivity(batch)
  expect(plan.crossing).toEqual([1])
  expect(plan.windows[0]).toEqual({
    radiusMs: 500,
    rows: [1, 2, 5, 0, 6, 3],
    problems: [1, 5, 0, 6, 3],
    counts: [1, 4, 1]
  })
  expect(plan.windows[1]!.rows).toEqual([1, 2, 5, 0, 6, 3, 4])
  expect(activityBar(-12000, 12100, 500)).toEqual({ left: '0%', width: '60%' })
  expect(activityBar(0, 0, 500)).toEqual({ left: '50%', width: '0%' })
  expect(activityBar(0, 2000, 500)).toEqual({ left: '50%', width: '50%' })
})

const logs = {
  document: 5,
  omitted: { total: 4, errors: 1 },
  rows: [
    {
      id: 2,
      ts: 900,
      level: 'error',
      message: 'private note',
      document: 4,
      source: 'private.js',
      line: 10
    },
    {
      id: 4,
      ts: 920,
      level: 'error',
      message: 'private note',
      document: 5,
      source: 'private.js',
      line: 10
    }
  ]
} as ConsoleReport
const network = {
  omitted: 1,
  rows: [
    {
      id: 2,
      startMs: 900,
      navigation: 9,
      method: 'GET',
      origin: 'https://private.test',
      path: '/order',
      state: 'failed',
      status: 503,
      durationMs: 60
    }
  ]
} as NetworkReport
const calls = [
  {
    id: 2,
    time: 900,
    current: false,
    method: 'private_method',
    state: 'ok',
    callbackIssue: 'sameName'
  },
  { id: 3, time: 901, current: true, method: 'event', state: 'ok', event: { count: 4 } },
  { id: 4, time: 910, current: true, method: 'pending', state: 'pending', durationMs: null },
  { id: 5, time: 915, current: true, method: 'local', state: 'ok', access: {}, route: 'fixed' },
  {
    id: 6,
    time: 920,
    current: true,
    method: 'business',
    state: 'ok',
    callbackIssue: 'missingSuccess',
    durationMs: 10
  }
] as TraceRow[]
const target = { source: 'console', id: 4, at: 920 } as const
it('reads only the exact JSAPI occurrence, even across identical timestamps and labels', () => {
  const key = { source: 'jsapi', id: 2, at: 900 } as const
  const twin = { ...calls[0]!, id: 3 }
  const result = locateTraceActivity(key, [twin, ...calls])
  expect(result?.row).toBe(calls[0])
  expect(result?.rows).toEqual([calls[0]])
  expect(locateTraceActivity({ ...key, source: 'console' }, calls)).toBeUndefined()
  expect(locateTraceActivity({ ...key, source: 'network' }, calls)).toBeUndefined()
  expect(locateTraceActivity({ ...key, at: 901 }, calls)).toBeUndefined()
  expect(locateTraceActivity(key, [twin])).toBeUndefined()
  expect(locateTraceActivity(key, [])).toBeUndefined()
})

it('keeps successful visibility events only through the selected resume in the current document', () => {
  const notice = (id: number, state: 'hidden' | 'visible'): TraceRow => ({
    ...calls[1]!,
    id,
    route: 'page',
    notice: { state, count: 1, source: 'page', slide: false }
  })
  const first = notice(11, 'hidden')
  const second = notice(12, 'hidden')
  const visible = notice(13, 'visible')
  const history: TraceRow[] = [
    notice(9, 'hidden'),
    calls[0]!,
    notice(10, 'visible'),
    first,
    calls[1]!,
    second,
    { ...notice(14, 'visible'), state: 'failed' },
    { ...notice(15, 'visible'), route: 'rule' },
    visible,
    notice(16, 'hidden')
  ]
  const result = locateTraceActivity({ source: 'jsapi', id: 13, at: visible.time }, history)
  expect(result?.rows).toEqual([history[2], first, second, visible])
  expect(result?.rows.at(-1)).toBe(result?.row)
})

it('reads updated completion data without changing a pending timeline or sending identifiers', () => {
  const key = { source: 'jsapi', at: 910, id: 4 } as const
  const data = captureActivity(key, logs, network, calls, 0, 1000)!
  const finished = { ...calls[2]!, durationMs: 110, state: 'ok' as const }
  const updated = locateTraceActivity(key, [finished])
  expect(updated?.row).toBe(finished)
  expect(data.items[data.anchor]).toMatchObject({ pending: true, durationMs: 90 })
  expect(data.items[2]).toMatchObject({ navigation: 9 })
  expect(Object.keys(activitySamples(data.items, 910)[2]!).sort()).toEqual([
    'durationMs',
    'offsetMs',
    'problem',
    'source'
  ])
})
it('never silently changes the selected occurrence, including after eviction', () => {
  const data = captureActivity(target, logs, network, calls, 3, 1000)!
  expect(data.anchor).toBe(1)
  expect(data.omitted).toBe(8)
  expect(data.items[0]).toMatchObject({ previous: true, detail: 'private.js:10' })
  expect(data.items[1]).toMatchObject({ previous: false })
  for (const other of [
    { ...target, id: 2 },
    { ...target, at: 900 },
    { ...target, id: 88 }
  ])
    expect(captureActivity(other, logs, network, calls, 3, 1000)).toBeNull()
  expect(
    captureActivity({ source: 'jsapi', at: 900, id: 2 }, logs, network, calls, 0, 1000)!.anchor
  ).toBe(3)
})
it('distinguishes sent events, simulated access, callback notes, pending and failed requests', () => {
  const { items } = captureActivity(target, logs, network, calls, 0, 1000)!
  expect(items[2]).toMatchObject({ problem: true, code: 503 })
  expect(items[3]).toMatchObject({
    previous: true,
    callback: true,
    problem: false,
    status: 'trace.state.ok'
  })
  expect(items[4]).toMatchObject({ count: 4, status: 'trace.sent' })
  expect(items[5]).toMatchObject({ pending: true, durationMs: 90 })
  expect(hasEnd(items[5]!)).toBe(false)
  expect(hasEnd(items[2]!)).toBe(true)
  expect(items[6]!.status).toBe('access.mocked')
  expect(items[7]).toMatchObject({ callback: true, problem: true })
})
it('passes only relative spans and problem flags to Rust', async () => {
  const { items } = captureActivity(target, logs, network, calls, 0, 1000)!
  const events = activitySamples(items, target.at)
  expect(events[2]).toEqual({ source: 'network', offsetMs: -20, durationMs: 60, problem: true })
  for (const event of events)
    expect(Object.keys(event).sort()).toEqual(['durationMs', 'offsetMs', 'problem', 'source'])
  const request = vi.fn().mockResolvedValue(planActivity(events))
  expect((await analyzeActivity(events, { request })).source).toBe('Rust')
  expect(request).toHaveBeenCalledWith('activity.timeline', { events })
})
it('rejects extra fields, invalid offsets, lengths and independent limits before dispatch', async () => {
  const request = vi.fn()
  for (const invalid of [
    { ...sample, method: 'secret' },
    { ...sample, id: 1 },
    { ...sample, source: 'console' },
    { ...sample, offsetMs: 1.5 },
    { ...sample, offsetMs: Number.MAX_SAFE_INTEGER },
    { ...sample, durationMs: -1 },
    { ...sample, source: 'unknown' }
  ]) {
    await expect(analyzeActivity([invalid], { request })).rejects.toThrow()
  }
  for (const source of activitySources)
    await expect(
      analyzeActivity(
        Array(source === 'console' ? 501 : 301).fill({ ...sample, source, durationMs: 0 }),
        { request }
      )
    ).rejects.toThrow()
  expect(request).not.toHaveBeenCalled()
})
it('uses the same fallback for unavailable, older and inconsistent sidecars', async () => {
  const plan = planActivity(batch)
  const fallback = { ...plan, source: 'TypeScript' }
  expect(await analyzeActivity(batch)).toEqual(fallback)
  for (const result of [
    null,
    { ...plan, crossing: [2] },
    { ...plan, windows: plan.windows.slice(1) },
    { ...plan, label: 'untrusted' }
  ]) {
    expect(await analyzeActivity(batch, { request: vi.fn().mockResolvedValue(result) })).toEqual(
      fallback
    )
  }
  expect(
    await analyzeActivity(batch, {
      request: vi.fn().mockRejectedValue(new Error('unknown method'))
    })
  ).toEqual(fallback)
})
it.runIf(process.env.LARTO_TEST_SIDECAR)(
  'matches native and fallback through full buffers and repeated times',
  async () => {
    const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR! })
    try {
      let seed = 73
      const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0)
      const full = activitySources.flatMap((source) =>
        Array.from({ length: source === 'console' ? 500 : 300 }, () => ({
          source,
          offsetMs: ((next() % 601) - 300) * 50,
          durationMs: source === 'console' ? 0 : next() % 22000,
          problem: next() % 3 === 0
        }))
      )
      for (const events of [[], batch, full, full.toReversed(), full.slice(120, 650)]) {
        expect(await analyzeActivity(events, client)).toEqual({
          ...planActivity(events),
          source: 'Rust'
        })
      }
    } finally {
      await client.close()
    }
  }
)
