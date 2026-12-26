import { expect, it, vi } from 'vitest'
import { NetworkLog } from '../src/main/network-log'
import { RustSidecarClient } from '../src/main/rust-sidecar'
import { NETWORK_LIMIT } from '../src/shared/network'
import { comparisonView } from '../src/renderer/src/lib/network-comparison'
import { failedDocument } from '../src/renderer/src/lib/network-view'

function fixture() {
  const log = new NetworkLog(() => 17)
  const start = (
    id: number,
    path = '/orders',
    method = 'GET',
    origin = 'https://private.example'
  ) => {
    log.start({
      id,
      webContentsId: 17,
      timestamp: 1000 + id,
      method,
      url: origin + path + '?secret=omitted#omitted',
      resourceType: 'xhr'
    })
  }
  const finish = (id: number, duration = 10, statusCode = 200, error?: string) =>
    log.finish({ id, webContentsId: 17, timestamp: 1000 + id + duration, statusCode, error })
  return { log, start, finish }
}

it('splits at the click, independently of polling, late failures and older in-flight requests', async () => {
  const { log, start, finish } = fixture()
  expect(log.setBaseline()).toBeNull()
  start(1)
  finish(1, 11)
  const early = await log.poll()
  start(2)
  start(3)
  finish(3, 12)
  const mark = log.setBaseline()!
  expect(mark.count).toBe(3)
  expect(log.setBaseline()).toEqual(mark)
  expect((await log.poll(early!.revision))?.baseline).toEqual(mark)
  finish(2, 1700, 503)
  start(4)
  finish(4, 9, 500)
  start(5)
  finish(5, 22)
  const summary = await log.compare(mark.id)
  expect(summary?.count).toBe(2)
  expect(summary?.groups).toHaveLength(1)
  const group = summary!.groups[0]!
  expect(group.before).toMatchObject({ total: 3, failed: 0, pending: 1, medianMs: 12 })
  expect(group.after).toMatchObject({ total: 2, failed: 1, pending: 0, medianMs: 22 })
  expect(group.deltaMs).toBe(10)
  expect(group.first.map((r) => r.id)).toEqual([3, 2, 1])
  expect(group.second.map((r) => r.id)).toEqual([5, 4])
  expect(JSON.stringify(summary)).not.toContain('omitted')
  expect(log.discardBaseline(0)).toBe(false)
  expect(log.discardBaseline(mark.id)).toBe(true)
  expect(await log.compare(mark.id)).toBeNull()
  expect((await log.poll())?.baseline).toBeUndefined()
  expect((await log.read()).rows).toHaveLength(5)
})

it('confines path, method and origin to Electron and rejects mismatching or missing RPCs', async () => {
  const { log, start, finish } = fixture()
  for (const n of [1, 2]) {
    start(n, '/' + 'a'.repeat(520) + n)
    finish(n)
  }
  start(3, '/orders', 'PROPFIND')
  finish(3)
  start(4)
  finish(4, 30)
  const mark = log.setBaseline()!
  start(5, '/orders', 'POST')
  finish(5, 0)
  start(6, '/orders', 'GET', 'https://another.example')
  finish(6, 55, 0, 'net::ERR_ABORTED')
  start(7)
  finish(7, 0)
  await log.read()
  const request = vi
    .fn()
    .mockResolvedValueOnce([{ deltaMs: 33 }])
    .mockRejectedValueOnce(new Error('old sidecar'))
  const baseline = await log.compare(mark.id)
  expect(baseline?.skipped).toBe(3)
  expect(baseline?.groups).toHaveLength(3)
  expect(baseline?.groups.map((g) => g.deltaMs)).toEqual([-30, null, null])
  expect(baseline?.groups[1]?.after.cancelled).toBe(1)
  for (const _ of [0, 1]) {
    const actual = await log.compare(mark.id, { request })
    expect(actual).toMatchObject({ source: 'TypeScript', groups: baseline!.groups })
  }
  expect(request).toHaveBeenCalledTimes(2)
  expect(request.mock.calls[0]?.[0]).toEqual('network.compare')
  expect(JSON.stringify(request.mock.calls)).not.toMatch(
    /private|another|orders|secret|GET|POST|https|timestamp|path|origin|status|omitted/
  )
})

