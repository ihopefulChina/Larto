import { isDeepStrictEqual } from 'node:util'
import {
  LOCAL_CONNECTIVITY,
  LOCAL_LIMIT_PRESETS,
  isLimitPresets,
  isConnectivity,
  isCustomNetwork,
  type CustomNetwork,
  type NetworkProfile
} from '@shared/network'
import type { RustSidecarClient } from './rust-sidecar'

// Bytes/s, with -1 releasing the throughput limit.
export const localNetworkProfiles = {
  normal: { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 },
  '4g': {
    offline: false,
    latency: LOCAL_LIMIT_PRESETS['4g'].latencyMs,
    downloadThroughput: LOCAL_LIMIT_PRESETS['4g'].downloadKbps * 125,
    uploadThroughput: LOCAL_LIMIT_PRESETS['4g'].uploadKbps * 125,
    connectionType: 'cellular4g'
  },
  '3g': {
    offline: false,
    latency: LOCAL_LIMIT_PRESETS['3g'].latencyMs,
    downloadThroughput: LOCAL_LIMIT_PRESETS['3g'].downloadKbps * 125,
    uploadThroughput: LOCAL_LIMIT_PRESETS['3g'].uploadKbps * 125,
    connectionType: 'cellular3g'
  },
  offline: {
    offline: true,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
    connectionType: 'none'
  }
} as const satisfies Record<NetworkProfile, object>

export async function loadLimitPresets(client?: Pick<RustSidecarClient, 'request'>) {
  try {
    const presets = await client?.request('network.limit_presets', {})
    if (isLimitPresets(presets)) return { presets, source: 'Rust' }
  } catch {
    // Missing editor defaults must not disable working traffic controls.
  }
  return { presets: LOCAL_LIMIT_PRESETS, source: 'TypeScript' }
}

export async function loadConnectivity(client?: Pick<RustSidecarClient, 'request'>) {
  try {
    const table = await client?.request('network.connectivity', {})
    if (isConnectivity(table)) return { table, source: 'Rust' }
  } catch {
    // Older binaries still supply the independent CDP throttling parameters.
  }
  return { table: LOCAL_CONNECTIVITY, source: 'TypeScript' }
}

export async function loadNetworkProfiles(client?: Pick<RustSidecarClient, 'request'>) {
  if (client) {
    try {
      const profiles = await client.request<typeof localNetworkProfiles>('network.profiles', {})
      if (isDeepStrictEqual(profiles, localNetworkProfiles)) return { profiles, source: 'Rust' }
    } catch {
      // Older binaries can still analyze network records.
    }
  }
  return { profiles: localNetworkProfiles, source: 'TypeScript' }
}

interface CustomConditions {
  offline: false
  connectionType: 'wifi' | 'cellular4g' | 'cellular3g'
  latency: number
  downloadThroughput: number
  uploadThroughput: number
}
export interface NetworkPlan {
  custom: CustomNetwork
  conditions: CustomConditions
  source: 'Rust' | 'TypeScript'
}

export async function planCustomNetwork(
  custom: CustomNetwork,
  client?: Pick<RustSidecarClient, 'request'>
): Promise<NetworkPlan> {
  if (!isCustomNetwork(custom)) throw new Error('Invalid traffic limits')
  const rate = (kbps: number) => (kbps === 0 ? -1 : kbps * 125)
  const expected: CustomConditions = {
    offline: false,
    connectionType:
      custom.profile === 'normal' ? 'wifi' : localNetworkProfiles[custom.profile].connectionType,
    latency: custom.latencyMs,
    downloadThroughput: rate(custom.downloadKbps),
    uploadThroughput: rate(custom.uploadKbps)
  }
  if (client) {
    try {
      const conditions = await client.request<CustomConditions>('network.custom', { ...custom })
      if (isDeepStrictEqual(conditions, expected)) return { custom, conditions, source: 'Rust' }
    } catch {
      // Older binaries may support the four presets only.
    }
  }
  return { custom, conditions: expected, source: 'TypeScript' }
}

/** Target only the simulated page. Session-wide emulation would also affect
 * requests from other windows and the host. No CDP parameters come from IPC. */
export async function writeNetworkProfile(
  dbg: Pick<Electron.Debugger, 'sendCommand'>,
  profiles: typeof localNetworkProfiles,
  profile: NetworkProfile,
  trafficChanged?: () => void,
  plan?: NetworkPlan,
  current?: () => boolean
) {
  const conditions = plan?.conditions ?? profiles[profile]
  const { offline, ...limits } = conditions
  const reset = profile === 'normal' && !plan
  // Without enable the commands can succeed and change navigator.onLine
  // while fetch keeps reaching the server. No traffic bodies are needed.
  if (!reset)
    await dbg.sendCommand('Network.enable', {
      maxPostDataSize: 0,
      maxTotalBufferSize: 0,
      maxResourceBufferSize: 0
    })
  // An identity reset can arrive while Chromium enables the Network domain.
  // Avoid writing the superseded rule. The caller unwinds any partial work.
  if (current && !current()) throw new Error('Network change superseded')
  await dbg.sendCommand('Network.emulateNetworkConditionsByRule', {
    offline,
    matchedNetworkConditions: reset ? [] : [{ urlPattern: '', ...limits }]
  })
  // An online/offline listener may immediately ask tt.getNetworkType. Publish
  // the applied traffic policy before Chromium notifies the document.
  if (current && !current()) throw new Error('Network change superseded')
  trafficChanged?.()
  await dbg.sendCommand('Network.overrideNetworkState', conditions)
  if (reset) await dbg.sendCommand('Network.disable')
}
