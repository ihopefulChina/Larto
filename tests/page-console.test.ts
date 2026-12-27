import { mergeConsoleChanges } from '../src/shared/page-console'
import { expect, it, vi } from 'vitest'
import { PageConsole } from '../src/main/page-console'
import { RustSidecarClient } from '../src/main/rust-sidecar'
import type { ConsoleEntry } from '../src/shared/page-console'

function event(
  message: string,
  level: ConsoleEntry['level'] = 'error',
  source = 'https://dev.test/assets/bundle.js?token=secret#tab',
  line = 4
) {
  return { message, level, source, line, ts: 42 }
}

it('reads one sanitized occurrence, including a retained load, without replay after eviction or clear', async () => {
  const log = new PageConsole(() => {})
  log.navigate('https://dev.test/start')
  log.append(event('same'))
  log.append(event('same'))
  const [first, second] = (await log.read())!.rows
  log.navigate('https://dev.test/reload')
  expect(log.record(first!.id, first!.ts)).toEqual(first)
  expect(log.record(first!.id, second!.ts + 1)).toBeNull()
  expect(log.record(String(first!.id) as unknown as number, first!.ts)).toBeNull()
  expect(log.record(second!.id, second!.ts)?.source).toBe('https://dev.test/assets/bundle.js')
  for (let i = 0; i < 499; i++) log.append(event('same'))
  expect(log.record(first!.id, first!.ts)).toBeNull()
  expect(log.record(second!.id, second!.ts)).toEqual(second)
  log.clear()
  log.append(event('same'))
  expect(log.record(second!.id, second!.ts)).toBeNull()
  log.clear()
})

it('publishes a bounded batch, filters before slicing for MCP, and does not replay a clear', () => {
  vi.useFakeTimers()
  try {
    const notify = vi.fn()
    const log = new PageConsole(notify)
    log.append(event('discard'))
    for (let i = 0; i < 500; i++) log.append(event('evt' + i, i % 2 === 0 ? 'warning' : 'info'))
    expect(notify).not.toHaveBeenCalled()
    vi.advanceTimersByTime(150)
    expect(notify).toHaveBeenCalledExactlyOnceWith({
      received: 501,
      receivedErrors: 1,
      revision: 501,
      epoch: 0,
      document: 0,
      size: 500,
      errors: 0
    })
    expect(log.recent()).toHaveLength(100)
    expect(log.recent(2, 'warning')).toEqual(
      [496, 498].map((i) => event('evt' + i, 'warning', 'https://dev.test/assets/bundle.js'))
    )
    log.append(event('another'))
    log.clear()
    vi.advanceTimersByTime(999)
    expect(notify).toHaveBeenCalledTimes(2)
    expect(log.recent()).toEqual([])
  } finally {
    vi.useRealTimers()
  }
})

it('separates loads and removes the previous origin and opaque documents, including pending results', async () => {
  const log = new PageConsole(vi.fn())
  log.navigate('https://dev.test/a')
  log.append(event('repeat'))
  log.navigate('https://dev.test/b')
  expect(log.status().errors).toBe(0)
  log.append(event('repeat'))
  expect((await log.read())?.groups).toHaveLength(2)
  expect(log.recent()).toHaveLength(2)
  const request = vi.fn().mockResolvedValue({})
  for (const clear of [
    () => log.navigate('https://dev.test:8443/c'),
    () => log.clear(),
    () => log.navigate('data:text/html,abc')
  ]) {
    log.append(event('private'))
    const pending = log.read({ request })
    clear()
    expect(await pending).toBeNull()
    expect(log.recent()).toHaveLength(0)
  }
  log.append(event('same opaque URL'))
  log.navigate('data:text/html,abc')
  expect(log.recent()).toHaveLength(0)
})

