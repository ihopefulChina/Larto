import { spawn } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { createServer, request, type Server } from 'node:http'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEVICES } from '../src/shared/devices'

vi.mock('node:child_process', async (original) => {
  const mod = await original<typeof import('node:child_process')>()
  return { ...mod, spawn: vi.fn(mod.spawn) }
})
vi.mock('electron', () => ({
  app: {
    focus: vi.fn(),
    getVersion: () => '0.1.1',
    isPackaged: false
  }
}))
vi.mock('../src/main/devtools-dock', () => ({ devToolsDock: { state: {} } }))
const { execute, guest, patch } = vi.hoisted(() => ({
  execute: vi.fn(),
  guest: { attached: false, url: 'http://127.0.0.1/test' },
  patch: vi.fn()
}))
vi.mock('../src/main/guest', async () => {
  const profiles = (await import('../src/shared/devices')).LOCAL_DEVICE_PROFILES
  return {
    guestManager: {
      contents: { executeJavaScript: execute },
      consoleEntries: vi.fn((limit, level) =>
        [
          { ts: 1, level: 'warning', message: '日志 📦', source: 'page', line: 10 },
          { ts: 2, level: 'info', message: 'next', source: 'page', line: 12 }
        ]
          .filter((entry) => !level || level === entry.level)
          .slice(-limit)
      ),
      network: {
        read: async () => ({
          rows: [
            { id: 3, state: 'complete', path: '/sensitive', origin: 'http://example.test' },
            {
              id: 2,
              state: 'failed',
              path: '/sensitive',
              origin: 'http://example.test',
              status: 404
            },
            {
              id: 1,
              state: 'failed',
              path: '/sensitive',
              origin: 'http://example.test',
              status: 503
            }
          ]
        })
      },
      state: guest,
      get deviceProfiles() {
        return profiles
      }
    }
  }
})
vi.mock('../src/main/mcp-sidecar', async (original) => {
  const mod = await original<typeof import('../src/main/mcp-sidecar')>()
  return { ...mod, startMcpSidecar: vi.fn(mod.startMcpSidecar) }
})
vi.mock('../src/main/window', () => ({ getMainWindow: () => null }))

const { startMcpSidecar } = await import('../src/main/mcp-sidecar')
const { McpService } = await import('../src/main/mcp')

async function listenOnFreePort(): Promise<{ port: number; server: Server }> {
  const server = createServer()
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('could not allocate test port')
  return { port: address.port, server }
}

async function close(server: Server): Promise<void> {
  if (!server.listening) return
  await new Promise<void>((resolve) => server.close(() => resolve()))
}

async function freePort(): Promise<number> {
  const reserved = await listenOnFreePort()
  await close(reserved.server)
  return reserved.port
}

// Keep all three sockets bound until the OS has assigned distinct ports.
// Closing each one immediately can give the next listener the same port.
async function restartPorts(): Promise<[number, number, number]> {
  const sockets: Server[] = []
  const reserve = async () => {
    const { server, port } = await listenOnFreePort()
    sockets.push(server)
    return port
  }
  try {
    return [await reserve(), await reserve(), await reserve()]
  } finally {
    await Promise.all(sockets.map(close))
  }
}

const services: InstanceType<typeof McpService>[] = []
afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.stop()))
})

function serviceFor(mcp: { enabled: boolean; port: number }, sidecarPath?: string) {
  const service = new McpService({
    sidecarPath,
    settings: { get: () => ({ mcp, zoom: 100 }), patch } as never,
    account: { getState: () => ({ status: 'signedOut' }) } as never,
    sendCommand: vi.fn()
  })
  services.push(service)
  return service
}

const native = process.env.LARTO_TEST_SIDECAR
const modes = native ? ['TypeScript', 'Rust'] : ['TypeScript']
const headers = {
  'content-type': 'application/json',
  accept: 'application/json, text/event-stream'
}
function post(port: number, body: unknown, extra = {}) {
  return fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    headers: { ...headers, ...extra },
    body: typeof body === 'string' ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(5000)
  })
}
async function frames(response: Response) {
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toContain('text/event-stream')
  expect(response.headers.has('mcp-session-id')).toBe(false)
  return (await response.text())
    .split(/\r?\n/)
    .filter((s) => s.startsWith('data:'))
    .map((s) => JSON.parse(s.slice(5)))
}
const rpc = (method: string, params: unknown = {}, id: string | number = 1) => ({
  jsonrpc: '2.0',
  method,
  id,
  params
})
const call = (name: string, args: Record<string, unknown> = {}, id: string | number = 1) =>
  rpc('tools/call', { name, arguments: args }, id)

