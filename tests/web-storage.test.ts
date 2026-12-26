import type { WebContents } from 'electron'
import { describe, it, expect, vi } from 'vitest'
import { StorageAccess, storageInventory } from '../src/main/web-storage'
import { RustSidecarClient } from '../src/main/rust-sidecar'
import { STORAGE_COMMAND, type StorageRequest } from '../src/shared/web-storage'
import type { StorageComparison, StorageSnapshot } from '../src/shared/web-storage'
import { orderedEntries, restoreEntry, storageEntries } from '../src/renderer/src/lib/storage-view'

const row = (key: string, valueUnits: number) => ({ key, keyUnits: key.length, valueUnits })
const rows = { local: [row('🚀', 1), row('private-key', 2), row('', 3)], session: [row('🚀', 0)] }
const expected = {
  bytes: 42,
  local: { sizes: [6, 26, 6], largestFirst: [1, 0, 2], bytes: 38 },
  session: { sizes: [4], largestFirst: [0], bytes: 4 }
}
const measurements = {
  local: [
    [2, 1],
    [11, 2],
    [0, 3]
  ],
  session: [[2, 0]]
}

describe('Web Storage measurements', () => {
  it('keeps names and contents local, orders ties stably and validates every dimension', async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce(expected)
      .mockResolvedValueOnce({ ...expected, bytes: 44 })
      .mockResolvedValueOnce({ ...expected, local: { ...expected.local, largestFirst: [1, 2, 0] } })
      .mockRejectedValueOnce(new Error('old version'))
    expect(await storageInventory(rows, { request })).toEqual({ usage: expected, source: 'Rust' })
    for (let i = 0; i < 3; i++)
      expect(await storageInventory(rows, { request })).toEqual({
        usage: expected,
        source: 'TypeScript'
      })
    expect(request.mock.calls).toEqual(
      Array.from({ length: 4 }, () => ['site_data.inventory', measurements])
    )
    expect((await storageInventory({ local: [], session: [] })).usage.bytes).toBe(0)
  })
  it('checks the index map, complete flag, same-size changes and both areas before using Rust', async () => {
    const comparison: StorageComparison = {
      local: { previousCount: 3, links: [[2, true], null, [0, false]], complete: true },
      session: { previousCount: 2, links: [[1, true]], complete: false }
    }
    const usage = {
      ...expected,
      local: {
        ...expected.local,
        changes: { current: [2, null, 0], added: [1], modified: [0], removed: [1], complete: true }
      },
      session: {
        ...expected.session,
        changes: { current: [null, 0], added: [], modified: [], removed: [], complete: false }
      }
    }
    const request = vi
      .fn()
      .mockResolvedValueOnce(usage)
      .mockResolvedValueOnce(expected)
      .mockResolvedValueOnce({
        ...usage,
        local: { ...usage.local, changes: { ...usage.local.changes, current: [0, null, 2] } }
      })
      .mockResolvedValueOnce({
        ...usage,
        session: { ...usage.session, changes: { ...usage.session.changes, complete: true } }
      })
      .mockRejectedValueOnce(new Error('missing method'))
    expect(await storageInventory(rows, { request }, comparison)).toEqual({ usage, source: 'Rust' })
    for (let i = 0; i < 4; i++)
      expect(await storageInventory(rows, { request }, comparison)).toEqual({
        usage,
        source: 'TypeScript'
      })
    expect(request.mock.calls).toEqual(
      Array.from({ length: 5 }, () => ['site_data.inventory', { ...measurements, comparison }])
    )
  })

  it('never forwards extra fields or ambiguous row references to the sidecar', async () => {
    const request = vi.fn()
    const session = { previousCount: 0, links: [null], complete: true }
    const local: StorageComparison['local'] = {
      previousCount: 1,
      links: [[0, false], null, null],
      complete: true
    }
    const extra = { ...local, value: 'private-value' }
    await storageInventory(rows, { request }, { local: extra, session })
    expect(request).toHaveBeenLastCalledWith('site_data.inventory', {
      ...measurements,
      comparison: { local, session }
    })
    for (const invalid of [
      { ...local, links: [[0, true], [0, false], null] },
      { ...local, links: [[1, false], null, null] },
      { ...local, links: [null] },
      { ...local, previousCount: 4097 },
      { ...local, links: [[0, 'private-value'], null, null] }
    ]) {
      const result = await storageInventory(rows, { request }, {
        local: invalid,
        session
      } as StorageComparison)
      expect(result.usage).toEqual(expected)
      expect(request).toHaveBeenLastCalledWith('site_data.inventory', measurements)
    }
  })
  if (process.env.LARTO_TEST_SIDECAR)
    it('uses the real sidecar up to the per-area limit', async () => {
      const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR })
      try {
        expect(await storageInventory(rows, client)).toEqual({ source: 'Rust', usage: expected })
        const entries = Array.from({ length: 4096 }, (_, i) => row('k' + i, i))
        const result = await storageInventory({ local: entries, session: entries }, client)
        expect(result.source).toBe('Rust')
        expect(result.usage.local.largestFirst[0]).toBe(4095)
        expect(result.usage.session.largestFirst[4095]).toBe(0)
        const comparison: StorageComparison = {
          local: {
            previousCount: 4096,
            links: entries.map((_, i) => [4095 - i, true]),
            complete: true
          },
          session: { previousCount: 4096, links: entries.map(() => null), complete: true }
        }
        const diff = await storageInventory(
          { local: entries, session: entries },
          client,
          comparison
        )
        expect(diff.source).toBe('Rust')
        expect(diff.usage.local.changes?.current[4095]).toBe(0)
        expect(diff.usage.local.changes?.modified).toHaveLength(4096)
        expect(diff.usage.session.changes?.added).toHaveLength(4096)
        expect(diff.usage.session.changes?.removed).toHaveLength(4096)
      } finally {
        await client.close()
      }
    })
})

