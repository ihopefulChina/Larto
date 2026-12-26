import { isDeepStrictEqual } from 'node:util'
import {
  DEVICES,
  SIM_NAV_BAR_HEIGHT,
  SIM_STATUS_BAR_MIN_HEIGHT,
  type DeviceSpec
} from '@shared/devices'
import {
  readOrientation,
  webMeta,
  type Display,
  type Orientation,
  type SdkDirection
} from '@shared/orientation'
import type { RustSidecarClient } from './rust-sidecar'

interface Landscape {
  width: number
  height: number
  sideInset: number
  viewport: { width: number; height: number }
  // true locks landscape, false locks portrait, null follows the simulator.
  locks: Record<Orientation, boolean | null>
  sdk: Record<SdkDirection, Display['angle']> | null
}
export type Orientations = Readonly<Record<string, Landscape>>

function fallback(d: DeviceSpec): Landscape {
  const pad = (d.baseId ?? d.id).startsWith('ipad')
  const iphone = !pad && d.platform === 'ios'
  return {
    width: d.height,
    height: d.width,
    sideInset: d.notch ? d.statusBarHeight : 0,
    viewport: {
      width: d.height,
      height: d.width - SIM_NAV_BAR_HEIGHT - (iphone ? 0 : SIM_STATUS_BAR_MIN_HEIGHT)
    },
    sdk: pad ? null : { portrait: 0, clockwise: 90, counterclockwise: 270 },
    locks: {
      portrait: pad ? null : false,
      landscape: pad ? null : true,
      default: iphone ? false : null
    }
  }
}
const local: Orientations = Object.fromEntries(
  DEVICES.filter((d) => d.platform !== 'pc').map((d) => [d.id, fallback(d)])
)
export async function loadOrientations(client?: Pick<RustSidecarClient, 'request'>) {
  if (client) {
    try {
      const entries = await client.request<Orientations>('devices.orientations', {})
      if (isDeepStrictEqual(entries, local)) return { source: 'Rust', entries }
    } catch {
      // Earlier binaries can still serve profiles, system info and zoom.
    }
  }
  return { source: 'TypeScript', entries: local }
}

export class ScreenPolicy {
  private initialized = false
  private page: Orientation | null = null
  private view: Orientation | null = null
  tag: Orientation | null = null
  sdk: { deviceId: string; value: SdkDirection } | null = null
  manual = false
  constructor(readonly entries: Orientations = local) {}

  navigate(url: string, sameDocument = false) {
    if (!sameDocument) {
      this.tag = null
      this.sdk = null
    }
    const data = webMeta(url)
    this.page = readOrientation(data.page?.orientation)
    if (!this.initialized && url && url !== 'about:blank') {
      this.view = readOrientation(data.view?.orientation)
      this.initialized = true
    }
  }
  // A pending load must not consume view-meta or erase the live document's tag.
  preview(url: string) {
    const next = Object.assign(new ScreenPolicy(this.entries), this)
    next.navigate(url)
    return next
  }
  entry(d: DeviceSpec) {
    return d.baseId ? fallback(d) : this.entries[d.id]
  }
  display(d: DeviceSpec): Display {
    const row = this.entry(d)
    const angle = this.sdk?.deviceId === d.id ? row?.sdk?.[this.sdk.value] : undefined
    const hint =
      angle !== undefined
        ? angle === 0
          ? 'portrait'
          : 'landscape'
        : (this.tag ?? this.page ?? this.view)
    const lock = hint ? row?.locks[hint] : null
    const landscape = !!row && (lock ?? this.manual)
    return {
      deviceId: d.id,
      landscape,
      supportsLock: !!row?.sdk,
      angle: angle ?? (landscape ? 90 : 0),
      locked: lock != null,
      source:
        angle !== undefined
          ? 'sdk'
          : this.tag
            ? 'tag'
            : this.page
              ? 'page'
              : this.view
                ? 'view'
                : 'system',
      hint,
      sideInset: landscape ? row!.sideInset : 0,
      width: landscape ? row!.width : d.width,
      height: landscape ? row!.height : d.height
    }
  }
}
