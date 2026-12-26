/** Synthetic H5 compass. There is no access to machine sensors. */
export const COMPASS_METHODS = new Set(['startCompass', 'stopCompass'])
export type CompassMotion = 'fixed' | 'turn' | 'sweep'
export interface CompassProfile {
  intervalMs: number
  /** Relative headings in tenths of a degree. */
  turn: number[]
  sweep: number[]
}
export const LOCAL_COMPASS: CompassProfile = {
  intervalMs: 200,
  turn: Array.from({ length: 60 }, (_, i) => i * 60),
  sweep: Array.from(
    { length: 40 },
    (_, i) => Math.round(450 * Math.sin((2 * Math.PI * i) / 40)) || 0
  )
}

export function isCompassProfile(value: unknown): value is CompassProfile {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 3) return false
  const profile = value as Partial<CompassProfile>
  return (
    profile.intervalMs === LOCAL_COMPASS.intervalMs &&
    (['turn', 'sweep'] as const).every((key) => {
      const samples = profile[key]
      return (
        Array.isArray(samples) &&
        samples.length === LOCAL_COMPASS[key].length &&
        LOCAL_COMPASS[key].every((n, i) => samples[i] === n)
      )
    })
  )
}

export function heading(degrees: number, offset = 0) {
  return ((((Math.round(degrees * 10) + offset) % 3600) + 3600) % 3600) / 10
}
