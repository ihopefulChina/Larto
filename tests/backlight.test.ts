import { afterEach, expect, it, vi } from 'vitest'
import { loadBacklight } from '../src/main/jsapi-routes'
import { RustSidecarClient } from '../src/main/rust-sidecar'
import { classifyJsapi, jsapiLogEntry } from '../src/shared/jsapi'
import { BACKLIGHT_METHODS, LOCAL_BACKLIGHT, isBacklightProfile } from '../src/shared/backlight'
import { JSAPI_MOCKS } from '../src/shared/jsapi-mocks'
import {
  endScreenPage,
  resetBacklight,
  screenCall,
  setBaseline,
  simulateIdle,
  useBacklight
} from '../src/renderer/src/jsapi/backlight'

afterEach(() => resetBacklight())
const read = () => screenCall('getScreenBrightness', {})
const write = (value: unknown) => screenCall('setScreenBrightness', { value })
const state = useBacklight.getState

it('only adopts complete preview stops and known platform behavior', async () => {
  const fallback = await loadBacklight()
  expect(fallback).toEqual({ source: 'TypeScript', profile: LOCAL_BACKLIGHT })
  for (const profile of [
    null,
    {},
    [],
    { ...LOCAL_BACKLIGHT, extra: true },
    { ...LOCAL_BACKLIGHT, retainOnNavigation: ['android'] },
    { ...LOCAL_BACKLIGHT, gains: [152] },
    { ...LOCAL_BACKLIGHT, gains: LOCAL_BACKLIGHT.gains.map((x, i) => (i === 76 ? 0 : x)) }
  ]) {
    expect(isBacklightProfile(profile)).toBe(false)
    const request = vi.fn().mockResolvedValue(profile)
    expect(await loadBacklight({ request })).toEqual(fallback)
    expect(request).toHaveBeenCalledExactlyOnceWith('devices.backlight', {})
  }
  expect(await loadBacklight({ request: vi.fn().mockRejectedValue(new Error('timeout')) })).toEqual(
    fallback
  )
})

if (process.env.LARTO_TEST_SIDECAR) {
  it('reads the actual screen profile once without page or machine data', async () => {
    const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR! })
    try {
      const request = vi.spyOn(client, 'request')
      expect(await loadBacklight(client)).toEqual({ source: 'Rust', profile: LOCAL_BACKLIGHT })
      expect(request).toHaveBeenCalledExactlyOnceWith('devices.backlight', {})
    } finally {
      await client.close()
    }
  })
}

it('leaves built-in values and auth intact and strips screen data from logs', () => {
  expect(JSAPI_MOCKS.getScreenBrightness({})).toEqual({ value: 0.8 })
  for (const enabled of [true, false]) {
    const resolve = (name: string) => classifyJsapi(name, 'offline', true, true, true, enabled)
    for (const method of ['config', 'requestAuthCode', 'requestAccess'])
      expect(resolve(method)).toBe('main')
    for (const method of BACKLIGHT_METHODS) {
      const handler = resolve(method)
      expect(handler).toBe(enabled ? 'shell' : 'mock')
      const entry = {
        ts: 0,
        method,
        handler,
        ok: true,
        params: { private: true },
        result: { value: 0.1 }
      }
      expect(jsapiLogEntry(jsapiLogEntry(entry))).toEqual({ ...entry, params: {}, result: {} })
    }
  }
})

it('keeps exact brightness and rejects out-of-range or coerced values without mutation', () => {
  resetBacklight(true)
  for (const value of [0, 1, 0.17239]) {
    expect(write(value)).toEqual({ ok: true, data: { errMsg: 'setScreenBrightness:ok' } })
    expect(read()).toEqual({ ok: true, data: { errMsg: 'getScreenBrightness:ok', value } })
  }
  for (const v of [null, undefined, NaN, Infinity, -1, -0.1, 1.01, false, '0.5', {}]) {
    expect(write(v)).toMatchObject({
      ok: false,
      data: { errMsg: 'setScreenBrightness:fail', errorCode: 104, errno: 104 }
    })
    expect(state().value).toBe(0.17239)
  }
  resetBacklight()
  expect(state()).toMatchObject({ enabled: false, keepScreenOn: false, value: 0.8 })
})

it('simulates idle without changing system power and keeps it document scoped', () => {
  resetBacklight(true)
  simulateIdle()
  expect(state().idle).toBe('sleeping')
  simulateIdle()
  expect(state().idle).toBe('awake')
  screenCall('setKeepScreenOn', {})
  simulateIdle()
  expect(state().idle).toBe('held')
  expect(screenCall('setKeepScreenOn', { keepScreenOn: 'false' })).toMatchObject({
    ok: false,
    data: { errno: 104 }
  })
  expect(state().keepScreenOn).toBe(true)
  screenCall('setKeepScreenOn', { keepScreenOn: false })
  simulateIdle()
  expect(state().idle).toBe('sleeping')
  screenCall('setKeepScreenOn', { keepScreenOn: true })
  expect(state().idle).toBe('awake')
  for (const platform of ['ios', 'android'] as const) {
    setBaseline(0.37)
    write(0.12)
    screenCall('setKeepScreenOn', {})
    simulateIdle()
    endScreenPage(LOCAL_BACKLIGHT, platform)
    expect(state()).toMatchObject({
      value: platform === 'ios' ? 0.12 : 0.37,
      enabled: true,
      keepScreenOn: false,
      idle: 'awake'
    })
  }
})
