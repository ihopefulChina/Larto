import { describe, it, expect, vi } from 'vitest'
import { loadCustomProfiles } from '../src/main/device-profiles'
import { ScreenPolicy } from '../src/main/orientation'
import { RustSidecarClient } from '../src/main/rust-sidecar'
import { SettingsSchema } from '../src/main/settings-schema'
import { loadSystemInfo, systemInfo } from '../src/main/system-info'
import {
  CUSTOM_LIMIT,
  MOBILE_TEMPLATES,
  customProfile,
  normalizeCustomDevices
} from '../src/shared/custom-devices'
import { deviceSearchRow, searchDevices } from '../src/shared/device-search'
import {
  DEFAULT_DEVICE_ID,
  fitDeviceZoom,
  findDeviceProfile,
  LOCAL_DEVICE_PROFILES
} from '../src/shared/devices'
import { localSteps } from '../src/shared/auto-fit'

const row = {
  id: 'custom-' + 'a'.repeat(32),
  name: '门店 iPhone',
  baseId: 'nexus-5x',
  width: 421,
  height: 893,
  dpr: 2.625
}
const rows = MOBILE_TEMPLATES.map(({ id }, i) => ({
  ...row,
  id: 'custom-' + i.toString(16).padStart(32, '0'),
  baseId: id,
  name: '移动 ' + i,
  dpr: i % 2 ? 2.675 : 2.625
}))
const broken = [
  null,
  {},
  { ...row, ua: 'iPhone' },
  ...[
    { id: 'custom-0' },
    { baseId: 'pc-mac' },
    { baseId: row.id },
    { baseId: 'obsolete' },
    { name: '' },
    { name: ' x ' },
    { name: '😀'.repeat(17) },
    { name: 'a\nb' },
    { width: 239 },
    { height: 2561 },
    { width: 400.5 },
    { width: 600, height: 400 },
    { dpr: 4.001 },
    { dpr: 1.0125 },
    { dpr: '2.5' }
  ].map((p) => ({ ...row, ...p }))
]
const dirty = [...broken, row, { ...row, name: 'other' }, { ...rows[0], name: row.name }, ...rows]
describe('custom device catalogue', () => {
  it('keeps valid entries up to the limit and recovers orphaned selections on disk', () => {
    const expected = [row, ...rows.slice(0, CUSTOM_LIMIT - 1)]
    expect(normalizeCustomDevices(dirty)).toEqual(expected)
    expect(SettingsSchema.parse({ deviceId: row.id, customDevices: dirty })).toMatchObject({
      deviceId: row.id,
      customDevices: expected
    })
    for (const deviceId of [row.id, 'retired-model']) {
      expect(
        SettingsSchema.parse({ deviceId, customDevices: broken, theme: 'dark' })
      ).toMatchObject({ deviceId: DEFAULT_DEVICE_ID, customDevices: [], theme: 'dark' })
    }
    expect(
      normalizeCustomDevices([
        { ...row, width: 240, height: 320, dpr: 1, name: '😀'.repeat(16) },
        { ...rows[0], width: 2048, height: 2560, dpr: 4 }
      ])
    ).toHaveLength(2)
  })
  it('uses the base identity for UA, JSAPI and rotation even if the label names another platform', async () => {
    const { device, viewport, userAgents } = customProfile(row)
    expect(viewport).toEqual({ width: 421, height: 829 })
    expect(userAgents).toEqual(findDeviceProfile(LOCAL_DEVICE_PROFILES, row.baseId).userAgents)
    expect(userAgents['en-US']).not.toContain('iPhone')
    const policy = new ScreenPolicy()
    const info = await loadSystemInfo()
    expect(systemInfo(info, device, viewport, 'en-US', 'feishu')).toMatchObject({
      brand: 'Google',
      model: 'Nexus 5x',
      platform: 'android',
      pixelRatio: 2.625,
      windowHeight: 829,
      safeArea: { top: 20, bottom: 893 }
    })
    policy.tag = 'landscape'
    const landscape = policy.display(device)
    expect(landscape).toMatchObject({ width: 893, height: 421, landscape: true, locked: true })
    expect(
      systemInfo(info, device, policy.entry(device)!.viewport, 'zh-CN', 'feishu', landscape)
    ).toMatchObject({ windowWidth: 893, windowHeight: 357, screenWidth: 893, screenHeight: 421 })
    const tablet = customProfile({ ...row, baseId: 'ipad-pro' }).device
    expect(policy.display(tablet)).toMatchObject({ locked: false, landscape: false })
    policy.manual = true
    expect(policy.display(tablet)).toMatchObject({ width: 893, height: 421, landscape: true })
  })
  it('searches custom names, geometry, base family and fractional DPR and scales both axes', () => {
    const p = customProfile(row)
    const profiles = [...LOCAL_DEVICE_PROFILES, p]
    const index = profiles.map(({ device }) => deviceSearchRow(device))
    for (const q of [row.name, '自定义 安卓', 'custom 893 × 421', 'DPR 2.625', '门店'])
      expect(searchDevices(profiles, index, q)).toEqual([p])
    const steps = localSteps([p.device])
    expect(steps[421]![49]![0]).toBe(211)
    expect(steps[893]![49]![0]).toBe(447)
    expect(fitDeviceZoom({ deviceId: row.id, width: 410, height: 530 }, p.device)).toBe(50)
  })
  it('skips empty requests and rejects a wrong locale UA, stale viewport, missing method and partial result', async () => {
    const request = vi.fn()
    await loadCustomProfiles([], { request })
    expect(request).not.toHaveBeenCalled()
    const local = await loadCustomProfiles([row])
    expect(local.source).toBe('TypeScript')
    const p = customProfile(row)
    for (const reply of [
      null,
      [],
      [{ ...p, viewport: { width: 421, height: 893 } }],
      [{ ...p, userAgents: { ...p.userAgents, 'en-US': 'iPhone' } }]
    ]) {
      request.mockResolvedValueOnce(reply)
      expect(await loadCustomProfiles([row], { request })).toEqual(local)
    }
    request.mockRejectedValueOnce(new Error('method not found'))
    expect(await loadCustomProfiles([row], { request })).toEqual(local)
  })
  const executablePath = process.env.LARTO_TEST_SIDECAR
  if (executablePath)
    it('agrees with the native sidecar on every mobile template, fit and malformed persistence', async () => {
      const client = new RustSidecarClient({ executablePath })
      try {
        expect(rows).toHaveLength(26)
        for (const devices of [rows.slice(0, CUSTOM_LIMIT), rows.slice(CUSTOM_LIMIT)]) {
          expect(await loadCustomProfiles(devices, client)).toStrictEqual({
            source: 'Rust',
            profiles: devices.map(customProfile)
          })
        }
        expect(
          await client.request('devices.custom_fit', { device: row, width: 410, height: 530 })
        ).toBe(50)
        const normalized = await client.request<{ customDevices: unknown }>('settings.normalize', {
          settings: { customDevices: dirty }
        })
        expect(normalized.customDevices).toEqual(normalizeCustomDevices(dirty))
        await expect(client.request('devices.custom', { devices: [row, row] })).rejects.toThrow()
        await expect(client.request('devices.custom', { devices: rows })).rejects.toThrow()
        await client.close()
        expect((await loadCustomProfiles([row], client)).source).toBe('TypeScript')
      } finally {
        await client.close()
      }
    })
})
