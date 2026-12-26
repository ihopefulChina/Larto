import { describe, expect, it, vi } from 'vitest'
import { videoFormat, videoResponse } from '../src/main/video'
import { planFile } from '../src/main/file-plan'
import { analyzeJsapi } from '../src/shared/jsapi-diagnostics'

vi.mock('electron', () => ({}))

describe('isolated video reader', () => {
  it('recognizes the container and rejects arbitrary payloads before any playback', () => {
    const brand = (tag: string) => Buffer.from('\x00\x00\x00\x18ftyp' + tag + '0000', 'latin1')
    expect(videoFormat(brand('isom')).extension).toBe('mp4')
    expect(videoFormat(brand('qt  ')).extension).toBe('mov')
    expect(videoFormat(brand('M4V ')).extension).toBe('m4v')
    expect(videoFormat(Buffer.from('1a45dfa37765626d', 'hex')).extension).toBe('webm')
    for (const data of [Buffer.alloc(0), brand('avif'), Buffer.from('<html>')]) {
      expect(() => videoFormat(data)).toThrow()
    }
  })
  it('can seek to the end of a large selection without serving adjacent bytes', async () => {
    const sample = Buffer.alloc(1024 * 1024, 9)
    sample.write('index', sample.length - 5)
    const range = (r: string | null) => videoResponse(sample, 'video/mp4', r)
    const full = range(null)
    expect(full.status).toBe(200)
    expect(Buffer.from(await full.arrayBuffer()).equals(sample)).toBe(true)
    const tail = range('bytes=1048571-')
    expect(tail.status).toBe(206)
    expect(tail.headers.get('Content-Range')).toBe('bytes 1048571-1048575/1048576')
    expect(await tail.text()).toBe('index')
    expect(await range('bytes=1048572-1048573').text()).toBe('nd')
    for (const r of ['bytes=1048576-', 'bytes=5-4', 'bytes=0-2,3-4', 'bytes=abc']) {
      expect(range(r).status).toBe(416)
    }
  })
  it('falls back on an incorrect Rust compression plan or an unavailable sidecar', async () => {
    const sample = {
      operation: 'video',
      width: 1920,
      height: 1080,
      size: 800000,
      millis: 2000,
      seconds: 2,
      compress: true
    } as const
    const request = vi
      .fn()
      .mockResolvedValueOnce({ bitrate: 20 })
      .mockRejectedValueOnce(new Error('timeout'))
    for (let i = 0; i < 2; i++)
      expect(await planFile(sample, { request })).toEqual({
        source: 'TypeScript',
        plan: { bitrate: 2500000 }
      })
    expect((await planFile({ ...sample, size: 100 })).plan.bitrate).toBeNull()
    await expect(planFile({ ...sample, millis: 2001 })).rejects.toMatchObject({ errno: 1301004 })
  })
  it('distinguishes cancellation, unreadable files, duration and export errors', () => {
    const calls = [1301001, 1301002, 1301003, 1301004, 1301011, 1301012].map(
      (errorCode) => ({ errorCode, current: true, state: 'failed', route: 'files' }) as const
    )
    expect(analyzeJsapi(calls).hints).toEqual([
      'cancel',
      'fileVideo',
      'fileVideo',
      'videoDuration',
      'fileVideo',
      'videoSave'
    ])
  })
})
