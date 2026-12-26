import { expect, it, vi } from 'vitest'
import { DEVICES, findDevice } from '@shared/devices'
import { readSdkDirection, supportsOrientationLock } from '@shared/orientation'
import { loadOrientations, ScreenPolicy } from '../src/main/orientation'
import { loadSystemInfo, systemInfo } from '../src/main/system-info'
import { RustSidecarClient } from '../src/main/rust-sidecar'
import { emptyPolicy, readPageNotice } from '../src/renderer/src/jsapi/page'

const iphone = findDevice('iphone-13')
const android = findDevice('nexus-5x')
const pad = findDevice('ipad-pro')
const pc = findDevice('pc-mac')
const url = (view?: string, page?: string) =>
  'https://example.test/?lk_meta=' +
  encodeURIComponent(
    JSON.stringify({
      'view-meta': { orientation: view },
      'page-meta': { orientation: page }
    })
  )

it('distinguishes explicit default from an absent orientation and ignores page locks on iPad and PC', () => {
  const s = new ScreenPolicy()
  s.manual = true
  expect(s.display(iphone)).toMatchObject({ locked: false, landscape: true })
  s.tag = 'default'
  expect(s.display(iphone)).toMatchObject({ locked: true, landscape: false })
  expect(s.display(android)).toMatchObject({ locked: false, landscape: true })
  s.tag = 'portrait'
  expect(s.display(android)).toMatchObject({ locked: true, landscape: false })
  expect(s.display(pad)).toMatchObject({ locked: false, landscape: true })
  s.manual = false
  s.tag = 'landscape'
  expect(s.display(pad)).toMatchObject({ locked: false, landscape: false })
  expect(s.display(pc)).toMatchObject({ locked: false, landscape: false })
})
it('precedence is per attribute and cancelled navigation cannot consume a container default', () => {
  const s = new ScreenPolicy()
  s.navigate('about:blank')
  expect(s.preview(url('portrait')).display(iphone).locked).toBe(true)
  expect(s.display(iphone).locked).toBe(false)
  s.navigate(url('landscape', 'portrait'))
  expect(s.display(iphone)).toMatchObject({ source: 'page', landscape: false })
  s.tag = 'landscape'
  s.navigate(url('portrait', 'portrait'), true)
  expect(s.display(iphone)).toMatchObject({ source: 'tag', landscape: true })
  s.tag = null
  expect(s.display(iphone)).toMatchObject({ source: 'page', landscape: false })
  s.navigate(url('portrait', 'unexpected'))
  expect(s.display(iphone)).toMatchObject({ source: 'view', landscape: true })
  s.navigate('https://example.test/?lk_meta=%7B')
  expect(s.display(iphone)).toMatchObject({ source: 'view', landscape: true })
  const initiallyUnspecified = new ScreenPolicy()
  initiallyUnspecified.navigate('https://example.test/')
  initiallyUnspecified.navigate(url('landscape'))
  expect(initiallyUnspecified.display(iphone).locked).toBe(false)
})
it('accepts only boolean SDK flags and distinguishes the two sides of landscape', () => {
  expect(readSdkDirection({ toHorizontal: true })).toBe('clockwise')
  expect(readSdkDirection({ toHorizontal: true, clockwise: false })).toBe('counterclockwise')
  expect(readSdkDirection({ toHorizontal: false, clockwise: true })).toBe('portrait')
  for (const params of [
    {},
    { toHorizontal: 0 },
    { toHorizontal: 'false' },
    { toHorizontal: true, clockwise: null }
  ]) {
    expect(readSdkDirection(params)).toBeUndefined()
  }
})
it('restores the latest web policy or manual setting without transferring SDK locks to other pages or devices', () => {
  const s = new ScreenPolicy()
  s.manual = true
  s.navigate(url())
  s.tag = 'portrait'
  s.sdk = { deviceId: iphone.id, value: 'counterclockwise' }
  expect(s.display(iphone)).toMatchObject({
    source: 'sdk',
    landscape: true,
    angle: 270,
    locked: true
  })
  expect(s.display(android)).toMatchObject({ source: 'tag', angle: 0 })
  expect(s.preview(url()).display(iphone)).toMatchObject({ source: 'system', angle: 90 })
  s.navigate(url(undefined, 'portrait'), true)
  s.tag = 'landscape'
  expect(s.display(iphone).angle).toBe(270)
  s.sdk = null
  expect(s.display(iphone)).toMatchObject({ source: 'tag', angle: 90, locked: true })
  s.tag = null
  expect(s.display(iphone)).toMatchObject({ source: 'page', angle: 0, locked: true })
  s.sdk = { deviceId: iphone.id, value: 'portrait' }
  s.navigate(url())
  expect(s.display(iphone)).toMatchObject({ source: 'system', angle: 90, locked: false })
  for (const d of [
    ...DEVICES,
    { ...pad, baseId: pad.id, id: 'custom-pad' },
    { ...iphone, baseId: iphone.id, id: 'custom-phone' }
  ]) {
    s.sdk = { deviceId: d.id, value: 'counterclockwise' }
    const phone = supportsOrientationLock(d)
    expect(s.display(d)).toMatchObject({
      supportsLock: phone,
      locked: phone,
      angle: phone ? 270 : d.platform === 'pc' ? 0 : 90
    })
  }
})
it('only applies an accepted updateMeta, never a stale SDK visibility cache', () => {
  const metas = [
    { name: 'orientation', content: 'landscape' },
    { name: 'slideToClose', content: 'false' }
  ]
  const a = readPageNotice('updateMeta', { metas }, emptyPolicy, 'ios')!
  expect(a.policy).toMatchObject({ orientationTag: 'landscape', tag: false })
  const hidden = readPageNotice(
    'visibilitychange',
    { visibilityState: 'hidden', meta: [] },
    a.policy,
    'ios'
  )!
  expect(hidden.policy).toBe(a.policy)
  for (const content of ['auto', 'LANDSCAPE', 'constructor', '__proto__']) {
    const b = readPageNotice(
      'updateMeta',
      { metas: [{ name: 'orientation', content }] },
      a.policy,
      'ios'
    )!
    expect(b.policy.orientationTag).toBe(null)
    expect(JSON.stringify(b.details)).not.toContain(content)
  }
  expect(
    readPageNotice('updateMeta', { metas: [] }, a.policy, 'ios')!.policy.orientationTag
  ).toBeNull()
})

