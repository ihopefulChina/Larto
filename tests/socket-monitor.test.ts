import { emptySocketFilter, socketKinds, socketDirections } from '../src/shared/sockets'
import { EventEmitter } from 'node:events'
import type { Debugger } from 'electron'
import { expect, it, vi } from 'vitest'
import { SocketMonitor } from '../src/main/socket-monitor'
import { RustSidecarClient } from '../src/main/rust-sidecar'

const page = 'https://local.test/app'
function setup() {
  const changed = vi.fn()
  const monitor = new SocketMonitor(changed)
  const sendCommand = vi.fn(async (method: string, ..._args: unknown[]): Promise<unknown> => {
    if (method === 'Target.getTargetInfo') return { targetInfo: { targetId: 'guest' } }
    if (method === 'Target.attachToTarget') return { sessionId: 'socket' }
    return {}
  })
  const dbg = Object.assign(new EventEmitter(), { isAttached: () => true, sendCommand })
  const start = (text = false, url = page) =>
    monitor.start(dbg as unknown as Debugger, url, text, () => true)
  const feed = (
    kind: string,
    props: Record<string, unknown> = {},
    key = 'internal-id',
    sid = 'socket'
  ) => dbg.emit('message', {}, 'Network.webSocket' + kind, { requestId: key, ...props }, sid)
  const create = (
    key = 'internal-id',
    url = 'wss://user:pass@local.test/events?q=private#secret'
  ) => feed('Created', { url }, key)
  const frame = (
    timestamp = 1,
    payloadData = 'sensitive',
    key = 'internal-id',
    opcode = 1,
    sent = false
  ) =>
    feed(
      sent ? 'FrameSent' : 'FrameReceived',
      { timestamp, response: { opcode, payloadData } },
      key
    )
  return { monitor, changed, dbg, sendCommand, start, feed, create, frame }
}

it('opens only the child Network domain, ignores other sessions and releases it once', async () => {
  const { monitor, changed, dbg, sendCommand, start, create, frame, feed } = setup()
  expect(await start()).toBe(true)
  expect(await start()).toBe(false)
  expect(sendCommand.mock.calls).toEqual([
    ['Target.getTargetInfo'],
    ['Target.attachToTarget', { targetId: 'guest', flatten: true }],
    [
      'Network.enable',
      { maxPostDataSize: 0, maxTotalBufferSize: 0, maxResourceBufferSize: 0 },
      'socket'
    ]
  ])
  create()
  feed(
    'FrameReceived',
    { response: { opcode: 1, payloadData: 'sensitive' } },
    'internal-id',
    'root'
  )
  frame()
  const data = (await monitor.read())!
  expect(data.frames).toHaveLength(1)
  expect(data.connections[0]?.address).toBe('wss://local.test/events')
  expect(monitor.preview(data.frames[0]!.id)).toBeNull()
  expect(await monitor.read(data.revision)).toBeNull()
  expect(JSON.stringify(data)).not.toMatch(/internal-id|user|pass|private|secret|sensitive/)
  monitor.stop()
  frame()
  monitor.stop()
  expect(changed.mock.calls).toEqual([[true], [false]])
  expect(dbg.listenerCount('message')).toBe(0)
  expect(sendCommand.mock.calls.slice(3)).toEqual([
    ['Target.detachFromTarget', { sessionId: 'socket' }]
  ])
  expect((await monitor.read())!.frames).toHaveLength(1)
})

it('does not admit login endpoints or orphaned events and keeps only the numeric upgrade failure', async () => {
  const { monitor, start, feed, create, frame } = setup()
  expect(await start(true, 'https://open.feishu.cn./x')).toBe(false)
  await start()
  create('hidden', 'wss://open.feishu.cn./events')
  create('other', 'http://localhost')
  frame(1, 'token', 'hidden')
  create()
  feed('FrameError', {
    errorMessage: 'Error during WebSocket handshake: Unexpected response code: 403 secret'
  })
  feed('Closed')
  frame()
  const data = (await monitor.read())!
  expect(data.connections).toMatchObject([{ state: 'error', status: 403 }])
  expect(data.frames).toEqual([])
  expect(JSON.stringify(data)).not.toContain('secret')
})

