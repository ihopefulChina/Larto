import { afterEach, expect, it, vi } from 'vitest'
import { loadLocationUpdates } from '../src/main/jsapi-routes'
import { SettingsSchema } from '../src/main/settings-schema'
import { createLocationUpdates } from '../src/renderer/src/jsapi/location-updates'
import { traceRoute } from '../src/renderer/src/jsapi/trace'
import { LOCAL_UPDATES, isUpdatePolicy } from '../src/shared/location'
import { DEFAULT_SETTINGS, type Settings } from '../src/shared/settings'
import { classifyJsapi, jsapiLogEntry } from '../src/shared/jsapi'

afterEach(() => vi.useRealTimers())

it('accepts only the complete startup table and requests no guest data', async () => {
  const expected = await loadLocationUpdates()
  expect(expected).toEqual({ source: 'TypeScript', policy: LOCAL_UPDATES })
  for (const invalid of [
    null,
    [],
    {},
    { ...LOCAL_UPDATES, intervalMs: 0 },
    { ...LOCAL_UPDATES, active: { ...LOCAL_UPDATES.active, stop: 'ignore' } },
    { ...LOCAL_UPDATES, paused: { ...LOCAL_UPDATES.paused, move: 'publish' } },
    { ...LOCAL_UPDATES, idle: { ...LOCAL_UPDATES.idle, extra: 'publish' } }
  ]) {
    expect(isUpdatePolicy(invalid)).toBe(false)
    const request = vi.fn().mockResolvedValue(invalid)
    expect(await loadLocationUpdates({ request })).toEqual(expected)
    expect(request).toHaveBeenCalledExactlyOnceWith('location.updates', {})
  }
  expect(
    await loadLocationUpdates({ request: vi.fn().mockRejectedValue(Error('missing')) })
  ).toEqual(expected)
  expect(
    await loadLocationUpdates({
      request: vi.fn().mockResolvedValue(structuredClone(LOCAL_UPDATES))
    })
  ).toEqual({ source: 'Rust', policy: LOCAL_UPDATES })
})

it('preserves fixed defaults, auth, and redaction on both dynamic and mock routes', () => {
  expect(
    SettingsSchema.parse({ mockLocation: { latitude: 1, longitude: 2 } }).simulateLocationUpdates
  ).toBe(false)
  expect(SettingsSchema.safeParse({ simulateLocationUpdates: 'false' }).success).toBe(false)
  for (const method of ['startLocationUpdate', 'stopLocationUpdate']) {
    for (const enabled of [false, true]) {
      const handler = classifyJsapi(method, 'offline', true, enabled)
      expect(handler).toBe(enabled ? 'shell' : 'mock')
      expect(traceRoute(method, handler)).toBe(enabled ? 'location' : 'fixed')
      const entry = {
        ts: 1,
        method,
        handler,
        ok: true,
        params: { latitude: 12 },
        result: { longitude: 34 }
      }
      expect(jsapiLogEntry(jsapiLogEntry(entry))).toEqual({ ...entry, params: {}, result: {} })
    }
  }
  for (const name of [
    'config',
    'requestAuthCode',
    'requestAccess',
    'getLocation',
    'device.geolocation.start'
  ])
    expect(classifyJsapi(name, 'offline', true, true)).toBe('main')
})

const fix = { latitude: 0, longitude: -180, accuracy: 0 }
function session() {
  vi.useFakeTimers()
  let settings: Settings = { ...DEFAULT_SETTINGS, simulateLocationUpdates: true, mockLocation: fix }
  const send = vi.fn(),
    changed = vi.fn()
  const stream = createLocationUpdates({
    policy: LOCAL_UPDATES,
    current: () => settings.mockLocation,
    send,
    changed
  })
  const edit = (patch: Partial<Settings>) => {
    const previous = settings
    settings = { ...previous, ...patch }
    stream.settings(settings, previous)
  }
  return { stream, send, changed, edit }
}

it('starts exactly one timer, restarts the interval on a changed fix and ignores unrelated saves', () => {
  const { stream, send, changed, edit } = session()
  stream.start('doc')
  stream.start('doc')
  stream.start('other')
  expect(send).toHaveBeenCalledExactlyOnceWith({
    kind: 'location',
    name: 'onLocationChange',
    documentId: 'doc',
    data: {
      ...fix,
      type: 'wgs84',
      timestamp: Date.now(),
      horizontalAccuracy: 0,
      verticalAccuracy: 0
    }
  })
  expect(vi.getTimerCount()).toBe(1)
  vi.advanceTimersByTime(4900)
  edit({ mockLocation: { ...fix, accuracy: 8 } })
  edit({ mockLocation: { ...fix, accuracy: 8 }, syncBrowserLocation: true })
  vi.advanceTimersByTime(4999)
  expect(send).toHaveBeenCalledTimes(2)
  vi.advanceTimersByTime(1)
  expect(send).toHaveBeenCalledTimes(3)
  expect(send).toHaveBeenLastCalledWith(
    expect.objectContaining({
      data: expect.objectContaining({ timestamp: Date.now(), accuracy: 8, horizontalAccuracy: 8 })
    })
  )
  stream.stop()
  stream.stop()
  expect(changed.mock.calls).toEqual([['active'], ['idle']])
  expect(vi.getTimerCount()).toBe(0)
})

it('starts hidden, pauses and resumes with only the most recent position', () => {
  const { stream, send, changed, edit } = session()
  stream.visibility(true)
  stream.start('doc')
  stream.start('doc')
  edit({ mockLocation: { latitude: 14, longitude: 20 } })
  edit({ mockLocation: { latitude: 34, longitude: 48 } })
  vi.advanceTimersByTime(20000)
  expect(send).not.toHaveBeenCalled()
  stream.visibility(false)
  stream.visibility(false)
  expect(send).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      data: expect.objectContaining({ latitude: 34, longitude: 48, accuracy: 65 })
    })
  )
  stream.visibility(true)
  expect(vi.getTimerCount()).toBe(0)
  edit({ mockLocation: null })
  edit({ mockLocation: fix })
  stream.visibility(false)
  vi.advanceTimersByTime(5000)
  expect(send).toHaveBeenCalledTimes(1)
  expect(changed.mock.calls).toEqual([['paused'], ['active'], ['paused'], ['idle']])
})

it.each(['disable', 'clear', 'device', 'stop', 'identity', 'env'])(
  'ends the subscription on %s without reviving it',
  (cause) => {
    const { stream, send, edit } = session()
    stream.start('doc')
    send.mockClear()
    if (cause === 'disable') edit({ simulateLocationUpdates: false })
    if (cause === 'identity')
      edit({ guestDebugIdentity: true, mockLocation: { ...fix, latitude: 1 } })
    if (cause === 'env') edit({ env: 'lark', mockLocation: { ...fix, latitude: 2 } })
    if (cause === 'device') edit({ deviceId: 'pc-mac' })
    if (cause === 'clear') edit({ mockLocation: null })
    if (cause === 'stop') stream.stop()
    edit({ mockLocation: fix, simulateLocationUpdates: true, deviceId: DEFAULT_SETTINGS.deviceId })
    vi.advanceTimersByTime(15000)
    expect(vi.getTimerCount()).toBe(0)
    if (cause === 'clear')
      expect(send).toHaveBeenCalledExactlyOnceWith({
        kind: 'location',
        documentId: 'doc',
        name: 'onLocationChangeError',
        data: { errno: 1700004, errString: 'Unable to access location' }
      })
    else expect(send).not.toHaveBeenCalled()
    stream.start('new')
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ documentId: 'new' }))
    stream.stop()
  }
)
