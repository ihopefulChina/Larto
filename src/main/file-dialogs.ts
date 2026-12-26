import { basename, extname } from 'node:path'
import { dialog, nativeImage, type BrowserWindow } from 'electron'
import type { DevicePlatform } from '@shared/devices'
import { IMAGE_LIMIT } from '@shared/image-preview'
import { translate } from '@shared/i18n'
import type { ResolvedLanguage } from '@shared/settings'
import { matchImage, type ImageFormats } from './image-preview'
import { FileFailure, integer, planFile } from './file-plan'
import { readSelection, tempEntry, type FileEntry } from './file-storage'
import type { RustSidecarClient } from './rust-sidecar'
import { prepareVideo, videoExtensions } from './video'

export interface FilePage {
  origin: string
  scope: string
  memoryOnly: boolean
  platform: DevicePlatform
  lang: ResolvedLanguage
  win: BrowserWindow
}

type Options = Record<string, unknown>
function choices(input: unknown, allowed: string[]) {
  if (input === undefined) return allowed
  if (!Array.isArray(input) || !input.length || input.some((item) => !allowed.includes(item)))
    throw new FileFailure(104, 'invalid options')
  return input as string[]
}

// Limit decoded pixels before passing a potentially tiny compressed file to
// the synchronous native decoder. Skip JPEG application/metadata segments.
function dimensions(data: Buffer, ext: string): [number, number] | undefined {
  if (data.length < 10) return
  switch (ext) {
    case 'png':
      if (data.length >= 24 && data.toString('ascii', 12, 16) === 'IHDR')
        return [data.readUInt32BE(16), data.readUInt32BE(20)]
      break
    case 'gif':
      return [data.readUInt16LE(6), data.readUInt16LE(8)]
    case 'bmp':
      if (data.length >= 26 && data.readUInt32LE(14) >= 40)
        return [data.readInt32LE(18), Math.abs(data.readInt32LE(22))]
      break
    case 'webp': {
      if (data.length < 30) return
      switch (data.toString('ascii', 12, 16)) {
        case 'VP8X':
          return [1 + data.readUIntLE(24, 3), 1 + data.readUIntLE(27, 3)]
        case 'VP8 ':
          return [data.readUInt16LE(26) & 0x3fff, data.readUInt16LE(28) & 0x3fff]
        case 'VP8L':
          return [
            1 + (data.readUInt16LE(21) & 0x3fff),
            1 + ((data.readUInt32LE(21) >>> 14) & 0x3fff)
          ]
      }
      break
    }
    case 'jpg': {
      let p = 2
      while (p + 9 < data.length && data[p] === 0xff) {
        const marker = data[p + 1]!
        if (marker === 0xff) {
          p++
          continue
        }
        const size = data.readUInt16BE(p + 2)
        if (size < 2 || p + 2 + size > data.length || marker === 0xda || marker === 0xd9) return
        if ([0xc0, 0xc1, 0xc2].includes(marker) && size >= 8)
          return [data.readUInt16BE(p + 7), data.readUInt16BE(p + 5)]
        p += 2 + size
      }
    }
  }
}

export function localImage(bytes: Buffer, platform: DevicePlatform, table: ImageFormats) {
  const format = matchImage(bytes, platform, table.formats)
  if (!format) throw new FileFailure(1300011, 'unsupported image format')
  const [width, height] = dimensions(bytes, format.extension) ?? [0, 0]
  if (width <= 0 || height <= 0 || width > 16384 || height > 16384 || width * height > 24_000_000)
    throw new FileFailure(1300009, 'invalid image dimensions')
  const image = nativeImage.createFromBuffer(bytes)
  if (image.isEmpty()) throw new FileFailure(1300009, 'invalid image data')
  return { format, image }
}

export function compress(
  bytes: Buffer,
  platform: DevicePlatform,
  table: ImageFormats,
  quality: number
) {
  if (quality < 1 || quality > 100) throw new FileFailure(104, 'invalid quality')
  const { format, image } = localImage(bytes, platform, table)
  const convert = platform === 'ios' || format.extension === 'jpg'
  const output = convert ? image.toJPEG(quality) : bytes
  if (!output.length) throw new FileFailure(1300003, 'image compression failed')
  if (output.length > IMAGE_LIMIT) throw new FileFailure(210, 'image too large', 'image')
  return tempEntry(output, convert ? '.jpg' : '.' + format.extension)
}

function imageExtensions(table: ImageFormats, platform: DevicePlatform) {
  return table.formats
    .filter((f) => f.platforms.includes(platform))
    .flatMap((f) => (f.extension === 'jpg' ? ['jpg', 'jpeg'] : [f.extension]))
}

async function selectPaths(
  page: FilePage,
  options: { types: string[]; label: string; max: number | null; cancel: number },
  check: () => void
) {
  const { types, label, max, cancel } = options
  check()
  const message = translate(page.lang, 'files.share').replace('{origin}', page.origin)
  const result = await dialog.showOpenDialog(page.win, {
    title: message,
    message,
    buttonLabel: label,
    properties: max === 1 ? ['openFile'] : ['openFile', 'multiSelections'],
    ...(types.length ? { filters: [{ name: label, extensions: types }] } : {})
  })
  check()
  if (result.canceled || !result.filePaths.length) throw new FileFailure(cancel, 'user cancelled')
  if (max !== null && result.filePaths.length > max)
    throw new FileFailure(104, 'too many files selected')
  if (
    types.length &&
    result.filePaths.some((path) => !types.includes(extname(path).slice(1).toLowerCase()))
  )
    throw new FileFailure(104, 'invalid file type')
  return result.filePaths
}

