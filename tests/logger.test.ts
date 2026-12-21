import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LogFile } from '../src/main/logger'
import { RustSidecarClient } from '../src/main/rust-sidecar'

vi.mock('electron', () => ({ app: { isPackaged: true } }))

let dir: string
let path: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'larto-log-'))
  path = join(dir, 'main.log')
})
afterEach(() => {
  vi.useRealTimers()
  rmSync(dir, { recursive: true, force: true })
})

describe('LogFile', () => {
  it('serializes RPCs and drains even lines queued during shutdown', async () => {
    let acknowledge!: (result: { size: number }) => void
    const first = new Promise((resolve) => {
      acknowledge = resolve
    })
    const request = vi.fn().mockReturnValueOnce(first).mockResolvedValue({ size: 12 })
    const close = vi.fn(async () => {})
    const log = new LogFile(dir, { request, close })
    log.append('第一\n')
    const drained = log.close()
    log.append('last\n')
    await Promise.resolve()
    expect(request).toHaveBeenCalledExactlyOnceWith('logs.append', { line: '第一\n' })
    expect(close).not.toHaveBeenCalled()
    acknowledge({ size: 7 })
    await drained
    expect(request).toHaveBeenNthCalledWith(2, 'logs.append', { line: 'last\n' })
    expect(close).toHaveBeenCalledTimes(1)
    log.append('local\n')
    expect(readFileSync(path, 'utf8')).toBe('local\n')
  })

  it('waits for the writer to stop before replaying, without duplicating a lost reply', async () => {
    const request = vi.fn().mockRejectedValue(new Error('timeout'))
    const close = vi.fn(async () => {
      await Promise.resolve()
      appendFileSync(path, '晚到\n')
    })
    const log = new LogFile(dir, { request, close })
    log.append('晚到\n')
    log.append('next\n')
    await log.close()
    expect(request).toHaveBeenCalledTimes(1)
    expect(close).toHaveBeenCalledTimes(1)
    expect(readFileSync(path, 'utf8')).toBe('晚到\nnext\n')
  })

  it('does not discard a repeated line already present before the first failed request', async () => {
    writeFileSync(path, 'same\n')
    const request = vi.fn().mockResolvedValue({ size: -1 })
    const log = new LogFile(dir, { request, close: async () => {} })
    log.append('same\n')
    log.append('same\n')
    await log.close()
    expect(request).toHaveBeenCalledTimes(1)
    expect(readFileSync(path, 'utf8')).toBe('same\nsame\nsame\n')
  })

  it('stops a stalled writer on the shutdown deadline and preserves the queue', async () => {
    vi.useFakeTimers()
    let rejectRequest!: (error: Error) => void
    const request = vi.fn(
      () =>
        new Promise<never>((_, reject) => {
          rejectRequest = reject
        })
    )
    const close = vi.fn(async () => rejectRequest(new Error('closed')))
    const log = new LogFile(dir, { request, close })
    log.append('one\n')
    log.append('two\n')
    const drained = log.close()
    await vi.advanceTimersByTimeAsync(2000)
    await drained
    expect(request).toHaveBeenCalledTimes(1)
    expect(close).toHaveBeenCalledTimes(1)
    expect(readFileSync(path, 'utf8')).toBe('one\ntwo\n')
  })

  it('rotates only above five MiB with the same byte semantics on local fallback', async () => {
    writeFileSync(path, '')
    truncateSync(path, 5 * 1024 * 1024)
    writeFileSync(path + '.1', 'old')
    const log = new LogFile(dir, new RustSidecarClient({ executablePath: join(dir, 'missing') }))
    log.append('中\n')
    log.append('after\n')
    await log.close()
    expect(statSync(path + '.1').size).toBe(5 * 1024 * 1024 + 4)
    expect(readFileSync(path, 'utf8')).toBe('after\n')
  })

  it('keeps logging non-fatal when the directory is unusable', async () => {
    writeFileSync(path, 'occupied')
    const log = new LogFile(path)
    log.append('unwritable\n')
    await log.close()
    expect(readFileSync(path, 'utf8')).toBe('occupied')
  })
})
