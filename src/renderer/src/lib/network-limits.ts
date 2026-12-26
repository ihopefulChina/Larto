import {
  MAX_KBPS,
  LOCAL_LIMIT_PRESETS,
  type LimitPresets,
  MAX_LATENCY,
  isCustomNetwork,
  type CustomNetwork,
  type NetworkProfile
} from '@shared/network'
export interface LimitFields {
  profile: CustomNetwork['profile']
  downloadKbps: string
  uploadKbps: string
  latencyMs: string
}
export function initialFields(
  previous: CustomNetwork | null,
  current: NetworkProfile,
  presets: LimitPresets = LOCAL_LIMIT_PRESETS
): LimitFields {
  // Reuse the previous speeds without silently switching a live connection.
  const profile = current === 'offline' ? (previous?.profile ?? 'normal') : current
  const values = previous ?? presets[profile]
  return {
    profile,
    downloadKbps: String(values.downloadKbps || ''),
    uploadKbps: String(values.uploadKbps || ''),
    latencyMs: String(values.latencyMs || '')
  }
}
export function invalidLimit(key: Exclude<keyof LimitFields, 'profile'>, text: string) {
  if (!text) return false
  if (!/^[0-9]+$/.test(text)) return true
  const n = Number(text)
  return key === 'latencyMs' ? n > MAX_LATENCY : n < 1 || n > MAX_KBPS
}
export function parseLimits(fields: LimitFields) {
  if (
    invalidLimit('downloadKbps', fields.downloadKbps) ||
    invalidLimit('uploadKbps', fields.uploadKbps)
  )
    return 'limits.rateError' as const
  if (invalidLimit('latencyMs', fields.latencyMs)) return 'limits.delayError' as const
  const limits = {
    profile: fields.profile,
    downloadKbps: Number(fields.downloadKbps),
    uploadKbps: Number(fields.uploadKbps),
    latencyMs: Number(fields.latencyMs)
  }
  return isCustomNetwork(limits) ? limits : ('limits.empty' as const)
}