it('uses actual eviction watermarks and preserves the baseline across a full buffer turnover', async () => {
  const { log, start, finish } = fixture()
  start(1, '/first')
  finish(1)
  const mark = log.setBaseline()!
  for (let n = 2; n <= NETWORK_LIMIT + 1; n++) {
    start(n)
    finish(n)
  }
  const retained = await log.compare(mark.id)
  expect(retained?.partial).toBe(false)
  expect(retained?.groups[0]?.first[0]?.path).toBe('/first')
  start(400)
  finish(400)
  expect((await log.compare(mark.id))?.partial).toBe(true)
  log.discardBaseline(mark.id)
  expect(log.setBaseline()?.partial).toBe(true)
  log.clear()
  start(401)
  expect(log.setBaseline()?.partial).toBe(false)
})

it.each(['clear', 'unmark'])(
  'rejects a late comparison after %s, even after a new mark',
  async (action) => {
    const { log, start, finish } = fixture()
    start(1)
    finish(1)
    const mark = log.setBaseline()!
    start(2)
    finish(2)
    await log.read()
    const reply = Promise.withResolvers<unknown>()
    const request = vi.fn(() => reply.promise) as unknown as RustSidecarClient['request']
    const result = log.compare(mark.id, { request })
    await vi.waitFor(() =>
      expect(request).toHaveBeenCalledWith('network.compare', expect.anything())
    )
    if (action === 'clear') log.clear()
    else log.discardBaseline(mark.id)
    start(3)
    const next = log.setBaseline()!
    expect(next.id).not.toBe(mark.id)
    reply.resolve(null)
    expect(await result).toBeNull()
    expect(await log.compare(mark.id)).toBeNull()
    expect((await log.compare(next.id))?.count).toBe(0)
  }
)

it('never treats a late cache probe removal as loss of a new request', async () => {
  const { log } = fixture()
  const event = {
    id: 1,
    webContentsId: 17,
    method: 'GET',
    url: 'https://example.org/',
    timestamp: 10
  }
  log.start({ ...event, resourceType: 'mainFrame' })
  log.finish({ ...event, timestamp: 20, statusCode: 200 })
  const mark = log.setBaseline()!
  log.start({ ...event, id: 2, resourceType: 'other' })
  log.finish({ ...event, id: 2, timestamp: 40, error: 'net::ERR_CACHE_MISS', referrer: '' })
  expect(await log.compare(mark.id)).toMatchObject({ count: 0, partial: false })
})

if (process.env.LARTO_TEST_SIDECAR)
  it('compares all 600 distinct paths and mixed states through the bundled Rust RPC', async () => {
    const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR })
    try {
      for (const limit of [600, 13]) {
        const { log, start, finish } = fixture()
        for (let i = 0; i < 600; i++) {
          start(i, '/sample-' + (i % limit))
          if (i % 5)
            finish(i, i * 3, i % 7 === 1 ? 502 : 200, i % 13 === 2 ? 'net::ERR_ABORTED' : undefined)
          if (i === 299) log.setBaseline(client)
        }
        const id = (await log.poll(undefined, client))!.baseline!.id
        const actual = await log.compare(id, client)
        expect(actual?.source).toBe('Rust')
        expect(actual?.groups).toHaveLength(limit)
        const expected = await log.compare(id)
        expect(
          actual?.groups.map(({ before, after, deltaMs, rank, filters }) => ({
            before,
            after,
            deltaMs,
            rank,
            filters
          }))
        ).toEqual(
          expected?.groups.map(({ before, after, deltaMs, rank, filters }) => ({
            before,
            after,
            deltaMs,
            rank,
            filters
          }))
        )
      }
    } finally {
      await client.close()
    }
  })

