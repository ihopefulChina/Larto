import { afterEach, expect, it, vi } from 'vitest'
import { loadAccelerometer } from '../src/main/jsapi-routes'
import { RustSidecarClient } from '../src/main/rust-sidecar'
import {
  accelerometerCommand,
  isAccelerometerProfile,
  LOCAL_ACCELEROMETER as profile
} from '../src/shared/accelerometer'
import {
  createAccelerometer,
  resting,
  setAcceleration,
  useAccelerometer
} from '../src/renderer/src/jsapi/accelerometer'
import { JsapiTrace, traceObservations } from '../src/renderer/src/jsapi/trace'

afterEach(() => {
  vi.useRealTimers()
  useAccelerometer.setState(useAccelerometer.getInitialState())
})

it('validates all samples and falls back independently for missing, invalid or timed-out profiles', async () => {
  const local = await loadAccelerometer()
  expect(local).toEqual({ source: 'TypeScript', profile })
  for (const value of [
    null,
    {},
    { ...profile, extra: 1 },
    { ...profile, intervalMs: 0 },
    { ...profile, tilt: [] },
    { ...profile, tilt: profile.tilt.with(11, [0, -999]) },
    { ...profile, tilt: profile.tilt.with(0, [0, -1000, 1]) },
    { ...profile, tilt: profile.tilt.with(38, null) },
    { ...profile, shake: profile.shake.with(3, NaN) },
    { ...profile, shake: profile.shake.slice(1) }
  ]) {
    expect(isAccelerometerProfile(value)).toBe(false)
    const request = vi.fn().mockResolvedValue(value)
    expect(await loadAccelerometer({ request })).toEqual(local)
    expect(request).toHaveBeenCalledExactlyOnceWith('devices.accelerometer', {})
  }
  expect(
    await loadAccelerometer({ request: vi.fn().mockRejectedValue(new Error('timeout')) })
  ).toEqual(local)
  expect(
    await loadAccelerometer({ request: vi.fn().mockResolvedValue(structuredClone(profile)) })
  ).toEqual({ ...local, source: 'Rust' })
})

if (process.env.LARTO_TEST_SIDECAR) {
  it('uses only one empty request to load Rust accelerometer motion', async () => {
    const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR })
    try {
      const request = vi.spyOn(client, 'request')
      expect(await loadAccelerometer(client)).toEqual({ source: 'Rust', profile })
      expect(request).toHaveBeenCalledExactlyOnceWith('devices.accelerometer', {})
    } finally {
      await client.close()
    }
  })
}

it('distinguishes SDK boolean commands from direct legacy methods and keeps the data out of tracing', () => {
  const log = new JsapiTrace()
  for (const enable of [true, false]) {
    const params = { enable, private: 'sentinel' }
    const expected = enable ? 'start' : 'stop'
    expect(accelerometerCommand(expected + 'Accelerometer', {})).toBe(expected)
    expect(accelerometerCommand('enableAccelerometer', params)).toBe(expected)
    log.start('enableAccelerometer', 'shell', params)
    expect(log.read().at(-1)?.acceleration).toBe(expected)
  }
  for (const enable of ['true', 0, null, undefined, {}])
    expect(accelerometerCommand('enableAccelerometer', { enable })).toBeUndefined()
  expect(JSON.stringify(log.read())).not.toContain('sentinel')
  expect(JSON.stringify(traceObservations(log.read()))).not.toMatch(/accel|enable|start|stop/i)
})

function session() {
  vi.useFakeTimers()
  const send = vi.fn()
  const clock = createAccelerometer(profile, send)
  return {
    clock,
    send,
    state: useAccelerometer.getState,
    step: (n = 1) => vi.advanceTimersByTime(n * profile.intervalMs)
  }
}
it('arms before enable, uses a single clock, delivers only named events and releases the document', () => {
  const { clock, send, step, state } = session()
  clock.start('first')
  step()
  expect(send).not.toHaveBeenCalled()
  useAccelerometer.setState({ enabled: true })
  clock.start('first')
  clock.start('wrong')
  expect(vi.getTimerCount()).toBe(1)
  expect(send).not.toHaveBeenCalled()
  step()
  expect(send).toHaveBeenCalledExactlyOnceWith({
    kind: 'accelerometer',
    documentId: 'first',
    name: 'onAccelerometerChange',
    data: resting
  })
  clock.stop()
  expect(vi.getTimerCount()).toBe(0)
  expect(state().history).toEqual([])
  clock.visibility(true)
  clock.start('second')
  expect(state().state).toBe('paused')
  step(3)
  clock.visibility(false)
  step()
  expect(send).toHaveBeenCalledTimes(2)
  expect(send.mock.calls.at(-1)?.[0].documentId).toBe('second')
  clock.dispose()
  useAccelerometer.setState({ enabled: false })
  useAccelerometer.setState({ enabled: true })
  expect(vi.getTimerCount()).toBe(0)
})

it('tilts around the Y axis with unit gravity and settles at the latest manual reading', () => {
  const { clock, send, state, step } = session()
  clock.start('first')
  useAccelerometer.setState({ enabled: true, motion: 'tilt' })
  step(41)
  const values = send.mock.calls.map(([event]) => event.data)
  expect(values[0]).toEqual(values[40])
  expect(values[10]).toEqual({ x: 0.866, y: 0, z: -0.5 })
  expect(values[30]).toEqual({ x: -0.866, y: 0, z: -0.5 })
  for (const { x, y, z } of values) expect(Math.abs(Math.hypot(x, y, z) - 1)).toBeLessThan(0.001)
  const fixed = { x: -0.51, y: 0.7, z: 1 }
  setAcceleration(fixed)
  for (const x of [Infinity, NaN, -2.01, 2.001]) setAcceleration({ ...fixed, x })
  step(30)
  expect(state().history).toEqual(Array(30).fill(fixed))
  expect(state().motion).toBe('manual')
  const previous = state()
  step(8)
  expect(send).toHaveBeenCalledTimes(79)
  expect(state()).toBe(previous)
  clock.dispose()
})

it('shakes once from the chosen pose and cancels the remaining pulse on pause, disable or stop', () => {
  const { clock, state, step, send } = session()
  clock.start('first')
  const pose = { x: 0, y: -1, z: 0 }
  setAcceleration(pose)
  useAccelerometer.setState({ enabled: true, motion: 'shake' })
  step(13)
  expect(send.mock.calls.map(([event]) => event.data.x)).toEqual([
    ...profile.shake.map((x) => x / 1000),
    0
  ])
  expect(state()).toMatchObject({ motion: 'manual', sample: pose })
  for (const interrupt of ['hide', 'disable', 'stop']) {
    useAccelerometer.setState({ motion: 'shake' })
    step()
    expect(state().sample.x).toBe(1.8)
    if (interrupt === 'hide') clock.visibility(true)
    else if (interrupt === 'stop') clock.stop()
    else useAccelerometer.setState({ enabled: false })
    expect(state()).toMatchObject({ motion: 'manual', sample: pose })
    const count = send.mock.calls.length
    step(20)
    expect(send).toHaveBeenCalledTimes(count)
    clock.visibility(false)
    clock.start('first')
    useAccelerometer.setState({ enabled: true })
    step()
    expect(send.mock.calls.at(-1)?.[0].data).toEqual(pose)
  }
  clock.dispose()
})
