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
vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof import('node:child_process')>()),
  spawnSync
}))

describe('RustSettingsFile', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'larto-settings-rpc-'))
    spawnSync.mockReset()
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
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
