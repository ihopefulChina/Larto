import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  RustSettingsFile,
  RustSidecarClient,
  resolveRustSidecarPath
} from '../src/main/rust-sidecar'

const { spawnSync } = vi.hoisted(() => ({ spawnSync: vi.fn() }))
vi.mock('node:child_process', async (original) => {
  const mod = await original<typeof import('node:child_process')>()
  return { ...mod, spawn: vi.fn(mod.spawn), spawnSync }
})

describe('RustSettingsFile', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'larto-settings-rpc-'))
    spawnSync.mockReset()
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('skips a blocking load only for a missing file and still saves and reads via Rust', () => {
    const file = new RustSettingsFile(dir, 'binary')
    expect(file.load()).toBeNull()
    expect(spawnSync).not.toHaveBeenCalled()
    const reply = (result: unknown) => ({
      status: 0,
      stdout: JSON.stringify({ jsonrpc: '2.0', id: 1, result })
    })
    spawnSync
      .mockReturnValueOnce(reply({ ok: true }))
      .mockReturnValueOnce(reply({ contents: '{}' }))
    expect(file.save('{}')).toBe(true)
    writeFileSync(join(dir, 'settings.json'), '{}')
    expect(file.load()).toBe('{}')
    expect(spawnSync.mock.calls.map((call) => JSON.parse(call[2].input).method)).toEqual([
      'settings.save',
      'settings.load'
    ])
  })

  it('recognizes an already committed save after losing the reply', () => {
    const contents = '{"theme":"light"}'
    spawnSync.mockImplementationOnce(() => {
      writeFileSync(join(dir, 'settings.json'), contents)
      return { status: 1, stdout: '' }
    })
    const file = new RustSettingsFile(dir, 'binary')
    expect(file.save(contents)).toBe(true)
    expect(file.save('{}')).toBe(false)
    expect(spawnSync).toHaveBeenCalledTimes(1)
  })

  it.each([
    [
      'timeout',
      { error: Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }), status: null }
    ],
    ['crash', { status: 1, stdout: '{"jsonrpc":"2.0","id":1,"result":{"ok":true}}' }],
    ['wrong id', { status: 0, stdout: '{"jsonrpc":"2.0","id":2,"result":{"ok":true}}' }],
    ['old binary', { status: 0, stdout: '{"jsonrpc":"2.0","id":1,"error":{"code":-32601}}' }],
    ['bad JSON', { status: 0, stdout: '{broken' }]
  ])('disables further disk RPCs after %s', (_, outcome) => {
    spawnSync.mockReturnValueOnce(outcome)
    const file = new RustSettingsFile(dir, 'binary', 50)
    expect(file.save('{}')).toBe(false)
    expect(file.load()).toBeUndefined()
    expect(file.save('{}')).toBe(false)
    expect(spawnSync).toHaveBeenCalledExactlyOnceWith(
      'binary',
      [],
      expect.objectContaining({
        timeout: 50,
        killSignal: 'SIGKILL',
        env: expect.objectContaining({ LARTO_SIDECAR_DATA_DIR: dir }),
        input:
          JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'settings.save',
            params: { contents: '{}' }
          }) + '\n'
      })
    )
  })
})