it('omits authentication sources, userinfo, URL parameters, fragments and inline payloads', async () => {
  const log = new PageConsole(vi.fn())
  for (const src of [
    'https://accounts.feishu.cn./login',
    'https://passport.larksuite.com/',
    'https://open.feishu.cn',
    '//accounts.feishu.cn/main.js'
  ])
    log.append(event('secret', 'info', src))
  for (const src of [
    'https://user:secret@site.test/page?q=secret#secret',
    '//user:secret@dev.test/a.js?q=secret',
    'data:text/js,secret',
    'local.js?secret',
    'blob:https://dev.test/secret'
  ])
    log.append(event('msg', 'verbose', src))
  expect(log.recent().map((e) => e.source)).toEqual([
    'https://site.test/page',
    'https://dev.test/a.js',
    'data:',
    'local.js',
    'blob:'
  ])
  expect(JSON.stringify(await log.read())).not.toContain('secret')
  log.navigate('https://accounts.feishu.cn/login')
  log.append(event('secret'))
  expect(log.recent()).toEqual([])
})

it('caps memory for long entries without splitting a Unicode pair or grouping clipped lines', async () => {
  const log = new PageConsole(vi.fn())
  const text = 'x'.repeat(16382) + '🍎'.repeat(4)
  for (let i = 0; i < 100; i++) log.append(event(text + i))
  const report = await log.read()
  expect(report!.size).toBeLessThanOrEqual(32)
  expect(report!.groups).toHaveLength(report!.size)
  expect(report!.rows[0]?.message).toBe('x'.repeat(16382) + '…')
  expect(report!.errors).toEqual(report!.size)
  expect(report!.omitted).toEqual({ total: 100 - report!.size, errors: 100 - report!.size })
  expect(report!.loads[0]?.omitted).toEqual(report!.omitted)
})

it('copies the retained UTF-16 units even around lone surrogates and opaque sources', () => {
  const log = new PageConsole(() => {})
  const prefix = '\uFEFF\uD800word\uDC00'
  log.append(event(prefix + 'x'.repeat(20000), 'info', prefix + '.js?omitted'))
  log.append(event('opaque', 'info', 'a'.repeat(1000) + ':omitted'))
  expect(log.recent()[0]?.message.startsWith(prefix)).toBe(true)
  expect(log.recent()[0]?.source).toBe(prefix + '.js')
  expect(log.recent()[1]?.source).toBe('a'.repeat(159) + '…')
})

it('freezes omission counts before awaiting analysis and rejects an incomplete old report', async () => {
  const log = populate()
  for (let i = 0; i < 497; i++) log.append(event('noise', 'info'))
  const local = (await log.read())!
  expect(local.omitted).toEqual({ total: 2, errors: 2 })
  expect(local.loads[0]?.omitted).toEqual({ total: 1, errors: 1 })
  const { groups, current, all, loads } = local
  const request = vi.fn().mockResolvedValue({ groups, current, all, loads })
  const pending = log.read({ request })
  log.append(event('new error'))
  expect(await pending).toEqual(local)
  expect(request.mock.calls[0]?.[1].history).toEqual({
    received: { total: 502, errors: 4 },
    earlier: { total: 1, errors: 1 }
  })
  expect(JSON.stringify(request.mock.calls)).not.toMatch(/noise|duplicate|dev\.test|secret/)
  expect((await log.read())?.omitted).toEqual({ total: 3, errors: 2 })
  log.clear()
  expect((await log.read())?.omitted).toBeUndefined()
})

function populate() {
  const log = new PageConsole(vi.fn())
  log.navigate('https://dev.test/first')
  log.append(event('first'))
  log.navigate('https://dev.test/second')
  log.append(event('duplicate'))
  log.append(event('duplicate', 'info'))
  log.append(event('duplicate', 'error', 'https://dev.test/b.js'))
  log.append(event('duplicate'))
  return log
}
it('sends only integer references, level and current status, discarding stale or extra fields', async () => {
  const log = populate()
  const local = await log.read()
  expect(local?.source).toBe('TypeScript')
  expect(local?.groups).toEqual([
    { first: 1, last: 4, count: 2, members: [1, 4] },
    { first: 3, last: 3, count: 1 },
    { first: 2, last: 2, count: 1 },
    { first: 0, last: 0, count: 1 }
  ])
  expect(local?.current.error).toBe(3)
  expect(local?.all.error).toBe(4)
  const request = vi
    .fn()
    .mockResolvedValueOnce({ ...local, extra: true })
    .mockRejectedValueOnce(Error('missing method'))
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({
      groups: [{ first: 0, last: 999, count: 99 }],
      all: local!.all,
      current: local!.current
    })
  for (let i = 0; i < 4; i++) expect(await log.read({ request })).toEqual(local)
  expect(request.mock.calls[0]).toEqual([
    'console.analyze',
    {
      starts: [0, 1],
      rows: [
        { level: 'error', key: 0, current: false },
        { level: 'error', key: 1, current: true },
        { level: 'info', key: 2, current: true },
        { level: 'error', key: 3, current: true },
        { level: 'error', key: 1, current: true }
      ]
    }
  ])
})

