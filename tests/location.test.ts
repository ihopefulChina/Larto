import { expect, it, vi } from 'vitest'
import { parseLocation } from '../src/renderer/src/jsapi/location'
import { RustSidecarClient } from '../src/main/rust-sidecar'
import { loadLocationUpdates } from '../src/main/jsapi-routes'
import { SettingsSchema } from '../src/main/settings-schema'
import type { Settings } from '../src/shared/settings'
import { locationPayload } from '../src/shared/location'
import { BrowserLocation, loadLocationPolicy } from '../src/main/browser-location'

it.each([
  ['', '', null],
  ['  ', ' ', null],
  ['0', '0', { latitude: 0, longitude: 0 }],
  ['-90', '180', { latitude: -90, longitude: 180 }],
  ['+90', '-180', { latitude: 90, longitude: -180 }],
  [' .25 ', '1e-6', { latitude: 0.25, longitude: 0.000001 }]
] as const)('validates the pair %s, %s as one setting', (lat, lng, value) => {
  expect(parseLocation({ lat, lng })).toEqual({ value })
  expect(SettingsSchema.parse({ mockLocation: value }).mockLocation).toEqual(value)
})

it.each([
  ['', '0', 'incomplete', 'lat'],
  ['78', '  ', 'incomplete', 'lng'],
  ['-', '3', 'range', 'lat'],
  ['+', '3', 'range', 'lat'],
  ['90.1', '0', 'range', 'lat'],
  ['-90.1', '0', 'range', 'lat'],
  ['0', '-180.001', 'range', 'lng'],
  ['0', '0x11', 'range', 'lng'],
  ['1e999', '88', 'range', 'lat'],
  ['12,34', '1', 'range', 'lat']
])('rejects partial or invalid coordinates %s, %s', (lat, lng, error, field) => {
  expect(parseLocation({ lat, lng })).toEqual({ error, field })
})

const point = { latitude: 0, longitude: -180, accuracy: 0 }
const enabled = { mockLocation: point, syncBrowserLocation: true }
const off = { ...enabled, syncBrowserLocation: false }

it('validates accuracy, preserves zero, and keeps the previous default for saved pairs', () => {
  expect(SettingsSchema.parse({}).syncBrowserLocation).toBe(false)
  const modern = locationPayload(enabled, 'getLocation')
  expect(modern).toMatchObject({
    ...point,
    type: 'wgs84',
    horizontalAccuracy: 0,
    timestamp: modern?.time
  })
  expect(locationPayload(enabled, 'device.geolocation.start')).not.toHaveProperty('type')
  expect(locationPayload(off, 'getLocation')).not.toHaveProperty('type')
  expect(
    locationPayload({ ...off, mockLocation: { latitude: 1, longitude: 2 } }, 'getLocation')
  ).toMatchObject({
    accuracy: 65
  })
  for (const value of ['0', '2.75']) {
    const result = parseLocation({ lat: '0', lng: '-180', accuracy: value })
    expect(result.value).toEqual({ ...point, accuracy: Number(value) })
  }
  for (const value of ['-1', 'NaN', '1e999', '0x1']) {
    expect(parseLocation({ lat: '0', lng: '0', accuracy: value })).toEqual({
      error: 'invalidAccuracy',
      field: 'accuracy'
    })
  }
  expect(SettingsSchema.safeParse({ mockLocation: { ...point, accuracy: -1 } }).success).toBe(false)
})

it('ignores a stale or unsafe native policy and never sends coordinates to the policy RPC', async () => {
  const expected = await loadLocationPolicy()
  for (const reply of [
    null,
    {},
    { ...expected.rules, point: { ...expected.rules.point, disable: 'native' } }
  ]) {
    const request = vi.fn().mockResolvedValue(reply)
    expect(await loadLocationPolicy({ request })).toEqual(expected)
    expect(request).toHaveBeenCalledExactlyOnceWith('location.policy', {})
  }
  expect(
    await loadLocationPolicy({
      request: vi.fn(() => {
        throw new Error('closed')
      })
    })
  ).toEqual(expected)
})

it('does not overwrite Sensors unless enabled or release active watchers to the system', async () => {
  const location = new BrowserLocation()
  const dbg = { isAttached: () => true, sendCommand: vi.fn().mockResolvedValue({}) }
  expect(location.configure(off)).toBe(false)
  await location.apply(dbg)
  expect(dbg.sendCommand).not.toHaveBeenCalled()
  location.configure(enabled)
  expect(location.canRequest).toBe(false)
  await location.apply(dbg)
  expect(location.canRequest).toBe(true)
  expect(location.configure(enabled)).toBe(false)
  expect(location.navigate()).toBe(false)
  location.configure({ ...enabled, mockLocation: null })
  await location.apply(dbg)
  expect(location.status.state).toBe('unavailable')
  expect(location.navigate()).toBe(false)
  location.configure(off)
  await location.apply(dbg)
  expect(location.status.state).toBe('releasing')
  expect(location.canRequest).toBe(false)
  expect(location.navigate()).toBe(true)
  await location.apply(dbg)
  expect(location.status.state).toBe('native')
  expect(dbg.sendCommand.mock.calls).toEqual([
    ['Emulation.setGeolocationOverride', point],
    ['Emulation.setGeolocationOverride', {}],
    ['Emulation.setGeolocationOverride', {}],
    ['Emulation.clearGeolocationOverride']
  ])
})

it('ignores stale writes and blocks new grants on detach or failure until a successful retry', async () => {
  let complete!: () => void
  const pending = new Promise<void>((resolve) => {
    complete = resolve
  })
  const dbg = {
    isAttached: () => true,
    sendCommand: vi.fn().mockResolvedValue({}).mockReturnValueOnce(pending)
  }
  const location = new BrowserLocation()
  location.configure(enabled)
  const first = location.apply(dbg)
  location.configure(off)
  complete()
  await first
  expect(location.canRequest).toBe(false)
  location.configure(enabled)
  dbg.sendCommand.mockRejectedValueOnce(new Error('no emulation'))
  await location.apply(dbg)
  expect(location.status.state).toBe('failed')
  expect(location.canRequest).toBe(false)
  expect(dbg.sendCommand).toHaveBeenLastCalledWith('Emulation.setGeolocationOverride', {})
  expect(location.navigate()).toBe(true)
  await location.apply(dbg)
  expect(location.canRequest).toBe(true)
  location.detached()
  expect(location.canRequest).toBe(false)
  await location.apply()
  expect(location.canRequest).toBe(false)
  await location.apply(dbg)
  expect(location.status.state).toBe('point')
})

if (process.env.LARTO_TEST_SIDECAR) {
  it('round trips the JS numbers through Rust settings without changing either coordinate', async () => {
    const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR })
    try {
      expect((await loadLocationPolicy(client)).source).toBe('Rust')
      expect((await loadLocationUpdates(client)).source).toBe('Rust')
      for (const mockLocation of [
        null,
        point,
        { latitude: 0, longitude: -180 },
        { latitude: 31.23043, longitude: 121.47372999999999 }
      ]) {
        const actual = await client.request<Settings>('settings.normalize', {
          settings: { mockLocation, syncBrowserLocation: true, simulateLocationUpdates: true }
        })
        expect(actual.mockLocation).toEqual(mockLocation)
        expect(actual.syncBrowserLocation).toBe(true)
        expect(actual.simulateLocationUpdates).toBe(true)
      }
    } finally {
      await client.close()
    }
  })
}
