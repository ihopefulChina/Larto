import { customProfile, type CustomDevice } from '@shared/custom-devices'
import { isDeepStrictEqual } from 'node:util'
import { LOCAL_DEVICE_SEARCH, isDeviceSearchIndex } from '@shared/device-search'
import { LOCAL_DEVICE_PROFILES, type DeviceProfile } from '@shared/devices'
import type { RustSidecarClient } from './rust-sidecar'

export async function loadDeviceSearch(client?: Pick<RustSidecarClient, 'request'>) {
  if (client) {
    try {
      const index = await client.request<unknown>('devices.search_index', {})
      if (isDeviceSearchIndex(index)) return { source: 'Rust' as const, index }
    } catch {
      // An older sidecar can still provide device profiles and emulation.
    }
  }
  return { source: 'TypeScript' as const, index: LOCAL_DEVICE_SEARCH }
}

/** Load once before the first webview. Never wait for a process inside the CDP queue. */
export async function loadDeviceProfiles(
  client?: Pick<RustSidecarClient, 'request'>
): Promise<{ source: 'Rust' | 'TypeScript'; profiles: readonly DeviceProfile[] }> {
  if (client) {
    try {
      const profiles = await client.request<DeviceProfile[]>('devices.profiles', {})
      // A stale catalogue could select the wrong JSAPI bridge via UA sniffing. Accept the
      // entire snapshot or none of it, including preset order, locale markers and exact DPR.
      if (isDeepStrictEqual(profiles, LOCAL_DEVICE_PROFILES)) return { source: 'Rust', profiles }
    } catch {
      // Missing method, timeout or process exit. The fallback is local to device emulation.
    }
  }
  return { source: 'TypeScript', profiles: LOCAL_DEVICE_PROFILES }
}

export async function loadCustomProfiles(
  devices: CustomDevice[],
  client?: Pick<RustSidecarClient, 'request'>
) {
  const expected = devices.map(customProfile)
  if (devices.length && client) {
    try {
      const profiles = await client.request<DeviceProfile[]>('devices.custom', { devices })
      if (isDeepStrictEqual(profiles, expected)) return { source: 'Rust' as const, profiles }
    } catch {
      // Independently fall back without replacing the preset catalogue.
    }
  }
  return { source: 'TypeScript' as const, profiles: expected }
}
