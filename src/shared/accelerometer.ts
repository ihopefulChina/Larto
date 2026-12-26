// The public SDK maps both calls to enableAccelerometer. Older bridge
// clients can also invoke the two method names directly.
export const ACCELEROMETER_METHODS = new Set(['startAccelerometer', 'stopAccelerometer'])
export function isAccelerometer(method: string) {
  return method === 'enableAccelerometer' || ACCELEROMETER_METHODS.has(method)
}

export function accelerometerCommand(method: string, params: Record<string, unknown>) {
  if (method === 'startAccelerometer') return 'start'
  if (method === 'stopAccelerometer') return 'stop'
  if (method === 'enableAccelerometer' && typeof params.enable === 'boolean')
    return params.enable ? 'start' : 'stop'
  return undefined
}

export type Acceleration = { x: number; y: number; z: number }
export interface AccelerometerProfile {
  intervalMs: number
  /** Milligravity units. Pairs are X/Z during a roll around Y. */
  tilt: [number, number][]
  shake: number[]
}

export const LOCAL_ACCELEROMETER: AccelerometerProfile = {
  intervalMs: 100,
  tilt: Array.from({ length: 40 }, (_, i) => {
    const roll = (Math.PI / 3) * Math.sin((2 * Math.PI * i) / 40)
    return [Math.round(1000 * Math.sin(roll)) || 0, Math.round(-1000 * Math.cos(roll))]
  }),
  shake: [1800, 1250, 600].flatMap((peak) => [peak, 0, -peak, 0])
}

export function isAccelerometerProfile(value: unknown): value is AccelerometerProfile {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 3) return false
  const { intervalMs, tilt, shake } = value as Partial<AccelerometerProfile>
  const expected = LOCAL_ACCELEROMETER
  return (
    intervalMs === expected.intervalMs &&
    Array.isArray(tilt) &&
    tilt.length === expected.tilt.length &&
    expected.tilt.every(([x, z], i) => {
      const pair = tilt[i]
      return Array.isArray(pair) && pair.length === 2 && pair[0] === x && pair[1] === z
    }) &&
    Array.isArray(shake) &&
    shake.length === expected.shake.length &&
    expected.shake.every((n, i) => shake[i] === n)
  )
}
