import {
  clipboard,
  ClipboardItem,
  nativeImage,
  type BrowserWindow,
  type WebContents
} from 'electron'
import type { CaptureRequest, CaptureResult } from '@shared/ipc'
import type { PreviewSave } from '@shared/image-preview'
import { readCapturePlan } from './capture-plan'
import { captureOverlayScript } from './devtools-frontend'
import { guestManager } from './guest'
import { exportMedia } from './image-preview'
import { createLogger } from './logger'
import type { RustSidecarClient } from './rust-sidecar'

type Active = {
  id: string
  host: WebContents
  current: () => boolean
  cancel: () => void
  cancelled: Promise<undefined>
  png?: Buffer
}
const log = createLogger('capture')

// Never leave a paused target blocking later network and device operations.
async function bounded<T>(request: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      request,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Capture timed out')), ms)
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}

async function contentSize(guest: WebContents) {
  const { cssContentSize: size } = await guest.debugger.sendCommand('Page.getLayoutMetrics')
  return { width: Math.ceil(size.width), height: Math.ceil(size.height) }
}

// Only the trusted shell can create an export handle. Save and copy take no
// image, URL, or path from the caller, and never target the shell or inspector.
export class PageCapture {
  private active?: Active
  private saving = false
  constructor(private readonly client?: Pick<RustSidecarClient, 'request'>) {}

  clear(id: string) {
    if (this.active?.id !== id) return
    this.active.cancel()
    this.active = undefined
  }

  expire() {
    const previous = this.active
    if (previous) this.clear(previous.id)
    if (previous && !previous.host.isDestroyed()) previous.host.send('capture:expired', previous.id)
  }

  async page(host: WebContents, request: CaptureRequest): Promise<CaptureResult> {
    const { id, guestId, documentId, mode } = request
    const guest = guestManager.contents
    const current = () =>
      this.active === entry &&
      !host.isDestroyed() &&
      guestManager.isCurrentDocument(host, guestId, documentId) &&
      !guest?.isLoadingMainFrame()
    let cancel!: () => void
    const cancelled = new Promise<undefined>((resolve) => {
      cancel = () => resolve(undefined)
    })
    const entry: Active = { id, host, current, cancelled, cancel }
    if (
      !guest ||
      typeof id !== 'string' ||
      !id ||
      id.length > 64 ||
      (mode !== 'full' && mode !== 'viewport') ||
      !guestManager.isCurrentDocument(host, guestId, documentId)
    )
      return { status: 'changed' }
    this.expire()
    this.active = entry
    try {
      const result = await guestManager.queueCapture(async (): Promise<CaptureResult> => {
        if (!current()) return { status: 'changed' }
        const devtools = guest.devToolsWebContents
        const frontend = devtools?.getURL().startsWith('devtools://') ? devtools : null
        const started = Date.now()
        let phase = 'inspector'
        try {
          // First paint of the dock may trail network initialization by
          // several seconds on a cold launch (in particular under Rosetta).
          if (frontend) {
            await bounded(frontend.executeJavaScript(captureOverlayScript(true)), 15000)
            log.debug(`inspector ready after ${Date.now() - started} ms`)
          }
          if (!current()) return { status: 'changed' }
          phase = 'frame'
          return await bounded(this.read(guest, entry, mode), 15000)
        } catch {
          if (!current()) return { status: 'changed' }
          log.warn(`${phase} failed after ${Date.now() - started} ms`)
          this.clear(id)
          return { status: 'failed' }
        } finally {
          if (frontend && !frontend.isDestroyed())
            await bounded(frontend.executeJavaScript(captureOverlayScript(false)), 2500).catch(
              () => undefined
            )
        }
      })
      return result.status === 'ready' && !current() ? { status: 'changed' } : result
    } catch {
      if (!current()) return { status: 'changed' }
      this.clear(id)
      return { status: 'failed' }
    }
  }

