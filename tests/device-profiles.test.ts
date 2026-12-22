import { describe, expect, it, vi } from 'vitest'
import { loadDeviceProfiles } from '../src/main/device-profiles'
import { RustSidecarClient } from '../src/main/rust-sidecar'
import {
  DEFAULT_DEVICE_ID,
  LOCAL_DEVICE_PROFILES,
  findDeviceProfile,
  type DeviceProfile
} from '../src/shared/devices'

function snapshot(): DeviceProfile[] {
  return JSON.parse(JSON.stringify(LOCAL_DEVICE_PROFILES))
}

describe('device profiles', () => {
  it('resolves both languages and unknown preset ids from one complete snapshot', async () => {
    const reply = snapshot()
    const request = vi.fn().mockResolvedValue(reply)
    const { source, profiles } = await loadDeviceProfiles({ request })
    expect(source).toBe('Rust')
    expect(profiles).toBe(reply)
    for (const id of [undefined, 'retired-device', 'iphone-17-pro']) {
      const preset = findDeviceProfile(profiles, id)
      expect(preset.device.id).toBe(DEFAULT_DEVICE_ID)
      expect(preset.viewport).toEqual({ width: 402, height: 771 })
      expect(preset.userAgents['zh-CN']).toContain('LarkLocale/zh_CN')
      expect(preset.userAgents['en-US']).toContain('LarkLocale/en_US')
    }
    expect(findDeviceProfile(profiles, 'pc-windows').userAgents['en-US']).toContain('Windows NT')
    expect(findDeviceProfile(profiles, 'nexus-5x').device.dpr).toBe(2.6)
    expect(request).toHaveBeenCalledExactlyOnceWith('devices.profiles', {})
  })

  it('uses local profiles when disabled, missing, timed out or unsupported', async () => {
    const local = await loadDeviceProfiles()
    expect(local.source).toBe('TypeScript')
    expect(local.profiles).toBe(LOCAL_DEVICE_PROFILES)
    for (const reason of ['timeout', 'process exited', 'Method not found (-32601)']) {
      const request = vi.fn().mockRejectedValue(new Error(reason))
      expect(await loadDeviceProfiles({ request })).toEqual(local)
    }
  })

  it.each([
    ['non-array', () => null],
    ['partial', (rows: DeviceProfile[]) => rows.slice(1)],
    ['wrong order', (rows: DeviceProfile[]) => rows.reverse()],
    ['duplicate id', (rows: DeviceProfile[]) => rows.fill(rows[0]!)],
    [
      'inexact DPR',
      (rows: DeviceProfile[]) => {
        findDeviceProfile(rows, 'nexus-5x').device.dpr = Math.fround(2.6)
        return rows
      }
    ],
    [
      'wrong viewport',
      (rows: DeviceProfile[]) => {
        findDeviceProfile(rows, 'iphone-13').viewport.height = 844
        return rows
      }
    ],
    [
      'wrong bridge',
      (rows: DeviceProfile[]) => {
        findDeviceProfile(rows, 'ipad').userAgents['en-US'] = 'Android'
        return rows
      }
    ]
  ] as const)('rejects the whole snapshot on %s', async (_, mutate) => {
    const request = vi.fn().mockResolvedValue(mutate(snapshot()))
    const result = await loadDeviceProfiles({ request })
    expect(result.source).toBe('TypeScript')
    expect(result.profiles).toBe(LOCAL_DEVICE_PROFILES)
  })

  const executablePath = process.env.LARTO_TEST_SIDECAR
  if (executablePath) {
    it('matches the real native response with all 28 TS presets and both locale UAs', async () => {
      const client = new RustSidecarClient({ executablePath })
      try {
        const result = await loadDeviceProfiles(client)
        expect(result.source).toBe('Rust')
        expect(result.profiles).not.toBe(LOCAL_DEVICE_PROFILES)
        expect(result.profiles).toHaveLength(28)
        expect(result.profiles).toStrictEqual(LOCAL_DEVICE_PROFILES)
        await client.close()
        expect((await loadDeviceProfiles(client)).source).toBe('TypeScript')
        expect(findDeviceProfile(result.profiles, 'nexus-6').device.dpr).toBe(3.5)
      } finally {
        await client.close()
      }
    })
  }
})
