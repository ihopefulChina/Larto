import { isDeepStrictEqual } from 'node:util'
import type { RustSidecarClient } from './rust-sidecar'

type Size = { width: number; height: number }
type Tile = Size & { x: number; y: number }
export type CaptureGeometry =
  { mode: 'viewport'; size: Size } | { mode: 'full'; size: Size; viewport: Size; surface: Size }

// Mirror larto-core/capture.rs for older or unavailable sidecars. Never allocate
// a bitmap or issue a CDP command on unvalidated dimensions from a page.
function plan(geometry: CaptureGeometry): { density: number; tiles: Tile[] } {
  const { width: w, height: h } = geometry.size
  const { viewport, surface } =
    geometry.mode === 'full' ? geometry : { viewport: geometry.size, surface: geometry.size }
  const vw = Math.min(viewport.width, surface.width)
  const vh = Math.min(viewport.height, surface.height)
  if (
    ![w, h, vw, vh].every((n) => Number.isSafeInteger(n) && n > 0) ||
    Math.max(w, h) > 16384 ||
    w * h > 12_000_000 ||
    Math.ceil(w / vw) * Math.ceil(h / vh) > 48
  )
    return { density: 0, tiles: [] }
  const density =
    geometry.mode === 'full' &&
    Math.max(w, h) <= 8192 &&
    w * h <= 3_000_000 &&
    surface.width >= 2 * vw &&
    surface.height >= 2 * vh
      ? 2
      : 1
  const dx = Math.ceil(w / Math.ceil(w / vw))
  const dy = Math.ceil(h / Math.ceil(h / vh))
  const tiles: Tile[] = []
  for (let y = 0; y < h; y += dy)
    for (let x = 0; x < w; x += dx)
      tiles.push({ x, y, width: Math.min(dx, w - x), height: Math.min(dy, h - y) })
  return { tiles, density }
}

export async function readCapturePlan(
  geometry: CaptureGeometry,
  client?: Pick<RustSidecarClient, 'request'>
) {
  const expected = plan(geometry)
  if (client && expected.tiles.length) {
    try {
      const result = await client.request<typeof expected>('capture.plan', geometry)
      if (isDeepStrictEqual(result, expected)) return { ...result, source: 'Rust' as const }
    } catch {
      // A missing method only disables native screenshot planning.
    }
  }
  return { ...expected, source: 'TypeScript' as const }
}

export type WorkspaceGeometry = { content: Size; surface: Size; bounds: Tile; panel: Size }

export async function readWorkspacePlan(
  { content, surface, bounds, panel }: WorkspaceGeometry,
  client?: Pick<RustSidecarClient, 'request'>
) {
  const size = ({ width, height }: Size) => ({ width, height })
  const valid = (n: number) => Number.isSafeInteger(n) && n > 0 && n <= 16384
  const { x, y, width, height } = bounds
  if (
    [content, surface, panel].some(
      (s) => !valid(s.width) || !valid(s.height) || s.width * s.height > 12_000_000
    ) ||
    ![x, y].every((n) => Number.isSafeInteger(n) && n >= 0) ||
    !valid(width) ||
    !valid(height) ||
    x + width > content.width ||
    y + height > content.height
  )
    return null
  // Derive pixel edges from the whole surface, not the panel's rounded size.
  const left = (v: number) => Math.round((v * surface.width) / content.width)
  const top = (v: number) => Math.round((v * surface.height) / content.height)
  const expected = {
    x: left(x),
    y: top(y),
    width: left(x + width) - left(x),
    height: top(y + height) - top(y)
  }
  if (
    !expected.width ||
    !expected.height ||
    Math.abs(expected.width - panel.width) > 2 ||
    Math.abs(expected.height - panel.height) > 2
  )
    return null
  if (client) {
    try {
      const rect = await client.request<Tile>('capture.workspace', {
        content: size(content),
        surface: size(surface),
        bounds: { x, y, width, height },
        panel: size(panel)
      })
      if (isDeepStrictEqual(rect, expected)) return { rect, source: 'Rust' as const }
    } catch {
      // The older planner may still be available for page captures.
    }
  }
  return { rect: expected, source: 'TypeScript' as const }
}