it('separates connection clocks, counts UTF-8 and decoded bytes, and checks the anonymous Rust reply', async () => {
  const { monitor, start, feed, create, frame } = setup()
  await start(true)
  create()
  feed('WillSendHandshakeRequest', {
    timestamp: 1,
    request: { headers: { authorization: 'token' } }
  })
  feed('HandshakeResponseReceived', {
    timestamp: 1.021,
    response: { status: 101, headers: { cookie: 'secret' } }
  })
  frame(1.025, '中', 'internal-id', 1, true)
  create('second')
  frame(4, 'hidden', 'second')
  frame(1.05, 'AAE=', 'internal-id', 2)
  const request = vi.fn().mockResolvedValue({ streams: [], gapsMs: [99] })
  const data = (await monitor.read(undefined, { request }))!
  expect(data.source).toBe('TypeScript')
  expect(data.connections[0]).toMatchObject({ status: 101, handshakeMs: 21 })
  expect(data.streams[0]).toEqual({
    sent: 1,
    received: 1,
    sentBytes: 3,
    receivedBytes: 2,
    longestGapMs: 25
  })
  expect(data.gapsMs).toEqual([null, null, 25])
  expect(JSON.stringify([data, request.mock.calls])).not.toMatch(
    /hidden|中|AAE|cookie|authorization|token|secret/
  )
  expect(JSON.stringify(request.mock.calls)).not.toMatch(/local.test|internal-id|second|wss|events/)
  expect(monitor.preview(data.frames[0]!.id)).toEqual({ text: '中', clipped: false })
  expect(monitor.preview(data.frames[2]!.id)).toBeNull()
  request.mockRejectedValueOnce(new Error('unknown method'))
  expect(await monitor.read(undefined, { request })).toEqual(data)
})

it('keeps bounded text and frames, evicts previous previews and never reuses their ids', async () => {
  const { monitor, start, create, frame } = setup()
  await start(true)
  create()
  frame(1, 'a'.repeat(2047) + '😀')
  const id = (await monitor.read())!.frames[0]!.id
  expect(monitor.preview(id)).toEqual({ text: 'a'.repeat(2047), clipped: true })
  for (let i = 0; i < 300; i++) frame(i + 2)
  const full = (await monitor.read())!
  expect(full.frames).toHaveLength(300)
  expect(full.connections[0]?.dropped).toBe(1)
  expect(full.gapsMs[0]).toBeNull()
  expect(monitor.preview(id)).toBeNull()
  for (let i = 0; i < 32; i++) create('new' + i)
  frame()
  const smaller = (await monitor.read())!
  expect(smaller.connections).toHaveLength(32)
  expect(smaller.omitted).toBe(1)
  expect(smaller.frames).toHaveLength(0)
  expect(monitor.preview(full.frames[10]!.id)).toBeNull()
})

it('retires old requests on reload and revokes snapshots on identity or origin change', async () => {
  const { monitor, start, create, frame } = setup()
  await start(true)
  create()
  frame()
  const id = (await monitor.read())!.frames[0]!.id
  monitor.navigate(page + '/new')
  frame()
  expect((await monitor.read())!.frames).toHaveLength(1)
  expect((await monitor.read())!.connections[0]?.state).toBe('ended')
  expect(monitor.recording).toBe(true)
  const old = monitor.read()
  monitor.navigate('http://local.test')
  expect(await old).toBeNull()
  expect(monitor.recording).toBe(false)
  expect(monitor.preview(id)).toBeNull()
  await start()
  frame()
  expect((await monitor.read())!.frames).toEqual([])
  create()
  frame()
  const previous = monitor.read()
  monitor.clear()
  expect(await previous).toBeNull()
  expect((await monitor.read())!.connections).toEqual([])
})

