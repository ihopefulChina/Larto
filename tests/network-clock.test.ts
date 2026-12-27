import { afterEach, expect, it, vi } from 'vitest'
import { NetworkLog, analyzeNetwork } from '../src/main/network-log'
import { RustSidecarClient } from '../src/main/rust-sidecar'
import {
  advanceNetwork,
  advanceSelection,
  networkCursor,
  selectionSample,
  type NetworkFrame,
  type NetworkRefresh
} from '../src/shared/network-clock'
import { selectionStats } from '../src/shared/network-selection'
import { networkView } from '../src/renderer/src/lib/network-view'

afterEach(() => {
  vi.restoreAllMocks()
})

const start = (id: number, timestamp: number) => ({
  id,
  timestamp,
  webContentsId: 11,
  method: 'GET',
  resourceType: 'xhr' as const,
  url: 'https://local.test/private?secret=token'
})
const end = (id: number, timestamp: number, statusCode = 200) => ({
  id,
  timestamp,
  webContentsId: 11,
  statusCode
})

function frame(update: NetworkRefresh | null) {
  if (!update || !('report' in update)) throw Error('missing snapshot')
  return update
}

async function checkTick(log: NetworkLog, previous: NetworkFrame, atMs: number) {
  const request = vi.fn()
  const update = await log.watch(networkCursor(previous), { request })
  expect(update).toEqual({ revision: previous.revision, nowMs: atMs })
  expect(request).not.toHaveBeenCalled()
  const next = advanceNetwork(previous, update!)!
  const full = await log.read()
  expect(next.report).toEqual({ ...full, source: previous.report.source })
  // An elapsed-time filter can start matching a new request between ticks.
  for (const rows of [
    next.report.rows,
    next.report.rows.slice(1),
    ...['', 'duration:>=1s', 'is:slow', 'is:pending', 'is:cached'].map(
      (query) => networkView(next.report, query, 'all', true).rows
    )
  ]) {
    const elapsed = next.advancedMs ?? 0
    const sample = selectionSample(rows, elapsed)
    expect(advanceSelection(selectionStats(sample), elapsed)).toEqual(selectionStats(rows))
  }
  return next
}

function streaming() {
  const log = new NetworkLog(() => 11)
  const listeners: Record<string, (details: unknown) => void> = {}
  const hooks = Object.fromEntries(
    [
      'onBeforeRequest',
      'onSendHeaders',
      'onResponseStarted',
      'onCompleted',
      'onBeforeRedirect',
      'onErrorOccurred'
    ].map((name) => [
      name,
      (_: unknown, fn: (details: unknown) => void) => {
        listeners[name] = fn
      }
    ])
  )
  log.install(hooks as unknown as Electron.WebRequest)
  log.start({ ...start(1, 100), resourceType: 'mainFrame' })
  log.finish(end(1, 200, 302), true)
  log.start(start(2, 230))
  listeners.onSendHeaders!(end(2, 241))
  log.start(start(1, 250))
  listeners.onSendHeaders!(end(1, 255))
  listeners.onResponseStarted!(end(1, 288))
  return { log, listeners }
}

it('extends only the moving endpoint, including shared time, the last tied peak and every redirect hop', async () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(300)
  const { log } = streaming()
  const first = frame(await log.watch())
  expect(first.clock).toEqual({ atMs: 300, pending: [1, 2], chainRows: [0, 2], extendPeak: true })
  const frozen = structuredClone(first)
  now.mockReturnValue(1230)
  const second = await checkTick(log, first, 1230)
  expect(second.report.summary.slow).toBe(1)
  expect(second.report.rows.map((row) => row.chain?.spanMs)).toEqual([1130, undefined, 1130])
  expect(second.report.rows[0]?.phases?.receiveMs).toBe(942)
  expect(second.report.rows[1]?.phases?.waitMs).toBe(989)
  expect(second.report.peaks?.at(-1)?.durationMs).toBe(980)
  now.mockReturnValue(1320)
  const third = await checkTick(log, second, 1320)
  expect(third.report.summary.slow).toBe(2)
  expect(third.report).toEqual((await checkTick(log, first, 1320)).report)
  expect(first).toEqual(frozen)
})

it('does not extend a historical peak or an earlier overlap on a lone pending request', async () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(320)
  const { log } = streaming()
  log.finish(end(2, 310, 503))
  const before = frame(await log.watch())
  expect(before.clock?.extendPeak).toBe(false)
  now.mockReturnValue(1500)
  const after = await checkTick(log, before, 1500)
  expect(after.report.rows[1]).toBe(before.report.rows[1])
  expect(after.report.rows[0]?.overlap).toEqual({ count: 1, sharedMs: 60 })
  expect(after.report.peaks).toBe(before.report.peaks)
})

