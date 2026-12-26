import { isDeepStrictEqual } from 'node:util'
import {
  LOCAL_DEVICE_PROFILES,
  findDevice,
  guestViewport,
  type DeviceSpec,
  LARK_UA_VERSION,
  SIM_HOME_INDICATOR_HEIGHT,
  SIM_NAV_BAR_HEIGHT,
  type DeviceProfile
} from '@shared/devices'
import type { SimulatorSystemInfo } from '@shared/jsapi'
import type { FeishuEnv, ResolvedLanguage } from '@shared/settings'
import type { RustSidecarClient } from './rust-sidecar'
import type { Display } from '@shared/orientation'

type Preset = Omit<SimulatorSystemInfo, 'appName' | 'language'>
export interface SystemInfoTable {
  source: 'Rust' | 'TypeScript'
  entries: Readonly<Record<string, Preset>>
}

function area(width: number, bottom: number, top: number) {
  return { left: 0, right: width, top, bottom, width, height: bottom - top }
}

function fallback({ device: d, viewport: v }: Pick<DeviceProfile, 'device' | 'viewport'>): Preset {
  const pc = d.platform === 'pc'
  const top = pc ? 0 : d.height - v.height - SIM_NAV_BAR_HEIGHT
  const bottom = d.height - (d.homeIndicator ? SIM_HOME_INDICATOR_HEIGHT : 0)
  return {
    model: pc ? 'PC' : d.baseId ? findDevice(d.baseId).name : d.name,
    brand: pc ? 'PC' : d.platform === 'ios' ? 'Apple' : 'Google',
    platform: d.platform === 'pc' ? (d.id === 'pc-windows' ? 'windows_nt' : 'darwin') : d.platform,
    system: d.system,
    version: LARK_UA_VERSION,
    pixelRatio: d.dpr,
    screenWidth: d.width,
    screenHeight: d.height,
    windowWidth: v.width,
    windowHeight: v.height,
    ...(pc ? {} : { statusBarHeight: top, safeArea: area(d.width, bottom, top) })
  }
}
const local = Object.fromEntries(LOCAL_DEVICE_PROFILES.map((p) => [p.device.id, fallback(p)]))

/** Separate from devices.profiles, so old binaries still drive emulation and UA. */
export async function loadSystemInfo(
  client?: Pick<RustSidecarClient, 'request'>
): Promise<SystemInfoTable> {
  if (client) {
    try {
      const entries = await client.request<SystemInfoTable['entries']>('devices.system_info', {})
      if (isDeepStrictEqual(entries, local)) return { source: 'Rust', entries }
    } catch {
      // Old, stopped or unavailable sidecar. Never block an H5 call on RPC.
    }
  }
  return { source: 'TypeScript', entries: local }
}

export function systemInfo(
  table: SystemInfoTable,
  current: string | DeviceSpec,
  viewport: DeviceProfile['viewport'],
  language: ResolvedLanguage,
  env: FeishuEnv,
  display?: Display
): SimulatorSystemInfo {
  const id = typeof current === 'string' ? current : current.id
  const preset =
    typeof current !== 'string' && current.baseId
      ? fallback({ device: current, viewport: guestViewport(current) })
      : table.entries[id]!
  const data: SimulatorSystemInfo = {
    ...preset,
    language: language.replace('-', '_'),
    appName: env === 'feishu' ? 'Feishu' : 'Lark'
  }
  if (preset.safeArea) {
    data.safeArea = { ...preset.safeArea }
    if (display?.deviceId === id && display.landscape) {
      const { width, height, sideInset: left } = display
      const top = height - viewport.height - SIM_NAV_BAR_HEIGHT
      const bottom = height - (preset.screenHeight - preset.safeArea.bottom)
      data.windowWidth = viewport.width
      data.windowHeight = viewport.height
      data.screenWidth = width
      data.screenHeight = height
      data.statusBarHeight = top
      data.safeArea = {
        left,
        right: width - left,
        width: width - 2 * left,
        top,
        bottom,
        height: bottom - top
      }
    }
  } else {
    const { width, height } = viewport
    data.screenWidth = data.windowWidth = width
    data.screenHeight = data.windowHeight = height
  }
  return data
}