function lastChild() {
  const result = vi.mocked(startMcpSidecar).mock.results.at(-1)
  if (result?.type !== 'return' || !result.value.pid) throw new Error('native sidecar not started')
  return result.value
}
beforeEach(() => {
  vi.mocked(startMcpSidecar).mockClear()
  execute.mockReset()
  patch.mockClear()
  guest.attached = false
})

it('never follows redirects or waits past the smoke deadline for an unfinished event', async () => {
  const { server, port } = await listenOnFreePort()
  vi.mocked(startMcpSidecar).mockReturnValueOnce({
    pid: undefined,
    ready: Promise.resolve('ready'),
    close: async () => close(server)
  })
  const service = serviceFor({ enabled: true, port }, 'probe-only')
  await service.start()
  const urls: string[] = []
  const timer = new AbortController()
  server.on('request', (req, res) => {
    req.resume()
    urls.push(req.url!)
    if (urls.length === 1) return res.writeHead(307, { location: '/other' }).end()
    if (req.url !== '/mcp') return res.writeHead(404).end()
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write('data: {')
  })
  expect(await service.verifyRustListener(guest.url)).toBe(false)
  expect(urls).toEqual(['/mcp'])
  const deadline = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(timer.signal)
  try {
    const pending = service.verifyRustListener(guest.url)
    await vi.waitFor(() => expect(urls).toEqual(['/mcp', '/mcp']))
    expect(deadline).toHaveBeenCalledWith(5000)
    timer.abort(new DOMException('probe timed out', 'TimeoutError'))
    await expect(pending).rejects.toMatchObject({ name: 'TimeoutError' })
  } finally {
    deadline.mockRestore()
    timer.abort()
    server.closeAllConnections()
  }
})

