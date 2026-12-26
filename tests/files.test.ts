import { mkdtemp, readFile, rm, writeFile, symlink, link, mkdir, truncate } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { GuestFiles } from '../src/main/guest-files'
import { type FilePage } from '../src/main/file-dialogs'
import { fileScope, TEMP, USER, virtualName } from '../src/main/file-storage'
import { MiB, planFile, readEncodings, type FileRequest } from '../src/main/file-plan'
import { loadImageFormats, ImagePreviewService } from '../src/main/image-preview'
import { RustSidecarClient } from '../src/main/rust-sidecar'
import { JSAPI_FILE_METHODS, jsapiLogEntry } from '../src/shared/jsapi'
import { imageUrl } from '../src/shared/image-preview'
import { JsapiTrace, traceObservations } from '../src/renderer/src/jsapi/trace'
import { analyzeJsapi } from '../src/shared/jsapi-diagnostics'

const { choose, decode } = vi.hoisted(() => ({ choose: vi.fn(), decode: vi.fn() }))
vi.mock('electron', () => ({
  dialog: { showOpenDialog: choose },
  nativeImage: { createFromBuffer: decode }
}))

let dir: string
let original: string
let files: GuestFiles
let page: FilePage
const origin = 'https://local.test'
const scope = fileScope(origin, 'feishu', ['user', 'workspace'])
const content = Buffer.from([9, 0, 1, 255, 33])
const request = vi.fn()
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'larto-files-'))
  original = join(dir, 'desktop.bin')
  await writeFile(original, content)
  page = {
    origin,
    scope,
    platform: 'ios',
    lang: 'en-US',
    memoryOnly: false,
    win: {} as FilePage['win']
  }
  choose.mockReset().mockResolvedValue({ canceled: false, filePaths: [original] })
  request.mockReset().mockRejectedValue(new Error('old sidecar'))
  files = new GuestFiles(dir, await loadImageFormats(), () => page, { request })
})
afterEach(() => rm(dir, { recursive: true, force: true }))

const call = (
  method: string,
  params: Record<string, unknown> = {},
  url = page.origin + '/index#fragment'
) => files.handle({ method, params, url })
async function pick() {
  const r = await call('filePicker', { isSystem: true })
  expect(r.ok).toBe(true)
  expect(JSON.stringify(r)).not.toContain(dir)
  const item = (r.data.list as { path: string }[])[0]!
  expect(item).toMatchObject({ name: 'desktop.bin', size: 5 })
  expect(item.path.startsWith(TEMP)).toBe(true)
  return item.path
}

