import { expect, it, vi } from 'vitest'
import { NetworkLog, analyzeNetwork } from '../src/main/network-log'
import { RustSidecarClient } from '../src/main/rust-sidecar'
import {
  navigationView,
  networkView,
  networkSelection,
  type NavigationScope
} from '../src/renderer/src/lib/network-view'
import { NETWORK_LIMIT, type NetworkReport } from '../src/shared/network'

const begin = (
  id: number,
  resourceType: 'mainFrame' | 'subFrame' | 'xhr' = 'xhr',
  timestamp = id * 20
) => ({
  id,
  resourceType,
  webContentsId: 16,
  method: 'GET',
  timestamp,
  url: 'https://private.test/stock?sensitive=' + id
})
const end = (id: number, statusCode = 200, timestamp = id * 20 + 10) => ({
  id,
  webContentsId: 16,
  statusCode,
  timestamp
})
function batch() {
  const log = new NetworkLog(() => 16)
  log.start(begin(1))
  log.finish(end(1))
  log.start(begin(2, 'mainFrame'))
  log.finish(end(2, 302), true)
  log.start(begin(2, 'mainFrame', 55))
  log.finish(end(2, 200, 60))
  log.start(begin(3))
  log.start(begin(4, 'subFrame'))
  log.finish(end(4, 500))
  log.start(begin(5, 'mainFrame'))
  log.finish(end(5))
  log.finish(end(3, 503, 130))
  log.start(begin(6))
  return log
}

const scoped = (r: NetworkReport, scope: NavigationScope, q = '') =>
  networkView(r, q, 'all', false, undefined, undefined, undefined, false, scope)