describe.each(modes)('McpService %s', (mode) => {
  const create = (mcp: { enabled: boolean; port: number }) =>
    serviceFor(mcp, mode === 'Rust' ? native : undefined)
  const start = async () => {
    const port = await freePort()
    const service = create({ enabled: true, port })
    await service.start()
    expect(service.status().running).toBe(true)
    if (mode === 'Rust') expect(await lastChild().ready).toBe('ready')
    else expect(startMcpSidecar).not.toHaveBeenCalled()
    return { port, service }
  }
  describe('McpService offline tool catalog', () => {
    it('returns a tool failure without exposing internal network errors or replaying the read', async () => {
      const { port } = await start()
      const { guestManager } = await import('../src/main/guest')
      const read = vi
        .spyOn(guestManager.network, 'read')
        .mockRejectedValueOnce(new Error('private details'))
      try {
        const [failure] = await frames(await post(port, call('network_log')))
        expect(failure.result).toStrictEqual({
          content: [{ type: 'text', text: 'Log unavailable' }],
          isError: true
        })
        expect(read).toHaveBeenCalledOnce()
        const [retry] = await frames(await post(port, call('network_log', { limit: 1 })))
        expect(JSON.parse(retry.result.content[0].text)).toHaveLength(1)
        expect(read).toHaveBeenCalledTimes(2)
      } finally {
        read.mockRestore()
      }
    })

    it.each(['network_log', 'get_jsapi_log', 'get_console'])(
      'distinguishes an empty argument object from missing or invalid input to %s',
      async (name) => {
        const { port } = await start()
        const read = async (params: object) =>
          (await frames(await post(port, rpc('tools/call', { name, ...params }))))[0]
        const plain = await read({ arguments: {} })
        expect(Array.isArray(JSON.parse(plain.result.content[0].text))).toBe(true)
        expect(await read({ arguments: { extra: true } })).toStrictEqual(plain)
        expect((await read({})).result.isError).toBe(true)
        expect((await read({ arguments: null })).error).toBeDefined()
        for (const limit of ['2', 0, 1.5, name === 'get_console' ? 501 : 301])
          expect((await read({ arguments: { limit } })).result.isError).toBe(true)
      }
    )

    it('filters requests before applying limits and never exposes local paths', async () => {
      const { port } = await start()
      const [reply] = await frames(
        await post(port, call('network_log', { filter: 'failed', limit: 1 }))
      )
      expect(JSON.parse(reply.result.content[0].text)).toEqual([
        { id: 2, state: 'failed', origin: 'http://example.test', status: 404 }
      ])
      for (const args of [{ limit: 0 }, { limit: 301 }, { filter: 'bogus' }]) {
        expect((await frames(await post(port, call('network_log', args))))[0].result.isError).toBe(
          true
        )
      }
    })
    it('clears JSAPI records and rejects late writes from the previous identity', async () => {
      const { port, service } = await start()
      const read = async () => {
        const [reply] = await frames(await post(port, call('get_jsapi_log')))
        return JSON.parse(reply.result.content[0].text)
      }
      const entry = {
        ts: 12,
        method: 'openSchema',
        handler: 'mock' as const,
        ok: true,
        params: { schema: 'https://example.invalid/?code=private' },
        result: { token: 'private' }
      }
      const previous = service.jsapiLogRevision
      service.recordJsapi(entry, previous)
      expect(await read()).toEqual([{ ...entry, params: {}, result: {} }])
      const current = service.clearJsapiLog()
      service.recordJsapi(entry, previous)
      expect(await read()).toEqual([])
      service.recordJsapi({ ...entry, ts: 19 }, current)
      expect(await read()).toEqual([{ ...entry, ts: 19, params: {}, result: {} }])
    })
    it('bounds batched host copies and refuses stale rows after a clear', async () => {
      const { port, service } = await start()
      const entry = (ts: number) => ({
        ts,
        method: 'getBluetoothDevices',
        ok: true,
        handler: 'mock' as const,
        params: ts === 305 ? { debug: '大'.repeat(4000) } : { ts },
        result: { devices: [] }
      })
      const read = async () => {
        const [reply] = await frames(await post(port, call('get_jsapi_log', { limit: 300 })))
        return JSON.parse(reply.result.content[0].text)
      }
      const revision = service.jsapiLogRevision
      for (let i = 0; i < 310; i += 10)
        service.recordJsapi(
          Array.from({ length: 10 }, (_, j) => entry(i + j)),
          revision
        )
      const rows = await read()
      expect(rows).toHaveLength(300)
      expect(rows[0]).toEqual(entry(10))
      expect(rows[295]).toEqual({ ...entry(305), payloadOmitted: true, params: {}, result: {} })
      expect(rows.at(-1)).toEqual(entry(309))
      const current = service.clearJsapiLog()
      service.recordJsapi([entry(0), entry(2)], revision)
      service.recordJsapi(Array(33).fill(entry(0)), current)
      expect(await read()).toEqual([])
    })
    it('keeps list_devices ordered and excludes internal viewport and UA profiles', async () => {
      const { port } = await start()
      const [reply] = await frames(await post(port, call('list_devices')))
      expect(JSON.parse(reply.result.content[0].text)).toStrictEqual(
        DEVICES.map(({ id, name, width, height, dpr, platform }) => ({
          id,
          name,
          width,
          height,
          dpr,
          platform
        }))
      )
    })

    it('matches the complete HTTP tools/list result', async () => {
      const { port } = await start()

      const [reply] = await frames(
        await post(port, rpc('tools/list'), { 'mcp-protocol-version': '2025-03-26' })
      )
      expect(reply).toBeDefined()
      expect(reply.error).toBeUndefined()
      expect(reply.result.tools).toHaveLength(19)

      const catalog = new URL('../packages/larto-mcp/src/tools.json', import.meta.url)
      // Regenerate only after intentionally changing the public tool contract:
      // LARTO_UPDATE_MCP_TOOLS=1 pnpm exec vitest run tests/mcp.test.ts -t 'complete HTTP tools/list'
      // pnpm exec prettier --write packages/larto-mcp/src/tools.json
      if (mode === 'TypeScript' && process.env.LARTO_UPDATE_MCP_TOOLS === '1') {
        writeFileSync(catalog, JSON.stringify(reply.result, null, 2) + '\n')
      }
      expect(reply.result).toStrictEqual(JSON.parse(readFileSync(catalog, 'utf8')))
    })
  })

  it('negotiates and calls a tool with the MCP SDK Streamable HTTP client', async () => {
    const { port } = await start()
    const client = new Client({ name: 'Larto test', version: '1.0' })
    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`))
    try {
      await client.connect(transport)
      expect(client.getServerVersion()).toEqual({ name: 'larto', version: '0.1.1' })
      expect((await client.listTools()).tools).toHaveLength(19)
      const result = await client.callTool({ name: 'set_zoom', arguments: { zoom: 75 } })
      expect(result.isError).toBeFalsy()
      expect(patch).toHaveBeenCalledExactlyOnceWith({ zoom: 75 })
      await client.ping()
    } finally {
      await client.close()
    }
  })

  describe('McpService lifecycle', () => {
    it('serializes rapid restarts and publishes only the newest port', async () => {
      const [initialPort, supersededPort, finalPort] = await restartPorts()
      expect(new Set([initialPort, supersededPort, finalPort]).size).toBe(3)
      const mcp = { enabled: true, port: initialPort }
      const service = create(mcp)

      await service.start()
      expect(service.status()).toEqual({
        running: true,
        url: `http://127.0.0.1:${initialPort}/mcp`
      })

      mcp.port = supersededPort
      const superseded = service.start()
      mcp.port = finalPort
      const latest = service.start()
      await Promise.all([superseded, latest])

      expect(service.status()).toEqual({
        running: true,
        url: `http://127.0.0.1:${finalPort}/mcp`
      })
      await expect(
        fetch(`http://127.0.0.1:${finalPort}/health`).then((response) => response.status)
      ).resolves.toBe(200)
      await expect(fetch(`http://127.0.0.1:${initialPort}/health`)).rejects.toThrow()
      await expect(fetch(`http://127.0.0.1:${supersededPort}/health`)).rejects.toThrow()
    })

    it('clears a failed listen status when a newer setting disables MCP', async () => {
      const occupied = await listenOnFreePort()
      const mcp = { enabled: true, port: occupied.port }
      const service = create(mcp)
      try {
        await service.start()
        expect(service.status()).toEqual({
          running: false,
          url: null,
          error: `port ${occupied.port} is already in use`
        })

        mcp.enabled = false
        await service.start()
        expect(service.status()).toEqual({ running: false, url: null })
      } finally {
        await close(occupied.server)
      }
    })
  })

  it('only passes the smoke probe for the Rust listener and the expected live guest', async () => {
    const { service } = await start()
    expect(await service.verifyRustListener(guest.url)).toBe(false)
    guest.attached = true
    expect(await service.verifyRustListener('about:blank')).toBe(false)
    expect(await service.verifyRustListener(guest.url)).toBe(mode === 'Rust')
  })

  it('serves live health, version negotiation, SSE, notifications and batches without a session', async () => {
    const { port } = await start()
    const health = async () =>
      fetch(`http://127.0.0.1:${port}/health?probe=1`).then((r) => r.json())
    expect(await health()).toEqual({
      app: 'Larto',
      version: '0.1.1',
      ok: true,
      guest: { attached: false, url: guest.url }
    })
    guest.attached = true
    expect((await health()).guest.attached).toBe(true)
    for (const protocolVersion of [
      '2024-11-05',
      '2025-03-26',
      '2025-06-18',
      '2025-11-25',
      'unknown'
    ]) {
      const [init] = await frames(
        await post(
          port,
          rpc(
            'initialize',
            { protocolVersion, clientInfo: { name: 'test', version: '1' }, capabilities: {} },
            'init'
          )
        )
      )
      expect(init).toEqual({
        jsonrpc: '2.0',
        id: 'init',
        result: {
          protocolVersion: protocolVersion === 'unknown' ? '2025-11-25' : protocolVersion,
          capabilities: { tools: { listChanged: true } },
          serverInfo: { name: 'larto', version: '0.1.1' }
        }
      })
    }
    const notify = {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'set_zoom', arguments: { zoom: 75 } }
    }
    const accepted = await post(port, notify)
    expect(accepted.status).toBe(202)
    expect(await accepted.text()).toBe('')
    const batch = await frames(
      await post(port, [rpc('ping', {}, 0), notify, rpc('settings.save', {}, '0')])
    )
    expect(batch).toHaveLength(2)
    expect(batch).toEqual(
      expect.arrayContaining([
        { jsonrpc: '2.0', id: 0, result: {} },
        { jsonrpc: '2.0', id: '0', error: { code: -32601, message: 'Method not found' } }
      ])
    )
    expect(patch).not.toHaveBeenCalled()
  })

  it('preserves transport failures, HTTP host checks, unsupported versions and method handling', async () => {
    const { port } = await start()
    const url = `http://127.0.0.1:${port}/mcp`
    const forbidden = await new Promise<number | undefined>((resolve, reject) => {
      request(url, { headers: { Host: 'localhost.invalid:123' } }, (res) => {
        res.resume()
        resolve(res.statusCode)
      })
        .on('error', reject)
        .end()
    })
    expect(forbidden).toBe(403)
    const ping = rpc('ping')
    for (const [body, extra, status, code] of [
      ['{', {}, 400, -32700],
      [{ id: 1, method: 'ping' }, {}, 400, -32700],
      [
        [
          rpc('initialize', {
            protocolVersion: '2025-03-26',
            clientInfo: { name: 'test', version: '1' },
            capabilities: {}
          }),
          ping
        ],
        {},
        400,
        -32600
      ],
      [ping, { accept: 'application/json' }, 406, -32000],
      [ping, { 'content-type': 'text/plain; application/json' }, 415, -32000],
      [ping, { 'mcp-protocol-version': 'unsupported' }, 400, -32000]
    ] as const) {
      const response = await post(port, body, extra)
      expect(response.status).toBe(status)
      expect(await response.json()).toMatchObject({ jsonrpc: '2.0', id: null, error: { code } })
    }
    expect((await fetch(url, { method: 'DELETE' })).status).toBe(200)
    expect((await fetch(url, { method: 'PUT' })).status).toBe(405)
    expect((await fetch(url)).status).toBe(406)
    expect((await fetch(url + '/unknown')).status).toBe(404)
  })

  it('rejects an invalid batch before executing any tool in it', async () => {
    const { port } = await start()
    const change = call('set_zoom', { zoom: 75 })
    for (const bad of [
      { ...rpc('ping', {}, 2), extra: true },
      rpc('ping', { _meta: { progressToken: false } }, 2),
      rpc('ping', {}, Number.MAX_SAFE_INTEGER + 1),
      { jsonrpc: '2.0', id: 2, result: {}, error: { code: 1, message: 'error' } },
      { jsonrpc: '2.0', id: null, error: { code: 1, message: 'error' } }
    ]) {
      const response = await post(port, [change, bad])
      const content = await response.text()
      expect(patch).not.toHaveBeenCalled()
      expect(response.status).toBe(400)
      expect(JSON.parse(content).error.code).toBe(-32700)
    }
    const [ping] = await frames(await post(port, '{"jsonrpc":"2.0","id":1e2,"method":"ping"}'))
    expect(ping.id).toBe(100)
  })

  it('accepts repeated Accept fields and rejects ambiguous protocol versions', async () => {
    const { port } = await start()
    const send = (extra: Record<string, string[]> = {}) =>
      new Promise<number | undefined>((resolve, reject) => {
        const req = request(
          `http://127.0.0.1:${port}/mcp`,
          {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              accept: ['application/json', 'text/event-stream'],
              ...extra
            }
          },
          (res) => {
            res.resume()
            resolve(res.statusCode)
          }
        )
        req.on('error', reject).end(JSON.stringify(rpc('ping')))
      })
    expect(await send()).toBe(200)
    expect(await send({ 'mcp-protocol-version': ['2025-03-26', 'unsupported'] })).toBe(400)
  })

  it('runs only registered tools and preserves SDK validation, text and application errors', async () => {
    const { port } = await start()
    for (const [name, args, reason] of [
      ['settings.save', {}, 'not found'],
      ['set_zoom', { zoom: '75' }, 'Invalid arguments'],
      ['set_zoom', { zoom: 72 }, 'zoom must be one of']
    ] as const) {
      const [reply] = await frames(await post(port, call(name, args)))
      expect(reply.result.isError).toBe(true)
      expect(reply.result.content[0].text).toContain(reason)
    }
    expect(patch).not.toHaveBeenCalled()
    const [reply] = await frames(await post(port, call('set_zoom', { zoom: 75 }, 'zoom')))
    expect(reply.id).toBe('zoom')
    expect(JSON.parse(reply.result.content[0].text)).toEqual({ ok: true, zoom: 75 })
    expect(patch).toHaveBeenCalledExactlyOnceWith({ zoom: 75 })
  })

  it('preserves escaped UTF-16 if a DOM truncation cuts an emoji in half', async () => {
    const { port } = await start()
    const html = '😃'
    execute.mockResolvedValueOnce(html)
    const [reply] = await frames(await post(port, call('get_dom', { maxLength: 1 })))
    expect(reply.result.content[0].text).toBe(html.slice(0, 1) + '\n<!-- truncated 1 chars -->')
  })

  it('isolates overlapping HTTP IDs while a long-running tool is pending', async () => {
    const { port } = await start()
    let resume!: (value: string) => void
    execute
      .mockImplementationOnce(
        () =>
          new Promise<string>((r) => {
            resume = r
          })
      )
      .mockResolvedValueOnce('第二次')
    const first = post(port, call('evaluate', { expression: 'first' })).then(frames)
    await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce())
    const second = await frames(await post(port, call('evaluate', { expression: 'second' })))
    expect(second[0].result.content[0].text).toBe('第二次')
    expect(
      (await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1500) })).ok
    ).toBe(true)
    const big = '截图数据'.repeat(50000)
    resume(big)
    expect((await first)[0].result.content[0].text).toBe(big)
    expect(execute).toHaveBeenCalledTimes(2)
  })

  it('releases a listener with a live GET stream and cannot restart after shutdown', async () => {
    const { port, service } = await start()
    const controller = new AbortController()
    const stream = await fetch(`http://127.0.0.1:${port}/mcp`, {
      headers,
      signal: controller.signal
    })
    try {
      expect(stream.headers.get('content-type')).toContain('text/event-stream')
      await service.shutdown()
      await service.start()
      expect(service.status()).toEqual({ running: false, url: null })
      await expect(post(port, rpc('ping'))).rejects.toThrow()
    } finally {
      controller.abort()
    }
  })
})

