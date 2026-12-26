import { expect, it, vi } from 'vitest'
import type { JsapiLogEntry } from '../src/shared/ipc'
import { jsapiLogEntry } from '../src/shared/jsapi'
import { JsapiLogWriter } from '../src/renderer/src/jsapi/log'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@/lib/bridge', () => ({ invoke }))

const entry = (ts: number, params: unknown = { ts }): JsapiLogEntry => ({
  ts,
  method: 'getBluetoothDevices',
  handler: 'mock',
  ok: true,
  params,
  result: { devices: [] }
})

it('limits diagnostic copies by UTF-8 size, structure and method length without editing the original', () => {
  const cyclic: Record<string, unknown> = {}
  cyclic.ref = cyclic
  const object = { key: 1 }
  const wide = { ...Array(300).fill(0) }
  let tree: unknown = object
  for (let i = 0; i < 30; i++) tree = [tree, tree]
  for (const data of [
    { debug: 'x'.repeat(65536) },
    '图'.repeat(1500),
    '\n'.repeat(2200),
    new Uint8Array(9999),
    123n,
    new Map([['private', 1]]),
    cyclic,
    tree,
    wide
  ]) {
    const input = entry(1, data)
    const output = jsapiLogEntry(input)
    expect(output).toEqual({ ...input, params: {}, result: {}, payloadOmitted: true })
    expect(jsapiLogEntry(output)).toEqual(output)
    expect(input.params).toBe(data)
  }
  const normal = entry(2, { custom: '图'.repeat(1000), values: [null, false, 0, {}, ''] })
  expect(jsapiLogEntry(normal)).toEqual(normal)
  const long = {
    ...entry(3),
    method: 'a'.repeat(118) + '🚀tail',
    ok: false,
    result: { errorCode: 123, private: true }
  }
  const shortened = jsapiLogEntry(long)
  expect(shortened).toMatchObject({
    payloadOmitted: true,
    params: {},
    result: { errorCode: 123 },
    method: 'a'.repeat(118) + '…'
  })
  expect(jsapiLogEntry(shortened)).toEqual(shortened)
})

it('retains only the last 300 queued replies, drains in order and never repeats a failed write', async () => {
  invoke.mockReset()
  const sent: JsapiLogEntry[] = []
  invoke.mockImplementation(async (_channel, batch, version) => {
    expect(version).toBe(12)
    sent.push(...(Array.isArray(batch) ? batch : [batch]))
    if (sent.length === 32) throw Error('acknowledgement lost')
  })
  const writer = new JsapiLogWriter(Promise.resolve(12))
  for (let i = 0; i < 420; i++) writer.record(entry(i))
  await vi.waitFor(() => expect(sent).toHaveLength(300))
  expect(sent.map((e) => e.ts)).toEqual(Array.from({ length: 300 }, (_, i) => i + 120))
  expect(invoke).toHaveBeenCalledTimes(10)
})

it('retires an in-flight revision without holding up new records or accepting stale completions', async () => {
  invoke.mockReset()
  let release!: () => void
  const wait = new Promise<void>((resolve) => {
    release = resolve
  })
  invoke.mockReturnValueOnce(wait).mockResolvedValue(undefined)
  const writer = new JsapiLogWriter(Promise.resolve(2))
  writer.record(entry(1))
  await Promise.resolve()
  expect(invoke).toHaveBeenCalledWith('jsapi:log', entry(1), 2)
  writer.record(entry(2))
  writer.retire()
  writer.record(entry(3))
  const next = new JsapiLogWriter(Promise.resolve(3))
  next.record(entry(4))
  await Promise.resolve()
  expect(invoke).toHaveBeenLastCalledWith('jsapi:log', entry(4), 3)
  release()
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(invoke).toHaveBeenCalledTimes(2)
})
