import { describe, expect, it, vi } from 'vitest'
import { LOCAL_DEVICE_PROFILES } from '../src/shared/devices'
import { LOCAL_DEVICE_SEARCH, searchDevices } from '../src/shared/device-search'
import { loadDeviceSearch } from '../src/main/device-profiles'
import { RustSidecarClient } from '../src/main/rust-sidecar'

const ids = (q: string, index = LOCAL_DEVICE_SEARCH) =>
  searchDevices(LOCAL_DEVICE_PROFILES, index, q).map((p) => p.device.id)

describe('device search', () => {
  it('indexes shared aliases without borrowing digits from OS, resolution or another model', () => {
    expect(ids('iPhone14')).toEqual([
      'iphone-13',
      'iphone-14-pro',
      'iphone-14-pro-max',
      'iphone-13-pro-max'
    ])
    expect(ids('iPhone 14 Plus')).toEqual(['iphone-13-pro-max'])
    expect(ids('iPhone 14+')).toEqual(['iphone-13-pro-max'])
    expect(ids('iPhone 17 Pro Max')).toEqual(['iphone-16-pro-max'])
    expect(ids('iphone 13 14')).toEqual([])
    expect(ids('iphone 6s+')).toEqual(['iphone-8-plus'])
    expect(ids('iPhone 6')).toEqual(['iphone-8', 'iphone-8-plus'])
    expect(ids('iPhone X')).toEqual(['iphone-x', 'iphone-11', 'iphone-xs-max'])
    expect(ids('iPhone ＳＥ')).toEqual(['iphone-8'])
    expect(ids('iphone-17-pro')[0]).toBe('iphone-17-pro')
    expect(ids('iOS 17')).toEqual(['iphone-15', 'iphone-15-plus'])
    expect(ids('  ')).toHaveLength(28)
    expect(ids('foo')).toHaveLength(0)
  })
  it('supports compact dimensions, explicit density, Chinese and OS names', () => {
    for (const term of [
      'Nexus 5x',
      'nexus-5x',
      '安卓 411 × 731',
      '731x411',
      '411*731',
      '安卓 DPR 2.6',
      '@2.6x',
      '2.6x',
      'Android 10 731'
    ])
      expect(ids(term), term).toEqual(['nexus-5x'])
    expect(ids('iPhone 402 × 874')).toEqual(['iphone-16-pro', 'iphone-17-pro'])
    expect(ids('ipad mini')).toEqual(['ipad'])
    expect(ids('平板')).toEqual(['ipad-pro', 'ipad'])
    expect(ids('安卓')).toEqual(['nexus-5', 'nexus-5x', 'nexus-6'])
    expect(ids('Mac OS')).toEqual(['pc-mac'])
    expect(ids('macOS')).toEqual(['pc-mac'])
    expect(ids('PC windows')).toEqual(['pc-windows'])
  })
  it('never accepts unknown, incomplete or reordered indexes', async () => {
    const local = await loadDeviceSearch()
    expect(local.source).toBe('TypeScript')
    const stale = structuredClone(LOCAL_DEVICE_SEARCH)
    stale[0]!.models.push('iphone14plus')
    for (const value of [null, {}, stale, stale.slice(1), [...LOCAL_DEVICE_SEARCH].reverse()]) {
      expect(await loadDeviceSearch({ request: vi.fn().mockResolvedValue(value) })).toEqual(local)
    }
    expect(
      await loadDeviceSearch({ request: vi.fn().mockRejectedValue(new Error('unknown method')) })
    ).toEqual(local)
  })
  const executablePath = process.env.LARTO_TEST_SIDECAR
  if (executablePath)
    it('retains all search keys after one empty startup call and process exit', async () => {
      const client = new RustSidecarClient({ executablePath })
      const request = vi.spyOn(client, 'request')
      try {
        const { source, index } = await loadDeviceSearch(client)
        await client.close()
        expect(source).toBe('Rust')
        expect(index).toStrictEqual(LOCAL_DEVICE_SEARCH)
        for (const row of index)
          for (const model of row.models) expect(ids(model, index)[0], model).toBe(row.id)
        expect(request).toHaveBeenCalledExactlyOnceWith('devices.search_index', {})
      } finally {
        await client.close()
      }
    })
})
