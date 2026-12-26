import { expect, it, vi } from 'vitest'
import { analyzeSelection } from '../src/main/network-origins'
import { RustSidecarClient } from '../src/main/rust-sidecar'
import {
  clearRequestIds,
  queryNetwork,
  readablePath,
  setQueryField
} from '../src/renderer/src/lib/network-query'
import { networkView } from '../src/renderer/src/lib/network-view'
import type { NetworkEntry, NetworkReport } from '../src/shared/network'
import type { OriginSample } from '../src/shared/network-origins'
import { selectionStats } from '../src/shared/network-selection'

function entry(id: number, fields: Partial<NetworkEntry> = {}): NetworkEntry {
  return Object.freeze({
    id,
    method: 'POST',
    origin: 'https://api.example.org',
    path: '/products/404',
    type: 'xhr',
    startMs: 100,
    offsetMs: 10,
    durationMs: 1001,
    cached: false,
    slow: true,
    status: 200,
    error: null,
    state: 'complete' as const,
    issue: null,
    ...fields
  })
}
const rows = [
  entry(12, {
    status: 503,
    state: 'failed',
    path: '/api/' + encodeURIComponent('商品') + '%E5%9A'
  }),
  entry(123, {
    status: 404,
    state: 'failed',
    method: 'GET',
    origin: 'https://example.org',
    cached: true
  }),
  entry(3, { origin: 'https://api.example.org.evil:8080', durationMs: 200, slow: false }),
  entry(4, {
    origin: 'http://[::1]:8080',
    type: 'image',
    status: null,
    state: 'pending',
    durationMs: 0
  }),
  entry(5, { origin: 'http://api.example.org', earlierRedirect: true })
]
const ids = (input: string) => queryNetwork(rows, input).matches.map((r) => r.id)

it('combines exact response codes, status groups, resource types, exclusions and literal text', () => {
  expect(ids('404')).toEqual([123, 3, 4, 5])
  expect(ids('status-code:404')).toEqual([123])
  expect(ids('STATUS:5xx method:post type:fetch -is:cached 商品')).toEqual([12])
  expect(ids('is:failed -method:post')).toEqual([123])
  expect(ids('is:running -type:xhr')).toEqual([4])
  expect(ids('is:redirect')).toEqual([5])
  expect(ids('#12 is:slow')).toEqual([12])
  expect(ids('GET https://example.org')).toEqual([123])
  expect(ids('https://api.example.org/api/商品')).toEqual([12])
  expect(ids('%E5%95%86')).toEqual([12])
})
it('keeps URL delimiters, bidi marks, controls and incomplete bytes escaped', () => {
  expect(readablePath('/%2F%3F%23%20%25%E2%80%AE' + encodeURIComponent('商品🍎') + '%E5%95')).toBe(
    '/%2F%3F%23%20%25%E2%80%AE商品🍎%E5%95'
  )
  expect(readablePath('/%FF%80%00%E2%80%8B')).toBe('/%FF%80%00%E2%80%8B')
})
it('matches whole host names with optional port and DNS label boundaries', () => {
  expect(ids('domain:*.example.org:443')).toEqual([12])
  expect(ids('domain:api.example.org')).toEqual([12, 5])
  expect(ids('domain:API.example.org:80')).toEqual([5])
  expect(ids('domain:[::1]:8080')).toEqual([4])
  expect(ids('domain:example.org')).toEqual([123])
  const origin = new URL('https://例子.测试').origin
  expect(queryNetwork([entry(6, { origin })], 'domain:例子.测试').matches).toHaveLength(1)
})
it('compares integer milliseconds without rounding decimal seconds down', () => {
  expect(ids('duration:1.001s')).toEqual([12, 123, 5])
  expect(ids('duration:>0 duration:<=1.001s')).toEqual([12, 123, 3, 5])
  expect(ids('duration:>=200ms duration:<1s')).toEqual([3])
})
it('rejects malformed conditions even when negated', () => {
  for (const [token, invalid] of [
    ['status:xx', 'status-code'],
    ['duration:3m', 'duration'],
    ['is:ok', 'is'],
    ['domain:https://host', 'domain'],
    ['domain:example.org:', 'domain'],
    ['method:', 'method']
  ]) {
    expect(queryNetwork(rows, '-' + token)).toEqual({ matches: [], invalid })
  }
})
it('updates one field, reverses exclusions and removes stale IDs without erasing the query', () => {
  const input = setQueryField('stock status:4xx #12 -is:cached', 'status-code', '503', false)
  expect(input).toBe('stock #12 -is:cached status-code:503')
  expect(clearRequestIds(setQueryField(input, 'is', 'cached', false))).toBe(
    'stock status-code:503 is:cached'
  )
  expect(setQueryField('-method:GET', 'method', 'POST', true)).toBe('-method:GET -method:POST')
  expect(clearRequestIds('  /path#123  ')).toBe('  /path#123  ')
})
it('keeps a filtered peak inside both the query and tab while preserving the global peak', () => {
  const report: NetworkReport = {
    source: 'Rust',
    rows: [
      entry(2, { state: 'failed', offsetMs: 12 }),
      entry(1, { state: 'failed' }),
      entry(3, { method: 'GET', state: 'failed' }),
      entry(4)
    ],
    timeline: { spanMs: 1003, peak: 4, busyMs: 1003 },
    summary: { total: 4, failed: 3, pending: 0, cached: 0, slow: 4 }
  }
  Object.freeze(report.rows)
  const view = networkView(report, 'method:POST', 'failed', true)
  const peak = selectionStats(view.rows).peaks[0]
  expect(peak).toEqual({ offsetMs: 12, durationMs: 999 })
  const inspect = (subset: boolean) =>
    networkView(report, 'method:POST', 'failed', true, undefined, peak, undefined, subset).rows.map(
      (r) => r.id
    )
  expect(inspect(true)).toEqual([1, 2])
  expect(inspect(false)).toEqual([1, 3, 4, 2])
  expect(view.counts).toMatchObject({ all: 3, failed: 2 })
  expect(report.rows.map((r) => r.id)).toEqual([2, 1, 3, 4])
})

