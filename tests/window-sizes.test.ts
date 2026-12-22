import { describe, expect, it, vi } from 'vitest'
import { RustSidecarClient } from '../src/main/rust-sidecar'
import { loadWindowSizes, localWindowSize } from '../src/main/window-sizes'
import { DEVICES, ZOOM_LEVELS, findDevice } from '../src/shared/devices'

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
    expect(sizeFor(phone, 90)).toEqual({ width: 1180, height: 867, minWidth: 959, minHeight: 640 })
    expect(sizeFor({ ...phone, height: 1001 }, 100).height).toBe(1081)
    expect(sizeFor({ ...tablet, id: 'custom', width: 1200 }, 100).width).toBe(1532)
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
      ...[{ width: size.width - 1 }, { height: '2129' }, { minWidth: 909 }, { minHeight: 0 }].map(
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
