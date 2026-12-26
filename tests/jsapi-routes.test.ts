import { describe, expect, it, vi } from 'vitest'
import { loadJsapiRoutes, readJsapiReport } from '../src/main/jsapi-routes'
import { RustSidecarClient } from '../src/main/rust-sidecar'
import {
  LOCAL_JSAPI_ROUTES,
  classifyJsapi,
  createJsapiClassifier,
  jsapiLogEntry,
  type JsapiRoutes
} from '../src/shared/jsapi'
import { JSAPI_MOCKS } from '../src/shared/jsapi-mocks'
import { requiresRealAuth } from '../src/shared/mock-rules'

function checkRoutes(routes: JsapiRoutes) {
  const classify = createJsapiClassifier(routes)
  expect(classify).not.toBe(classifyJsapi)
  expect(routes.main).toHaveLength(35)
  expect(routes.shell).toHaveLength(34)
  for (const key of ['pageBack', 'pageClose', 'pageOpen'] as const) {
    for (const method of routes[key]) {
      expect(classify.navigation(method)).toBe(key)
      expect(classify(method)).toBe('shell')
    }
  }
  for (const method of [...routes.realAuth, 'closeWindow.extra', 'constructor', '__proto__'])
    expect(classify.navigation(method)).toBeUndefined()
  for (const name of [
    'onNetworkStatusChange',
    'offNetworkStatusChange',
    'enableAccelerometer',
    'showLoading',
    'hideLoading',
    'updateMeta',
    'pageshow',
    'visibilitychange',
    'enableLeaveConfirm',
    'disableLeaveConfirm'
  ]) {
    expect(classify(name)).toBe('shell')
    expect(JSAPI_MOCKS).not.toHaveProperty([name])
  }
  for (const name of [
    'getSystemInfo',
    'device.base.getSystemInfo',
    'chooseMedia',
    'chooseVideo',
    'getFileInfo',
    'getVideoInfo',
    'saveVideoToPhotosAlbum'
  ]) {
    expect(classify(name)).toBe('main')
    expect(JSAPI_MOCKS).not.toHaveProperty([name])
  }
  expect(routes.realAuth).toEqual(['config', 'requestAuthCode', 'requestAccess'])
  expect(routes.network).toEqual([
    'getNetworkType',
    'device.connection.getNetworkType',
    'getConnectedWifi',
    'device.connection.getConnectedWifi',
    'getWifiStatus'
  ])
  expect(routes.scan).toEqual(['scanCode', 'biz.util.scan'])
  expect(routes.compass).toEqual(['startCompass', 'stopCompass'])
  expect(routes.accelerometer).toEqual(['startAccelerometer', 'stopAccelerometer'])
  expect(routes.webPreview).toEqual(['openSchema'])
  expect(routes.orientation).toEqual([
    'device.screen.lockViewOrientation',
    'device.screen.unlockViewOrientation'
  ])
  expect(routes.backlight).toEqual([
    'getScreenBrightness',
    'setScreenBrightness',
    'setKeepScreenOn'
  ])
  expect(routes.locationUpdates).toEqual(['startLocationUpdate', 'stopLocationUpdate'])
  for (const method of routes.network) {
    expect(classify(method, 'normal', true, true, true)).toBe('mock')
    if (method.endsWith('getNetworkType'))
      expect(JSAPI_MOCKS[method]({})).toEqual({ networkType: 'wifi', networkAvailable: true })
    else expect(JSAPI_MOCKS[method]({})).toBeDefined()
    const entry = {
      ts: 1,
      method,
      ok: true,
      handler: 'shell' as const,
      params: { private: true },
      result: { networkType: 'none' }
    }
    expect(jsapiLogEntry(entry)).toEqual({ ...entry, params: {}, result: {} })
  }
  for (const name of ['scanCode', 'biz.util.scan']) {
    expect(classify(name)).toBe('mock')
    expect(classify(name, 'normal', true)).toBe('shell')
    expect(classifyJsapi(name, 'offline', true)).toBe('shell')
  }
  const names = Object.values(routes).flat()
  for (const network of ['normal', 'offline', '3g', '4g'] as const) {
    for (let bits = 0; bits < 128; bits++) {
      const resolve = (method: string, dispatch = classify) =>
        dispatch(
          method,
          network,
          !!(bits & 1),
          !!(bits & 2),
          !!(bits & 4),
          !!(bits & 8),
          !!(bits & 16),
          !!(bits & 32),
          !!(bits & 64)
        )
      for (const method of routes.network)
        expect(resolve(method)).toBe(network === 'normal' ? 'mock' : 'shell')
      expect(names.map((name) => resolve(name))).toEqual(
        names.map((name) => resolve(name, classifyJsapi))
      )
      for (const method of routes.realAuth) expect(resolve(method)).toBe('main')
      for (const method of routes.scan) expect(resolve(method)).toBe(bits & 1 ? 'shell' : 'mock')
      for (const method of routes.locationUpdates)
        expect(resolve(method)).toBe(bits & 2 ? 'shell' : 'mock')
      for (const method of routes.compass) expect(resolve(method)).toBe(bits & 4 ? 'shell' : 'mock')
      expect(resolve('openSchema')).toBe(bits & 32 ? 'main' : 'mock')
      expect(resolve('enableAccelerometer')).toBe('shell')
      for (const method of routes.accelerometer)
        expect(resolve(method)).toBe(bits & 16 ? 'shell' : 'mock')
      for (const method of routes.orientation)
        expect(resolve(method)).toBe(bits & 64 ? 'shell' : 'mock')
      for (const method of routes.backlight)
        expect(resolve(method)).toBe(bits & 8 ? 'shell' : 'mock')
      expect(resolve('device.connection.getNetworkType.extra')).toBe('mock')
    }
  }
  for (const kind of ['main', 'shell'] as const) {
    for (const method of routes[kind]) {
      expect(classify(method)).toBe(kind)
      expect(classify(method)).toBe(classifyJsapi(method))
      expect(requiresRealAuth(method)).toBe(routes.realAuth.includes(method))
    }
  }
  for (const method of [...Object.keys(JSAPI_MOCKS), 'unknown', 'constructor', '__proto__']) {
    expect(classify(method)).toBe('mock')
    expect(classifyJsapi(method)).toBe('mock')
  }
}