const sample = (
  offsetMs: number,
  durationMs: number,
  state: OriginSample['state'] = 'complete'
): OriginSample => ({ offsetMs, durationMs, state })
it('keeps tied peak windows at original offsets, excludes idle time and counts only completed durations', () => {
  const input = [
    sample(15, 5, 'pending'),
    sample(20, 10, 'failed'),
    sample(10, 15),
    sample(37, 2),
    sample(37, 0, 'cancelled')
  ]
  expect(selectionStats(input)).toEqual({
    timeline: { spanMs: 29, busyMs: 22, peak: 2 },
    peaks: [
      { offsetMs: 15, durationMs: 5 },
      { offsetMs: 20, durationMs: 5 }
    ],
    failed: 1,
    pending: 1,
    complete: 2,
    medianMs: 9,
    p95Ms: 15
  })
  expect(selectionStats(Array.from({ length: 20 }, (_, i) => sample(0, 20 - i)))).toMatchObject({
    medianMs: 11,
    p95Ms: 19
  })
  expect(selectionStats([])).toMatchObject({ peaks: [], medianMs: null, p95Ms: null })
  expect(selectionStats([sample(0, 0)])).toMatchObject({ medianMs: 0, p95Ms: 0 })
})
const badInputs = [
  [entry(1)],
  [{ ...sample(1, 1), path: '/hidden' }],
  [{ ...sample(1, 1), id: 4 }],
  [sample(-1, 4)],
  [sample(Number.MAX_SAFE_INTEGER, 1)],
  [sample(0, 1.5)],
  [{ ...sample(1, 2), state: 'done' }],
  Array(301).fill(sample(0, 1))
]
it('validates before IPC to Rust and keeps the wire format anonymous', async () => {
  const request = vi.fn()
  for (const input of badInputs)
    await expect(analyzeSelection(input, { request })).rejects.toThrow()
  expect(request).not.toHaveBeenCalled()
  const input = [sample(0, 5)]
  await analyzeSelection(input, { request })
  expect(request).toHaveBeenCalledWith('network.selection', { rows: input })
})
it('falls back on unsupported methods, timeouts, wrong windows and extra fields', async () => {
  const input = [sample(1, 2), sample(1, 1)]
  const stats = selectionStats(input)
  const local = { source: 'TypeScript', stats }
  expect(await analyzeSelection(input)).toEqual(local)
  for (const reply of [
    null,
    { ...stats, peaks: [] },
    { ...stats, p95Ms: 55 },
    { ...stats, path: '/extra' }
  ])
    expect(await analyzeSelection(input, { request: vi.fn().mockResolvedValue(reply) })).toEqual(
      local
    )
  for (const error of ['method not found', 'timeout'])
    expect(
      await analyzeSelection(input, { request: vi.fn().mockRejectedValue(new Error(error)) })
    ).toEqual(local)
})
it.runIf(process.env.LARTO_TEST_SIDECAR)(
  'cross-checks native selection at both limits and on unsorted samples',
  async () => {
    const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR! })
    const states = ['pending', 'complete', 'failed', 'redirect', 'cancelled'] as const
    let seed = 13
    const rand = (max: number) => (seed = (seed * 16807) % 2147483647) % max
    try {
      for (const n of [0, 1, 20, 300, ...Array.from({ length: 25 }, () => rand(301))]) {
        const input = Array.from({ length: n }, () => sample(rand(250), rand(20), states[rand(5)]!))
        expect(await analyzeSelection(input, client)).toEqual({
          source: 'Rust',
          stats: selectionStats(input)
        })
      }
      for (const input of [...badInputs.map((rows) => ({ rows })), { rows: [], query: 'private' }])
        await expect(client.request('network.selection', input)).rejects.toMatchObject({
          code: -32602
        })
    } finally {
      await client.close()
    }
  }
)
