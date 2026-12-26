import type { Settings } from './settings'

export type LocationMode = 'native' | 'point' | 'unavailable' | 'releasing'
export interface LocationStatus {
  state: LocationMode | 'applying' | 'failed'
  source: 'Rust' | 'TypeScript'
}
export type LocationPreferences = Pick<Settings, 'mockLocation' | 'syncBrowserLocation'>
export const DEFAULT_ACCURACY = 65

export function locationPoint({
  latitude,
  longitude,
  accuracy
}: NonNullable<Settings['mockLocation']>) {
  return { latitude, longitude, accuracy: accuracy ?? DEFAULT_ACCURACY }
}

/** One-shot and continuing JSAPI responses must use the same fix. */
export function locationPayload(settings: LocationPreferences, method: string) {
  const loc = settings.mockLocation
  if (!loc) return null
  const point = locationPoint(loc)
  const time = Date.now()
  return {
    ...point,
    time,
    // Only the explicit WGS84 mode establishes the coordinate system.
    // Keep the old bridge and existing JSAPI-only projects unchanged.
    ...(settings.syncBrowserLocation &&
      method === 'getLocation' && {
        type: 'wgs84',
        horizontalAccuracy: point.accuracy,
        timestamp: time
      }),
    netType: 'wifi',
    operatorType: 'unknown'
  }
}

export type UpdateState = 'idle' | 'active' | 'paused'
export type UpdateEvent =
  'start' | 'startHidden' | 'show' | 'hide' | 'move' | 'tick' | 'clear' | 'stop'
type Action = 'ignore' | 'pause' | 'publish' | 'unavailable' | 'end'
export type UpdatePolicy = Record<UpdateState, Record<UpdateEvent, Action>> & { intervalMs: number }

export const LOCAL_UPDATES: UpdatePolicy = {
  intervalMs: 5000,
  idle: {
    start: 'publish',
    startHidden: 'pause',
    show: 'ignore',
    hide: 'ignore',
    move: 'ignore',
    tick: 'ignore',
    clear: 'ignore',
    stop: 'ignore'
  },
  active: {
    start: 'ignore',
    startHidden: 'ignore',
    show: 'ignore',
    hide: 'pause',
    move: 'publish',
    tick: 'publish',
    clear: 'unavailable',
    stop: 'end'
  },
  paused: {
    start: 'ignore',
    startHidden: 'ignore',
    show: 'publish',
    hide: 'ignore',
    move: 'ignore',
    tick: 'ignore',
    clear: 'end',
    stop: 'end'
  }
}

export function isUpdatePolicy(value: unknown): value is UpdatePolicy {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const rules = value as UpdatePolicy
  return (
    Object.keys(value).length === 4 &&
    Object.hasOwn(value, 'intervalMs') &&
    rules.intervalMs === LOCAL_UPDATES.intervalMs &&
    (['idle', 'active', 'paused'] as const).every((state) => {
      const row = rules[state]
      const expected = LOCAL_UPDATES[state]
      return (
        Object.hasOwn(value, state) &&
        !!row &&
        typeof row === 'object' &&
        !Array.isArray(row) &&
        Object.keys(row).length === Object.keys(expected).length &&
        Object.entries(expected).every(
          ([key, action]) => Object.hasOwn(row, key) && row[key as UpdateEvent] === action
        )
      )
    })
  )
}

export const locationUnavailable = {
  errno: 1700004,
  errString: 'Unable to access location'
} as const

export function locationChange(loc: NonNullable<Settings['mockLocation']>) {
  const point = locationPoint(loc)
  return {
    ...point,
    type: 'wgs84',
    timestamp: Date.now(),
    horizontalAccuracy: point.accuracy,
    verticalAccuracy: 0
  }
}