it('uses admission order for repeated paths, frames and late results, preserving navigation hops', async () => {
  const report = await batch().read()
  expect(report.navigations).toEqual([
    { id: 6, members: [6, 7], failed: 0, pending: 1 },
    { id: 2, members: [2, 3, 4, 5], failed: 2, pending: 0, firstFailure: 4 }
  ])
  expect(report.rows.map((r) => r.navigation)).toEqual([6, 6, 2, 2, 2, 2, undefined])
  expect(report.rows.find((r) => r.id === 3)?.chain).toMatchObject({ firstId: 2, count: 2 })
  expect(navigationView(report, 0).scopeRows.map((r) => r.id)).toEqual([1])
  expect(scoped(report, 'latest', 'stock').counts).toMatchObject({ all: 2, failed: 0, pending: 1 })
  expect(scoped(report, 2, 'status-code:5xx').rows.map((r) => r.id)).toEqual([5, 4])
  expect(scoped(report, 2).span).toBe(90)
  expect(scoped(report, 2).start).toBe(20)
  expect(networkSelection(report.rows, scoped(report, 'latest').rows, 5)).toMatchObject({
    missing: 'outside'
  })
  expect(scoped(report, 123)).toMatchObject({ rows: [], expired: true })
  expect(scoped(report, 'all').rows).toEqual(report.rows)
})
it('keeps a delayed redirect with its original request even after a newer navigation', async () => {
  const log = new NetworkLog(() => 16)
  log.start(begin(1, 'mainFrame'))
  log.finish(end(1))
  log.start(begin(2))
  log.finish(end(2, 307), true)
  log.start(begin(3, 'mainFrame'))
  log.finish({ ...end(3), error: 'net::ERR_ABORTED' })
  log.start(begin(2, 'xhr', 80))
  log.finish(end(2, 503, 85))
  const report = await log.read()
  expect(report.rows[0]).toMatchObject({ navigation: 1, chain: { count: 2 } })
  expect(scoped(report, 'latest').rows.map((row) => row.id)).toEqual([3])
  expect(report.navigations?.[1]).toMatchObject({ members: [1, 2, 4], firstFailure: 4 })
  log.start(begin(4))
  expect((await log.read()).rows[0]?.navigation).toBe(3)
})
it('drops assignment across hidden sign-in pages, clears, and ignores foreign guests', async () => {
  const log = new NetworkLog(() => 16)
  log.start(begin(1, 'mainFrame'))
  log.start({ ...begin(2, 'mainFrame'), webContentsId: 99 })
  log.start(begin(3))
  log.start({ ...begin(4, 'mainFrame'), url: 'https://accounts.feishu.cn/login?never_record' })
  log.start(begin(5))
  const before = await log.read()
  expect(before.rows.map((row) => row.navigation)).toEqual([undefined, 1, 1])
  expect(JSON.stringify(before)).not.toContain('never_record')
  log.clear()
  log.start(begin(6))
  const next = await log.read()
  expect(next.rows[0]?.navigation).toBeUndefined()
  expect(next.navigations).toBeUndefined()
  expect(scoped(next, 1).expired).toBe(true)
})
it('retains identity after partial eviction, and never promotes another group after full eviction', async () => {
  const log = new NetworkLog(() => 16)
  log.start(begin(1, 'mainFrame'))
  for (let i = 2; i <= NETWORK_LIMIT + 1; i++) log.start(begin(i))
  const partial = await log.read()
  expect(partial.navigations![0]!.id).toBe(1)
  expect(partial.navigations![0]!.members[0]).toBe(2)
  expect(scoped(partial, 1).rows).toHaveLength(NETWORK_LIMIT)
  for (let i = 0; i < NETWORK_LIMIT; i++) log.start(begin(400 + i, i === 0 ? 'mainFrame' : 'xhr'))
  const full = await log.read()
  expect(scoped(full, 1)).toMatchObject({ rows: [], expired: true })
  expect(scoped(full, 'latest').rows).toHaveLength(NETWORK_LIMIT)
  expect(networkSelection(full.rows, full.rows, 2).missing).toBe('expired')
})
it('sends anonymous indexes only and falls back when the old sidecar omits or changes groups', async () => {
  const log = batch()
  const request = vi
    .fn()
    .mockImplementation((_, { observations, nowMs }) => analyzeNetwork(observations, nowMs))
  const native = await log.read({ request })
  expect(native.source).toBe('Rust')
  const { observations } = request.mock.calls[0]![1]
  expect(observations.map((o: { navigationFrom?: number }) => o.navigationFrom)).toEqual([
    undefined,
    1,
    1,
    1,
    1,
    5,
    5
  ])
  expect(JSON.stringify(observations)).not.toMatch(
    /stock|private|sensitive|requestId|mainFrame|webContents|origin|path|navigationId/
  )
  for (const groups of [[], [{ members: [0], pending: 1, failed: 0 }]]) {
    const result = await batch().read({
      request: vi.fn().mockImplementation((_, { observations, nowMs }) => ({
        ...analyzeNetwork(observations, nowMs),
        navigations: groups
      }))
    })
    expect(result.source).toBe('TypeScript')
    expect(result.navigations).toEqual(native.navigations)
  }
})
it('discards a late navigation analysis after a clear', async () => {
  const log = batch()
  let done!: () => void
  const request = vi.fn().mockImplementation(
    (_, { observations, nowMs }) =>
      new Promise((resolve) => {
        done = () => resolve(analyzeNetwork(observations, nowMs))
      })
  )
  const waiting = log.read({ request })
  log.clear()
  log.start(begin(20, 'mainFrame'))
  done()
  expect((await waiting).navigations).toBeUndefined()
  expect((await log.read()).navigations?.[0]?.id).toBe(8)
})
it.runIf(process.env.LARTO_TEST_SIDECAR)(
  'matches the native analyzer on interleaved and fully occupied navigation histories',
  async () => {
    const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR! })
    try {
      const log = batch()
      expect((await log.read(client)).source).toBe('Rust')
      for (let i = 20; i < 20 + NETWORK_LIMIT; i++) {
        log.start(begin(i, 'mainFrame'))
        log.finish(end(i, i % 4 === 0 ? 503 : 200))
      }
      const full = await log.read(client)
      expect(full.source).toBe('Rust')
      expect(full.navigations).toHaveLength(NETWORK_LIMIT)
      expect(full.navigations?.[0]?.id).toBe(307)
    } finally {
      await client.close()
    }
  }
)