it('resamples at boundaries, on clock reversal, response, baseline, completion and clear', async () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(250)
  const { log, listeners } = streaming()
  const early = frame(await log.watch())
  expect(early.clock).toBeUndefined()
  now.mockReturnValue(288)
  expect(frame(await log.watch(networkCursor(early))).clock).toBeUndefined()
  now.mockReturnValue(303)
  const before = frame(await log.watch(networkCursor(early)))
  expect(before.clock).toBeDefined()
  now.mockReturnValue(301)
  const earlier = frame(await log.watch(networkCursor(before)))
  expect(earlier.clock?.atMs).toBe(301)
  listeners.onResponseStarted!(end(2, 299))
  const received = frame(await log.watch(networkCursor(earlier)))
  expect(received.report.rows[1]?.phases?.receiveMs).toBe(2)
  const mark = log.setBaseline()!
  const marked = frame(await log.watch(networkCursor(received)))
  expect(marked.baseline).toEqual(mark)
  now.mockReturnValue(1600)
  expect((await checkTick(log, marked, 1600)).baseline).toEqual(mark)
  log.discardBaseline(mark.id)
  const unmarked = frame(await log.watch(networkCursor(marked)))
  expect(unmarked.baseline).toBeUndefined()
  log.finish(end(2, 1700))
  log.finish(end(1, 1701))
  const done = frame(await log.watch(networkCursor(unmarked)))
  expect(done.clock).toBeUndefined()
  expect(await log.watch(networkCursor(done))).toBeNull()
  log.clear()
  expect(frame(await log.watch(networkCursor(before))).report.rows).toEqual([])
})

it('requires the matching clock and a valid sample, and preserves the legacy read shape', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(300)
  const { log } = streaming()
  const first = frame(await log.watch())
  const { revision } = first
  const tick = { revision, nowMs: 350 }
  expect(advanceNetwork(undefined, tick)).toBeUndefined()
  expect(advanceNetwork(first, { revision: revision + 1, nowMs: 350 })).toBeUndefined()
  expect(advanceNetwork(first, { revision, nowMs: 299 })).toBeUndefined()
  expect(advanceNetwork(first, { revision, nowMs: NaN })).toBeUndefined()
  expect(advanceNetwork(first, { revision, nowMs: 300 })).toBe(first)
  const full = frame(await log.poll(revision))
  expect(full.clock).toBeUndefined()
  expect(full.report).toEqual(first.report)
  expect(advanceNetwork(full, tick)).toBeUndefined()
  expect(
    advanceNetwork({ ...first, clock: { ...first.clock!, pending: [0, 2] } }, tick)
  ).toBeUndefined()
})

it('validates the clock against the full snapshot and never includes paths or IDs in the request', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(300)
  const { log } = streaming()
  const local = frame(await log.watch())
  for (const bad of [
    {},
    { clock: { ...local.clock, pending: [0, 1] } },
    { clock: { ...local.clock, extendPeak: false } },
    { clock: { ...local.clock, atMs: 299 } },
    { clock: { ...local.clock, url: 'secret' } }
  ]) {
    const request = vi.fn().mockImplementation(async (_, { observations, nowMs }) => ({
      ...analyzeNetwork(observations, nowMs),
      ...bad
    }))
    expect(await log.watch(undefined, { request })).toEqual(local)
    expect(request).toHaveBeenCalledExactlyOnceWith(
      'network.analyze',
      expect.objectContaining({ includeClock: true })
    )
    expect(JSON.stringify(request.mock.calls)).not.toMatch(
      /local\.test|private|secret|token|webContentsId|requestId/
    )
  }
  const old = { request: vi.fn().mockRejectedValue(new Error('unknown field')) }
  expect(await log.watch(undefined, old)).toEqual(local)
})

it('keeps concurrent reads consistent and discards an in-flight plan after clear', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(300)
  const { log } = streaming()
  const gate = Promise.withResolvers<void>()
  const client = { request: vi.fn().mockImplementation(async () => gate.promise) }
  const watch = log.watch(undefined, client)
  const read = log.read(client)
  expect(client.request).toHaveBeenCalledTimes(1)
  log.clear()
  log.start(start(3, 290))
  gate.resolve()
  expect(await watch).toBeNull()
  expect((await read).rows).toEqual([])
  expect(frame(await log.watch()).report.rows[0]!.startMs).toBe(290)
})

it.runIf(process.env.LARTO_TEST_SIDECAR)(
  'uses the packaged Rust clock up to 300 rows without repeating analysis',
  async () => {
    const now = vi.spyOn(Date, 'now')
    const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR! })
    try {
      for (const count of [1, 2, 20, 300]) {
        now.mockReturnValue(800)
        const { log } = streaming()
        if (count === 1) log.finish(end(2, 310))
        for (let i = 2; i < count; i++) log.start(start(i + 1, 350 + i))
        const snapshot = frame(await log.watch(undefined, client))
        expect(snapshot.report.source).toBe('Rust')
        expect(snapshot.clock?.pending).toHaveLength(count)
        now.mockReturnValue(2400)
        await checkTick(log, snapshot, 2400)
      }
    } finally {
      await client.close()
    }
  }
)
