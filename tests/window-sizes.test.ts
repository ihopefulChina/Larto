import { describe, expect, it, vi } from 'vitest'
import { RustSidecarClient } from '../src/main/rust-sidecar'
import {
  loadWindowSizes,
  localWindowSize,
  planInspectorBounds,
  localInspectorBounds
} from '../src/main/window-sizes'
import { DEVICES, ZOOM_LEVELS, findDevice } from '../src/shared/devices'

describe('separate DevTools window', () => {
  const area = { x: -1600, y: -50, width: 1600, height: 923 }
  const previous = { x: -1517, y: 55, width: 725, height: 500 }
  const expected = { ...previous, minWidth: 460, minHeight: 320 }
  it('starts at the trailing edge, preserves user bounds and fits on small screens', () => {
    expect(localInspectorBounds(area)).toEqual({
      x: -960,
      y: 31,
      width: 960,
      height: 760,
      minWidth: 460,
      minHeight: 320
    })
    expect(localInspectorBounds(area, previous)).toEqual(expected)
    expect(localInspectorBounds({ x: 20, y: -880, width: 375, height: 298 }, previous)).toEqual({
      x: 20,
      y: -880,
      width: 375,
      height: 298,
      minWidth: 375,
      minHeight: 298
    })
  })
  it('does not delay moving the inspector for a stalled sidecar', async () => {
    vi.useFakeTimers()
    try {
      const pending = Promise.withResolvers<unknown>()
      const result = planInspectorBounds(area, previous, {
        request: vi.fn().mockReturnValue(pending.promise)
      })
      await vi.advanceTimersByTimeAsync(151)
      expect(await result).toEqual({ source: 'TypeScript', bounds: expected })
      pending.resolve(expected)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
  it('rejects malformed, misplaced and extra values without accepting off-screen coordinates', async () => {
    const local = await planInspectorBounds(area, previous)
    expect(local).toEqual({ source: 'TypeScript', bounds: expected })
    for (const reply of [
      undefined,
      null,
      {},
      { ...expected, x: 7 },
      { ...expected, alwaysOnTop: true },
      { ...expected, width: '725' }
    ]) {
      expect(
        await planInspectorBounds(area, previous, { request: vi.fn().mockResolvedValue(reply) })
      ).toEqual(local)
    }
    expect(
      await planInspectorBounds(area, previous, {
        request: vi.fn().mockRejectedValue(Error('method not found'))
      })
    ).toEqual(local)
  })
  if (process.env.LARTO_TEST_SIDECAR) {
    it('validates Rust placements with negative origins, tiny screens and oversized previous bounds', async () => {
      const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR })
      try {
        for (const x of [-1625, 0, 317])
          for (const width of [272, 460, 899, 1978])
            for (const height of [280, 761, 920])
              for (const last of [
                undefined,
                previous,
                { x: 4200, y: -880, width: 2650, height: 102 }
              ]) {
                const a = { x, y: -24, width, height }
                expect(await planInspectorBounds(a, last, client)).toEqual({
                  source: 'Rust',
                  bounds: localInspectorBounds(a, last)
                })
              }
      } finally {
        await client.close()
      }
    })
  }
})

function snapshot() {
  return Object.fromEntries(
    DEVICES.map((device) => [
      device.id,
      Object.fromEntries(ZOOM_LEVELS.map((zoom) => [zoom, { ...localWindowSize(device, zoom) }]))
    ])
  )
}

describe('window size presets', () => {
  const phone = findDevice('iphone-17-pro')
  const tablet = findDevice('ipad-pro')

  it('loads only once and returns the exact native row for each preset and zoom', async () => {
    const table = snapshot()
    const request = vi.fn().mockResolvedValue(table)
    const { source, sizeFor } = await loadWindowSizes({ request })
    expect(source).toBe('Rust')
    for (const device of DEVICES) {
      for (const zoom of ZOOM_LEVELS) {
        expect(sizeFor({ ...device }, zoom)).toBe(table[device.id]![zoom])
      }
    }
    expect(request).toHaveBeenCalledExactlyOnceWith('window.sizes', {})
  })

  it('preserves nonstandard zoom levels and custom device sizes without another RPC', async () => {
    const request = vi.fn().mockResolvedValue(snapshot())
    const { sizeFor } = await loadWindowSizes({ request })
    expect(sizeFor(phone, 90)).toEqual({ width: 1180, height: 897, minWidth: 959, minHeight: 640 })
    expect(sizeFor({ ...phone, height: 1001 }, 100).height).toBe(1111)
    expect(sizeFor({ ...tablet, id: 'custom', width: 1200 }, 100).width).toBe(1542)
    expect(sizeFor({ ...tablet, platform: 'pc' }, 150)).toEqual({
      width: 1180,
      height: 845,
      minWidth: 909,
      minHeight: 640
    })
    expect(request).toHaveBeenCalledOnce()
  })

  it('uses local sizing when disabled, unavailable or unsupported', async () => {
    const local = await loadWindowSizes()
    expect(local.source).toBe('TypeScript')
    expect(local.sizeFor).toBe(localWindowSize)
    for (const reason of ['timeout', 'process exited', 'Method not found (-32601)']) {
      const request = vi.fn().mockRejectedValue(new Error(reason))
      expect(await loadWindowSizes({ request })).toEqual(local)
    }
  })

  it('rejects the whole table on missing, extra or wrong values, including a different preset', async () => {
    const row = snapshot()[tablet.id]!
    const size = row[150]!
    for (const reply of [
      null,
      [],
      {},
      { ...snapshot(), unknown: row },
      { ...snapshot(), [tablet.id]: { 100: row[100] } },
      { ...snapshot(), [tablet.id]: { ...row, 101: size } },
      ...[{ width: size.width - 1 }, { height: '2159' }, { minWidth: 909 }, { minHeight: 0 }].map(
        (change) => ({
          ...snapshot(),
          [tablet.id]: { ...row, 150: { ...size, ...change } }
        })
      )
    ]) {
      const { source, sizeFor } = await loadWindowSizes({
        request: vi.fn().mockResolvedValue(reply)
      })
      expect(source).toBe('TypeScript')
      expect(sizeFor).toBe(localWindowSize)
      expect(sizeFor(tablet, 150)).toEqual(size)
    }
  })

  if (process.env.LARTO_TEST_SIDECAR) {
    it('accepts the real 168 sizes and keeps using them after process exit', async () => {
      const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR })
      const request = vi.spyOn(client, 'request')
      try {
        const { source, sizeFor } = await loadWindowSizes(client)
        expect(source).toBe('Rust')
        const table = await request.mock.results[0]!.value
        expect(Object.keys(table)).toHaveLength(28)
        await client.close()
        for (const device of DEVICES) {
          for (const zoom of ZOOM_LEVELS) {
            expect(sizeFor(device, zoom)).toBe(table[device.id][zoom])
            expect(sizeFor(device, zoom)).toEqual(localWindowSize(device, zoom))
          }
        }
        expect(request).toHaveBeenCalledExactlyOnceWith('window.sizes', {})
        expect((await loadWindowSizes(client)).source).toBe('TypeScript')
      } finally {
        await client.close()
      }
    })
  }
})