it('rejects legacy, reordered or cross-group occurrence lists even with correct counts', async () => {
  const log = populate()
  const expected = (await log.read())!
  const { groups, current, all, loads } = expected
  for (const members of [undefined, [4, 1], [1, 3], [1, 1, 4], [1, 999]]) {
    const request = vi.fn().mockResolvedValue({
      current,
      all,
      loads,
      groups: [{ first: 1, last: 4, count: 2, ...(members && { members }) }, ...groups.slice(1)]
    })
    expect(await log.read({ request })).toEqual(expected)
  }
})

it('checks load counts, bounds and first error independently of grouping', async () => {
  const log = populate()
  const local = (await log.read())!
  const { groups, current, all, loads } = local
  expect(loads).toEqual([
    { first: 0, last: 0, firstError: 0, counts: { error: 1, info: 0, warning: 0, verbose: 0 } },
    { first: 1, last: 4, firstError: 1, counts: { error: 3, info: 1, warning: 0, verbose: 0 } }
  ])
  for (const replacement of [
    undefined,
    [],
    loads.toReversed(),
    ...[{ firstError: 4 }, { last: 3 }, { counts: all }].map((patch) => [
      loads[0],
      { ...loads[1], ...patch }
    ])
  ]) {
    expect(
      await log.read({
        request: vi.fn().mockResolvedValue({ current, all, groups, loads: replacement })
      })
    ).toEqual(local)
  }
  const pending = log.read({ request: vi.fn().mockResolvedValue({ groups, current, all, loads }) })
  log.navigate('https://dev.test/another')
  expect(await pending).toBeNull()
  expect((await log.read())?.current.error).toBe(0)
  expect(log.recent(1)).toEqual([event('duplicate', 'error', 'https://dev.test/assets/bundle.js')])
})

if (process.env.LARTO_TEST_SIDECAR)
  it('verifies the real Rust result before fallback and does not echo bad metadata', async () => {
    const logger = { debug: vi.fn(), warn: vi.fn() }
    const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR, logger })
    try {
      const log = populate()
      expect(await log.read(client)).toEqual({ ...(await log.read()), source: 'Rust' })
      expect(await log.changes(undefined, client)).toMatchObject({
        source: 'Rust',
        errorRows: [0, 1, 3, 4]
      })
      for (let i = 0; i < 500; i++) {
        log.navigate('https://dev.test/repeat')
        log.append(event('same'))
      }
      log.navigate('https://dev.test/quiet')
      const full = await log.read(client)
      expect(full?.loads).toHaveLength(500)
      expect(full?.omitted).toEqual({ total: 5, errors: 4 })
      expect(full?.loads[0]?.omitted).toBeUndefined()
      expect(full).toEqual({ ...(await log.read()), source: 'Rust' })
      expect(
        await client.tryRequest('console.analyze', { rows: [{ message: 'private-text' }] })
      ).toBeNull()
      expect(JSON.stringify(logger.debug.mock.calls)).not.toContain('private-text')
    } finally {
      await client.close()
    }
  })

it('keeps different sources with the same truncated prefix separate', async () => {
  const log = new PageConsole(() => {})
  for (const prefix of ['https://example.test/' + 'p'.repeat(520), 'file' + 'q'.repeat(170)]) {
    for (const suffix of ['1', '2'])
      log.append(event('failure', 'error', prefix + suffix + '.js?secret'))
  }
  const report = await log.read()
  expect(report!.groups).toHaveLength(4)
  expect(log.recent().every((row) => row.source.endsWith('…'))).toBe(true)
  expect(JSON.stringify(report)).not.toContain('secret')
})

