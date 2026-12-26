import { randomUUID } from 'node:crypto'
import { extname } from 'node:path'
import { translate } from '@shared/i18n'
import { IMAGE_LIMIT } from '@shared/image-preview'
import type {
  FileRemoval,
  JsapiBackendRequest,
  JsapiBackendResponse,
  VirtualFiles
} from '@shared/ipc'
import { jsapiFail, okMsg } from '@shared/jsapi'
import { compress, localImage, pickFiles, pickMedia, type FilePage } from './file-dialogs'
import { encoding, FileFailure, integer, MiB, planFile } from './file-plan'
import { SavedFiles, TEMP, TEMP_LIMIT, USER, virtualName, type FileEntry } from './file-storage'
import { exportMedia, type ImageFormats } from './image-preview'
import { prepareVideo, videoFormat } from './video'
import { permissionOrigin } from './permissions'
import type { RustSidecarClient } from './rust-sidecar'

function info(entry: Pick<FileEntry, 'size' | 'lastModifiedTime'>) {
  return { size: entry.size, createTime: entry.lastModifiedTime }
}

interface Context {
  page: FilePage
  signal: AbortSignal
  saved: SavedFiles
  check: () => void
}

type InspectedFile = Pick<FileEntry, 'path' | 'size' | 'lastModifiedTime' | 'modifiedNs'>

/** One active guest. An OS picker grants a snapshot to this document only.
 * Saved copies belong to the trusted web origin and Larto identity. */
export class GuestFiles {
  private generation = 0
  private document = new AbortController()
  private needsReload = false
  private activeScope?: string
  private memory = new Map<string, Map<string, FileEntry>>()
  private temporary = new Map<string, FileEntry>()
  private active = 0
  private buffered = 0
  private dialogBusy = false
  private writes = Promise.resolve()
  private readonly inspected = new Map<string, InspectedFile>()
  constructor(
    private readonly profile: string,
    private readonly table: ImageFormats,
    private readonly current: () => FilePage | null,
    private readonly client?: Pick<RustSidecarClient, 'request'>,
    private readonly catalogReader?: Pick<RustSidecarClient, 'request'>,
    private readonly notify?: (reason: 'contents' | 'expired') => void
  ) {}

  private invalidate(reason: 'contents' | 'expired' = 'contents') {
    this.inspected.clear()
    this.notify?.(reason)
  }

  reset(committed = false) {
    this.generation++
    this.document.abort()
    this.document = new AbortController()
    this.temporary.clear()
    this.activeScope = undefined
    this.invalidate('expired')
    if (committed) this.needsReload = false
  }

  identityChanged() {
    this.reset()
    this.memory.clear()
    this.needsReload = true
  }

  private change<T>(work: () => Promise<T>) {
    const result = this.writes.then(work)
    this.writes = result.then(
      () => {},
      () => {}
    )
    return result
  }

  clearAll() {
    this.identityChanged()
    return this.change(() => SavedFiles.clear(this.profile))
  }

  private context(): Context {
    if (this.needsReload) throw new FileFailure(109, 'reload after identity change')
    const page = this.current()
    if (!page) throw new FileFailure(201, 'no active web origin')
    if (this.activeScope !== undefined && this.activeScope !== page.scope) this.reset()
    this.activeScope = page.scope
    if (page.memoryOnly && !this.memory.has(page.scope)) this.memory.set(page.scope, new Map())
    const generation = this.generation
    const check = () => {
      if (generation !== this.generation || this.current()?.scope !== page.scope)
        throw new FileFailure(109, 'page or account changed')
    }
    return {
      page,
      signal: this.document.signal,
      check,
      saved: new SavedFiles(
        this.profile,
        page.scope,
        this.client,
        page.memoryOnly ? this.memory.get(page.scope) : undefined,
        this.catalogReader
      )
    }
  }

  /** Bind a single-use token to each row, never resolve paths from shell input. */
  async inspect(current: () => boolean): Promise<VirtualFiles | null> {
    if (!current()) return null
    const ctx = this.context()
    return this.change(async () => {
      ctx.check()
      const saved = await ctx.saved.catalog()
      ctx.check()
      if (!current()) return null
      this.inspected.clear()
      const row = ({ path, size, lastModifiedTime, modifiedNs }: InspectedFile) => {
        const token = randomUUID()
        this.inspected.set(token, { path, size, lastModifiedTime, modifiedNs })
        return { token, path, size, modified: lastModifiedTime }
      }
      return {
        origin: ctx.page.origin,
        limit: TEMP_LIMIT,
        source: saved.source,
        temporary: {
          used: TEMP_LIMIT - this.remaining(),
          entries: Array.from(this.temporary.values(), row)
        },
        saved: { used: saved.used, entries: saved.entries.map(row) }
      }
    })
  }