it('keeps landscape screen, insets and viewport consistent without mutating the portrait table', async () => {
  const table = await loadSystemInfo()
  const s = new ScreenPolicy()
  s.manual = true
  for (const d of DEVICES) {
    if (d.platform === 'pc') continue
    const row = s.entries[d.id]!
    const v = row.viewport
    const left = d.notch ? d.statusBarHeight : 0
    const top = d.id.startsWith('iphone-') ? 0 : 20
    const bottom = d.width - (d.homeIndicator ? 20 : 0)
    const info = systemInfo(table, d.id, v, 'zh-CN', 'feishu', s.display(d))
    expect(info).toMatchObject({
      screenWidth: d.height,
      screenHeight: d.width,
      windowWidth: d.height,
      windowHeight: d.width - 44 - top,
      pixelRatio: d.dpr,
      statusBarHeight: top,
      safeArea: {
        left,
        right: d.height - left,
        width: d.height - 2 * left,
        top,
        bottom,
        height: bottom - top
      }
    })
    expect(info).not.toHaveProperty('pageOrientation')
    expect(table.entries[d.id]?.screenWidth).toBe(d.width)
  }
})
it('rejects partial or wrong orientation data independently of the base device profiles', async () => {
  const local = await loadOrientations()
  const rows = local.entries
  for (const result of [
    null,
    {},
    { ...rows, 'iphone-13': { ...rows['iphone-13'], sdk: undefined } },
    { ...rows, ipad: null },
    { ...rows, 'iphone-13': { ...rows['iphone-13'], sideInset: 0 } },
    { ...rows, 'pc-mac': rows['ipad'] }
  ]) {
    const request = vi.fn().mockResolvedValue(result)
    expect(await loadOrientations({ request })).toEqual(local)
    expect(request).toHaveBeenCalledExactlyOnceWith('devices.orientations', {})
  }
  expect(
    await loadOrientations({ request: vi.fn().mockRejectedValue(new Error('-32601')) })
  ).toEqual(local)
})
const executablePath = process.env.LARTO_TEST_SIDECAR
if (executablePath)
  it('matches Rust projections for all 26 mobile devices and rejects URL data', async () => {
    const client = new RustSidecarClient({ executablePath })
    try {
      const actual = await loadOrientations(client)
      expect(actual.source).toBe('Rust')
      expect(actual.entries).toStrictEqual((await loadOrientations()).entries)
      expect(Object.keys(actual.entries)).toHaveLength(26)
      await expect(client.request('devices.orientations', { url: 'private' })).rejects.toThrow()
    } finally {
      await client.close()
    }
  })
