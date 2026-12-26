import type { Rect } from '@shared/ipc'
import { localToolbarPlan, type ToolbarAction } from '@shared/toolbar'
import { isFitSteps, LOCAL_FIT_STEPS } from '@shared/auto-fit'
import { isDeepStrictEqual } from 'node:util'
import { DEVICES, ZOOM_LEVELS, findDevice, type DeviceSpec } from '@shared/devices'
import { autoSimulatorColumnWidth, DEVTOOLS_COLUMN_MIN_W, IDE_RESIZER_W } from '@shared/ide-split'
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
      autoSimulatorColumnWidth(device, zoom) + IDE_RESIZER_W + DEVTOOLS_COLUMN_MIN_W
    ),
    // Command bar, simulator controls, and canvas padding (app.css).
    height: Math.max(
      DEFAULT_WINDOW.minHeight,
      52 + 34 + 2 * 12 + Math.ceil(device.height * (zoom / 100))
    ),
    minWidth: Math.max(DEFAULT_WINDOW.minWidth, device.width + 70 + 387 + 100),
    minHeight: DEFAULT_WINDOW.minHeight
  }
}

export function localInspectorBounds(area: Rect, previous?: Rect) {
  const minWidth = Math.min(460, area.width)
  const minHeight = Math.min(320, area.height)
  const width = Math.max(minWidth, Math.min(previous?.width ?? 960, area.width))
  const height = Math.max(minHeight, Math.min(previous?.height ?? 760, area.height))
  const right = area.x + area.width - width
  const bottom = area.y + area.height - height
  const x = Math.max(area.x, Math.min(previous?.x ?? right, right))
  const y = Math.max(
    area.y,
    Math.min(previous?.y ?? area.y + Math.floor((area.height - height) / 2), bottom)
  )
  return { x, y, width, height, minWidth, minHeight }
}

export async function planInspectorBounds(
  area: Rect,
  previous?: Rect,
  client?: Pick<RustSidecarClient, 'request'>
) {
  const local = localInspectorBounds(area, previous)
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    if (client) {
      // Moving an existing view is an interactive action. A busy sidecar
      // should not hold the window until its general request timeout.
      const bounds = await Promise.race([
        client.request<typeof local>('window.devtools_bounds', {
          area,
          previous: previous ?? null
        }),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), 150)
        })
      ])
      if (bounds && isDeepStrictEqual(bounds, local)) return { source: 'Rust', bounds }
    }
  } catch {
    // Older binaries do not implement window placement.
  } finally {
    clearTimeout(timer)
  }
  return { source: 'TypeScript', bounds: local }
}

function localSizes(): WindowSizes {
  return Object.fromEntries(
    DEVICES.map((device) => [
      device.id,
      Object.fromEntries(ZOOM_LEVELS.map((zoom) => [zoom, localWindowSize(device, zoom)]))
    ])
  )
}

export async function loadToolbarPlan(
  actions: ToolbarAction[],
  client?: Pick<RustSidecarClient, 'request'>
) {
  const local = localToolbarPlan(actions)
  try {
    const plan = await client?.request<typeof local>('window.toolbar', { actions })
    if (plan && isDeepStrictEqual(plan, local)) return { source: 'Rust' as const, plan }
  } catch {
    // Old sidecars can still provide the other window presets.
  }
  return { source: 'TypeScript' as const, plan: local }
}

export async function loadFitSteps(client?: Pick<RustSidecarClient, 'request'>) {
  if (client) {
    try {
      const steps = await client.request<unknown>('window.fit_steps', {})
      if (isFitSteps(steps)) return { source: 'Rust' as const, steps }
    } catch {
      // Auto fit is independent of the saved zoom and the outer window size table.
    }
  }
  return { source: 'TypeScript' as const, steps: LOCAL_FIT_STEPS }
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
            // Intermediate zoom and custom devices have no precomputed row.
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