it('gives one snapshot, returns only requested bytes and never replays the dialog on fallback', async () => {
  const filePath = await pick()
  expect((await call('getFileInfo', { filePath })).data).toEqual({
    errMsg: 'getFileInfo:ok',
    size: 5
  })
  expect(choose).toHaveBeenCalledExactlyOnceWith(
    page.win,
    expect.objectContaining({ message: expect.stringContaining(origin), properties: ['openFile'] })
  )
  await writeFile(original, 'changed')
  const response = await call('readFile', { filePath, position: 1, length: 3 })
  expect(response.data.data).toBeInstanceOf(ArrayBuffer)
  const bytes = new Uint8Array(response.data.data as ArrayBuffer)
  expect([...bytes]).toEqual([0, 1, 255])
  bytes.fill(0)
  expect((await call('readFile', { filePath, encoding: 'Hex' })).data.data).toBe('090001ff21')
  expect(
    (await call('readFile', { filePath, encoding: 'base64', position: 3, length: 100 })).data.data
  ).toBe('/yE=')
  expect((await call('stat', { path: filePath })).data.stat).toMatchObject({ mode: 32768, size: 5 })
  expect((await call('stat', { path: 'ttfile://user' })).data.stat).toMatchObject({ mode: 16384 })
  expect((await call('access', { path: filePath })).ok).toBe(true)
  expect(JSON.stringify(request.mock.calls)).not.toMatch(
    /ttfile|desktop|local\.test|changed|filePath/
  )
  files.reset(true)
  expect((await call('readFile', { filePath })).data.errno).toBe(203)
  expect(await readFile(original, 'utf8')).toBe('changed')
})
it('commits one copy, invalidates only a successfully moved temp file and isolates sites, tenants and environments', async () => {
  const tempFilePath = await pick()
  const path = USER + '保存.bin'
  const [a, b] = await Promise.all(
    [1, 2].map(() => call('saveFile', { tempFilePath, filePath: path }))
  )
  expect(a?.data.savedFilePath).toBe(path)
  expect(b?.data.errno).toBe(203)
  expect((await call('access', { path: tempFilePath })).data.errno).toBe(203)
  const another = await pick()
  expect((await call('saveFile', { tempFilePath: another, filePath: path })).data.errno).toBe(204)
  expect((await call('unlink', { filePath: another })).ok).toBe(true)
  files = new GuestFiles(dir, await loadImageFormats(), () => page)
  expect((await call('getSavedFileList')).data.fileList).toEqual([
    { filePath: path, createTime: expect.any(Number), size: 5 }
  ])
  expect((await call('getSavedFileInfo', { filePath: path })).data.size).toBe(5)
  for (const other of [
    fileScope('https://other.test', 'feishu', ['user', 'workspace']),
    fileScope(origin, 'feishu', ['user', 'tenant2']),
    fileScope(origin, 'lark', ['user', 'workspace'])
  ]) {
    files.identityChanged()
    page = { ...page, scope: other }
    expect((await call('getSavedFileList')).data.errno).toBe(109)
    files.reset(true)
    expect((await call('getSavedFileList')).data.fileList).toEqual([])
    expect((await call('readFile', { filePath: path })).data.errno).toBe(203)
  }
  page = { ...page, scope }
  expect((await call('readFile', { filePath: path, encoding: 'hex' })).data.data).toBe('090001ff21')
  expect((await call('removeSavedFile', { filePath: path })).ok).toBe(true)
  expect((await call('getSavedFileList')).data.fileList).toEqual([])
  expect(await readFile(original)).toEqual(content)
})
it('keeps debug identity copies in memory across reload, discarding them when identity changes', async () => {
  page.memoryOnly = true
  const filePath = (await call('saveFile', { tempFilePath: await pick() })).data.savedFilePath
  files.reset(true)
  expect((await call('readFile', { filePath, encoding: 'hex' })).data.data).toBe('090001ff21')
  expect(await readFile(join(dir, 'h5-files')).catch((e) => e.code)).toBe('ENOENT')
  files.identityChanged()
  files.reset(true)
  expect((await call('getSavedFileList')).data.fileList).toEqual([])
})
it('wipes all saved scopes on full site clear, preserving unowned desktop files', async () => {
  for (const id of ['a', 'b']) {
    page.scope = fileScope(origin, 'feishu', [id])
    expect((await call('saveFile', { tempFilePath: await pick() })).ok).toBe(true)
  }
  await files.clearAll()
  files.reset(true)
  for (const id of ['a', 'b']) {
    page.scope = fileScope(origin, 'feishu', [id])
    expect((await call('getSavedFileList')).data.fileList).toEqual([])
  }
  expect(await readFile(original)).toEqual(content)
})
it('invalidates stale dialogs on navigation, rejects parallel openings, suppresses OS errors', async () => {
  let finish!: (v: unknown) => void
  choose.mockImplementationOnce(
    () =>
      new Promise((r) => {
        finish = r
      })
  )
  const pending = call('filePicker')
  await vi.waitFor(() => expect(choose).toHaveBeenCalledOnce())
  const busy = await call('chooseImage')
  expect(busy).toMatchObject({ fileIssue: 'busy', data: { errno: 107 } })
  expect(busy.data).not.toHaveProperty('fileIssue')
  files.reset(true)
  finish({ filePaths: [original] })
  expect((await pending).data.errno).toBe(109)
  choose.mockRejectedValueOnce(new Error(original))
  const io = await call('filePicker')
  expect(io.fileIssue).toBe('io')
  expect(JSON.stringify(io)).not.toContain('desktop')
  choose.mockResolvedValueOnce({ canceled: true })
  expect((await call('chooseImage')).data.errno).toBe(1300001)
})
it('distinguishes per-file, read and temporary limits before allocating an oversized selection', async () => {
  const temp = await pick()
  await truncate(original, 200 * MiB)
  const large = join(dir, 'large.png')
  await writeFile(large, content)
  await truncate(large, 17 * MiB)
  choose.mockResolvedValueOnce({ canceled: false, filePaths: [large] })
  expect(await call('chooseImage')).toMatchObject({ fileIssue: 'image', data: { errno: 210 } })
  expect(await call('filePicker')).toMatchObject({ fileIssue: 'temporary', data: { errno: 208 } })
  expect(await call('readFile', { filePath: temp, length: 11 * MiB })).toMatchObject({
    fileIssue: 'read',
    data: { errno: 210 }
  })
  expect((await files.inspect(() => true))?.temporary.entries).toHaveLength(1)
  choose.mockResolvedValueOnce({ canceled: true })
  const cancelled = await call('filePicker')
  expect(cancelled.data.errno).toBe(107)
  expect(cancelled.fileIssue).toBeUndefined()
})
it('validates media parameters before showing a dialog and discards an obsolete selection plan', async () => {
  for (const options of [
    { count: 0 },
    { count: 21 },
    { count: 1.2 },
    { maxDuration: 2 },
    { maxDuration: 61 },
    { sizeType: [] },
    { sourceType: 'album' },
    { mediaType: ['audio'] }
  ]) {
    expect((await call('chooseMedia', options)).data.errno).toBe(104)
  }
  expect((await call('chooseMedia', { sourceType: ['camera'] })).data.errno).toBe(103)
  expect((await call('chooseVideo', { compressed: 'true' })).data.errno).toBe(104)
  expect((await call('chooseVideo', { maxDuration: 181 })).data.errno).toBe(104)
  expect(choose).not.toHaveBeenCalled()
  let finish!: () => void
  request.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      finish = resolve
    })
  )
  const pending = call('chooseMedia')
  await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
  files.reset(true)
  finish()
  expect((await pending).data.errno).toBe(109)
  expect(choose).not.toHaveBeenCalled()
})
it('does not pass filenames, extra fields, site or file data to the media planner', async () => {
  const video = join(dir, 'private.mp4')
  await writeFile(video, 'not a video')
  choose.mockResolvedValue({ filePaths: [video] })
  const result = await call('chooseMedia', { mediaType: ['video'], count: 1, private: 'sensitive' })
  expect(result.data.errno).toBe(1301011)
  expect(choose).toHaveBeenCalledOnce()
  expect(choose).toHaveBeenCalledWith(
    page.win,
    expect.objectContaining({
      message: expect.stringContaining(origin),
      properties: ['openFile'],
      filters: [expect.objectContaining({ extensions: ['mp4', 'm4v', 'mov', 'webm'] })]
    })
  )
  expect(request).toHaveBeenCalledExactlyOnceWith('files.plan', {
    operation: 'media',
    platform: 'ios',
    legacy: false,
    images: false,
    videos: true,
    album: true,
    limit: 1,
    duration: null,
    original: true,
    compressed: true
  })
  expect(JSON.stringify(result)).not.toContain('private')
  expect((await call('saveVideoToPhotosAlbum', { filePath: video })).data.errno).toBe(213)
  expect((await call('getVideoInfo', { src: 'https://example.org/url.mp4' })).data.errno).toBe(213)
  expect((await call('getFileInfo', { filePath: 'file://' + video })).data.errno).toBe(213)
  await writeFile(video, '')
  expect((await call('chooseVideo')).data.errno).toBe(1301003)
  choose.mockResolvedValueOnce({ filePaths: [video, video] })
  expect((await call('chooseVideo')).data.errno).toBe(104)
  choose.mockResolvedValueOnce({ filePaths: [video] })
  expect((await call('chooseMedia', { mediaType: ['image'] })).data.errno).toBe(104)
})
it('rejects stale video files and declines simultaneous media prompts', async () => {
  let release!: (answer: unknown) => void
  choose.mockReturnValueOnce(
    new Promise((resolve) => {
      release = resolve
    })
  )
  const pending = call('chooseVideo')
  await vi.waitFor(() => expect(choose).toHaveBeenCalledOnce())
  expect((await call('chooseMedia')).data.errno).toBe(107)
  files.identityChanged()
  release({ filePaths: [original] })
  expect((await pending).data.errno).toBe(109)
  expect((await call('getFileInfo', { filePath: TEMP + 'none' })).data.errno).toBe(109)
})
it('refuses path substitution, traversal, stale origins and symlink or hard-link storage', async () => {
  expect((await call('filePicker', {}, 'https://inactive.test')).data.errno).toBe(201)
  expect(choose).not.toHaveBeenCalled()
  const tempFilePath = await pick()
  for (const filePath of [
    original,
    'file://' + original,
    'http://local.test/a',
    USER + '..',
    USER + '%2e%2e',
    USER + 'unsafe/x',
    USER + '..\\x',
    USER + 'name:ads',
    USER + 'x\0',
    USER + '🍎'.repeat(31)
  ]) {
    expect(() => virtualName(filePath, USER)).toThrow()
    expect((await call('readFile', { filePath })).ok).toBe(false)
    expect((await call('saveFile', { tempFilePath, filePath })).ok).toBe(false)
  }
  for (const path of [USER + '../x', TEMP + 'a/../x', USER + '%2f', USER + '..\\x'])
    expect(imageUrl(path, origin)).toBeNull()
  const scoped = join(dir, 'h5-files', scope)
  await mkdir(scoped, { recursive: true })
  await writeFile(join(scoped, '2e.bin'), 'other')
  expect((await call('getSavedFileList')).data.fileList).toEqual([])
  await link(original, join(scoped, '61.bin'))
  expect((await call('readFile', { filePath: USER + 'a' })).data.errno).toBe(201)
  if (process.platform !== 'win32') {
    const alias = join(scoped, '62.bin')
    await symlink(original, alias)
    expect((await call('readFile', { filePath: USER + 'b' })).data.errno).toBe(201)
    choose.mockResolvedValueOnce({ filePaths: [alias] })
    expect((await call('filePicker')).data.errno).toBe(207)
  }
})
it('validates picker, image and byte options and bounds decoding before native calls', async () => {
  for (const params of [
    { count: 0 },
    { count: 21 },
    { sourceType: [] },
    { sizeType: ['bad'] },
    { count: -1 }
  ]) {
    expect((await call('chooseImage', params)).data.errno).toBe(104)
  }
  expect((await call('chooseImage', { sourceType: ['camera'] })).data.errno).toBe(103)
  expect(choose).not.toHaveBeenCalled()
  const filePath = await pick()
  for (const p of [
    { position: -1 },
    { position: 5 },
    { length: 1.5 },
    { encoding: null },
    { encoding: 'unknown' },
    { length: '2' }
  ])
    expect((await call('readFile', { filePath, ...p })).data.errno).toBe(104)
  page.platform = 'android'
  expect((await call('filePicker', { supportFileTypes: ['txt'] })).data.errno).toBe(104)
  const pic = join(dir, 'large.png')
  const header = Buffer.from('89504e470d0a1a0a0000000d494844520000300000003000', 'hex')
  await writeFile(pic, header)
  choose.mockResolvedValue({ filePaths: [pic] })
  expect((await call('chooseImage')).data.errno).toBe(1300009)
  await truncate(pic, 16 * MiB + 1)
  expect((await call('chooseImage')).data.errno).toBe(210)
  expect(decode).not.toHaveBeenCalled()
})
it('resolves virtual preview paths only via the active guest and never logs contents', async () => {
  const pic = join(dir, 'sample.png')
  await writeFile(pic, Buffer.from('89504e470d0a1a0a', 'hex'))
  choose.mockResolvedValue({ filePaths: [pic] })
  const selected = (await call('filePicker')).data.list as { path: string }[]
  const path = selected[0]!.path
  const preview = new ImagePreviewService(await loadImageFormats(), (p) => files.readForPreview(p))
  expect((await preview.load('a', path, false, 'ios')).status).toBe('ready')
  files.reset(true)
  expect((await preview.load('b', path, false, 'ios')).status).toBe('failed')
  const trace = new JsapiTrace()
  for (const method of JSAPI_FILE_METHODS) {
    expect(
      jsapiLogEntry({
        ts: 0,
        method,
        handler: 'main',
        params: { path },
        result: { data: content },
        ok: true
      })
    ).toMatchObject({ params: {}, result: {} })
    trace.finish(trace.start(method, 'main'), false, 203)
  }
  expect(analyzeJsapi(traceObservations(trace.read())).hints).toEqual(
    [...JSAPI_FILE_METHODS].map(() => 'filePath')
  )
})
const read = {
  operation: 'read',
  platform: 'pc',
  size: 7,
  position: 2,
  length: null,
  encoding: null,
  active: 0
} as const
it('checks planner drift, read limits, EOF, aliases and quota before effects', async () => {
  const invalid = vi.fn().mockResolvedValue({ offset: 0, bytes: 500, encoding: 'hex' })
  expect(await planFile(read, { request: invalid })).toEqual({
    source: 'TypeScript',
    plan: { offset: 2, bytes: 5, encoding: 'arraybuffer' }
  })
  expect((await planFile({ ...read, size: 0, position: 0 })).plan.bytes).toBe(0)
  expect((await planFile({ ...read, length: 100 })).plan.bytes).toBe(5)
  await expect(planFile({ ...read, length: 10 * MiB + 1 })).rejects.toMatchObject({ errno: 210 })
  await expect(planFile({ ...read, active: 40 * MiB })).rejects.toMatchObject({ errno: 208 })
  await expect(planFile({ operation: 'store', used: 200 * MiB, size: 1 })).rejects.toMatchObject({
    errno: 208
  })
})
if (process.env.LARTO_TEST_SIDECAR)
  it('matches real Rust read codecs, errors, quotas and image defaults for every platform', async () => {
    const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR })
    try {
      const inputs: FileRequest[] = [
        { operation: 'store', used: 1, size: 2 },
        { ...read, length: 10 * MiB + 1 },
        { ...read, active: 40 * MiB },
        { operation: 'store', used: 200 * MiB, size: 1 }
      ]
      for (const platform of ['ios', 'android', 'pc'] as const) {
        for (const legacy of [true, false])
          for (const compressed of [true, false])
            for (const duration of [null, 2, 60, 61, 180, 181]) {
              inputs.push({
                operation: 'media',
                platform,
                legacy,
                images: !legacy,
                videos: true,
                limit: 9,
                album: true,
                duration,
                original: !compressed,
                compressed
              })
            }
        for (const album of [true, false])
          for (const limit of [0, 1, 20, 21]) {
            inputs.push({
              operation: 'media',
              platform,
              legacy: false,
              images: true,
              videos: true,
              album,
              limit,
              duration: null,
              original: true,
              compressed: true
            })
          }
        for (const encoding of [null, ...readEncodings])
          inputs.push({ ...read, platform, encoding })
        for (const images of [true, false])
          inputs.push({
            operation: 'pick',
            images,
            limit: null,
            system: true,
            album: true,
            original: true,
            compressed: true,
            platform
          })
      }
      for (const width of [0, 32, 1920, 8193])
        for (const millis of [0, 1000, 60000, 60001]) {
          inputs.push({
            operation: 'video',
            width,
            height: 1080,
            millis,
            size: 3 * MiB,
            seconds: 60,
            compress: true
          })
        }
      for (const input of inputs) {
        const expected = await planFile(input).then(
          (v) => v.plan,
          (e) => ({ errno: e.errno })
        )
        expect(await client.request('files.plan', input)).toEqual(expected)
      }
      expect((await planFile(read, client)).source).toBe('Rust')
    } finally {
      await client.close()
    }
  })