  async removeInspected(token: string, current: () => boolean): Promise<FileRemoval> {
    if (!current() || !this.inspected.has(token)) return 'changed'
    try {
      const ctx = this.context()
      return await this.change(async (): Promise<FileRemoval> => {
        const entry = this.inspected.get(token)
        if (!entry) return 'changed'
        const check = () => {
          ctx.check()
          if (!current() || this.inspected.get(token) !== entry)
            throw new FileFailure(109, 'page or files changed')
        }
        check()
        if (entry.path.startsWith(TEMP)) {
          if (!this.temporary.delete(entry.path)) return 'changed'
        } else {
          await ctx.saved.remove(entry.path, check, entry)
        }
        this.invalidate()
        return 'removed'
      })
    } catch (err) {
      return err instanceof FileFailure && [109, 203].includes(err.errno) ? 'changed' : 'failed'
    }
  }

  private temp(path: unknown) {
    const entry = this.temporary.get(TEMP + virtualName(path, TEMP))
    if (!entry) throw new FileFailure(203, 'temporary file not found')
    return entry
  }

  private remaining() {
    let total = TEMP_LIMIT
    for (const entry of this.temporary.values()) total -= entry.size
    return total
  }

  private add(entries: FileEntry[]) {
    if (entries.reduce((n, e) => n + e.size, 0) > this.remaining())
      throw new FileFailure(208, 'temporary storage limit exceeded', 'temporary')
    for (const entry of entries) this.temporary.set(entry.path, entry)
    this.invalidate()
  }

  private async resolve(path: unknown, ctx: Context) {
    if (typeof path !== 'string') throw new FileFailure(104, 'missing file path')
    if (path.startsWith(TEMP)) return this.temp(path)
    return ctx.saved.stat(path)
  }

  private async bytes(entry: FileEntry, ctx: Context, offset = 0, length = entry.size) {
    ctx.check()
    if (entry.bytes) return entry.bytes.subarray(offset, offset + length)
    // Bound concurrent disk buffers independently of client-specific read quotas.
    if (this.buffered + length > 64 * MiB)
      throw new FileFailure(208, 'too many simultaneous reads', 'reads')
    this.buffered += length
    try {
      const data = await ctx.saved.read(entry, offset, length)
      ctx.check()
      return data
    } finally {
      this.buffered -= length
    }
  }

  async readForPreview(path: string) {
    const ctx = this.context()
    await this.writes
    const entry = await this.resolve(path, ctx)
    if (entry.size > IMAGE_LIMIT) return 'large' as const
    return this.bytes(entry, ctx)
  }

  private async modal<T>(work: () => Promise<T>) {
    if (this.dialogBusy) throw new FileFailure(107, 'another dialog is open', 'busy')
    this.dialogBusy = true
    try {
      return await work()
    } finally {
      this.dialogBusy = false
    }
  }

  async handle(req: JsapiBackendRequest): Promise<JsapiBackendResponse> {
    try {
      const ctx = this.context()
      if (permissionOrigin(req.url) !== ctx.page.origin)
        throw new FileFailure(201, 'inactive origin')
      await this.writes
      ctx.check()
      const result = await this.run(req, ctx)
      ctx.check()
      return { ok: true, data: { ...result, errMsg: okMsg(req.method) } }
    } catch (err) {
      // OS errors can include real paths. Never return or log those messages.
      const failure =
        err instanceof FileFailure ? err : new FileFailure(201, 'file operation failed', 'io')
      return {
        ok: false,
        ...(failure.issue ? { fileIssue: failure.issue } : {}),
        data: { ...jsapiFail(req.method, failure.errno, failure.message), errno: failure.errno }
      }
    }
  }