it('stops a native listener with an obsolete catalog before accepting network_log', async () => {
  const port = await freePort()
  const service = serviceFor({ port, enabled: true }, 'legacy-sidecar')
  const legacy = spawn(process.execPath, [
    '-e',
    `const s=require('node:net').createServer().listen(${port},'127.0.0.1',()=>console.log(JSON.stringify({jsonrpc:'2.0',method:'mcp.ready',params:{port:${port}}})))`
  ])
  vi.mocked(spawn).mockReturnValueOnce(legacy)
  await service.start()
  expect(await lastChild().ready).toBe('unavailable')
  expect(legacy.killed).toBe(true)
  const [reply] = await frames(await post(port, call('network_log', { limit: 1 })))
  expect(JSON.parse(reply.result.content[0].text)[0].id).toBe(3)
})

it('starts the HTTP fallback after spawn failure', async () => {
  const port = await freePort()
  const service = serviceFor({ port, enabled: true }, '/non-existent/larto-sidecar')
  await service.start()
  expect(service.status().running).toBe(true)
  expect((await frames(await post(port, rpc('ping'))))[0].result).toEqual({})
})

it('stops an older sidecar waiting on stdin before serving the same port in TypeScript', async () => {
  const port = await freePort()
  const service = serviceFor({ port, enabled: true }, 'legacy-sidecar')
  // Older binaries ignore --mcp and wait for their first JSON-RPC request.
  const legacy = spawn(process.execPath, ['-e', 'process.stdin.resume()'])
  vi.mocked(spawn).mockReturnValueOnce(legacy)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const starting = service.start()
    await vi.advanceTimersByTimeAsync(3001)
    await starting
    expect(lastChild().pid).toBe(legacy.pid)
    expect(await lastChild().ready).toBe('unavailable')
    expect(legacy.killed).toBe(true)
  } finally {
    vi.useRealTimers()
    if (!legacy.killed) legacy.kill()
  }
  expect((await frames(await post(port, rpc('ping'))))[0].result).toEqual({})
})

