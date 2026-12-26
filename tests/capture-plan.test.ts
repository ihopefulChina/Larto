import { expect, it, vi } from 'vitest'
import { readCapturePlan, readWorkspacePlan, type CaptureGeometry } from '../src/main/capture-plan'
import { RustSidecarClient } from '../src/main/rust-sidecar'

const geometry: CaptureGeometry = {
  mode: 'full',
  size: { width: 391, height: 2200 },
  viewport: { width: 390, height: 753 },
  surface: { width: 780, height: 1506 }
}

it('keeps native frames intact and bounds both axes of every full-page tile', async () => {
  const frame = { width: 780, height: 1506 }
  expect(await readCapturePlan({ mode: 'viewport', size: frame })).toEqual({
    density: 1,
    source: 'TypeScript',
    tiles: [{ ...frame, x: 0, y: 0 }]
  })
  const { tiles, density } = await readCapturePlan(geometry)
  expect(density).toBe(2)
  expect(tiles).toHaveLength(6)
  expect(tiles[5]).toEqual({ x: 196, y: 1468, width: 195, height: 732 })
  expect(tiles.reduce((a, t) => a + t.width * t.height, 0)).toBe(391 * 2200)
  for (const [width, height] of [
    [390, 753],
    [780, 1505],
    [390, 1506]
  ]) {
    expect((await readCapturePlan({ ...geometry, surface: { width, height } })).density).toBe(1)
  }
  expect((await readCapturePlan({ ...geometry, size: { width: 390, height: 8100 } })).density).toBe(
    1
  )
})

it('rejects unsafe dimensions or excessive calls before sending RPC or allocating memory', async () => {
  const request = vi.fn()
  for (const [width, height] of [
    [0, 2],
    [Infinity, 2],
    [1.1, 1],
    [1, NaN],
    [2, 16385],
    [4000, 3001],
    [3900, 3065]
  ]) {
    const result = await readCapturePlan({ ...geometry, size: { width, height } }, { request })
    expect(result.tiles).toEqual([])
  }
  expect(request).not.toHaveBeenCalled()
})

it('falls back for older sidecars, extra fields and plausible but incomplete frames', async () => {
  const { tiles, density } = await readCapturePlan(geometry)
  const expected = { tiles, density, source: 'TypeScript' }
  const request = vi
    .fn()
    .mockRejectedValueOnce(Error('method not found'))
    .mockResolvedValueOnce({ tiles, density, url: 'private' })
    .mockResolvedValueOnce({ tiles: tiles.slice(1), density })
    .mockResolvedValueOnce({ tiles, density: 3 })
  for (let i = 0; i < 4; i++) expect(await readCapturePlan(geometry, { request })).toEqual(expected)
  expect(request).toHaveBeenCalledWith('capture.plan', geometry)
})

if (process.env.LARTO_TEST_SIDECAR) {
  it('agrees with the packaged Rust planner for small, wide, rotated and long pages', async () => {
    const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR })
    try {
      for (const [width, height] of [
        [390, 753],
        [753, 390],
        [411, 667],
        [901, 680],
        [1024, 1286]
      ]) {
        for (const ratio of [1, 1.25, 2, 3])
          for (const k of [1, 2, 3, 7]) {
            const data: CaptureGeometry = {
              mode: 'full',
              viewport: { width, height },
              surface: { width: Math.ceil(width * ratio), height: Math.ceil(height * ratio) },
              size: { width: width + 1, height: height * k + 1 }
            }
            const local = await readCapturePlan(data)
            expect(await readCapturePlan(data, client)).toEqual({ ...local, source: 'Rust' })
          }
      }
    } finally {
      await client.close()
    }
  })
}

const workspace = {
  content: { width: 1180, height: 984 },
  surface: { width: 1475, height: 1230 },
  bounds: { x: 443, y: 86, width: 737, height: 898 },
  panel: { width: 921, height: 1123 }
}
const rect = { x: 554, y: 108, width: 921, height: 1122 }

it('rounds once per edge, only sends geometry and verifies native placement', async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(rect)
    .mockResolvedValueOnce({ ...rect, y: 107 })
    .mockResolvedValueOnce({ ...rect, token: 'extra' })
    .mockRejectedValueOnce(Error('unavailable'))
  const size = { ...workspace.surface, url: 'not for RPC' }
  expect(await readWorkspacePlan({ ...workspace, surface: size }, { request })).toEqual({
    rect,
    source: 'Rust'
  })
  expect(request).toHaveBeenCalledWith('capture.workspace', workspace)
  for (let i = 0; i < 3; i++)
    expect(await readWorkspacePlan(workspace, { request })).toEqual({ rect, source: 'TypeScript' })
})
it('rejects stale, off-window and oversized workspace surfaces before RPC', async () => {
  const request = vi.fn()
  for (const shape of [
    { panel: { ...workspace.panel, height: 1100 } },
    { surface: { width: 4000, height: 3001 } },
    { content: { width: 0, height: 10 } },
    ...[-1, 444, NaN, 442.7].map((x) => ({ bounds: { ...workspace.bounds, x } }))
  ])
    expect(await readWorkspacePlan({ ...workspace, ...shape }, { request })).toBeNull()
  expect(request).not.toHaveBeenCalled()
})

if (process.env.LARTO_TEST_SIDECAR) {
  it('agrees with Rust at fractional display scales and odd window sizes', async () => {
    const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR })
    try {
      for (const ratio of [1, 1.25, 1.5, 1.75, 2, 2.5, 3]) {
        for (const width of [940, 1027, 1119, 1180]) {
          const scale = (n: number) => Math.round(n * ratio)
          const input = {
            content: { width, height: 985 },
            surface: { width: scale(width), height: scale(985) },
            bounds: { x: 443, y: 86, width: width - 443, height: 899 },
            panel: { width: scale(width - 443), height: scale(899) }
          }
          const local = await readWorkspacePlan(input)
          expect(local).not.toBeNull()
          expect(local!.rect.x + local!.rect.width).toBe(input.surface.width)
          expect(await readWorkspacePlan(input, client)).toEqual({ ...local, source: 'Rust' })
        }
      }
    } finally {
      await client.close()
    }
  })
}
