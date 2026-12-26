import {
  LOCAL_CONNECTIVITY,
  LOCAL_LIMIT_PRESETS,
  isConnectivity,
  isCustomNetwork,
  networkLimitLabel
} from '../src/shared/network'
import { jsapiLogEntry } from '../src/shared/jsapi'
import { connectedWifi, JSAPI_MOCKS } from '../src/shared/jsapi-mocks'
import { JsapiTrace, traceObservations } from '../src/renderer/src/jsapi/trace'
import { expect, it, vi } from 'vitest'
import {
  loadConnectivity,
  loadLimitPresets,
  planCustomNetwork,
  loadNetworkProfiles,
  localNetworkProfiles,
  writeNetworkProfile
} from '../src/main/network-emulation'
import { RustSidecarClient } from '../src/main/rust-sidecar'
import { initialFields, parseLimits } from '../src/renderer/src/lib/network-limits'

it('loads editor defaults independently and rejects partial, extra and disabled limits', async () => {
  const copy = structuredClone(LOCAL_LIMIT_PRESETS)
  const request = vi.fn().mockResolvedValueOnce(copy)
  expect((await loadLimitPresets({ request })).presets).toBe(copy)
  expect(request).toHaveBeenCalledExactlyOnceWith('network.limit_presets', {})
  for (const invalid of [
    null,
    {},
    { ...copy, offline: copy.normal },
    { ...copy, normal: { ...copy.normal, downloadKbps: 0 } },
    { ...copy, '3g': { ...copy['3g'], urlPattern: '*' } }
  ]) {
    request.mockResolvedValueOnce(invalid)
    expect(await loadLimitPresets({ request })).toEqual({
      presets: LOCAL_LIMIT_PRESETS,
      source: 'TypeScript'
    })
  }
  request.mockRejectedValueOnce(new Error('missing'))
  expect((await loadLimitPresets({ request })).source).toBe('TypeScript')
  expect(initialFields(null, '4g', copy)).toEqual({
    profile: '4g',
    downloadKbps: '4000',
    uploadKbps: '2000',
    latencyMs: '100'
  })
})

it('uses one empty connectivity request and rejects inconsistent or private fields', async () => {
  const table = structuredClone(LOCAL_CONNECTIVITY)
  const request = vi.fn().mockResolvedValue(table)
  expect((await loadConnectivity({ request })).table).toBe(table)
  expect(request).toHaveBeenCalledExactlyOnceWith('network.connectivity', {})
  const fallback = { source: 'TypeScript', table: LOCAL_CONNECTIVITY }
  expect(await loadConnectivity()).toEqual(fallback)
  for (const row of [
    null,
    {},
    [],
    { ...table, extra: true },
    { ...table, offline: table.normal },
    { ...table, '4g': { ...table['4g'], wifi: 'connected' } },
    { ...table, '3g': { ...table['3g'], ssid: 'private' } }
  ]) {
    expect(isConnectivity(row)).toBe(false)
    expect(await loadConnectivity({ request: vi.fn().mockResolvedValue(row) })).toEqual(fallback)
  }
  expect(
    await loadConnectivity({ request: vi.fn().mockRejectedValue(new Error('timeout')) })
  ).toEqual(fallback)
})

if (process.env.LARTO_TEST_SIDECAR) {
  it('uses the native connectivity table after the process exits', async () => {
    const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR })
    const request = vi.spyOn(client, 'request')
    try {
      const state = await loadConnectivity(client)
      await client.close()
      expect(state).toEqual({ source: 'Rust', table: LOCAL_CONNECTIVITY })
      expect(request).toHaveBeenCalledExactlyOnceWith('network.connectivity', {})
    } finally {
      await client.close()
    }
  })
}

it('exposes SDK fields per device without altering the legacy Wi-Fi mock', () => {
  const { wifi } = JSAPI_MOCKS.getConnectedWifi({}) as { wifi: Record<string, unknown> }
  expect(connectedWifi('ios')).toEqual({ wifi, SSID: wifi.SSID, BSSID: wifi.BSSID })
  expect(connectedWifi('android')).toEqual({
    wifi,
    SSID: wifi.SSID,
    BSSID: wifi.BSSID,
    signalStrength: 51
  })
  expect(connectedWifi('pc')).toEqual({ wifi, SSID: wifi.SSID })
  expect(JSAPI_MOCKS['device.connection.getConnectedWifi']({})).toMatchObject({
    ssid: wifi.SSID,
    bssid: wifi.BSSID
  })
})