it('keeps deleted records out of the live index space and matches a saved key by exact length', async () => {
  const key = 'k'.repeat(512)
  const truncated = { ...row(key, 100), keyUnits: 513 }
  const snapshot = async (
    local: typeof rows.local,
    comparison?: StorageComparison
  ): Promise<StorageSnapshot> => ({
    kind: 'rows',
    rows: { local, session: [] },
    counts: { local: local.length, session: 0 },
    snapshot: 'snapshot',
    origin: 'https://a.test',
    ...(await storageInventory({ local, session: [] }, undefined, comparison))
  })
  const previous = await snapshot([row('removed', 6), truncated, row(key, 0)])
  const before = storageEntries(previous, 'local')
  const data = await snapshot([{ ...truncated, valueUnits: 99 }, row(key, 0), row('another', 8)], {
    local: { previousCount: 3, links: [[1, true], [2, false], null], complete: true },
    session: { previousCount: 0, links: [], complete: true }
  })
  const items = storageEntries(data, 'local', previous)
  const long = before.find((e) => e.index === 1)
  const lost = before.find((e) => e.index === 0)
  expect(restoreEntry(items, data, 'local', long)).toMatchObject({
    change: 'modified',
    index: 0,
    beforeBytes: 1226,
    bytes: 1224
  })
  expect(restoreEntry(items, data, 'local', long, key)?.index).toBe(1)
  expect(restoreEntry(items, data, 'local', lost)?.index).toBeUndefined()
  const removed = orderedEntries(items, false, 'REM', 'removed')
  expect(removed).toHaveLength(1)
  expect(restoreEntry(items, data, 'local', lost)).toBe(removed[0])
  expect(restoreEntry(items, data, 'local', removed[0])).toBeNull()
  expect(restoreEntry(items, data, 'local', null)).toBeNull()
  expect(restoreEntry(items, data, 'local', undefined)).toBeUndefined()
  expect(restoreEntry(before, previous, 'local', long)).toBeNull()
  expect(orderedEntries(items, true, '', 'added').map((e) => e.row.key)).toEqual(['another'])
})

function fixture() {
  const access = new StorageAccess()
  const send = vi.fn()
  const guest = { mainFrame: { send } } as unknown as WebContents
  const target = { guest, owner: 'A', origin: 'https://a.test', documentId: 'one' }
  const request = () => access.request(target, { op: 'list' }, () => true)
  const last = () => send.mock.calls.at(-1)![1] as StorageRequest
  return { access, send, target, request, last }
}

it('ignores a different guest, stale response, stale owner and late screenshot', async () => {
  const { access, send, target, request, last } = fixture()
  const earlier = access.captureWindow(async () => 'frame')
  const first = request()
  const old = last()
  expect(send.mock.calls[0]![0]).toBe(STORAGE_COMMAND)
  const second = request()
  const current = last()
  await expect(first).resolves.toEqual({ kind: 'error', reason: 'expired' })
  access.forget('old')
  access.receive({} as WebContents, current.id, { kind: 'error', reason: 'expired' })
  access.receive(target.guest, old.id, { kind: 'error', reason: 'unknown' })
  access.receive(target.guest, current.id, { kind: 'rows', rows, counts: { local: 3, session: 1 } })
  await expect(second).resolves.toMatchObject({ snapshot: current.id, rows, usage: expected })
  const capture = vi.fn()
  expect(await access.captureWindow(capture)).toBeNull()
  expect(capture).not.toHaveBeenCalled()
  access.forget()
  expect(await earlier).toBeNull()
  expect(last().command).toEqual({ op: 'forget' })
  const count = send.mock.calls.length
  expect(
    await access.request(
      target,
      { op: 'delete', index: 0, area: 'local', snapshot: current.id },
      () => true
    )
  ).toEqual({ kind: 'error', reason: 'expired' })
  expect(send).toHaveBeenCalledTimes(count)
})