it('releases failed and superseded attachments and stops on unexpected child disconnect', async () => {
  const { monitor, dbg, start, sendCommand } = setup()
  const late = Promise.withResolvers<unknown>()
  sendCommand
    .mockResolvedValueOnce({ targetInfo: { targetId: 'guest' } })
    .mockReturnValueOnce(late.promise)
  const starting = start()
  await Promise.resolve()
  monitor.clear()
  late.resolve({ sessionId: 'late' })
  expect(await starting).toBe(false)
  expect(sendCommand).toHaveBeenLastCalledWith('Target.detachFromTarget', { sessionId: 'late' })
  sendCommand
    .mockResolvedValueOnce({ targetInfo: { targetId: 'guest' } })
    .mockResolvedValueOnce({ sessionId: 'failed' })
    .mockRejectedValueOnce(new Error())
  expect(await start()).toBe(false)
  expect(sendCommand).toHaveBeenLastCalledWith('Target.detachFromTarget', { sessionId: 'failed' })
  await start()
  dbg.emit('message', {}, 'Target.detachedFromTarget', { sessionId: 'other' }, '')
  expect(monitor.recording).toBe(true)
  dbg.emit('message', {}, 'Target.detachedFromTarget', { sessionId: 'socket' }, '')
  expect((await monitor.read())!.interrupted).toBe(true)
  expect(dbg.listenerCount('message')).toBe(0)
})

it.runIf(process.env.LARTO_TEST_SIDECAR)(
  'checks a full window across 32 live sockets against real Rust',
  async () => {
    const { monitor, start, create, frame } = setup()
    await start()
    const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR! })
    try {
      for (let i = 0; i < 32; i++) create('id' + i)
      for (let i = 0; i < 365; i++) frame(i / 50, '文'.repeat(i), 'id' + (i % 32), 1, i % 3 === 0)
      expect(await monitor.read(undefined, client)).toEqual({
        ...(await monitor.read()),
        source: 'Rust'
      })
    } finally {
      await client.close()
    }
  }
)

it('rejects a child that was already disconnected before Network.enable returned', async () => {
  const { monitor, start, dbg, sendCommand } = setup()
  sendCommand
    .mockResolvedValueOnce({ targetInfo: { targetId: 'guest' } })
    .mockResolvedValueOnce({ sessionId: 'child' })
    .mockImplementationOnce(async () => {
      dbg.emit('message', {}, 'Target.detachedFromTarget', { sessionId: 'child' }, '')
    })
  expect(await start()).toBe(false)
  expect(monitor.recording).toBe(false)
  expect(dbg.listenerCount('message')).toBe(0)
})

it('expires a nonresponsive attachment and retires the late session without replacing a new recording', async () => {
  vi.useFakeTimers()
  try {
    const { monitor, sendCommand, dbg, start, create } = setup()
    const late = Promise.withResolvers<unknown>()
    sendCommand
      .mockResolvedValueOnce({ targetInfo: { targetId: 'guest' } })
      .mockReturnValueOnce(late.promise)
    const pending = start()
    await vi.advanceTimersByTimeAsync(5000)
    expect(await pending).toBe(false)
    expect(await start()).toBe(true)
    late.resolve({ sessionId: 'expired' })
    await vi.advanceTimersByTimeAsync(1)
    expect(sendCommand).toHaveBeenLastCalledWith('Target.detachFromTarget', {
      sessionId: 'expired'
    })
    expect(dbg.listenerCount('message')).toBe(1)
    create()
    expect((await monitor.read())!.connections).toHaveLength(1)
    monitor.clear()
  } finally {
    vi.useRealTimers()
  }
})

