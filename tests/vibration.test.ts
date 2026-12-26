import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { LOCAL_FEEDBACK } from '../src/shared/feedback'
import { JsapiTrace, traceObservations } from '../src/renderer/src/jsapi/trace'
import {
  describeVibration,
  showVibration,
  vibrationVisibility,
  useVibration
} from '../src/renderer/src/jsapi/vibration'

const policy = LOCAL_FEEDBACK.vibration
const active = () => useVibration.getState().signal

beforeEach(() => {
  vi.useFakeTimers()
  vibrationVisibility(true)
})
afterEach(() => {
  vibrationVisibility(false)
  vi.useRealTimers()
})

it('supports only the three fixed mobile calls and never interprets guest input as a timer', () => {
  const trace = new JsapiTrace()
  for (const [method, pattern] of Object.entries(policy.patterns)) {
    for (const platform of ['ios', 'android'] as const) {
      const notice = describeVibration(policy, method, platform, true)
      expect(notice).toEqual({ ...pattern, state: 'shown' })
      const id = trace.start(method, 'mock', { duration: 'private' }, undefined, undefined, notice)
      trace.finish(id, true, null)
    }
    expect(describeVibration(policy, method, 'pc', true)?.state).toBe('pc')
    expect(describeVibration(policy, method, 'android', false)?.state).toBe('background')
  }
  expect(JSON.stringify(trace.read())).not.toContain('private')
  expect(traceObservations(trace.read())).toEqual(
    Array(6).fill({ route: 'fixed', current: true, state: 'ok', errorCode: null })
  )
  for (const method of [
    '__proto__',
    'constructor',
    'vibrate',
    'vibrateShort.extra',
    'config',
    'requestAuthCode',
    'requestAccess'
  ])
    expect(describeVibration(policy, method, 'ios', true)).toBeUndefined()
})

it('keeps the latest signal visible for its full lifetime without queuing a burst or counting replays', () => {
  const { vibrateShort: short, vibrateLong: long } = policy.patterns
  showVibration(policy, short)
  vi.advanceTimersByTime(1500)
  showVibration(policy, short)
  vi.advanceTimersByTime(100)
  expect(active()).toMatchObject({ count: 2, pattern: short })
  showVibration(policy, long)
  expect(active()).toMatchObject({ count: 1, pattern: long })
  showVibration(policy, long, true)
  expect(active()).toMatchObject({ count: 1, replay: true })
  for (let i = 0; i < 12; i++) showVibration(policy, long)
  expect(vi.getTimerCount()).toBe(1)
  vi.advanceTimersByTime(1599)
  expect(active()).toMatchObject({ count: 12, replay: false })
  vi.advanceTimersByTime(1)
  expect(active()).toBeNull()
})

it('clears active and stale feedback on visibility loss, never replays on return', () => {
  showVibration(policy, policy.patterns.vibrateLong)
  vibrationVisibility(false)
  expect(active()).toBeNull()
  expect(vi.getTimerCount()).toBe(0)
  expect(describeVibration(policy, 'vibrateShort', 'ios', true)?.state).toBe('background')
  showVibration(policy, policy.patterns.vibrateShort, true)
  vibrationVisibility(true)
  expect(active()).toBeNull()
})