it('lists only virtual metadata, separates quotas and removes only the chosen copy', async () => {
  const keep = await pick()
  const saved = USER + '门店.txt'
  await call('saveFile', { filePath: saved, tempFilePath: await pick() })
  const current = () => true
  const snapshot = (await files.inspect(current))!
  expect(snapshot).toMatchObject({
    origin,
    source: 'TypeScript',
    limit: 200 * MiB,
    temporary: { used: 5, entries: [{ path: keep, size: 5 }] },
    saved: { used: 5, entries: [{ path: saved, size: 5 }] }
  })
  for (const row of [...snapshot.temporary.entries, ...snapshot.saved.entries]) {
    expect(Object.keys(row).sort()).toEqual(['modified', 'path', 'size', 'token'])
  }
  expect(JSON.stringify(snapshot)).not.toContain(scope)
  expect(JSON.stringify(snapshot)).not.toContain(original)
  for (const path of [original, keep, saved, '../', ''])
    expect(await files.removeInspected(path, current)).toBe('changed')
  const token = snapshot.temporary.entries[0]!.token
  expect(await files.removeInspected(token, () => false)).toBe('changed')
  expect(
    await Promise.all([
      files.removeInspected(token, current),
      files.removeInspected(token, current)
    ])
  ).toEqual(['removed', 'changed'])
  expect((await call('access', { path: keep })).data.errno).toBe(203)
  expect((await call('access', { path: saved })).ok).toBe(true)
  expect(await files.removeInspected(snapshot.saved.entries[0]!.token, current)).toBe('changed')
  const next = (await files.inspect(current))!
  expect(await files.removeInspected(next.saved.entries[0]!.token, current)).toBe('removed')
  expect((await call('getSavedFileList')).data.fileList).toEqual([])
  expect(await readFile(original)).toEqual(content)
})