it('only refreshes within the same active inspector and drops stale analysis after another refresh', async () => {
  const { access, send, target, last, request } = fixture()
  const first = request()
  const reply = { kind: 'rows' as const, rows, counts: { local: 3, session: 1 } }
  const id = last().id
  access.receive(target.guest, id, reply)
  await first
  const refresh = { op: 'list', previous: id } as const
  for (const diff of [
    { owner: 'B' },
    { documentId: 'two' },
    { origin: 'https://other.test' },
    { guest: {} as WebContents }
  ]) {
    expect(await access.request({ ...target, ...diff }, refresh, () => true)).toEqual({
      kind: 'error',
      reason: 'expired'
    })
  }
  expect(send).toHaveBeenCalledTimes(1)
  let resolve!: (value: unknown) => void
  const client = {
    request: vi.fn(
      () =>
        new Promise((r) => {
          resolve = r
        })
    )
  } as unknown as RustSidecarClient
  const old = access.request(target, refresh, () => true, client)
  expect(send).toHaveBeenCalledTimes(2)
  expect(last().command).toEqual(refresh)
  access.receive(target.guest, last().id, reply)
  await Promise.resolve()
  const latest = access.request(target, refresh, () => true)
  access.receive(target.guest, last().id, reply)
  expect(await latest).toMatchObject({ snapshot: last().id, usage: expected })
  resolve(expected)
  expect(await old).toEqual({ kind: 'error', reason: 'expired' })
  access.forget()
  const count = send.mock.calls.length
  expect(await access.request(target, refresh, () => true)).toEqual({
    kind: 'error',
    reason: 'expired'
  })
  expect(send).toHaveBeenCalledTimes(count)
})

it('never retries an uncertain delete or delivers a late result after navigation', async () => {
  vi.useFakeTimers()
  try {
    const { access, send, target, request, last } = fixture()
    const started = request()
    const snapshot = last().id
    access.receive(target.guest, snapshot, { kind: 'rows', rows, counts: { local: 3, session: 1 } })
    await started
    const answer = access.request(
      target,
      { op: 'delete', index: 0, area: 'local', snapshot },
      () => true
    )
    const token = last().id
    await vi.advanceTimersByTimeAsync(5200)
    expect(await answer).toEqual({ kind: 'error', reason: 'unknown' })
    expect(send).toHaveBeenCalledTimes(2)
    access.receive(target.guest, token, { kind: 'saved' })
    const later = request()
    access.forget()
    expect(await later).toEqual({ kind: 'error', reason: 'expired' })
  } finally {
    vi.useRealTimers()
  }
})
it('authorizes each write once, only for the current pending guest, and rejects oversized drafts before sending', async () => {
  const { access, send, target, request, last } = fixture()
  const start = request()
  const snapshot = last().id
  expect(access.authorize(target.guest, snapshot)).toBe(false)
  access.receive(target.guest, snapshot, { kind: 'rows', rows, counts: { local: 3, session: 1 } })
  await start
  const command = { op: 'add', key: 'probe', value: 'test', area: 'local', snapshot } as const
  for (const change of [{ key: 'k'.repeat(513) }, { value: '💧'.repeat(65537) }]) {
    expect(await access.request(target, { ...command, ...change }, () => true)).toEqual({
      kind: 'error',
      reason: 'large'
    })
  }
  expect(send).toHaveBeenCalledTimes(1)
  const first = access.request(target, command, () => true)
  const token = last().id
  expect(access.authorize({} as WebContents, token)).toBe(false)
  expect(access.authorize(target.guest, 'other')).toBe(false)
  expect(access.authorize(target.guest, token)).toBe(true)
  expect(access.authorize(target.guest, token)).toBe(false)
  access.receive(target.guest, token, { kind: 'error', reason: 'quota' })
  await first
  let current = true
  const second = access.request(target, command, () => current)
  current = false
  expect(access.authorize(target.guest, last().id)).toBe(false)
  access.forget()
  expect(await second).toEqual({ kind: 'error', reason: 'expired' })
  const next = request()
  access.receive(target.guest, last().id, { kind: 'rows', rows, counts: { local: 3, session: 1 } })
  await next
  const third = access.request(target, { ...command, snapshot: last().id }, () => true)
  const late = last().id
  access.forget()
  expect(access.authorize(target.guest, late)).toBe(false)
  expect(await third).toEqual({ kind: 'error', reason: 'expired' })
})
it('holds the screenshot shield through a stalled shell until the right owner has closed', async () => {
  vi.useFakeTimers()
  try {
    const { access, request } = fixture()
    const start = request()
    access.forget()
    await start
    access.release('other')
    await vi.advanceTimersByTimeAsync(2000)
    const capture = vi.fn(async () => 'safe')
    expect(await access.captureWindow(capture)).toBeNull()
    access.release('A')
    expect(await access.captureWindow(capture)).toBeNull()
    await vi.advanceTimersByTimeAsync(301)
    expect(await access.captureWindow(capture)).toBe('safe')
    expect(capture).toHaveBeenCalledTimes(1)
  } finally {
    vi.useRealTimers()
  }
})