describe('RustSidecarClient', () => {
  function pipe(recoverOnTimeout: boolean) {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill: vi.fn()
    })
    const sent: { id: number; method: string; params: unknown }[] = []
    child.stdin.on('data', (line) => sent.push(JSON.parse(String(line))))
    vi.mocked(spawn).mockReturnValueOnce(child as never)
    const client = new RustSidecarClient({
      executablePath: 'test',
      timeoutMs: 50,
      recoverOnTimeout
    })
    const reply = (id: unknown, data: object) =>
      child.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...data }) + '\n')
    return { sent, client, reply }
  }
  afterEach(() => {
    vi.useRealTimers()
  })

  it.each([{ result: 'pong' }, { error: { code: -32601, message: 'Method not found' } }])(
    'uses one probe for a stalled batch, drops delayed replies and resumes on %j',
    async (response) => {
      vi.useFakeTimers()
      const { sent, client, reply } = pipe(true)
      try {
        const batch = Promise.all(
          ['jsapi.routes', 'jsapi.feedback', 'devices.profiles'].map((m) =>
            client.tryRequest(m, {})
          )
        )
        await vi.advanceTimersByTimeAsync(50)
        expect(await batch).toEqual([null, null, null])
        expect(sent.map((v) => v.method)).toEqual([
          'jsapi.routes',
          'jsapi.feedback',
          'devices.profiles',
          'system.ping'
        ])
        expect(sent[3].params).toEqual({})
        const id = sent[3].id
        reply(sent[0].id, { result: 'pong' })
        reply(String(id), { result: 'pong' })
        reply(id, { result: true })
        reply(id, { result: 'pong', jsonrpc: '1.0' })
        reply(id, { error: { code: -32601 } })
        reply(id, { result: 'pong', error: { code: -32601, message: 'bad' } })
        for (const method of ['jsapi.exit_plan', 'url.normalize', 'openapi.prepare']) {
          await expect(client.tryRequest(method, {})).resolves.toBeNull()
        }
        expect(sent).toHaveLength(4)
        expect(vi.getTimerCount()).toBe(0)
        reply(id, response)
        const fresh = client.request('jsapi.routes', {})
        expect(sent.map((v) => v.method).slice(4)).toEqual(['jsapi.routes'])
        reply(sent[2].id, { result: 'late' })
        reply(sent[4].id, { result: 'new' })
        await expect(fresh).resolves.toBe('new')
        const stuck = client.tryRequest('url.normalize', {})
        await vi.advanceTimersByTimeAsync(50)
        expect(await stuck).toBeNull()
        expect(sent.filter((v) => v.method === 'system.ping')).toHaveLength(2)
      } finally {
        await client.close()
      }
      expect(vi.getTimerCount()).toBe(0)
    }
  )

  it('never probes a dedicated transport after timeout', async () => {
    vi.useFakeTimers()
    const { client, sent } = pipe(false)
    try {
      const pending = client.tryRequest('logs.append', { line: 'test' })
      await vi.advanceTimersByTimeAsync(50)
      expect(await pending).toBeNull()
      expect(sent.map((v) => v.method)).toEqual(['logs.append'])
    } finally {
      await client.close()
    }
  })

  it('falls back when the optional executable is absent', async () => {
    const client = new RustSidecarClient({ executablePath: '/path/that/does/not/exist' })
    await expect(
      client.tryRequest('url.normalize', { input: 'localhost:5173' })
    ).resolves.toBeNull()
    client.close()
  })

  it('honours the disable switch before looking for a binary', () => {
    expect(resolveRustSidecarPath({ LARTO_DISABLE_RUST_SIDECAR: '1' }, process.cwd())).toBeNull()
  })

  it('only accepts the current architecture inside a packaged app', () => {
    const resources = mkdtempSync(join(tmpdir(), 'larto-sidecar-'))
    const executable = process.platform === 'win32' ? 'larto-sidecar.exe' : 'larto-sidecar'
    const packaged = join(resources, 'sidecar', process.arch)
    const packagedExecutable = join(packaged, executable)
    try {
      const debug = join(resources, 'rust', 'target', 'debug')
      mkdirSync(debug, { recursive: true })
      writeFileSync(join(debug, executable), '')
      const env = { LARTO_RUST_SIDECAR: join(debug, executable) }
      expect(resolveRustSidecarPath(env, resources, resources)).toBeNull()
      mkdirSync(packaged, { recursive: true })
      writeFileSync(packagedExecutable, '')
      expect(resolveRustSidecarPath(env, resources, resources)).toBe(packagedExecutable)
    } finally {
      rmSync(resources, { recursive: true, force: true })
    }
  })
})