export async function pickFiles(
  page: FilePage,
  p: Options,
  images: boolean,
  remaining: number,
  table: ImageFormats,
  check: () => void,
  client?: Pick<RustSidecarClient, 'request'>
) {
  const { platform, lang } = page
  const sources = images ? choices(p.sourceType, ['album', 'camera']) : []
  const sizes = images ? choices(p.sizeType, ['original', 'compressed']) : []
  if (!images && p.isSystem !== undefined && typeof p.isSystem !== 'boolean')
    throw new FileFailure(104, 'invalid isSystem')
  const { plan } = await planFile(
    {
      operation: 'pick',
      platform,
      images,
      limit: integer(images ? p.count : p.maxNum),
      system: !images && p.isSystem === true,
      album: sources.includes('album'),
      original: sizes.includes('original'),
      compressed: sizes.includes('compressed')
    },
    client
  )
  const label = translate(lang, images ? 'files.selectImages' : 'files.select')
  let types = images ? imageExtensions(table, platform) : []
  if (!images && platform === 'android' && !p.isSystem && p.supportFileTypes !== undefined) {
    if (
      !Array.isArray(p.supportFileTypes) ||
      p.supportFileTypes.some((v) => typeof v !== 'string' || !/^[a-z0-9]{1,12}$/i.test(v))
    )
      throw new FileFailure(104, 'invalid file types')
    types = p.supportFileTypes.map((v) => v.toLowerCase())
  }
  const paths = await selectPaths(
    page,
    { types, label, max: plan.max, cancel: images ? 1300001 : 107 },
    check
  )
  const picked: { entry: FileEntry; name: string }[] = []
  for (const path of paths) {
    const suffix = extname(path).toLowerCase()
    const bytes = await readSelection(path, remaining, images ? IMAGE_LIMIT : undefined)
    check()
    let entry: FileEntry
    if (images && plan.compress) entry = compress(bytes, platform, table, 80)
    else {
      if (images) localImage(bytes, platform, table)
      entry = tempEntry(bytes, suffix)
    }
    remaining -= entry.size
    if (remaining < 0) throw new FileFailure(208, 'temporary storage limit exceeded', 'temporary')
    picked.push({ entry, name: basename(path) })
  }
  return picked
}

export async function pickMedia(
  ctx: { page: FilePage; check: () => void; signal: AbortSignal },
  p: Options,
  legacy: boolean,
  remaining: number,
  table: ImageFormats,
  client?: Pick<RustSidecarClient, 'request'>
) {
  const { page, check, signal } = ctx
  const { platform, lang } = page
  const media = legacy ? ['video'] : choices(p.mediaType, ['image', 'video'])
  const images = media.includes('image')
  const videos = media.includes('video')
  if (legacy && p.compressed !== undefined && typeof p.compressed !== 'boolean')
    throw new FileFailure(104, 'invalid compressed option')
  const sizes = legacy
    ? [p.compressed === false ? 'original' : 'compressed']
    : choices(p.sizeType, ['original', 'compressed'])
  const album =
    (platform === 'pc' && !legacy) || choices(p.sourceType, ['album', 'camera']).includes('album')
  const { plan } = await planFile(
    {
      operation: 'media',
      legacy,
      platform,
      album,
      images,
      videos,
      limit: legacy ? null : integer(p.count),
      duration: platform === 'pc' ? null : integer(p.maxDuration),
      original: sizes.includes('original'),
      compressed: sizes.includes('compressed')
    },
    client
  )
  const types = [
    ...(images ? imageExtensions(table, platform) : []),
    ...(videos ? videoExtensions : [])
  ]
  const label = translate(
    lang,
    images ? (videos ? 'files.selectMedia' : 'files.selectImages') : 'files.selectVideos'
  )
  const paths = await selectPaths(page, { types, label, max: plan.max, cancel: 1301001 }, check)
  const entries: FileEntry[] = []
  const tempFiles = []
  for (const path of paths) {
    const suffix = extname(path).toLowerCase()
    const video = videoExtensions.includes(suffix.slice(1))
    const bytes = await readSelection(path, remaining, video ? undefined : IMAGE_LIMIT)
    check()
    let entry: FileEntry
    let details = {}
    if (video) {
      const clip = await prepareVideo(
        bytes,
        page,
        signal,
        { seconds: plan.seconds, compress: plan.compressVideo },
        client
      )
      check()
      entry = tempEntry(clip.bytes, '.' + clip.format.extension)
      entry.video = { info: clip.info, format: clip.format }
      if (plan.metadata) details = clip.info
    } else if (plan.compressImages) entry = compress(bytes, platform, table, 80)
    else {
      localImage(bytes, platform, table)
      entry = tempEntry(bytes, suffix)
    }
    remaining -= entry.size
    if (remaining < 0) throw new FileFailure(208, 'temporary storage limit exceeded', 'temporary')
    entries.push(entry)
    tempFiles.push({
      tempFilePath: entry.path,
      size: entry.size,
      ...(legacy ? {} : { type: video ? 'video' : 'image' }),
      ...details
    })
  }
  return { entries, result: legacy ? tempFiles[0]! : { tempFiles } }
}
