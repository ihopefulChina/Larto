import { randomUUID } from 'node:crypto'
import { lstat, open, rename, unlink } from 'node:fs/promises'
import { dirname, extname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { dialog, session, type BrowserWindow } from 'electron'
import { IMAGE_PARTITION } from '@shared/constants'
import type { DevicePlatform } from '@shared/devices'
import {
  IMAGE_LIMIT,
  IMAGE_TIMEOUT,
  imageUrl,
  readImageBody,
  type PreviewContent,
  type PreviewSave
} from '@shared/image-preview'
import type { RustSidecarClient } from './rust-sidecar'
import { readNativeResource } from './native-resources'

export interface Format {
  mime: string
  extension: string
  platforms: DevicePlatform[]
  signatures: string[]
}

const platforms: DevicePlatform[] = ['ios', 'android', 'pc']
const fallback: Format[] = [
  { mime: 'image/png', extension: 'png', signatures: ['89504e470d0a1a0a'], platforms },
  { mime: 'image/jpeg', extension: 'jpg', signatures: ['ffd8ff'], platforms },
  { mime: 'image/gif', extension: 'gif', signatures: ['474946383761', '474946383961'], platforms },
  {
    mime: 'image/webp',
    extension: 'webp',
    signatures: ['52494646........57454250'],
    platforms: ['android', 'pc']
  },
  { mime: 'image/bmp', extension: 'bmp', signatures: ['424d'], platforms: ['pc'] }
]

export interface ImageFormats {
  formats: Format[]
  source: 'Rust' | 'TypeScript'
}

export async function loadImageFormats(
  client?: Pick<RustSidecarClient, 'request'>
): Promise<ImageFormats> {
  if (client) {
    try {
      const formats = await client.request<Format[]>('jsapi.image_formats', {})
      if (isDeepStrictEqual(formats, fallback)) return { formats, source: 'Rust' }
    } catch {
      // Older binaries still provide the other JSAPI tables.
    }
  }
  return { formats: fallback, source: 'TypeScript' }
}

export function matchImage(bytes: Buffer, platform: DevicePlatform, formats: Format[]) {
  const prefix = bytes.toString('hex', 0, 12)
  return formats.find(
    (row) =>
      row.platforms.includes(platform) &&
      row.signatures.some((pattern) => new RegExp('^' + pattern).test(prefix))
  )
}

async function anonymousImage(input: string, signal: AbortSignal) {
  const url = imageUrl(input, 'about:blank')
  if (!url || url.startsWith('blob:')) return 'failed'
  if (url.startsWith('data:')) {
    const encoded = decodeURIComponent(url.split('#', 1)[0]!.slice(url.indexOf(',') + 1)).replace(
      /[\t\n\r ]/g,
      ''
    )
    if (encoded.length > Math.ceil(IMAGE_LIMIT / 3) * 4) return 'large'
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(encoded) || encoded.length % 4 === 1) return 'failed'
    return Buffer.from(encoded, 'base64')
  }
  if (url.startsWith('native-resource:'))
    return readImageBody(await readNativeResource(url, signal))
  // No user-provided headers, cookie jar, passport rewriting, or guest service worker.
  const partition = session.fromPartition(IMAGE_PARTITION, { cache: false })
  return readImageBody(
    await partition.fetch(url, {
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'follow',
      bypassCustomProtocolHandlers: true,
      referrerPolicy: 'no-referrer',
      signal
    })
  )
}

interface ActiveImage {
  id: string
  controller: AbortController
  file?: { bytes: Buffer; format: Format }
}

async function exportTarget(path: string) {
  const info = await lstat(path, { bigint: true }).catch((error) => {
    if (error.code !== 'ENOENT') throw error
  })
  if (!info) return null
  if (!info.isFile()) throw new Error('Invalid export target')
  return [info.dev, info.ino, info.size, info.ctimeNs, info.mtimeNs]
}