it('explains a rounded median by position, using complete requests and stable ties only', async () => {
  const { log, start, finish } = fixture()
  for (const [id, ms] of [2, 900, 11, 32, 61, 46, 11].entries()) {
    start(id)
    if (id !== 5) finish(id, ms, id === 1 ? 502 : 200)
  }
  const baseline = log.setBaseline()!
  for (const [id, ms] of [
    [10, 45],
    [11, 0],
    [12, 45],
    [13, 45]
  ] as const) {
    start(id)
    finish(id, ms)
  }
  const data = (await log.compare(baseline.id))!
  const group = data.groups[0]!
  expect(group.before.medianMs).toBe(11)
  expect(group.before.medianAt.map((i) => group.first[i]!.id)).toEqual([3])
  expect(group.after.medianMs).toBe(45)
  // Recording numbers are local, not the synthetic Electron IDs. Equal
  // durations retain newest-first sample order: #9 (0), #11, #10, #8.
  expect(group.after.medianAt.map((i) => group.second[i]!.id)).toEqual([11, 10])
  expect(group.filters).toEqual(['slower'])
  expect(group.rank).toBe(0)
  expect(group.before.pending).toBe(1)
  expect(group.before.failed).toBe(1)
})
it('rejects incorrect contributors, duplicate ranks and false comparison filters', async () => {
  const { log, start, finish } = fixture()
  start(0)
  finish(0, 55)
  const mark = log.setBaseline()!
  start(1)
  finish(1, 35)
  start(2, '/other')
  finish(2, 33, 503)
  const data = (await log.compare(mark.id))!
  const values = data.groups.map(({ before, after, deltaMs, rank, filters }) => ({
    before,
    after,
    deltaMs,
    rank,
    filters
  }))
  const request = vi.fn().mockResolvedValueOnce(values)
  expect((await log.compare(mark.id, { request }))?.source).toBe('Rust')
  for (const bad of [
    { rank: values[1]!.rank },
    { filters: ['slower'] },
    { before: { ...values[0]!.before, medianAt: [33] } },
    { after: { ...values[0]!.after, medianAt: [] } },
    { rank: undefined, filters: undefined }
  ]) {
    request.mockResolvedValueOnce([{ ...values[0], ...bad }, values[1]])
    expect(await log.compare(mark.id, { request })).toMatchObject({
      source: 'TypeScript',
      groups: data.groups
    })
  }
})
it('shows new failures first and narrows comparison counts with a local search', async () => {
  const { log, start, finish } = fixture()
  for (const [n, p] of ['/catalog', '/bag', '/orders', '/settings'].entries()) {
    start(n, p)
    finish(n, 25)
  }
  const id = log.setBaseline()!.id
  start(5, '/catalog')
  finish(5, 450)
  start(6, '/orders')
  finish(6, 50, 500)
  start(7, '/orders')
  finish(7, 55)
  start(8, '/bag')
  finish(8, 18)
  start(9, '/new')
  finish(9, 11)
  const data = (await log.compare(id))!
  const { counts, groups } = comparisonView(data, '', 'all')
  expect(counts).toEqual({ all: 5, added: 1, absent: 1, errors: 1, slower: 2 })
  expect(groups.map((g) => g.path).slice(0, 2)).toEqual(['/orders', '/catalog'])
  expect(comparisonView(data, 'OrDeRs', 'errors').counts).toEqual({
    all: 1,
    errors: 1,
    added: 0,
    absent: 0,
    slower: 1
  })
  expect(comparisonView(data, 'GET', 'absent').groups.map((g) => g.path)).toEqual(['/settings'])
  expect(comparisonView(data, 'omitted', 'all').groups).toHaveLength(0)
})

it('waits only on the newest matching main frame and does not revive a previous error', async () => {
  const { log } = fixture()
  const url = 'https://example.org/orders'
  const row = {
    id: 7,
    webContentsId: 17,
    resourceType: 'mainFrame' as const,
    url,
    timestamp: 10,
    method: 'GET'
  }
  log.start(row)
  log.finish({ ...row, timestamp: 13, statusCode: 404 })
  log.start({ ...row, id: 8, timestamp: 30 })
  log.start({ ...row, id: 9, resourceType: 'xhr', timestamp: 31 })
  log.finish({ ...row, id: 9, timestamp: 34, statusCode: 200 })
  const pending = (await log.read()).rows
  expect(failedDocument(pending, url)).toBeUndefined()
  expect(failedDocument(pending, url, true)?.state).toBe('pending')
  log.start({ ...row, id: 10, url: 'https://example.org/new', timestamp: 38 })
  expect(failedDocument((await log.read()).rows, url, true)).toBeUndefined()
})