it('invalidates confirmation on replace, document, account or a different displayed snapshot', async () => {
  const path = USER + 'a'
  const write = async () =>
    expect((await call('saveFile', { tempFilePath: await pick(), filePath: path })).ok).toBe(true)
  const current = () => true
  const shown = async () => (await files.inspect(current))!.saved.entries[0]!.token
  await write()
  const before = await shown()
  await call('unlink', { filePath: path })
  await write()
  expect(await files.removeInspected(before, current)).toBe('changed')
  const stale = await shown()
  await shown()
  expect(await files.removeInspected(stale, current)).toBe('changed')
  const oldDocument = await shown()
  files.reset(true)
  expect(await files.removeInspected(oldDocument, current)).toBe('changed')
  const oldUser = await shown()
  files.identityChanged()
  expect(await files.removeInspected(oldUser, current)).toBe('changed')
  files.reset(true)
  expect((await call('access', { path })).ok).toBe(true)
  const changed = await shown()
  await writeFile(join(dir, 'h5-files', scope, '61.bin'), 'longer')
  expect(await files.removeInspected(changed, current)).toBe('changed')
  expect((await call('getSavedFileInfo', { filePath: path })).data.size).toBe(6)
  const busy = await shown()
  const check = vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(true).mockReturnValue(false)
  expect(await files.removeInspected(busy, check)).toBe('changed')
  expect((await call('access', { path })).ok).toBe(true)
})

