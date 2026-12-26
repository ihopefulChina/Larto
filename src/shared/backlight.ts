import type { DevicePlatform } from './devices'

export const BACKLIGHT_METHODS = new Set([
  'getScreenBrightness',
  'setScreenBrightness',
  'setKeepScreenOn'
])
export const DEFAULT_BRIGHTNESS = 0.8
export interface BacklightProfile {
  /** CSS sRGB channel gain in thousandths for each whole percentage point. */
  gains: number[]
  retainOnNavigation: DevicePlatform[]
}

export const LOCAL_BACKLIGHT: BacklightProfile = {
  gains: Array.from({ length: 101 }, (_, percent) =>
    Math.round(1000 * (1.055 * (0.02 + (0.98 * percent) / 100) ** (1 / 2.4) - 0.055))
  ),
  retainOnNavigation: ['ios']
}

export function isBacklightProfile(value: unknown): value is BacklightProfile {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 2) return false
  const { gains, retainOnNavigation } = value as Partial<BacklightProfile>
  return (
    Array.isArray(gains) &&
    gains.length === LOCAL_BACKLIGHT.gains.length &&
    LOCAL_BACKLIGHT.gains.every((n, i) => gains[i] === n) &&
    Array.isArray(retainOnNavigation) &&
    retainOnNavigation.length === 1 &&
    retainOnNavigation[0] === 'ios'
  )
}