if (native) {
  it('reads live state without loading the SDK only for plain get_state calls', async () => {
    const port = await freePort()
    const service = serviceFor({ enabled: true, port }, native)
    await service.start()
    const host = vi.mocked(startMcpSidecar).mock.calls.at(-1)![3]
    const tools = vi.spyOn(host, 'tools')
    const read = async (extra: Record<string, unknown> = {}) =>
      (
        await frames(await post(port, rpc('tools/call', { name: 'get_state', ...extra }, 'probe')))
      )[0]
    const initial = await read()
    expect(JSON.parse(initial.result.content[0].text).guest.attached).toBe(false)
    guest.attached = true
    const live = await read({ arguments: {} })
    expect(JSON.parse(live.result.content[0].text).guest.attached).toBe(true)
    expect(tools).not.toHaveBeenCalled()
    expect(await read({ arguments: {}, _meta: { progressToken: 42 } })).toStrictEqual(live)
    expect(tools).toHaveBeenCalledOnce()
    const invalid = await read({ arguments: null })
    expect(invalid.error).toBeDefined()
    expect(invalid.result).toBeUndefined()
  })

  it('rejects an incomplete device catalog even when the packaged state matches', async () => {
    const service = serviceFor({ enabled: true, port: await freePort() }, native)
    await service.start()
    const host = vi.mocked(startMcpSidecar).mock.calls.at(-1)![3]
    const tools = vi.spyOn(host, 'tools')
    guest.attached = true
    vi.spyOn(host, 'devices').mockReturnValueOnce({ content: [{ type: 'text', text: '[]' }] })
    expect(await service.verifyRustListener(guest.url)).toBe(false)
    expect(await service.verifyRustListener(guest.url)).toBe(true)
    expect(tools).not.toHaveBeenCalled()
  })

  it('lists live devices with no SDK load and matches SDK text after profile changes', async () => {
    const port = await freePort()
    const service = serviceFor({ enabled: true, port }, native)
    await service.start()
    const tools = vi.spyOn(vi.mocked(startMcpSidecar).mock.calls.at(-1)![3], 'tools')
    const list = async (extra: Record<string, unknown> = {}) =>
      (await frames(await post(port, rpc('tools/call', { name: 'list_devices', ...extra }))))[0]
    const original = await list()
    expect(JSON.parse(original.result.content[0].text)).toHaveLength(DEVICES.length)
    const { guestManager } = await import('../src/main/guest')
    const profiles = guestManager.deviceProfiles
    const base = profiles[0]!
    const custom = {
      ...base,
      device: {
        ...base.device,
        id: 'custom-screen',
        baseId: base.device.id,
        name: '本地 📱',
        dpr: 2.625
      }
    }
    const current = [...profiles, custom]
    const spy = vi.spyOn(guestManager, 'deviceProfiles', 'get').mockImplementation(() => current)
    try {
      const added = await list({ arguments: {} })
      const rows = JSON.parse(added.result.content[0].text)
      expect(rows.slice(0, -1)).toStrictEqual(JSON.parse(original.result.content[0].text))
      expect(rows.at(-1)).toStrictEqual({
        id: custom.device.id,
        name: custom.device.name,
        width: base.device.width,
        height: base.device.height,
        dpr: 2.625,
        platform: base.device.platform
      })
      current.pop()
      expect(await list()).toStrictEqual(original)
      expect(tools).not.toHaveBeenCalled()
      current.push(custom)
      expect(await list({ arguments: {}, _meta: { progressToken: 42 } })).toStrictEqual(added)
      expect(tools).toHaveBeenCalledOnce()
      expect((await list({ arguments: null })).error).toBeDefined()
    } finally {
      spy.mockRestore()
    }
  })

  it('reads all three live logs before importing the SDK and preserves SDK text and IDs', async () => {
    const port = await freePort()
    const service = serviceFor({ enabled: true, port }, native)
    await service.start()
    const tools = vi.spyOn(vi.mocked(startMcpSidecar).mock.calls.at(-1)![3], 'tools')
    service.recordJsapi(
      {
        ts: 7,
        method: 'openSchema',
        handler: 'mock',
        ok: true,
        params: { schema: 'private' },
        result: {}
      },
      service.jsapiLogRevision
    )
    const queries = [
      call('get_console', {}, 1),
      call('get_console', { level: 'warning', limit: 500 }, 2),
      call('get_jsapi_log', {}, 3),
      call('get_jsapi_log', { limit: 300 }, 4),
      call('network_log', { filter: 'failed', limit: 1 }, 5),
      call('network_log', {}, 6)
    ]
    const replies = await frames(await post(port, queries))
    const ordered = replies.sort((a, b) => a.id - b.id)
    const data = ordered.map((row) => JSON.parse(row.result.content[0].text))
    expect(data.map((rows) => rows.length)).toEqual([2, 1, 1, 1, 1, 3])
    expect(data[1][0].message).toBe('日志 📦')
    expect(data[4][0].id).toBe(2)
    expect(JSON.stringify(data)).not.toMatch(/private|sensitive/)
    expect(tools).not.toHaveBeenCalled()
    const sdk = queries.map(({ params, id }) =>
      rpc('tools/call', { ...(params as object), _meta: { progressToken: 42 } }, id)
    )
    const expected = await frames(await post(port, sdk))
    expect(tools).toHaveBeenCalledOnce()
    expect(ordered).toStrictEqual(expected.sort((a, b) => a.id - b.id))
  })

  it('does not block a console read behind a pending network query with the same external ID', async () => {
    const port = await freePort()
    const service = serviceFor({ enabled: true, port }, native)
    await service.start()
    const host = vi.mocked(startMcpSidecar).mock.calls.at(-1)![3]
    const tools = vi.spyOn(host, 'tools')
    const { guestManager } = await import('../src/main/guest')
    const hold = Promise.withResolvers<void>()
    const original = guestManager.network.read.bind(guestManager.network)
    const read = vi.spyOn(guestManager.network, 'read').mockImplementationOnce(async () => {
      await hold.promise
      return original()
    })
    try {
      const network = post(port, call('network_log', { limit: 1 }, 'same')).then(frames)
      await vi.waitFor(() => expect(read).toHaveBeenCalledOnce())
      const [console] = await frames(await post(port, call('get_console', { limit: 1 }, 'same')))
      expect(console.id).toBe('same')
      expect(JSON.parse(console.result.content[0].text)[0].message).toBe('next')
      hold.resolve()
      const [response] = await network
      expect(response.id).toBe('same')
      expect(JSON.parse(response.result.content[0].text)[0].id).toBe(3)
      expect(tools).not.toHaveBeenCalled()
    } finally {
      hold.resolve()
      read.mockRestore()
    }
  })

  it('discards a pending log read when a new listener reuses the external ID', async () => {
    const mcp = { enabled: true, port: await freePort() }
    const service = serviceFor(mcp, native)
    await service.start()
    const { guestManager } = await import('../src/main/guest')
    const hold = Promise.withResolvers<void>()
    const original = guestManager.network.read.bind(guestManager.network)
    const read = vi.spyOn(guestManager.network, 'read').mockImplementationOnce(async () => {
      const report = await original()
      await hold.promise
      return report
    })
    try {
      const first = post(mcp.port, call('network_log', { limit: 1 }, 'shared'))
        .then((response) => response.text())
        .catch(() => '')
      await vi.waitFor(() => expect(read).toHaveBeenCalledOnce())
      mcp.port = await freePort()
      await service.start()
      const second = post(mcp.port, call('network_log', { filter: 'failed', limit: 1 }, 'shared'))
      hold.resolve()
      const [reply] = await frames(await second)
      expect(reply.id).toBe('shared')
      expect(JSON.parse(reply.result.content[0].text)[0].id).toBe(2)
      expect(await first).not.toContain('data:')
      expect(read).toHaveBeenCalledTimes(2)
    } finally {
      hold.resolve()
      read.mockRestore()
    }
  })

  it('keeps the Rust listener alive and drops exception details after a failed state read', async () => {
    const port = await freePort()
    const service = serviceFor({ enabled: true, port }, native)
    await service.start()
    const host = vi.mocked(startMcpSidecar).mock.calls.at(-1)![3]
    vi.spyOn(host, 'state').mockImplementationOnce(() => {
      throw new Error('private test detail')
    })
    const [first] = await frames(await post(port, call('get_state')))
    expect(first.error).toEqual({ code: -32603, message: 'Tool host unavailable' })
    const [second] = await frames(await post(port, call('get_state')))
    expect(JSON.parse(second.result.content[0].text).mcp.running).toBe(true)
  })

  it('lazily connects one SDK tool host per Rust listener and starts fresh after a port switch', async () => {
    const mcp = { enabled: true, port: await freePort() }
    const service = serviceFor(mcp, native)
    await service.start()
    const host = vi.mocked(startMcpSidecar).mock.calls.at(-1)![3]
    const tools = vi.spyOn(host, 'tools')
    await frames(await post(mcp.port, rpc('tools/list')))
    await fetch(`http://127.0.0.1:${mcp.port}/health`).then((r) => r.json())
    expect(tools).not.toHaveBeenCalled()
    const calls = await Promise.all(
      [75, 100, 75].map(async (zoom) => {
        const [reply] = await frames(await post(mcp.port, call('set_zoom', { zoom }, 'shared-id')))
        expect(reply.id).toBe('shared-id')
        return JSON.parse(reply.result.content[0].text).zoom
      })
    )
    expect(calls).toEqual([75, 100, 75])
    expect(tools).toHaveBeenCalledOnce()
    const server = await tools.mock.results[0]!.value
    const close = vi.spyOn(server, 'close')
    mcp.port = await freePort()
    await service.start()
    expect(close).toHaveBeenCalledOnce()
    const fresh = vi.spyOn(vi.mocked(startMcpSidecar).mock.calls.at(-1)![3], 'tools')
    const [next] = await frames(await post(mcp.port, call('set_zoom', { zoom: 75 })))
    expect(JSON.parse(next.result.content[0].text).zoom).toBe(75)
    expect(fresh).toHaveBeenCalledOnce()
    expect(tools).toHaveBeenCalledOnce()
  })

  it('drops a delayed first tool when the Rust listener was shut down during SDK loading', async () => {
    const port = await freePort()
    const service = serviceFor({ enabled: true, port }, native)
    await service.start()
    const host = vi.mocked(startMcpSidecar).mock.calls.at(-1)![3]
    const create = host.tools
    const gate = Promise.withResolvers<void>()
    const tools = vi.spyOn(host, 'tools').mockImplementation(async () => {
      await gate.promise
      return create()
    })
    const pending = post(port, call('set_zoom', { zoom: 75 }))
      .then((r) => r.text())
      .catch(() => null)
    await vi.waitFor(() => expect(tools).toHaveBeenCalledOnce())
    await service.shutdown()
    gate.resolve()
    await Promise.all([pending, tools.mock.results[0]!.value])
    await new Promise((resolve) => setImmediate(resolve))
    expect(patch).not.toHaveBeenCalled()
  })
}