  private async read(
    guest: WebContents,
    entry: Active,
    mode: CaptureRequest['mode']
  ): Promise<CaptureResult> {
    const { current } = entry
    // A CDP screenshot without a clip can repeat pixels when the emulated
    // DPR exceeds the real display scale. Read the current surface directly.
    // As in MCP, the compositor may have no frame immediately after showing a view.
    let frame: Electron.NativeImage | undefined
    for (let attempt = 0; attempt < 8; attempt++) {
      if (attempt)
        await Promise.race([new Promise((resolve) => setTimeout(resolve, 250)), entry.cancelled])
      if (!current()) return { status: 'changed' }
      // Stop waiting on passive reads as soon as the preview closes.
      // In-flight CDP commands and inspector restoration stay serialized.
      frame = await Promise.race([guest.capturePage().catch(() => undefined), entry.cancelled])
      if (!current()) return { status: 'changed' }
      if (frame && !frame.isEmpty()) break
      log.debug('waiting for a nonempty surface')
    }
    if (!frame || frame.isEmpty()) return { status: 'failed' }
    const surface = frame.getSize()
    const size = mode === 'viewport' ? surface : await contentSize(guest)
    if (!current()) return { status: 'changed' }
    const plan = await Promise.race([
      readCapturePlan(
        mode === 'viewport'
          ? { mode: 'viewport', size }
          : { mode: 'full', size, viewport: guestManager.currentViewport, surface },
        this.client
      ),
      entry.cancelled
    ])
    if (!plan || !current()) return { status: 'changed' }
    const { tiles, source, density } = plan
    if (!tiles.length) return { status: 'large' }
    const width = size.width * density,
      height = size.height * density
    let image = frame
    if (mode === 'full') {
      // Never scroll, reattach or override emulation and network settings.
      const scale = density / guestManager.currentDevice.dpr
      const bitmap = Buffer.alloc(width * height * 4)
      for (const tile of tiles) {
        if (!current()) return { status: 'changed' }
        const { data } = await guest.debugger.sendCommand('Page.captureScreenshot', {
          format: 'png',
          fromSurface: true,
          captureBeyondViewport: true,
          clip: { ...tile, scale }
        })
        if (!current()) return { status: 'changed' }
        const piece = nativeImage.createFromBuffer(Buffer.from(data, 'base64'))
        const actual = piece.getSize()
        if (actual.width !== tile.width * density || actual.height !== tile.height * density)
          return { status: 'failed' }
        const pixels = piece.toBitmap()
        const stride = actual.width * 4
        for (let row = 0; row < actual.height; row++)
          pixels.copy(
            bitmap,
            ((tile.y * density + row) * width + tile.x * density) * 4,
            row * stride,
            (row + 1) * stride
          )
      }
      const after = await contentSize(guest)
      if (!current() || after.width !== size.width || after.height !== size.height)
        return { status: 'changed' }
      image = nativeImage.createFromBitmap(bitmap, { width, height })
    }
    const png = image.toPNG()
    if (!png.length) return { status: 'failed' }
    const ratio = Math.min(1, 1080 / width, Math.sqrt(2_000_000 / (width * height)))
    const preview =
      ratio < 1 ? image.resize({ width: Math.max(1, Math.round(width * ratio)) }) : image
    const src =
      preview === image ? 'data:image/png;base64,' + png.toString('base64') : preview.toDataURL()
    entry.png = png
    return { status: 'ready', src, width, height, bytes: png.length, source }
  }

  async copy(id: string) {
    const item = this.active
    if (!item?.png || item.id !== id || !item.current()) return false
    const image = new Blob([new Uint8Array(item.png)], { type: 'image/png' })
    await clipboard.write([new ClipboardItem({ 'image/png': image })])
    return true
  }

  async save(id: string, win: BrowserWindow | null, title: string): Promise<PreviewSave> {
    const item = this.active
    if (this.saving || !win || !item?.png || item.id !== id || !item.current()) return 'cancelled'
    this.saving = true
    try {
      return await exportMedia(
        win,
        item.png,
        { extension: 'png', mime: 'image/png' },
        item.current,
        title,
        'Larto-' + new Date().toISOString().replace(/[:.]/g, '-')
      )
    } finally {
      this.saving = false
    }
  }
}
