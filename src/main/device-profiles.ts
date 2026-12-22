import { isDeepStrictEqual } from 'node:util'
import { LOCAL_DEVICE_PROFILES, type DeviceProfile } from '@shared/devices'
import type { RustSidecarClient } from './rust-sidecar'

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
