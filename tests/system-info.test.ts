import { expect, it, vi } from 'vitest'
import { LOCAL_DEVICE_PROFILES, LARK_UA_VERSION } from '@shared/devices'
import { loadSystemInfo, systemInfo } from '../src/main/system-info'
import { RustSidecarClient } from '../src/main/rust-sidecar'

it('uses the actual simulated status bar, viewport and safe rect in screen coordinates', async () => {
  const table = await loadSystemInfo()
  expect(table.source).toBe('TypeScript')
  expect(Object.keys(table.entries)).toHaveLength(28)
  for (const { device: d, viewport: v } of LOCAL_DEVICE_PROFILES) {
    const info = systemInfo(table, d.id, v, 'zh-CN', 'feishu')
    const top = d.platform === 'pc' ? 0 : d.notch ? d.statusBarHeight : 20
    const bottom = d.height - (d.homeIndicator ? 20 : 0)
    expect(info).toMatchObject({
      screenWidth: d.width,
      screenHeight: d.height,
      pixelRatio: d.dpr,
      windowWidth: v.width,
      windowHeight: v.height,
      system: d.system,
      version: LARK_UA_VERSION,
      appName: 'Feishu',
      language: 'zh_CN'
    })
    expect(info.statusBarHeight).toBe(d.platform === 'pc' ? undefined : top)
    expect(info).not.toHaveProperty('deviceId')
    expect(info).not.toHaveProperty('pageOrientation')
    expect(info).not.toHaveProperty('deviceType')
    if (d.platform === 'pc') expect(info).not.toHaveProperty('safeArea')
    else {
      expect(info.safeArea).toEqual({
        left: 0,
        right: d.width,
        width: d.width,
        top,
        bottom,
        height: bottom - top
      })
      info.safeArea!.top = -1
      expect(table.entries[d.id]?.safeArea?.top).toBe(top)
    }
  }
})

it('resolves locale and PC viewport per call without mutating startup data or polling Rust', async () => {
  const entries = structuredClone((await loadSystemInfo()).entries)
  const request = vi.fn().mockResolvedValue(entries)
  const table = await loadSystemInfo({ request })
  expect(table.source).toBe('Rust')
  expect(table.entries).toBe(entries)
  for (const [id, platform] of [
    ['pc-mac', 'darwin'],
    ['pc-windows', 'windows_nt']
  ] as const) {
    const view = (width: number, height: number) =>
      systemInfo(table, id, { width, height }, 'en-US', 'lark')
    expect(view(640, 780)).toMatchObject({
      language: 'en_US',
      appName: 'Lark',
      platform,
      screenWidth: 640,
      windowWidth: 640,
      windowHeight: 780,
      screenHeight: 780
    })
    expect(view(1100, 720)).toMatchObject({
      windowWidth: 1100,
      screenWidth: 1100,
      screenHeight: 720,
      windowHeight: 720
    })
    expect(entries[id]?.windowWidth).toBe(900)
  }
  expect(request).toHaveBeenCalledExactlyOnceWith('devices.system_info', {})
})

it('discards stale, partial or unexpected data and tolerates an unavailable or old sidecar', async () => {
  const fallback = await loadSystemInfo()
  const rows = fallback.entries
  for (const value of [
    null,
    {},
    { ...rows, unexpected: {} },
    { ...rows, 'iphone-13': { ...rows['iphone-13'], safeArea: rows['ipad']?.safeArea } },
    { ...rows, 'nexus-5x': { ...rows['nexus-5x'], pixelRatio: 3 } },
    { ...rows, 'pc-mac': { ...rows['pc-mac'], deviceId: 'unexpected' } }
  ]) {
    expect(await loadSystemInfo({ request: vi.fn().mockResolvedValue(value) })).toEqual(fallback)
  }
  for (const reason of ['timeout', 'process exited', 'Method not found (-32601)']) {
    expect(await loadSystemInfo({ request: vi.fn().mockRejectedValue(new Error(reason)) })).toEqual(
      fallback
    )
  }
})

const executablePath = process.env.LARTO_TEST_SIDECAR
if (executablePath)
  it('matches the native table and keeps it usable after the process exits', async () => {
    const client = new RustSidecarClient({ executablePath })
    try {
      const table = await loadSystemInfo(client)
      expect(table.source).toBe('Rust')
      expect(table.entries).toStrictEqual((await loadSystemInfo()).entries)
      await client.close()
      expect(
        systemInfo(table, 'nexus-5x', { width: 411, height: 667 }, 'zh-CN', 'feishu')
      ).toMatchObject({ pixelRatio: 2.6, brand: 'Google', platform: 'android' })
      expect((await loadSystemInfo(client)).source).toBe('TypeScript')
    } finally {
      await client.close()
    }
  })