it('falls back on invalid or old catalog replies without sending file names or replaying writes', async () => {
  const read = vi.fn()
  files = new GuestFiles(dir, await loadImageFormats(), () => page, undefined, { request: read })
  await call('saveFile', { filePath: USER + 'a', tempFilePath: await pick() })
  expect(read).not.toHaveBeenCalled()
  const entry = { key: '61.bin', size: 5, modifiedNs: '1000000000' }
  for (const result of [
    null,
    { entries: [entry], used: 0 },
    { entries: [entry, entry], used: 10 },
    { entries: [{ ...entry, key: '2e2e.bin' }], used: 5 },
    { entries: [{ ...entry, key: 'ff.bin' }], used: 5 },
    { entries: [{ ...entry, modifiedNs: '0.5' }], used: 5 },
    { entries: [{ ...entry, size: -1 }], used: -1 },
    { entries: [{ ...entry, extra: true }], used: 5 }
  ]) {
    read.mockResolvedValueOnce(result)
    expect(await files.inspect(() => true)).toMatchObject({
      source: 'TypeScript',
      saved: { used: 5, entries: [{ path: USER + 'a' }] }
    })
  }
  read.mockRejectedValueOnce(new Error('Method not found'))
  expect((await call('getSavedFileList')).data.fileList).toMatchObject([{ filePath: USER + 'a' }])
  for (const args of read.mock.calls) expect(args).toEqual(['files.catalog', { scope }])
  let finish!: (v: unknown) => void
  read.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      })
  )
  const late = files.inspect(() => true)
  await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
  files.reset(true)
  finish({ entries: [entry], used: 5 })
  await expect(late).rejects.toMatchObject({ errno: 109 })
})

