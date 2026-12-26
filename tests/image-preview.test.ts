import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { existsSync, readdirSync, writeFileSync } from 'node:fs'
import { mkdtemp, open, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'
import {
  IMAGE_LIMIT,
  IMAGE_TIMEOUT,
  imageHeaders,
  imageUrl,
  readImageBody
} from '../src/shared/image-preview'
import {
  ImagePreviewService,
  loadImageFormats,
  matchImage,
  exportMedia
} from '../src/main/image-preview'
import { clearNativeResources, registerNativeResource } from '../src/main/native-resources'
import { RustSidecarClient } from '../src/main/rust-sidecar'
import { jsapiLogEntry } from '../src/shared/jsapi'
import { isPassportImageTarget } from '../src/shared/passport-api'

const { fetchImage, choose } = vi.hoisted(() => ({
  fetchImage: vi.fn(),
  choose: vi.fn()
}))
vi.mock('electron', () => ({
  net: { fetch: fetchImage },
  session: { fromPartition: () => ({ fetch: fetchImage }) },
  dialog: { showSaveDialog: choose }
}))
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return { ...fs, open: vi.fn(fs.open) }
})
let dir: string
let target: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'larto-export-'))
  target = join(dir, 'picked.png')
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
  clearNativeResources()
  vi.resetAllMocks()
  vi.useRealTimers()
})
const png = Buffer.from('89504e470d0a1a0a', 'hex')
const host = {} as BrowserWindow

it('prevents implicit passport cookie injection without blocking unrelated open platform images', () => {
  for (const domain of ['feishu.cn', 'larksuite.com']) {
    for (const origin of ['open', 'accounts', 'passport']) {
      for (const scheme of ['http', 'https']) {
        const base = scheme + '://' + origin + '.' + domain
        expect(isPassportImageTarget(new URL('/open-apis/authen/v1/authorize', base))).toBe(true)
        expect(isPassportImageTarget(new URL('/accounts/web/switch', base))).toBe(true)
        expect(isPassportImageTarget(new URL('/open-apis/im/v1/images/example', base))).toBe(false)
      }
    }
  }
})

it('decodes escaped base64 and drops fragments without changing the saved image', async () => {
  const service = new ImagePreviewService(await loadImageFormats())
  const bytes = Buffer.concat([png, Buffer.from([255, 254, 255, 251, 255])])
  const encoded = encodeURIComponent(bytes.toString('base64'))
  const url = 'data:image/png;base64,' + encoded + '#view'
  expect(await service.load('data', url, true, 'pc')).toMatchObject({ status: 'ready' })
  choose.mockResolvedValueOnce({ canceled: false, filePath: target })
  expect(await service.save('data', host)).toBe('saved')
  expect(await readFile(target)).toEqual(bytes)
})

it('loads only registered native resources and rejects expired handles after cache clearing', async () => {
  const service = new ImagePreviewService(await loadImageFormats())
  const token = registerNativeResource('/temporary/picture.png')
  fetchImage.mockResolvedValueOnce(new Response(png))
  expect(await service.load('one', token, true, 'ios')).toMatchObject({ status: 'ready' })
  expect(fetchImage.mock.calls[0]?.[0]).toMatch(/^file:.*\/temporary\/picture\.png$/)
  clearNativeResources()
  expect(await service.load('two', token, true, 'ios')).toEqual({ status: 'failed' })
  expect(fetchImage).toHaveBeenCalledOnce()
})

it('resolves page URLs without exposing local paths, script or credential schemes', () => {
  const base = 'https://a.test/photos/'
  expect(imageUrl('./one.png', base)).toBe('https://a.test/photos/one.png')
  expect(imageUrl('//b.test/2', base)).toBe('https://b.test/2')
  for (const url of [
    '',
    'file:///tmp/img.png',
    'https://name:pw@a.test/test',
    'javascript:alert(1)',
    'data:image/svg+xml;base64,abc',
    'about:blank'
  ])
    expect(imageUrl(url, base)).toBeNull()
})

