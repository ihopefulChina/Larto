import { isDeepStrictEqual } from 'node:util'
import { nativeImage, type BrowserWindow, type NativeImage } from 'electron'
import { readWorkspacePlan } from './capture-plan'
import { devToolsDock } from './devtools-dock'
import { storageAccess } from './web-storage'

type Frame = {
  image: NativeImage
  dock?: NonNullable<Awaited<ReturnType<typeof readWorkspacePlan>>>
}

/** Keep capture, planning and compositing inside a single storage shield.
 * Both native surfaces can change independently during a window transition. */
export function captureWorkspace(
  win: BrowserWindow,
  client?: Parameters<typeof readWorkspacePlan>[1]
): Promise<Frame | null> {
  return storageAccess.captureWindow(async () => {
    if (win.isDestroyed()) return null
    const [width, height] = win.getContentSize()
    if (!width || !height) return null
    const dock = devToolsDock.workspacePanel(win)
    const current = () => {
      if (win.isDestroyed() || !isDeepStrictEqual(win.getContentSize(), [width, height]))
        return false
      const next = devToolsDock.workspacePanel(win)
      return next?.contents === dock?.contents && isDeepStrictEqual(next?.bounds, dock?.bounds)
    }
    const [shell, panel] = await Promise.all([
      win.webContents.capturePage(),
      dock?.contents.capturePage()
    ])
    if (!current() || shell.isEmpty()) return null
    if (!dock) return { image: shell }
    if (!panel || panel.isEmpty()) return null
    const surface = shell.getSize()
    const actual = panel.getSize()
    const plan = await readWorkspacePlan(
      {
        content: { width, height },
        surface,
        bounds: dock.bounds,
        panel: actual
      },
      client
    )
    if (!plan || !current()) return null
    const rect = plan.rect
    const layer =
      actual.width === rect.width && actual.height === rect.height
        ? panel
        : panel.resize({ width: rect.width, height: rect.height })
    // Only Electron handles the opaque BGRA bitmaps. Do not send image data
    // through the geometry RPC or retain a workspace in a page export handle.
    const dst = shell.toBitmap()
    const src = layer.toBitmap()
    const stride = rect.width * 4
    if (dst.length !== surface.width * surface.height * 4 || src.length !== stride * rect.height)
      return null
    for (let row = 0; row < rect.height; row++) {
      src.copy(dst, ((rect.y + row) * surface.width + rect.x) * 4, row * stride, (row + 1) * stride)
    }
    return { image: nativeImage.createFromBitmap(dst, surface), dock: plan }
  })
}

/** Smoke check the tab strip of the composed PNG. A large but empty
 * placeholder also passes file-size and per-window connection checks. */
export function inspectorPainted({ image, dock }: Frame): boolean {
  if (!dock) return false
  const { x, y, width, height } = dock.rect
  const pixels = image.crop({ x, y, width, height: Math.min(64, height) }).toBitmap()
  // Ignore the transparent background and tolerate theme differences.
  // Require contrast over many pixels, not a single border or outlier.
  let count = 0,
    sum = 0,
    squares = 0
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i + 3]! < 240) continue
    const value = pixels[i + 1]!
    sum += value
    squares += value * value
    count++
  }
  return count > pixels.length / 8 && squares / count - (sum / count) ** 2 > 10 ** 2
}
