import { create } from 'zustand'
import { DEFAULT_BRIGHTNESS, type BacklightProfile } from '@shared/backlight'
import type { DevicePlatform } from '@shared/devices'
import { JSAPI_ERROR, jsapiFail, okMsg } from '@shared/jsapi'

interface BacklightState {
  enabled: boolean
  /** The developer's setting, restored when an Android page ends. */
  baseline: number
  value: number
  keepScreenOn: boolean
  idle: 'awake' | 'sleeping' | 'held'
}

const defaults: BacklightState = {
  enabled: false,
  baseline: DEFAULT_BRIGHTNESS,
  value: DEFAULT_BRIGHTNESS,
  keepScreenOn: false,
  idle: 'awake'
}
export const useBacklight = create<BacklightState>(() => defaults)

export function resetBacklight(enabled = false) {
  useBacklight.setState({ ...defaults, enabled })
}

export function endScreenPage(profile: BacklightProfile, platform: DevicePlatform) {
  const state = useBacklight.getState()
  if (!state.enabled) return
  useBacklight.setState({
    keepScreenOn: false,
    idle: 'awake',
    value: profile.retainOnNavigation.includes(platform) ? state.value : state.baseline
  })
}

export function setBaseline(value: number) {
  if (Number.isFinite(value) && value >= 0 && value <= 1)
    useBacklight.setState({ baseline: value, value, idle: 'awake' })
}

export function simulateIdle() {
  const { enabled, keepScreenOn, idle } = useBacklight.getState()
  if (enabled)
    useBacklight.setState({
      idle: idle === 'sleeping' ? 'awake' : keepScreenOn ? 'held' : 'sleeping'
    })
}

// Synchronous so a get immediately following a set sees the write even before
// either callback runs. This never changes display hardware or power settings.
export function screenCall(method: string, params: Record<string, unknown>) {
  const invalid = (reason: string) => ({
    ok: false,
    data: {
      ...jsapiFail(method, JSAPI_ERROR.INVALID_PARAM, reason),
      errno: JSAPI_ERROR.INVALID_PARAM
    }
  })
  const success = (fields: Record<string, unknown> = {}) => ({
    ok: true,
    data: { errMsg: okMsg(method), ...fields }
  })
  switch (method) {
    case 'getScreenBrightness':
      return success({ value: useBacklight.getState().value })
    case 'setScreenBrightness': {
      const { value } = params
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1)
        return invalid('value must be a number between 0 and 1')
      useBacklight.setState({ value })
      return success()
    }
    case 'setKeepScreenOn': {
      const { keepScreenOn = true } = params
      if (typeof keepScreenOn !== 'boolean') return invalid('keepScreenOn must be a boolean')
      const { idle } = useBacklight.getState()
      useBacklight.setState({
        keepScreenOn,
        idle: !keepScreenOn && idle === 'sleeping' ? 'sleeping' : 'awake'
      })
      return success()
    }
    default:
      return invalid('Unknown screen method')
  }
}
