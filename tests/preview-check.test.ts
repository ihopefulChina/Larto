import { EventEmitter } from 'node:events'
import { beforeEach, expect, it, vi } from 'vitest'
import { checkPreviewLan } from '../src/main/preview-check'
import { RustSidecarClient } from '../src/main/rust-sidecar'

const { networkInterfaces, connect, destroy } = vi.hoisted(() => ({
  networkInterfaces: vi.fn(),
  connect: vi.fn(),
  destroy: vi.fn()
}))
vi.mock('node:os', async (original) => ({
  ...(await original<typeof import('node:os')>()),
  networkInterfaces
}))
vi.mock('node:net', async (original) => ({
  ...(await original<typeof import('node:net')>()),
  Socket: class extends EventEmitter {
    setTimeout(ms: number) {
      expect(ms).toBe(1100)
    }
    connect(options: unknown) {
      connect(options, this)
    }
    destroy = destroy
  }
}))

const address = '192.0.2.12'
const target = {
  webContentsId: 1,
  documentId: 'document',
  url: 'http://localhost:3012/private?secret#tab',
  address,
  adapter: 'test adapter'
}
const current = () => true
const snapshot = { [target.adapter]: [{ address, internal: false, family: 'IPv4' }] }
beforeEach(() => {
  vi.clearAllMocks()
  networkInterfaces.mockReturnValue(snapshot)
  connect.mockImplementation((_, socket) => socket.emit('error', { code: 'ECONNREFUSED' }))
})

it('rejects a non-local, stale, credentialed or port zero page before launching a checker', async () => {
  const create = vi.fn()
  for (const url of [
    'file:///tmp/demo',
    'ftp://localhost',
    'https://example.com',
    'http://localhost.test',
    'http://localhost:0/',
    'http://u:p@127.0.0.1'
  ]) {
    expect(await checkPreviewLan({ ...target, url }, current, create)).toEqual({ state: 'changed' })
  }
  expect(await checkPreviewLan(target, () => false, create)).toEqual({ state: 'changed' })
  for (const change of [{ adapter: 'other' }, { address: '192.0.2.13' }]) {
    expect(await checkPreviewLan({ ...target, ...change }, current, create)).toEqual({
      state: 'missing'
    })
  }
  expect(create).not.toHaveBeenCalled()
  expect(connect).not.toHaveBeenCalled()
})

it('pins the page port and adapter after the handshake, without sending URLs or names to Rust', async () => {
  const close = vi.fn()
  for (const [url, port] of [
    [target.url, 3012],
    ['http://[::1]', 80],
    ['https://127.0.0.1', 443]
  ] as const) {
    const tryRequest = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce('connected')
    expect(
      await checkPreviewLan({ ...target, url }, current, () => ({ tryRequest, close }))
    ).toEqual({ state: 'connected', source: 'Rust' })
    expect(tryRequest.mock.calls).toEqual([
      ['preview.lan_ready', {}],
      ['preview.check_lan', { address, port }]
    ])
  }
  expect(close).toHaveBeenCalledTimes(3)
  expect(connect).not.toHaveBeenCalled()
})

it('does not replay a check when a submitted connection has an uncertain outcome', async () => {
  for (const reply of [null, {}, 'unknown', 'refused', 'timeout']) {
    const tryRequest = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(reply)
    expect(await checkPreviewLan(target, current, () => ({ tryRequest, close: vi.fn() }))).toEqual({
      state: reply === 'refused' || reply === 'timeout' ? reply : 'failed',
      source: 'Rust'
    })
    expect(tryRequest).toHaveBeenCalledTimes(2)
  }
  expect(connect).not.toHaveBeenCalled()
})

it('cancels when the document or adapter changes during startup and retires late results', async () => {
  let live = true
  const close = vi.fn()
  const tryRequest = vi.fn().mockImplementationOnce(() => {
    live = false
    return true
  })
  expect(
    await checkPreviewLan(
      target,
      () => live,
      () => ({ tryRequest, close })
    )
  ).toEqual({ state: 'changed' })
  expect(tryRequest).toHaveBeenCalledTimes(1)
  tryRequest.mockImplementationOnce(() => {
    networkInterfaces.mockReturnValue({})
    return true
  })
  expect(await checkPreviewLan(target, current, () => ({ tryRequest, close }))).toEqual({
    state: 'missing'
  })
  expect(tryRequest).toHaveBeenCalledTimes(2)
  networkInterfaces.mockReturnValue(snapshot)
  tryRequest.mockResolvedValueOnce(true).mockImplementationOnce(() => {
    networkInterfaces.mockReturnValue({})
    return 'connected'
  })
  expect(await checkPreviewLan(target, current, () => ({ tryRequest, close }))).toEqual({
    state: 'missing'
  })
  expect(close).toHaveBeenCalledTimes(3)
  expect(connect).not.toHaveBeenCalled()
})

it('uses only the selected local address on both ends in fallback and always closes', async () => {
  const old = () => ({ tryRequest: vi.fn().mockResolvedValue(null), close: vi.fn() })
  for (const create of [undefined, old]) {
    expect(await checkPreviewLan(target, current, create)).toEqual({
      state: 'refused',
      source: 'TypeScript'
    })
  }
  expect(connect).toHaveBeenCalledTimes(2)
  expect(connect.mock.calls.map(([options]) => options)).toEqual(
    Array(2).fill({ family: 4, localAddress: address, host: address, port: 3012 })
  )
  for (const [event, localPort, state] of [
    ['connect', 4000, 'connected'],
    ['connect', 3012, 'failed'],
    ['timeout', 4000, 'timeout']
  ] as const) {
    connect.mockImplementationOnce((_, socket) => {
      Object.assign(socket, { localAddress: address, remoteAddress: address, localPort })
      socket.emit(event)
    })
    expect(await checkPreviewLan(target, current)).toEqual({ state, source: 'TypeScript' })
  }
  expect(destroy).toHaveBeenCalledTimes(5)
})

if (process.env.LARTO_TEST_SIDECAR)
  it('loads the isolated mode without regular RPC or access to profile files', async () => {
    const client = new RustSidecarClient({
      executablePath: process.env.LARTO_TEST_SIDECAR!,
      mode: '--preview-check'
    })
    try {
      expect(await client.request('preview.lan_ready', {})).toBe(true)
      await expect(client.request('preview.check_lan', { address, port: 0 })).rejects.toMatchObject(
        { code: -32602 }
      )
      await expect(client.request('settings.load', {})).rejects.toMatchObject({ code: -32601 })
    } finally {
      await client.close()
    }
  })
