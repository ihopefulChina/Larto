import { isDeepStrictEqual } from 'node:util'
import { DEVICES, ZOOM_LEVELS, findDevice, type DeviceSpec } from '@shared/devices'
import { autoSimulatorColumnWidth, DEVTOOLS_COLUMN_MIN_W } from '@shared/ide-split'
import type { RustSidecarClient } from './rust-sidecar'

/** Content dimensions in CSS pixels, before native borders or display limits. */
export const DEFAULT_WINDOW = { width: 1180, height: 845, minWidth: 909, minHeight: 640 }
type WindowSize = Readonly<typeof DEFAULT_WINDOW>
type WindowSizes = Record<string, Record<number, WindowSize>>
export type WindowSizer = (device: DeviceSpec, zoom: number) => WindowSize

export const localWindowSize: WindowSizer = (device, zoom) => {
  if (device.platform === 'pc') return DEFAULT_WINDOW
  return {
    width: Math.max(
      DEFAULT_WINDOW.width,
      autoSimulatorColumnWidth(device, zoom) + DEVTOOLS_COLUMN_MIN_W
    ),
    // Title bar and simulator padding above and below the device.
    height: Math.max(
      DEFAULT_WINDOW.minHeight,
      40 + 20 + 20 + Math.ceil(device.height * (zoom / 100))
    ),
    minWidth: Math.max(DEFAULT_WINDOW.minWidth, device.width + 70 + 387 + 100),
    minHeight: DEFAULT_WINDOW.minHeight
  }
}

function localSizes(): WindowSizes {
  return Object.fromEntries(
    DEVICES.map((device) => [
      device.id,
      Object.fromEntries(ZOOM_LEVELS.map((zoom) => [zoom, localWindowSize(device, zoom)]))
    ])
  )
}

/** One startup request. Window creation and subsequent zoom/device events stay synchronous. */
export async function loadWindowSizes(
  client?: Pick<RustSidecarClient, 'request'>
): Promise<{ source: 'Rust' | 'TypeScript'; sizeFor: WindowSizer }> {
  if (client) {
    try {
      const sizes = await client.request<WindowSizes>('window.sizes', {})
      if (isDeepStrictEqual(sizes, localSizes())) {
        return {
          source: 'Rust',
          sizeFor(device, zoom) {
            // Saved zoom can be any integer. Never coerce it or a custom device to a preset.
            const preset = findDevice(device.id)
            const size = sizes[device.id]?.[zoom]
            if (
              size &&
              preset.id === device.id &&
              preset.platform === device.platform &&
              preset.width === device.width &&
              preset.height === device.height
            )
              return size
            return localWindowSize(device, zoom)
          }
        }
      }
    } catch {
      // Missing binary/method, timeout or process exit. Device profiles are independent.
    }
  }
  return { source: 'TypeScript', sizeFor: localWindowSize }
}
