import { isDeepStrictEqual } from 'node:util'
import type { FileIssue } from '@shared/jsapi-diagnostics'
import type { DevicePlatform } from '@shared/devices'
import type { RustSidecarClient } from './rust-sidecar'

export const MiB = 1024 * 1024
export const readEncodings = [
  'utf8',
  'utf-8',
  'base64',
  'hex',
  'ascii',
  'binary',
  'latin1',
  'ucs2',
  'ucs-2',
  'utf16le',
  'utf-16le'
] as const
type ReadEncoding = (typeof readEncodings)[number]
export type FileRequest =
  | {
      operation: 'media'
      platform: DevicePlatform
      legacy: boolean
      images: boolean
      videos: boolean
      album: boolean
      limit: number | null
      duration: number | null
      original: boolean
      compressed: boolean
    }
  | {
      operation: 'video'
      width: number
      height: number
      millis: number
      size: number
      seconds: number | null
      compress: boolean
    }
  | {
      operation: 'pick'
      platform: DevicePlatform
      images: boolean
      limit: number | null
      system: boolean
      album: boolean
      original: boolean
      compressed: boolean
    }
  | {
      operation: 'read'
      platform: DevicePlatform
      size: number
      position: number
      length: number | null
      encoding: ReadEncoding | null
      active: number
    }
  | { operation: 'store'; used: number; size: number }
type Plans = {
  read: {
    offset: number
    bytes: number
    encoding: 'arraybuffer' | 'utf8' | 'base64' | 'hex' | 'ascii' | 'latin1' | 'utf16le'
  }
  pick: { max: number | null; compress: boolean }
  media: {
    max: number
    seconds: number | null
    metadata: boolean
    compressImages: boolean
    compressVideo: boolean
  }
  video: { bitrate: number | null }
  store: { total: number }
}

export class FileFailure extends Error {
  constructor(
    readonly errno: number,
    message: string,
    readonly issue?: FileIssue
  ) {
    super(message)
  }
}

export function integer(value: unknown, fallback: number | null = null) {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw new FileFailure(104, 'invalid number')
  return value
}

export function encoding(value: unknown): ReadEncoding | null {
  if (value === undefined) return null
  if (typeof value !== 'string' || !readEncodings.includes(value.toLowerCase() as ReadEncoding))
    throw new FileFailure(104, 'invalid encoding')
  return value.toLowerCase() as ReadEncoding
}

function local(req: FileRequest): Plans[keyof Plans] | { errno: number } {
  if (req.operation === 'store') {
    const total = req.used + req.size
    return total > 200 * MiB ? { errno: 208 } : { total }
  }
  if (req.operation === 'video') {
    const { width, height, millis, size, seconds, compress } = req
    if (!size) return { errno: 1301003 }
    if (size > 200 * MiB) return { errno: 208 }
    if (
      ![width, height, millis].every((n) => Number.isSafeInteger(n) && n > 0) ||
      width > 8192 ||
      height > 8192 ||
      width * height > 34_000_000
    )
      return { errno: 1301011 }
    if (seconds !== null && millis > seconds * 1000) return { errno: 1301004 }
    const target = Math.min(2_500_000, Math.max(128_000, width * height * 3))
    return { bitrate: compress && Math.floor((size * 8000) / millis) > target ? target : null }
  }
  const pc = req.platform === 'pc'
  if (req.operation === 'media') {
    const { platform, legacy, images, videos, album, limit, duration, original, compressed } = req
    const max = legacy ? 1 : (limit ?? 9)
    if (
      max < 1 ||
      max > 20 ||
      (!images && !videos) ||
      (!original && !compressed) ||
      (legacy && (images || !videos))
    )
      return { errno: 104 }
    if (!album && (!pc || legacy)) return { errno: 103 }
    const seconds = duration ?? 60
    if (
      !pc &&
      (legacy
        ? seconds === 0 || (seconds > 180 && (platform === 'android' || compressed))
        : seconds < 3 || seconds > 60)
    )
      return { errno: 104 }
    return {
      max,
      seconds: legacy && !pc ? seconds : null,
      metadata: !pc,
      compressImages: images && compressed && (!pc || !original),
      compressVideo: videos && compressed && platform === 'ios'
    }
  }
  if (req.operation === 'pick') {
    const { images, limit, original, compressed, album, system } = req
    if (limit === 0 || (images && ((limit ?? 9) > 20 || (!original && !compressed))))
      return { errno: 104 }
    if (images && !album) return { errno: 103 }
    return {
      max: images ? (limit ?? 9) : !pc && system ? 1 : limit,
      compress: images && compressed && (!pc || !original)
    }
  }
  const { position, size, length, active } = req
  if (position > size || (size !== 0 && position === size)) return { errno: 104 }
  let codec: Plans['read']['encoding']
  switch (req.encoding) {
    case null:
      codec = 'arraybuffer'
      break
    case 'utf8':
    case 'utf-8':
      codec = 'utf8'
      break
    case 'base64':
    case 'hex':
      codec = req.encoding
      break
    default:
      if (pc) return { errno: 104 }
      codec =
        req.encoding === 'ascii'
          ? 'ascii'
          : req.encoding === 'binary' || req.encoding === 'latin1'
            ? 'latin1'
            : 'utf16le'
  }
  const requested = length ?? size - position
  if (requested > 10 * MiB) return { errno: 210 }
  const bytes = Math.min(size - position, requested)
  if (pc && bytes + active > 40 * MiB) return { errno: 208 }
  return { offset: position, bytes, encoding: codec }
}

/** Only scalar metadata from the validated operation is sent. A failed plan never replays I/O. */
export async function planFile<T extends FileRequest>(
  req: T,
  client?: Pick<RustSidecarClient, 'request'>
) {
  const expected = local(req)
  let plan = expected
  let source: 'Rust' | 'TypeScript' = 'TypeScript'
  if (client) {
    try {
      const reply = await client.request<typeof expected>('files.plan', req)
      if (isDeepStrictEqual(reply, expected)) {
        plan = reply
        source = 'Rust'
      }
    } catch {
      // Older sidecars have no file planner.
    }
  }
  if ('errno' in plan) {
    const errors: Record<number, string> = {
      103: 'camera capture is unavailable',
      208: 'file quota exceeded',
      210: 'single read exceeds 10 MiB',
      1301003: 'empty video',
      1301004: 'video exceeds maximum duration',
      1301011: 'unsupported video format'
    }
    const issue =
      plan.errno === 210
        ? 'read'
        : plan.errno !== 208
          ? undefined
          : req.operation === 'store'
            ? 'saved'
            : req.operation === 'video'
              ? 'video'
              : 'reads'
    throw new FileFailure(plan.errno, errors[plan.errno] ?? 'invalid file options', issue)
  }
  return { source, plan: plan as Plans[T['operation']] }
}
