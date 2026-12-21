import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import { RustSidecarClient, resolveRustSidecarPath } from '../src/main/rust-sidecar'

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