it('matches literal local previews without sending their contents or query to Rust', async () => {
  const { monitor, start, create, frame } = setup()
  await start(true)
  create()
  create('second')
  frame(1, '文+[.]*ABC')
  frame(1.1, 'other')
  frame(1.2, '文+[.]*abc', 'second', 1, true)
  frame(1.3, '文+[.]*abc')
  frame(1.4, 'x'.repeat(2049) + '文+[.]*abc')
  const text = '文+[.]*abc'
  const filter = {
    ...emptySocketFilter,
    text,
    kind: 'text',
    direction: 'received',
    minBytes: Buffer.byteLength(text)
  }
  const request = vi
    .fn()
    .mockResolvedValue({ streams: [], selection: [{ rows: [1], bytes: 5 }], gapsMs: [] })
  const data = (await monitor.read(undefined, { request }, filter))!
  expect(data.source).toBe('TypeScript')
  expect(data.clipped).toBe(1)
  expect(data.selection).toEqual([
    { rows: [0, 3], bytes: 2 * Buffer.byteLength(text) },
    { rows: [], bytes: 0 }
  ])
  expect(data.gapsMs).toEqual([null, 100, null, 200, 100])
  expect(data.streams).toEqual((await monitor.read())!.streams)
  expect(request.mock.calls[0]![1].filter).toEqual({
    direction: 'received',
    kind: 'text',
    minBytes: Buffer.byteLength(text),
    eligible: [true, false, true, true, false],
    opcodes: [1, 1, 1, 1, 1]
  })
  expect(JSON.stringify([data, request.mock.calls])).not.toMatch(
    /文|abc|other|internal-id|second|private|secret/i
  )
  expect(
    (await monitor.read(undefined, undefined, { ...filter, minBytes: filter.minBytes + 1 }))!
      .selection?.[0]?.rows
  ).toEqual([])
  monitor.stop()
  expect(
    (await monitor.read(undefined, undefined, { ...filter, direction: 'sent' }))!.selection?.[1]
      ?.rows
  ).toEqual([2])
  const previous = monitor.read(undefined, undefined, filter)
  monitor.clear()
  expect(await previous).toBeNull()
})

it('keeps metadata-only capture searchable by type, size and direction and rejects invalid filters', async () => {
  const { monitor, start, create, frame } = setup()
  await start()
  create()
  frame()
  frame(2, 'YWJj', undefined, 2, true)
  frame(3, 'AA==', undefined, 9)
  const select = async (change: Record<string, unknown>) =>
    (await monitor.read(undefined, undefined, { ...emptySocketFilter, ...change }))!.selection
  expect(await select({})).toBeUndefined()
  expect(await select({ text: 'sensitive' })).toEqual([{ rows: [], bytes: 0 }])
  expect(await select({ kind: 'binary', minBytes: 3, direction: 'sent' })).toEqual([
    { rows: [1], bytes: 3 }
  ])
  expect(await select({ kind: 'control' })).toEqual([{ rows: [2], bytes: 1 }])
  for (const bad of [
    { direction: 'in' },
    { kind: 'data' },
    { minBytes: -1 },
    { minBytes: 1.3 },
    { minBytes: 2 ** 32 },
    { text: 'x'.repeat(129) },
    { secret: true }
  ])
    await expect(select(bad)).rejects.toThrow()
})

it.runIf(process.env.LARTO_TEST_SIDECAR)(
  'agrees with Rust on all combinations over a full recording',
  async () => {
    const { monitor, start, create, frame } = setup()
    await start(true)
    const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR! })
    try {
      for (let i = 0; i < 32; i++) create('id' + i)
      const ops = [0, 1, 1, 2, 8, 9, 10, 15, 2]
      for (let i = 0; i < 365; i++) {
        const opcode = ops[i % ops.length]!
        frame(
          i / 50,
          opcode === 1 ? (i % 3 ? '文' : 'Body') + i : 'AQID',
          'id' + (i % 32),
          opcode,
          i % 5 < 2
        )
      }
      for (const kind of socketKinds)
        for (const direction of socketDirections)
          for (const text of ['', '文', 'BODY'])
            for (const minBytes of [0, 3, 4]) {
              const filter = { kind, direction, text, minBytes }
              const expected = await monitor.read(undefined, undefined, filter)
              expect(await monitor.read(undefined, client, filter)).toEqual({
                ...expected,
                source: 'Rust'
              })
            }
    } finally {
      await client.close()
    }
  }
)
