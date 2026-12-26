import { afterEach, expect, it, vi } from 'vitest'
import { loadCompass } from '../src/main/jsapi-routes'
import { RustSidecarClient } from '../src/main/rust-sidecar'
import { classifyJsapi, jsapiLogEntry } from '../src/shared/jsapi'
import { LOCAL_COMPASS, heading, isCompassProfile } from '../src/shared/compass'
import { createCompass, setHeading, useCompass } from '../src/renderer/src/jsapi/compass'

afterEach(() => {
  vi.useRealTimers()
  useCompass.setState(useCompass.getInitialState())
})

it('uses only a complete compass motion profile and never sends page data', async () => {
  const local = await loadCompass()
  expect(local).toEqual({ source: 'TypeScript', profile: LOCAL_COMPASS })
  for (const value of [
    undefined,
    {},
    null,
    { ...LOCAL_COMPASS, extra: true },
    { ...LOCAL_COMPASS, intervalMs: 0 },
    { ...LOCAL_COMPASS, turn: [0] },
    { ...LOCAL_COMPASS, sweep: [...LOCAL_COMPASS.sweep].reverse() }
  ]) {
    const request = vi.fn().mockResolvedValue(value)
    expect(isCompassProfile(value)).toBe(false)
    expect(await loadCompass({ request })).toEqual(local)
    expect(request).toHaveBeenCalledExactlyOnceWith('devices.compass', {})
  }
  expect(await loadCompass({ request: vi.fn().mockRejectedValue(new Error('timeout')) })).toEqual(
    local
  )
  expect(
    await loadCompass({ request: vi.fn().mockResolvedValue(structuredClone(LOCAL_COMPASS)) })
  ).toEqual({ ...local, source: 'Rust' })
})

if (process.env.LARTO_TEST_SIDECAR) {
  it('loads the Rust rotation and sweep samples once', async () => {
    const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR! })
    try {
      const request = vi.spyOn(client, 'request')
      expect(await loadCompass(client)).toEqual({ profile: LOCAL_COMPASS, source: 'Rust' })
      expect(request).toHaveBeenCalledExactlyOnceWith('devices.compass', {})
    } finally {
      await client.close()
    }
  })
}

it('preserves default responses, authentication and redaction in both modes', () => {
  for (const enabled of [true, false]) {
    for (const method of ['startCompass', 'stopCompass']) {
      const handler = classifyJsapi(method, 'offline', true, true, enabled)
      expect(handler).toBe(enabled ? 'shell' : 'mock')
      const entry = {
        ts: 1,
        method,
        handler,
        ok: true,
        params: { secret: 'x' },
        result: { direction: 42 }
      }
      expect(jsapiLogEntry(jsapiLogEntry(entry))).toEqual({ ...entry, params: {}, result: {} })
    }
    for (const m of ['config', 'requestAccess', 'requestAuthCode'])
      expect(classifyJsapi(m, 'offline', true, true, enabled)).toBe('main')
  }
})

it('observes an implicit start, toggles without reload, and samples once per tick', () => {
  vi.useFakeTimers()
  const send = vi.fn()
  const compass = createCompass(LOCAL_COMPASS, send)
  compass.start('first')
  vi.advanceTimersByTime(500)
  expect(send).not.toHaveBeenCalled()
  useCompass.setState({ enabled: true })
  compass.start('first')
  compass.start('other')
  setHeading(450.4)
  vi.advanceTimersByTime(199)
  expect(send).not.toHaveBeenCalled()
  vi.advanceTimersByTime(801)
  expect(send).toHaveBeenCalledTimes(5)
  expect(send).toHaveBeenLastCalledWith({
    kind: 'compass',
    documentId: 'first',
    name: 'onCompassChange',
    data: { direction: 90.4 }
  })
  useCompass.setState({ enabled: false })
  expect(vi.getTimerCount()).toBe(0)
  compass.stop()
  useCompass.setState({ enabled: true })
  vi.advanceTimersByTime(500)
  expect(send).toHaveBeenCalledTimes(5)
  compass.dispose()
})

it('pauses in the background, resumes at the latest direction and retires the old document', () => {
  vi.useFakeTimers()
  const send = vi.fn()
  const compass = createCompass(LOCAL_COMPASS, send)
  useCompass.setState({ enabled: true })
  compass.visibility(true)
  compass.start('old')
  expect(useCompass.getState().state).toBe('paused')
  setHeading(45)
  setHeading(-0.1)
  compass.visibility(false)
  vi.advanceTimersByTime(200)
  compass.visibility(true)
  vi.advanceTimersByTime(4000)
  setHeading(51.7)
  compass.visibility(false)
  vi.advanceTimersByTime(200)
  compass.stop()
  compass.start('new')
  setHeading(360)
  vi.advanceTimersByTime(200)
  compass.dispose()
  vi.advanceTimersByTime(500)
  expect(send.mock.calls.map(([msg]) => [msg.documentId, msg.data.direction])).toEqual([
    ['old', 359.9],
    ['old', 51.7],
    ['new', 0]
  ])
  expect(vi.getTimerCount()).toBe(0)
})

it('crosses north in both directions without drift, then returns to manual input', () => {
  vi.useFakeTimers()
  const samples: number[] = []
  const compass = createCompass(LOCAL_COMPASS, (msg) => samples.push(msg.data.direction))
  setHeading(354.5)
  useCompass.setState({ enabled: true, motion: 'turn' })
  compass.start('first')
  vi.advanceTimersByTime(12200)
  expect(samples.slice(0, 2)).toEqual([354.5, 0.5])
  expect(samples.at(-1)).toBe(354.5)
  useCompass.setState({ motion: 'sweep' })
  vi.advanceTimersByTime(8200)
  expect([61, 71, 81, 91, 101].map((n) => samples[n])).toEqual([354.5, 39.5, 354.5, 309.5, 354.5])
  setHeading(22.3)
  setHeading(Infinity)
  expect(heading(-360)).toBe(0)
  vi.advanceTimersByTime(400)
  expect(samples.slice(-2)).toEqual([22.3, 22.3])
  compass.dispose()
})