if (native)
  it('takes over the same port after a crash without replaying an in-flight operation', async () => {
    const port = await freePort()
    const service = serviceFor({ port, enabled: true }, native)
    await service.start()
    const child = lastChild()
    expect(await child.ready).toBe('ready')
    let resume!: () => void
    execute.mockImplementationOnce(
      () =>
        new Promise<void>((r) => {
          resume = r
        })
    )
    const interrupted = post(port, call('evaluate', { expression: 'pending' }))
      .then((r) => r.text())
      .catch(() => null)
    await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce())
    process.kill(child.pid!, 'SIGKILL')
    await interrupted
    resume()
    await vi.waitFor(
      async () => {
        const [reply] = await frames(await post(port, call('get_state')))
        expect(JSON.parse(reply.result.content[0].text).mcp.running).toBe(true)
      },
      { timeout: 3000 }
    )
    expect(startMcpSidecar).toHaveBeenCalledOnce()
    expect(execute).toHaveBeenCalledOnce()
    await service.start()
    expect(await lastChild().ready).toBe('ready')
    expect(lastChild().pid).not.toBe(child.pid)
  })

it('waits for the latest socket transition only when reading user-facing status', async () => {
  const port = await freePort()
  const mcp = { enabled: false, port }
  const service = serviceFor(mcp)
  const start = service.start()
  const status = service.settledStatus()
  mcp.enabled = true
  const restart = service.start()
  await Promise.all([start, restart])
  expect(await status).toEqual(service.status())
  expect(service.status().url).toBe('http://127.0.0.1:' + mcp.port + '/mcp')
})