// Stage the complete file next to the chosen destination. Never truncate the
// previous copy on a failed write, or publish after the owner has gone away.
async function publishMedia(
  target: string,
  bytes: Buffer,
  current: () => boolean
): Promise<PreviewSave> {
  const previous = await exportTarget(target)
  const staging = join(dirname(target), '.larto-' + randomUUID() + '.tmp')
  if (!current()) return 'cancelled'
  const file = await open(staging, 'wx', 0o600)
  let published = false
  try {
    try {
      await file.writeFile(bytes)
      await file.sync()
    } finally {
      await file.close()
    }
    if (!isDeepStrictEqual(previous, await exportTarget(target))) return 'failed'
    if (!current()) return 'cancelled'
    await rename(staging, target)
    published = true
    return 'saved'
  } finally {
    if (!published) await unlink(staging).catch(() => {})
  }
}

export async function exportMedia(
  win: BrowserWindow,
  bytes: Buffer,
  format: Pick<Format, 'extension' | 'mime'>,
  current: () => boolean,
  title?: string,
  basename?: string
): Promise<PreviewSave> {
  const extensions = format.extension === 'jpg' ? ['jpg', 'jpeg'] : [format.extension]
  try {
    const choice = await dialog.showSaveDialog(win, {
      ...(title ? { title, message: title } : {}),
      defaultPath:
        (basename ?? (format.mime.startsWith('video/') ? 'video' : 'image')) +
        '.' +
        format.extension,
      filters: [{ name: format.extension.toUpperCase(), extensions }],
      properties: ['showOverwriteConfirmation', 'createDirectory']
    })
    if (choice.canceled || !choice.filePath || !current()) return 'cancelled'
    if (!extensions.includes(extname(choice.filePath).slice(1).toLowerCase())) return 'failed'
    return await publishMedia(choice.filePath, bytes, current)
  } catch {
    return 'failed'
  }
}

/** Only one visible image owns a save handle. Never accept a filename or a save URL from H5. */
export class ImagePreviewService {
  private current?: ActiveImage
  private saving = false
  constructor(
    private readonly table: ImageFormats,
    private readonly readLocal?: (path: string) => Promise<Uint8Array | 'large' | 'failed'>
  ) {}

  clear(id?: string) {
    if (!this.current || (id !== undefined && this.current.id !== id)) return
    this.current.controller.abort()
    this.current = undefined
  }

  async load(
    id: string,
    input: string | Uint8Array,
    save: boolean,
    platform: DevicePlatform
  ): Promise<PreviewContent> {
    this.clear()
    const task: ActiveImage = { id, controller: new AbortController() }
    this.current = task
    const timer = setTimeout(() => task.controller.abort(), IMAGE_TIMEOUT)
    try {
      const data =
        typeof input !== 'string'
          ? input
          : input.startsWith('ttfile://')
            ? await this.readLocal?.(input)
            : await anonymousImage(input, task.controller.signal)
      if (task.controller.signal.aborted || this.current !== task) return { status: 'failed' }
      if (typeof data === 'string') return { status: data }
      if (!(data instanceof Uint8Array) || !data.byteLength) return { status: 'failed' }
      if (data.byteLength > IMAGE_LIMIT) return { status: 'large' }
      const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
      const format = matchImage(bytes, platform, this.table.formats)
      if (!format) return { status: 'unsupported' }
      if (save) task.file = { bytes, format }
      return {
        status: 'ready',
        source: this.table.source,
        src: 'data:' + format.mime + ';base64,' + bytes.toString('base64')
      }
    } catch {
      return { status: 'failed' }
    } finally {
      clearTimeout(timer)
    }
  }

  async save(id: string, win: BrowserWindow | null): Promise<PreviewSave> {
    const task = this.current
    if (!win || this.saving || task?.id !== id || !task.file) return 'cancelled'
    const { bytes, format } = task.file
    this.saving = true
    try {
      return await exportMedia(win, bytes, format, () => this.current === task)
    } finally {
      this.saving = false
    }
  }
}