it('keeps the original profile for local diagnosis without storing contact or network details in MCP', () => {
  const trace = new JsapiTrace()
  trace.start('getConnectedWifi', 'shell', { ssid: 'private' }, '3g')
  expect(trace.read()[0].network).toBe('3g')
  expect(JSON.stringify(trace.read())).not.toContain('private')
  expect(traceObservations(trace.read())[0]).not.toHaveProperty('network')
  for (const method of [
    'getConnectedWifi',
    'device.connection.getConnectedWifi',
    'getWifiStatus',
    'makePhoneCall',
    'mailto',
    'onNetworkStatusChange',
    'offNetworkStatusChange'
  ]) {
    for (const handler of ['mock', 'shell'] as const) {
      const entry = {
        ts: 1,
        method,
        handler,
        ok: true,
        params: { private: true },
        result: { private: true }
      }
      expect(jsapiLogEntry(entry)).toMatchObject({ params: {}, result: {} })
      expect(JSON.stringify(jsapiLogEntry(entry))).not.toContain('private')
      const failure = jsapiLogEntry({
        ...entry,
        ok: false,
        result: { private: true, errorCode: 1506001 }
      })
      expect(failure.result).toEqual({ errorCode: 1506001 })
      expect(failure.params).toEqual({})
    }
  }
})

it('requests only the profile catalog and rejects drift as a unit', async () => {
  const profiles = structuredClone(localNetworkProfiles)
  const request = vi.fn().mockResolvedValue(profiles)
  const native = await loadNetworkProfiles({ request })
  expect(native.source).toBe('Rust')
  expect(native.profiles).toBe(profiles)
  expect(request).toHaveBeenCalledExactlyOnceWith('network.profiles', {})
  const fallback = { source: 'TypeScript', profiles: localNetworkProfiles }
  expect(await loadNetworkProfiles()).toEqual(fallback)
  for (const invalid of [
    null,
    {},
    { ...profiles, other: {} },
    { ...profiles, offline: { ...profiles.offline, offline: false } },
    { ...profiles, '3g': { ...profiles['3g'], downloadThroughput: 400000 } },
    { ...profiles, normal: { ...profiles.normal, urlPattern: '*' } }
  ])
    expect(await loadNetworkProfiles({ request: vi.fn().mockResolvedValue(invalid) })).toEqual(
      fallback
    )
  expect(
    await loadNetworkProfiles({ request: vi.fn().mockRejectedValue(new Error('unknown method')) })
  ).toEqual(fallback)
})

it('enables traffic constraints before the online event and releases all overrides on reset', async () => {
  const sent: string[] = []
  const sendCommand = vi.fn(async (method: string) => {
    sent.push(method)
  })
  await writeNetworkProfile({ sendCommand }, localNetworkProfiles, '3g', () => sent.push('profile'))
  expect(sent).toEqual([
    'Network.enable',
    'Network.emulateNetworkConditionsByRule',
    'profile',
    'Network.overrideNetworkState'
  ])
  expect(sendCommand).toHaveBeenNthCalledWith(2, 'Network.emulateNetworkConditionsByRule', {
    offline: false,
    matchedNetworkConditions: [
      {
        urlPattern: '',
        connectionType: 'cellular3g',
        latency: 400,
        downloadThroughput: 50000,
        uploadThroughput: 25000
      }
    ]
  })
  await writeNetworkProfile({ sendCommand }, localNetworkProfiles, 'normal')
  expect(sendCommand).toHaveBeenNthCalledWith(4, 'Network.emulateNetworkConditionsByRule', {
    offline: false,
    matchedNetworkConditions: []
  })
  expect(sendCommand).toHaveBeenLastCalledWith('Network.disable')
})

if (process.env.LARTO_TEST_SIDECAR) {
  it('loads all simulator network settings from a real sidecar', async () => {
    const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR })
    try {
      const { presets, source } = await loadLimitPresets(client)
      expect(source).toBe('Rust')
      expect(presets).toEqual(LOCAL_LIMIT_PRESETS)
      for (const profile of ['3g', '4g'] as const) {
        const plan = await planCustomNetwork({ profile, ...presets[profile] }, client)
        expect(plan.source).toBe('Rust')
        expect(plan.conditions).toEqual(localNetworkProfiles[profile])
      }
      expect(await loadNetworkProfiles(client)).toEqual({
        profiles: localNetworkProfiles,
        source: 'Rust'
      })
    } finally {
      await client.close()
    }
  })
}

const upload = { profile: 'normal', downloadKbps: 0, uploadKbps: 256, latencyMs: 100 } as const
const conditions = {
  offline: false,
  connectionType: 'wifi',
  latency: 100,
  downloadThroughput: -1,
  uploadThroughput: 32000
}

