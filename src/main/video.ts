import { randomUUID } from 'node:crypto'
import { BrowserWindow, session } from 'electron'
import { translate } from '@shared/i18n'
import type { FilePage } from './file-dialogs'
import { FileFailure, planFile } from './file-plan'
import type { RustSidecarClient } from './rust-sidecar'
import videoPage from './video-page.html?raw'

export const videoExtensions = ['mp4', 'm4v', 'mov', 'webm']
interface Metrics {
  width: number
  height: number
  duration: number
}
export interface VideoDetails {
  info: Metrics
  format: ReturnType<typeof videoFormat>
}
interface Clip {
  info: Metrics
  data: ArrayBuffer
}

/** Check the container as well as decoding a frame. A renamed HTML or image
 * selection must never be treated as a video or written with an arbitrary suffix. */
export function videoFormat(bytes: Buffer) {
  if (!bytes.length) throw new FileFailure(1301003, 'empty video')
  if (bytes.length >= 16 && bytes.toString('latin1', 4, 8) === 'ftyp') {
    const brand = bytes.toString('latin1', 8, 12)
    if (brand === 'qt  ') return { extension: 'mov', mime: 'video/quicktime' }
    if (brand.startsWith('M4V')) return { extension: 'm4v', mime: 'video/x-m4v' }
    if (/^(isom|iso[2-9]|mp4[12]|avc1|dash|MSNV|3gp[4-9])$/.test(brand))
      return { extension: 'mp4', mime: 'video/mp4' }
  }
  if (
    bytes.length >= 8 &&
    bytes.readUInt32BE(0) === 0x1a45dfa3 &&
    bytes.subarray(0, 64).includes('webm')
  )
    return { extension: 'webm', mime: 'video/webm' }
  throw new FileFailure(1301011, 'unsupported video format')
}

// Chromium seeks to the MP4 index, which may be at the end. Serve byte ranges
// from the selected snapshot, without reopening the host path or copying 200 MiB.
export function videoResponse(bytes: Buffer, mime: string, range: string | null): Response {
  const match = range?.match(/^bytes=(\d+)-(\d*)$/)
  const start = match ? Number(match[1]) : 0
  const end = Math.min(bytes.length - 1, match?.[2] ? Number(match[2]) : bytes.length - 1)
  if ((range && !match) || start > end)
    return new Response(null, {
      status: 416,
      headers: { 'Content-Range': 'bytes */' + bytes.length }
    })
  let next = start
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const stop = Math.min(end + 1, next + 256 * 1024)
      controller.enqueue(bytes.subarray(next, stop))
      next = stop
      if (next > end) controller.close()
    }
  })
  return new Response(body, {
    status: range ? 206 : 200,
    headers: {
      'content-type': mime,
      'content-length': String(end - start + 1),
      'accept-ranges': 'bytes',
      'cache-control': 'no-store',
      ...(range ? { 'content-range': `bytes ${start}-${end}/${bytes.length}` } : {})
    }
  })
}

/** Exclusive under GuestFiles.modal. Only the sandboxed decoder sees video
 * bytes. No guest partition, page script, native filenames or host codec tools. */
export async function prepareVideo(
  bytes: Buffer,
  page: FilePage,
  signal: AbortSignal,
  options: { seconds: number | null; compress: boolean },
  client?: Pick<RustSidecarClient, 'request'>
) {
  const format = videoFormat(bytes)
  if (signal.aborted) throw new FileFailure(109, 'page changed')
  const partition = session.fromPartition('h5-video-decoder', { cache: false })
  const scheme = 'native-resource'
  const base = scheme + '://' + randomUUID()
  const label = translate(page.lang, 'files.converting')
  const win = new BrowserWindow({
    parent: page.win,
    show: false,
    title: label,
    width: 408,
    height: 124,
    useContentSize: true,
    minimizable: false,
    maximizable: false,
    resizable: false,
    autoHideMenuBar: true,
    skipTaskbar: true,
    webPreferences: {
      session: partition,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      backgroundThrottling: false,
      devTools: false,
      autoplayPolicy: 'no-user-gesture-required'
    }
  })
  const contents = win.webContents
  contents.setAudioMuted(true)
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', (e) => e.preventDefault())
  let deadline: NodeJS.Timeout | undefined
  let show: NodeJS.Timeout | undefined
  let interrupt!: (err: FileFailure) => void
  const stopped = new Promise<never>((_, reject) => {
    interrupt = reject
  })
  const cancel = () => interrupt(new FileFailure(1301001, 'user cancelled'))
  const failed = () => interrupt(new FileFailure(1301011, 'video decoder failed'))
  const abort = () => interrupt(new FileFailure(109, 'page changed'))
  // A timeout or navigation can destroy the decoder while the IPC or sidecar
  // is still pending. Don't arm another timer for an already finished operation.
  const ensureActive = () => {
    if (signal.aborted || win.isDestroyed()) throw new FileFailure(109, 'page changed')
  }
  const convert = async () => {
    await win.loadURL(base + '/index')
    ensureActive()
    const info: Metrics = await contents.executeJavaScript('loadClip()')
    ensureActive()
    const { plan } = await planFile(
      {
        operation: 'video',
        width: info.width,
        height: info.height,
        millis: Math.ceil(info.duration * 1000),
        size: bytes.length,
        ...options
      },
      client
    )
    ensureActive()
    if (!plan.bitrate) return { info, bytes, format }
    clearTimeout(deadline)
    deadline = setTimeout(failed, Math.min(2_147_483_647, 15000 + Math.ceil(info.duration * 1500)))
    show = setTimeout(() => {
      if (!win.isDestroyed()) win.show()
    }, 800)
    const args = [plan.bitrate, bytes.length, label, translate(page.lang, 'common.cancel')]
    const result: Clip | 'cancelled' | null = await contents.executeJavaScript(
      'encodeClip(...' + JSON.stringify(args) + ')'
    )
    if (result === 'cancelled') throw new FileFailure(1301001, 'user cancelled')
    if (!result || (options.seconds !== null && result.info.duration > options.seconds))
      return { info, bytes, format }
    const output = Buffer.from(result.data)
    return { info: result.info, bytes: output, format: videoFormat(output) }
  }
  try {
    partition.protocol.handle(scheme, (req) => {
      if (req.url === base + '/index')
        return new Response(videoPage, {
          headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }
        })
      if (req.url !== base + '/clip' || signal.aborted) return new Response(null, { status: 404 })
      return videoResponse(bytes, format.mime, req.headers.get('range'))
    })
    win.once('closed', cancel)
    contents.once('render-process-gone', failed)
    signal.addEventListener('abort', abort, { once: true })
    deadline = setTimeout(failed, 15000)
    return await Promise.race([convert(), stopped])
  } catch (err) {
    if (err instanceof FileFailure) throw err
    throw new FileFailure(1301011, 'unreadable video')
  } finally {
    clearTimeout(deadline)
    clearTimeout(show)
    signal.removeEventListener('abort', abort)
    win.off('closed', cancel)
    if (!win.isDestroyed()) win.destroy()
    partition.protocol.unhandle(scheme)
  }
}