  private async run(
    { method, params: p }: JsapiBackendRequest,
    ctx: Context
  ): Promise<Record<string, unknown>> {
    const { page, saved, check } = ctx
    const { platform } = page
    switch (method) {
      case 'chooseVideo':
      case 'chooseMedia': {
        const { entries, result } = await this.modal(() =>
          pickMedia(ctx, p, method === 'chooseVideo', this.remaining(), this.table, this.client)
        )
        check()
        this.add(entries)
        return result
      }
      case 'getFileInfo':
        return { size: (await this.resolve(p.filePath, ctx)).size }
      case 'getVideoInfo':
      case 'saveVideoToPhotosAlbum': {
        const inspect = method === 'getVideoInfo'
        const entry = await this.resolve(inspect ? p.src : p.filePath, ctx)
        check()
        // Parallel lookups after chooseMedia don't require a dialog or decoder.
        if (inspect && entry.video) {
          const { format, info } = entry.video
          if (format.extension === 'webm')
            throw new FileFailure(1301011, 'unsupported video format')
          return { ...info, type: format.mime, path: entry.path, size: entry.size / 1024 }
        }
        return this.modal(async () => {
          // One decoder at a time. Bound saved-file snapshots separately from
          // the smaller concurrent readFile buffers and never trust the suffix.
          if (entry.size > TEMP_LIMIT) throw new FileFailure(208, 'video too large', 'video')
          const bytes = entry.bytes ?? (await saved.read(entry, 0, entry.size))
          check()
          if (inspect && videoFormat(bytes).extension === 'webm')
            throw new FileFailure(1301011, 'unsupported video format')
          const { format, info } =
            entry.video ??
            (await prepareVideo(
              bytes,
              page,
              ctx.signal,
              { seconds: null, compress: false },
              this.client
            ))
          check()
          if (inspect)
            return { ...info, type: format.mime, path: entry.path, size: entry.size / 1024 }
          const title = translate(page.lang, 'files.exportVideo').replace('{origin}', page.origin)
          const status = await exportMedia(
            page.win,
            bytes,
            format,
            () => {
              check()
              return true
            },
            title
          )
          check()
          if (status !== 'saved')
            throw status === 'cancelled'
              ? new FileFailure(1301001, 'user cancelled')
              : new FileFailure(1301012, 'video save failed')
          return {}
        })
      }
      case 'filePicker':
      case 'chooseImage': {
        const images = method === 'chooseImage'
        const items = await this.modal(() =>
          pickFiles(page, p, images, this.remaining(), this.table, check, this.client)
        )
        check()
        this.add(items.map((item) => item.entry))
        if (!images)
          return {
            list: items.map(({ name, entry }) => ({ name, path: entry.path, size: entry.size }))
          }
        const tempFiles = items.map(({ entry }) => ({ path: entry.path, size: entry.size }))
        return {
          tempFilePaths: tempFiles.map((f) => f.path),
          tempFileSizes: tempFiles.map((f) => f.size),
          tempFiles
        }
      }
      case 'stat':
      case 'access': {
        const dir = [USER, TEMP].some((root) => p.path === root || p.path === root.slice(0, -1))
        const entry = dir ? null : await this.resolve(p.path, ctx)
        if (method === 'access') return {}
        return {
          stat: {
            mode: dir ? 0o040000 : 0o100000,
            size: entry?.size ?? 0,
            lastAccessedTime: entry?.lastAccessedTime ?? 0,
            lastModifiedTime: entry?.lastModifiedTime ?? 0
          }
        }
      }
      case 'readFile': {
        const entry = await this.resolve(p.filePath, ctx)
        const { plan } = await planFile(
          {
            operation: 'read',
            platform,
            size: entry.size,
            position: integer(p.position, 0)!,
            length: integer(p.length),
            encoding: encoding(p.encoding),
            active: this.active
          },
          this.client
        )
        // Other reads may have started while the planner was answering.
        if (platform === 'pc' && this.active + plan.bytes > 40 * MiB)
          throw new FileFailure(208, 'read limit exceeded', 'reads')
        this.active += plan.bytes
        try {
          const data = await this.bytes(entry, ctx, plan.offset, plan.bytes)
          return {
            data:
              plan.encoding === 'arraybuffer'
                ? Uint8Array.from(data).buffer
                : data.toString(plan.encoding)
          }
        } finally {
          this.active -= plan.bytes
        }
      }
      case 'saveFile':
        return this.change(async () => {
          check()
          const entry = this.temp(p.tempFilePath)
          const target =
            p.filePath === undefined
              ? USER + randomUUID() + extname(entry.path)
              : USER + virtualName(p.filePath, USER)
          await saved.save(target, entry.bytes!, check)
          this.temporary.delete(entry.path)
          this.invalidate()
          return { savedFilePath: target }
        })
      case 'getSavedFileInfo':
        return info(await saved.stat(USER + virtualName(p.filePath, USER)))
      case 'getSavedFileList':
        return {
          fileList: (await saved.catalog()).entries.map((e) => ({ filePath: e.path, ...info(e) }))
        }
      case 'unlink':
      case 'removeSavedFile':
        return this.change(async () => {
          check()
          if (method === 'unlink' && typeof p.filePath === 'string' && p.filePath.startsWith(TEMP))
            this.temporary.delete(this.temp(p.filePath).path)
          else await saved.remove(USER + virtualName(p.filePath, USER), check)
          this.invalidate()
          return {}
        })
      case 'compressImage':
      case 'getImageInfo':
      case 'saveImageToPhotosAlbum': {
        const entry = await this.resolve(
          method === 'saveImageToPhotosAlbum' ? p.filePath : p.src,
          ctx
        )
        if (entry.size > IMAGE_LIMIT) throw new FileFailure(210, 'image too large', 'image')
        const bytes = await this.bytes(entry, ctx)
        check()
        if (method === 'compressImage') {
          const output = compress(bytes, platform, this.table, integer(p.quality, 80)!)
          this.add([output])
          return { tempFilePath: output.path }
        }
        const { format, image } = localImage(bytes, platform, this.table)
        if (method === 'getImageInfo')
          return { ...image.getSize(), path: entry.path, type: format.extension, orientation: 'up' }
        const title = translate(page.lang, 'files.export').replace('{origin}', page.origin)
        const result = await this.modal(() =>
          exportMedia(
            page.win,
            bytes,
            format,
            () => {
              check()
              return true
            },
            title
          )
        )
        check()
        if (result !== 'saved')
          throw result === 'cancelled'
            ? new FileFailure(107, 'user cancelled')
            : new FileFailure(1300012, 'image save failed')
        return {}
      }
      default:
        throw new FileFailure(103, 'unsupported file operation')
    }
  }
}