it('never sends debug identity files to the disk catalog', async () => {
  const read = vi.fn()
  page.memoryOnly = true
  files = new GuestFiles(dir, await loadImageFormats(), () => page, undefined, { request: read })
  await call('saveFile', { filePath: USER + 'a', tempFilePath: await pick() })
  const snapshot = (await files.inspect(() => true))!
  expect(snapshot.source).toBe('memory')
  expect(snapshot.saved.used).toBe(5)
  expect(await files.removeInspected(snapshot.saved.entries[0]!.token, () => true)).toBe('removed')
  expect((await files.inspect(() => true))!.saved.used).toBe(0)
  expect(read).not.toHaveBeenCalled()
  expect(await readFile(original)).toEqual(content)
})

if (process.env.LARTO_TEST_SIDECAR)
  it('enumerates the real Rust catalog, keeps the SDK shape, and falls back after exit', async () => {
    const reader = new RustSidecarClient({
      executablePath: process.env.LARTO_TEST_SIDECAR,
      mode: '--saved-files',
      dataDir: dir
    })
    try {
      files = new GuestFiles(dir, await loadImageFormats(), () => page, undefined, reader)
      for (const name of ['小票.txt', 'A', 'a'])
        await call('saveFile', { filePath: USER + name, tempFilePath: await pick() })
      const snapshot = (await files.inspect(() => true))!
      expect(snapshot.source).toBe('Rust')
      expect(snapshot.saved.used).toBe(15)
      expect(snapshot.saved.entries.map((e) => e.path)).toEqual(
        ['A', 'a', '小票.txt'].map((n) => USER + n)
      )
      expect((await call('getSavedFileList')).data.fileList).toEqual(
        snapshot.saved.entries.map((e) => ({
          filePath: e.path,
          size: e.size,
          createTime: e.modified
        }))
      )
      expect(await files.removeInspected(snapshot.saved.entries[1]!.token, () => true)).toBe(
        'removed'
      )
      await reader.close()
      expect(await files.inspect(() => true)).toMatchObject({
        source: 'TypeScript',
        saved: { used: 10, entries: [{ path: USER + 'A' }, { path: USER + '小票.txt' }] }
      })
    } finally {
      await reader.close()
    }
  })