it('preserves explicit request fields and rejects controls, duplicates, malformed and browser-managed headers', () => {
  expect(imageHeaders({ 'CSRF-token': 'abc', Authorization: 'Bearer test' })).toEqual({
    'csrf-token': 'abc',
    authorization: 'Bearer test'
  })
  expect(imageHeaders(undefined)).toEqual({})
  for (const name of [
    'cOoKiE',
    'proxy-Authorization',
    'Sec-Fetch-Site',
    'Host',
    'Origin',
    'Referer',
    'bad key',
    'Connection',
    'Content-Length',
    'Transfer-Encoding',
    '__proto__'
  ])
    expect(imageHeaders({ [name]: 'value' })).toBeNull()
  for (const row of [
    null,
    5,
    [],
    { a: 'a', A: 'b' },
    { a: 1 },
    { a: 'test\r\nother' },
    { a: 'x'.repeat(8192) }
  ])
    expect(imageHeaders(row)).toBeNull()
})

it('redacts the public SDK fields and the nested copy before logging', () => {
  const args = { urls: ['private'], header: { 'csrf-token': 'private' } }
  const entry = jsapiLogEntry({
    ts: 1,
    method: 'previewImage',
    params: { ...args, params: args },
    handler: 'shell',
    ok: true,
    result: { errMsg: 'previewImage:ok' }
  })
  expect(JSON.stringify(entry)).not.toContain('private')
})

it('bounds announced and streamed bodies even without a content length', async () => {
  expect(await readImageBody(new Response(png, { status: 404 }))).toBe('failed')
  expect(
    await readImageBody(
      new Response(png, { headers: { 'content-length': String(IMAGE_LIMIT + 1) } })
    )
  ).toBe('large')
  const cancel = vi.fn()
  const stream = new ReadableStream({
    start(c) {
      c.enqueue(new Uint8Array(IMAGE_LIMIT))
      c.enqueue(png)
    },
    cancel
  })
  expect(await readImageBody(new Response(stream))).toBe('large')
  expect(cancel).toHaveBeenCalledOnce()
})

it('matches actual raster signatures including both GIF variants and platform limits', async () => {
  const { formats } = await loadImageFormats()
  for (const platform of ['ios', 'android', 'pc'] as const) {
    const match = (hex: string) => matchImage(Buffer.from(hex, 'hex'), platform, formats)?.extension
    expect(match(png.toString('hex'))).toBe('png')
    expect(match('ffd8ffe0')).toBe('jpg')
    for (const head of ['474946383761', '474946383961']) expect(match(head)).toBe('gif')
    expect(match('524946462001000057454250')).toBe(platform === 'ios' ? undefined : 'webp')
    expect(match('424d3200')).toBe(platform === 'pc' ? 'bmp' : undefined)
    expect(match('524946460000000057415645')).toBeUndefined()
    expect(match('3c7376673e')).toBeUndefined()
  }
})

it('asks once for a static catalog and falls back on unsupported or mismatched replies', async () => {
  const local = await loadImageFormats()
  const request = vi
    .fn()
    .mockRejectedValueOnce(new Error('old'))
    .mockResolvedValueOnce([{ mime: 'text/html' }])
    .mockResolvedValueOnce(structuredClone(local.formats))
  expect(await loadImageFormats({ request })).toEqual(local)
  expect(await loadImageFormats({ request })).toEqual(local)
  expect(await loadImageFormats({ request })).toEqual({ ...local, source: 'Rust' })
  expect(request.mock.calls).toEqual(Array(3).fill(['jsapi.image_formats', {}]))
})
if (process.env.LARTO_TEST_SIDECAR) {
  it('uses the real Rust format policy when available', async () => {
    const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR })
    try {
      expect(await loadImageFormats(client)).toEqual({
        ...(await loadImageFormats()),
        source: 'Rust'
      })
    } finally {
      await client.close()
    }
  })
}

it('never fetches file URLs, rejects oversize data and ignores misleading MIME', async () => {
  const service = new ImagePreviewService(await loadImageFormats())
  expect(await service.load('x', 'file:///tmp/anything', true, 'pc')).toEqual({ status: 'failed' })
  expect(await service.load('x', new Uint8Array(IMAGE_LIMIT + 1), true, 'pc')).toEqual({
    status: 'large'
  })
  expect(fetchImage).not.toHaveBeenCalled()
  fetchImage.mockResolvedValue(new Response('<svg/>', { headers: { 'Content-Type': 'image/png' } }))
  expect(await service.load('x', 'https://example.test/a.png', true, 'pc')).toEqual({
    status: 'unsupported'
  })
  expect(await service.save('x', host)).toBe('cancelled')
  expect(choose).not.toHaveBeenCalled()
})