it('distinguishes an actual ellipsis at either limit from a truncated entry', async () => {
  const log = new PageConsole(() => {})
  const message = 'm'.repeat(16383) + '…'
  const source = 's'.repeat(159) + '…'
  for (let i = 0; i < 2; i++) {
    log.append(event(message, 'error', source))
    log.append(event(message + 'x', 'error', source))
    log.append(event(message, 'error', source + 'x'))
  }
  const report = (await log.read())!
  expect(report.groups).toHaveLength(5)
  expect(report.groups.find((group) => group.count === 2)?.members).toEqual([0, 3])
  expect(new Set(report.rows.map((row) => row.message)).size).toBe(1)
  expect(new Set(report.rows.map((row) => row.source)).size).toBe(1)
})

it('counts paused output even when an earlier error has rolled out of the buffer', async () => {
  const log = populate()
  const first = log.status()
  log.append(event('one more'))
  log.navigate('https://dev.test/quiet')
  for (let i = 0; i < 500; i++) log.append(event('noise', 'info'))
  const status = log.status()
  expect(status.received - first.received).toBe(501)
  expect(status.receivedErrors - first.receivedErrors).toBe(1)
  expect(status.errors).toBe(0)
  log.clear()
  expect(log.status()).toMatchObject({ received: 0, receivedErrors: 0 })
})

it('transfers only unseen text and rebuilds the exact retained slice, including rollover and clears', async () => {
  const log = populate()
  const first = (await log.read())!
  const cursor = { epoch: first.epoch, lastId: first.rows.at(-1)!.id }
  log.append(event('after cursor', 'warning'))
  const next = (await log.changes(cursor))!
  expect(next.rows.map((r) => r.message)).toEqual(['after cursor'])
  expect(next.errorRows).toEqual([0, 1, 3, 4])
  expect(mergeConsoleChanges(first, next)?.rows).toEqual((await log.read())!.rows)
  expect(mergeConsoleChanges(undefined, next)).toBeUndefined()
  expect(mergeConsoleChanges({ ...first, epoch: first.epoch + 1 }, next)).toBeUndefined()
  expect(mergeConsoleChanges({ ...first, rows: first.rows.slice(0, -1) }, next)).toBeUndefined()
  for (let i = 0; i < 496; i++) log.append(event('rollover ' + i, 'info'))
  const rolled = (await log.changes(cursor))!
  expect(rolled.rows).toHaveLength(497)
  expect(mergeConsoleChanges(first, rolled)?.rows).toEqual((await log.read())!.rows)
  log.navigate('https://dev.test/reloaded')
  const later = (await log.changes(cursor))!
  expect(mergeConsoleChanges(first, later)?.rows).toEqual((await log.read())!.rows)
  log.clear()
  log.append(event('new site'))
  const cleared = (await log.changes(cursor))!
  expect(mergeConsoleChanges(first, cleared)?.rows.map((r) => r.message)).toEqual(['new site'])
  const pending = log.changes(cursor)
  log.clear()
  expect(await pending).toBeNull()
})

it('rejects incomplete or reordered error positions and never sends message bodies', async () => {
  const log = populate()
  const current = (await log.read())!
  const { current: doc, all, groups, loads } = current
  for (const errorRows of [
    undefined,
    [0],
    [1, 0, 3, 4],
    [0, 1, 3, 3],
    [0, 1, 3, 4, 500],
    [0, 1, 3, 4]
  ]) {
    const request = vi.fn().mockResolvedValue({ current: doc, all, groups, loads, errorRows })
    const result = (await log.changes(undefined, { request }))!
    expect(result.errorRows).toEqual([0, 1, 3, 4])
    expect(result.source).toBe(errorRows?.join(',') === '0,1,3,4' ? 'Rust' : 'TypeScript')
    expect(JSON.stringify(request.mock.calls)).not.toMatch(
      /dev.test|duplicate|secret|\.js|document|lastId/
    )
  }
})