describe('JSAPI routing snapshot', () => {
  it('uses the returned table synchronously with one opt-in request and no guest data', async () => {
    const table = structuredClone(LOCAL_JSAPI_ROUTES)
    const request = vi.fn().mockResolvedValue(table)
    const { source, routes } = await loadJsapiRoutes({ request })
    expect(source).toBe('Rust')
    expect(routes).toBe(table)
    checkRoutes(routes)
    expect(request).toHaveBeenCalledExactlyOnceWith('jsapi.routes', { navigation: true })
  })

  it('rejects legacy and altered navigation actions without affecting the built-in aliases', async () => {
    const { pageBack, pageClose, pageOpen, ...legacy } = LOCAL_JSAPI_ROUTES
    for (const reply of [
      legacy,
      { ...LOCAL_JSAPI_ROUTES, pageBack: pageClose, pageClose: pageBack },
      { ...LOCAL_JSAPI_ROUTES, pageOpen: ['config'] },
      { ...LOCAL_JSAPI_ROUTES, pageOpen: [...pageOpen, 'closeWindow'] }
    ]) {
      const loaded = await loadJsapiRoutes({ request: vi.fn().mockResolvedValue(reply) })
      expect(loaded.source).toBe('TypeScript')
      expect(createJsapiClassifier(reply)).toBe(classifyJsapi)
      expect(classifyJsapi.navigation('config')).toBeUndefined()
      expect(classifyJsapi.navigation('closeWindow')).toBe('pageClose')
    }
  })

  it('falls back independently when disabled, timed out, stopped or unsupported', async () => {
    const local = await loadJsapiRoutes()
    expect(local).toEqual({ source: 'TypeScript', routes: LOCAL_JSAPI_ROUTES })
    for (const reason of ['timeout', 'process exited', 'Method not found (-32601)']) {
      const request = vi.fn().mockRejectedValue(new Error(reason))
      expect(await loadJsapiRoutes({ request })).toEqual(local)
    }
  })

  it('rejects stale aliases, extra fields, overlapping or duplicated routes and auth drift', async () => {
    const { main, shell, realAuth } = LOCAL_JSAPI_ROUTES
    for (const reply of [
      null,
      [],
      { main, shell },
      { main, shell, realAuth },
      ...(
        [
          'scan',
          'compass',
          'accelerometer',
          'network',
          'locationUpdates',
          'backlight',
          'orientation',
          'webPreview'
        ] as const
      ).flatMap((key) => [
        { ...LOCAL_JSAPI_ROUTES, [key]: ['config', 'requestAccess'] },
        { ...LOCAL_JSAPI_ROUTES, [key]: LOCAL_JSAPI_ROUTES[key].slice(1) }
      ]),
      ...[
        { main, shell, realAuth, mock: ['config'] },
        { main: main.filter((m) => m !== 'getIp'), shell, realAuth },
        { main: main.map((m) => (m === 'loadLocation' ? 'getLocation' : m)), shell, realAuth },
        { main, shell: [...shell, 'getSystemInfo'], realAuth },
        { main, shell: shell.filter((m) => m !== 'showLoading' && m !== 'hideLoading'), realAuth },
        { main, shell: shell.map((m) => (m === 'setNavigationInfo' ? 'config' : m)), realAuth },
        { main, shell, realAuth: realAuth.slice(1) },
        { main, shell, realAuth: [...realAuth, 'getIp'] },
        ...realAuth.map((auth) => ({
          main: main.map((m) => (m === auth ? 'showToast' : m)),
          shell: shell.map((m) => (m === 'showToast' ? auth : m)),
          realAuth
        }))
      ].map((fields) => ({ ...LOCAL_JSAPI_ROUTES, ...fields }))
    ]) {
      const result = await loadJsapiRoutes({ request: vi.fn().mockResolvedValue(reply) })
      expect(result.source).toBe('TypeScript')
      expect(result.routes).toBe(LOCAL_JSAPI_ROUTES)
      expect(createJsapiClassifier(reply)).toBe(classifyJsapi)
      for (const auth of realAuth) expect(classifyJsapi(auth)).toBe('main')
    }
  })

  if (process.env.LARTO_TEST_SIDECAR) {
    it('keeps using all real Rust routes after the sidecar exits', async () => {
      const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR })
      const request = vi.spyOn(client, 'request')
      try {
        const { source, routes } = await loadJsapiRoutes(client)
        expect(source).toBe('Rust')
        await client.close()
        checkRoutes(routes)
        expect(request).toHaveBeenCalledExactlyOnceWith('jsapi.routes', { navigation: true })
        const classify = createJsapiClassifier(routes)
        const calls = [{ route: 'auth', state: 'failed', current: true, errorCode: 99991691 }]
        const report = await readJsapiReport(calls, client)
        expect(report).toMatchObject({ source: 'TypeScript', auth: 1, hints: ['login'] })
        for (const method of routes.realAuth) expect(classify(method)).toBe('main')
        expect(request.mock.calls.map(([method]) => method)).toEqual([
          'jsapi.routes',
          'jsapi.analyze'
        ])
      } finally {
        await client.close()
      }
    })
  }
})
