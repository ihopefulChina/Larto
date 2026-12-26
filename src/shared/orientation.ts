import { deviceMenuGroup, type DeviceSpec } from './devices'

export const ORIENTATION_METHODS = new Set([
  'device.screen.lockViewOrientation',
  'device.screen.unlockViewOrientation'
])
export function supportsOrientationLock(device: DeviceSpec) {
  const group = deviceMenuGroup(device)
  return group === 'iphone' || group === 'android'
}
export type SdkDirection = 'portrait' | 'clockwise' | 'counterclockwise'
export function readSdkDirection(params: Record<string, unknown>): SdkDirection | undefined {
  if (
    typeof params.toHorizontal !== 'boolean' ||
    (params.clockwise !== undefined && typeof params.clockwise !== 'boolean')
  )
    return
  if (!params.toHorizontal) return 'portrait'
  return params.clockwise === false ? 'counterclockwise' : 'clockwise'
}

export type Orientation = 'portrait' | 'landscape' | 'default'
export function readOrientation(value: unknown): Orientation | null {
  return value === 'portrait' || value === 'landscape' || value === 'default' ? value : null
}

/** Read only the two URL levels. The first committed document owns view-meta. */
export function webMeta(url: string) {
  try {
    const raw = new URL(url).searchParams.get('lk_meta')
    if (raw) {
      const meta = JSON.parse(raw)
      return {
        page: meta?.['page-meta'] as Record<string, unknown> | undefined,
        view: meta?.['view-meta'] as Record<string, unknown> | undefined
      }
    }
  } catch {
    // Malformed URL or metadata has no effect.
  }
  return {}
}

export type Display = {
  deviceId: string
  landscape: boolean
  locked: boolean
  angle: 0 | 90 | 270
  supportsLock: boolean
  source: 'sdk' | 'tag' | 'page' | 'view' | 'system'
  hint: Orientation | null
  sideInset: number
  width: number
  height: number
}
export type OrientationCommand =
  | { kind: 'rotate'; deviceId: string }
  | { kind: 'sdk'; value: SdkDirection | null; documentId: string; deviceId: string }
  | { kind: 'tag'; value: Orientation | null; documentId: string }
  | { kind: 'reset' }