it('cancels late requests, isolates anonymous downloads and never refetches on save', async () => {
  const service = new ImagePreviewService(await loadImageFormats())
  let finish!: (res: Response) => void
  fetchImage
    .mockReturnValueOnce(
      new Promise((r) => {
        finish = r
      })
    )
    .mockResolvedValueOnce(new Response(png))
  const url = 'https://example.test/one'
  const stale = service.load('a', url, true, 'ios')
  expect(await service.load('b', url, true, 'ios')).toMatchObject({ status: 'ready' })
  expect(fetchImage.mock.calls[0]?.[1]).toMatchObject({
    credentials: 'omit',
    cache: 'no-store',
    signal: { aborted: true }
  })
  finish(new Response(png))
  expect(await stale).toEqual({ status: 'failed' })
  service.clear('a')
  expect(await service.save('a', host)).toBe('cancelled')
  choose.mockResolvedValue({ canceled: false, filePath: target })
  expect(await service.save('b', host)).toBe('saved')
  expect(await readFile(target)).toEqual(png)
  expect(fetchImage).toHaveBeenCalledTimes(2)
})

it('aborts timed out image requests without exposing a URL in the error', async () => {
  vi.useFakeTimers()
  const service = new ImagePreviewService(await loadImageFormats())
  fetchImage.mockImplementationOnce(
    (url, { signal }) =>
      new Promise((_, reject) => signal.addEventListener('abort', () => reject(Error(url))))
  )
  const result = service.load('x', 'https://example.test/secret', false, 'pc')
  await vi.advanceTimersByTimeAsync(IMAGE_TIMEOUT)
  expect(await result).toEqual({ status: 'failed' })
})

it('keeps the existing export after partial write failure and supports an explicit retry', async () => {
  const service = new ImagePreviewService(await loadImageFormats())
  await service.load('a', png, true, 'pc')
  await writeFile(target, 'original')
  choose.mockResolvedValue({ canceled: false, filePath: target })
  const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  let partial = false
  vi.mocked(open).mockImplementationOnce(async (...args) => {
    const handle = await fs.open(...args)
    vi.spyOn(handle, 'writeFile').mockImplementationOnce(async () => {
      await handle.write(png.subarray(0, 3))
      partial = true
      throw new Error('interrupted write')
    })
    return handle
  })
  expect(await service.save('a', host)).toBe('failed')
  expect(partial).toBe(true)
  expect(await readFile(target, 'utf8')).toBe('original')
  expect(await readdir(dir)).toEqual(['picked.png'])
  expect(await service.save('a', host)).toBe('saved')
  expect(await readFile(target)).toEqual(png)
  expect(await readdir(dir)).toEqual(['picked.png'])
})

it('cancels a staged video if the page closes and refuses to overwrite a changed destination', async () => {
  const dest = join(dir, 'video.mp4')
  choose.mockResolvedValue({ canceled: false, filePath: dest })
  const run = (current: () => boolean) =>
    exportMedia(host, Buffer.from('export'), { extension: 'mp4', mime: 'video/mp4' }, current)
  const staging = () => readdirSync(dir).some((s) => s.endsWith('.tmp'))
  expect(await run(() => !staging())).toBe('cancelled')
  expect(existsSync(dest)).toBe(false)
  expect(await readdir(dir)).toEqual([])
  await writeFile(dest, 'original')
  expect(await run(() => !staging())).toBe('cancelled')
  expect(await readFile(dest, 'utf8')).toBe('original')
  vi.mocked(open).mockImplementationOnce(async (...args) => {
    const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    const file = await fs.open(...args)
    writeFileSync(dest, 'changed elsewhere')
    return file
  })
  expect(await run(() => true)).toBe('failed')
  expect(await readFile(dest, 'utf8')).toBe('changed elsewhere')
  expect(await readdir(dir)).toEqual(['video.mp4'])
})

it('prevents disabled, stale, cancelled or wrong-extension saves including late native dialogs', async () => {
  const service = new ImagePreviewService(await loadImageFormats())
  await service.load('a', png, false, 'android')
  expect(await service.save('a', host)).toBe('cancelled')
  expect(choose).not.toHaveBeenCalled()
  await service.load('b', png, true, 'pc')
  choose
    .mockResolvedValueOnce({ canceled: true })
    .mockResolvedValueOnce({ canceled: false, filePath: join(dir, 'picked.html') })
    .mockResolvedValueOnce({ canceled: false, filePath: target })
  expect(await service.save('b', host)).toBe('cancelled')
  expect(await service.save('b', host)).toBe('failed')
  const pending = service.save('b', host)
  service.clear()
  expect(await pending).toBe('cancelled')
  expect(await readdir(dir)).toEqual([])
})