it('keeps a blank direction unlimited and rejects ambiguous units or out-of-range edits', () => {
  const fields = initialFields(upload, 'offline')
  expect(initialFields(upload, '4g')).toMatchObject({ profile: '4g', uploadKbps: '256' })
  expect(initialFields({ ...upload, profile: '3g' }, 'normal').profile).toBe('normal')
  expect(fields.downloadKbps).toBe('')
  expect(parseLimits(fields)).toEqual(upload)
  expect(networkLimitLabel(upload)).toBe('Wi-Fi · ↓ ∞ · ↑ 256 Kbps · 100 ms')
  for (const value of ['0', ' 4', '1.1', '4g', '-20', '1e3', '1000001'])
    expect(parseLimits({ ...fields, uploadKbps: value })).toBe('limits.rateError')
  for (const value of ['60001', '-40', '0.2', 'undefined'])
    expect(parseLimits({ ...fields, latencyMs: value })).toBe('limits.delayError')
  expect(parseLimits({ ...fields, uploadKbps: '', latencyMs: '0' })).toBe('limits.empty')
  expect(parseLimits({ ...fields, uploadKbps: '', latencyMs: '60000' })).toMatchObject({
    uploadKbps: 0,
    latencyMs: 60000
  })
  for (const profile of ['normal', '4g', '3g', 'offline'] as const) {
    const values = parseLimits(initialFields(null, profile))
    expect(isCustomNetwork(values)).toBe(true)
    expect(values).toMatchObject({ profile: profile === 'offline' ? 'normal' : profile })
  }
})

it('validates the plan and never accepts URLs, extra commands or a disabled network from the sidecar', async () => {
  const request = vi.fn().mockResolvedValueOnce(conditions)
  expect(await planCustomNetwork(upload, { request })).toEqual({
    custom: upload,
    conditions,
    source: 'Rust'
  })
  expect(request).toHaveBeenCalledExactlyOnceWith('network.custom', upload)
  const fallback = await planCustomNetwork(upload)
  expect(fallback).toEqual({ custom: upload, conditions, source: 'TypeScript' })
  for (const wrong of [
    null,
    [],
    { ...conditions, urlPattern: '*' },
    { ...conditions, offline: true },
    { ...conditions, downloadThroughput: 0 },
    { ...conditions, connectionType: 'cellular4g' }
  ]) {
    request.mockResolvedValueOnce(wrong)
    expect(await planCustomNetwork(upload, { request })).toEqual(fallback)
  }
  request.mockRejectedValueOnce(new Error('timeout'))
  expect(await planCustomNetwork(upload, { request })).toEqual(fallback)
  request.mockClear()
  for (const invalid of [
    { ...upload, extra: '' },
    { ...upload, latencyMs: NaN },
    { ...upload, uploadKbps: Infinity },
    { ...upload, downloadKbps: 0.2 }
  ]) {
    await expect(planCustomNetwork(invalid, { request })).rejects.toThrow()
  }
  expect(request).not.toHaveBeenCalled()
  const sendCommand = vi.fn().mockResolvedValue({})
  await writeNetworkProfile({ sendCommand }, localNetworkProfiles, 'normal', undefined, fallback)
  expect(sendCommand).toHaveBeenCalledTimes(3)
  expect(sendCommand).toHaveBeenNthCalledWith(2, 'Network.emulateNetworkConditionsByRule', {
    offline: false,
    matchedNetworkConditions: [
      {
        urlPattern: '',
        connectionType: 'wifi',
        latency: 100,
        downloadThroughput: -1,
        uploadThroughput: 32000
      }
    ]
  })
  expect(sendCommand).toHaveBeenLastCalledWith('Network.overrideNetworkState', conditions)
  const trace = new JsapiTrace()
  trace.start('getNetworkType', 'mock', {}, 'normal', upload)
  expect(trace.read()[0].limits).toEqual(upload)
  expect(traceObservations(trace.read())[0]).not.toHaveProperty('limits')
})
if (process.env.LARTO_TEST_SIDECAR)
  it('checks Rust traffic plans and byte rates with the Chromium fallback', async () => {
    const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR! })
    try {
      for (const profile of ['normal', '3g', '4g'] as const) {
        for (const rates of [
          upload,
          { downloadKbps: 1000000, uploadKbps: 1, latencyMs: 60000 },
          { downloadKbps: 0, uploadKbps: 0, latencyMs: 1 }
        ]) {
          const custom = { ...rates, profile }
          expect(await planCustomNetwork(custom, client)).toEqual({
            ...(await planCustomNetwork(custom)),
            source: 'Rust'
          })
        }
      }
    } finally {
      await client.close()
    }
  })
