import { expect, it, vi } from 'vitest'
import { NetworkLog } from '../src/main/network-log'
import { analyzeOrigins } from '../src/main/network-origins'
import { RustSidecarClient } from '../src/main/rust-sidecar'
import { NETWORK_LIMIT } from '../src/shared/network'
import { groupOrigins, originStats, type OriginSample } from '../src/shared/network-origins'

const row = (
  offsetMs: number,
  durationMs: number,
  state: OriginSample['state'] = 'complete'
): OriginSample => ({ offsetMs, durationMs, state })
const groups = [
  [
    row(4, 6, 'failed'),
    row(4, 3),
    row(9, 6, 'redirect'),
    row(15, 0, 'failed'),
    row(22, 20, 'cancelled'),
    row(31, 18, 'pending')
  ],
  [row(55, 0, 'pending')],
  [row(10, 0, 'complete')]
]
const stats = [
  { busyMs: 38, failed: 2, firstFailure: 0, longest: 0, pending: 1 },
  { busyMs: 0, failed: 0, pending: 1 },
  { busyMs: 0, failed: 0, pending: 0, longest: 0 }
]
it('merges overlaps without counting idle gaps and breaks duration ties in request order', async () => {
  expect(groups.map(originStats)).toEqual(stats)
  expect(await analyzeOrigins(groups)).toEqual({ source: 'TypeScript', stats })
  expect((await analyzeOrigins(groups, { request: vi.fn().mockResolvedValue(stats) })).source).toBe(
    'Rust'
  )
})

it('keeps scheme, host and port distinct and never hands the sidecar an address or display ID', async () => {
  const log = new NetworkLog(() => 17)
  const start = { webContentsId: 17, resourceType: 'xhr' as const, method: 'GET', timestamp: 1001 }
  const urls = [
    'https://user:private@EXAMPLE.org:443/value?secret=1',
    'http://example.org/value',
    'https://example.org:8443/value',
    'https://example.org/' + 'a'.repeat(555),
    'https://example.org/asset',
    'https://example.org.test/value',
    'https://open.feishu.cn/secret'
  ]
  urls.forEach((url, i) => {
    log.start({
      ...start,
      id: i,
      url,
      method: i === 3 ? 'UNLISTED' : 'GET',
      timestamp: i === 4 ? 1000 : 1001
    })
    log.finish({
      id: i,
      webContentsId: 17,
      timestamp: 1021,
      statusCode: i === 3 ? 503 : 200,
      fromCache: false
    })
  })
  const { rows } = await log.read()
  const initial = rows.map((r) => r.id)
  const byOrigin = groupOrigins(rows)
  expect(Object.fromEntries(byOrigin.map((g) => [g.origin, g.members]))).toEqual({
    'https://example.org': [5, 1, 4],
    'http://example.org': [2],
    'https://example.org:8443': [3],
    'https://example.org.test': [6]
  })
  expect(rows.map((r) => r.id)).toEqual(initial)
  const request = vi.fn().mockRejectedValue(new Error('older binary'))
  const result = await analyzeOrigins(
    byOrigin.map((g) => g.samples),
    { request }
  )
  expect(result.source).toBe('TypeScript')
  expect(request).toHaveBeenCalledTimes(1)
  expect(request.mock.calls[0]![0]).toBe('network.origins')
  for (const sample of request.mock.calls[0]![1].groups.flat()) {
    expect(Object.keys(sample).sort()).toEqual(['durationMs', 'offsetMs', 'state'])
  }
  expect(JSON.stringify(request.mock.calls)).not.toMatch(/private|secret|example|value|1001|1021/)
})

it('rejects extra, unsorted, unsafe, and oversize data before touching Rust', async () => {
  const request = vi.fn()
  for (const input of [
    [[]],
    [[{ ...row(0, 1), origin: 'hidden' }]],
    [[row(5, 3), row(4, 1)]],
    [[row(-1, 3)]],
    [[row(1, Number.MAX_SAFE_INTEGER)]],
    [Array(NETWORK_LIMIT).fill(row(0, 1)), [row(0, 1)]]
  ]) {
    await expect(analyzeOrigins(input, { request })).rejects.toThrow()
  }
  expect(request).not.toHaveBeenCalled()
})

it('falls back for missing groups, invalid counters and indices or unavailable sidecars', async () => {
  for (const reply of [
    [],
    [...stats].reverse(),
    [{ ...stats[0], longest: 3 }, ...stats.slice(1)],
    [{ ...stats[0], busyMs: 39 }, ...stats.slice(1)],
    null
  ]) {
    expect(await analyzeOrigins(groups, { request: vi.fn().mockResolvedValue(reply) })).toEqual({
      stats,
      source: 'TypeScript'
    })
  }
})

if (process.env.LARTO_TEST_SIDECAR)
  it('cross-checks summary results on the packaged native implementation at the retention limit', async () => {
    const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR })
    try {
      for (const batch of [
        groups,
        [],
        Array.from({ length: NETWORK_LIMIT }, () => [row(2, 1, 'cancelled')]),
        [
          Array.from({ length: NETWORK_LIMIT }, (_, i) =>
            row(i * 3, i % 23, groups[0]![i % 6]!.state)
          )
        ]
      ]) {
        expect(await analyzeOrigins(batch, client)).toEqual({
          source: 'Rust',
          stats: batch.map(originStats)
        })
      }
    } finally {
      await client.close()
    }
  })
