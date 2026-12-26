import type { DevicePlatform } from './devices'

/** Pin the static SDK contract locally as well, including when using an older sidecar. */
export const LOCAL_FEEDBACK = {
  vibration: {
    platforms: ['ios', 'android'],
    holdMs: 1600,
    patterns: {
      vibrateShort: { kind: 'short', pulses: 1 },
      vibrateLong: { kind: 'long', pulses: 3 },
      'device.notification.vibrate': { kind: 'legacy', pulses: 2 }
    }
  },
  toastMs: 1500,
  loadingMs: 86_400_000,
  mobileIcons: ['success', 'loading', 'none'],
  pcIcons: ['success', 'loading', 'info', 'warning', 'error'],
  maskPlatforms: ['ios', 'android'],
  sheetItems: 6,
  promptTitleUnits: 30,
  promptButtonUnits: 8,
  promptLength: 140,
  navigation: {
    maxItems: 2,
    imageUnits: 10240,
    imagePrefixes: [
      'data:image/png;base64,',
      'data:image/jpg;base64,',
      'data:image/x-icon;base64,'
    ],
    ios: { right: [1, 0], flipped: [0, 1], emptyLeftBack: true, imageText: true },
    android: { right: [0, 1], flipped: [0, 1], emptyLeftBack: false, imageText: true },
    pc: { right: [0, 1], flipped: [0, 1], emptyLeftBack: false, imageText: false }
  }
} as const

export type FeedbackPolicy = typeof LOCAL_FEEDBACK
export type ToastIcon = FeedbackPolicy['mobileIcons' | 'pcIcons'][number]

// Compare the complete startup snapshot, regardless of JSON object key order.
// Walk only the local shape. Unknown fields, missing indices and old profiles fail closed.
function matchesPolicy(value: unknown, expected: unknown): boolean {
  if (!expected || typeof expected !== 'object') return value === expected
  if (!value || typeof value !== 'object' || Array.isArray(value) !== Array.isArray(expected))
    return false
  if (Array.isArray(expected) && (value as unknown[]).length !== expected.length) return false
  const entries = Object.entries(expected)
  return (
    Object.keys(value).length === entries.length &&
    entries.every(
      ([key, rule]) =>
        Object.hasOwn(value, key) && matchesPolicy((value as Record<string, unknown>)[key], rule)
    )
  )
}

export function isFeedbackPolicy(value: unknown): value is FeedbackPolicy {
  return matchesPolicy(value, LOCAL_FEEDBACK)
}

export function toastPlan(
  policy: FeedbackPolicy,
  platform: DevicePlatform,
  loading: boolean,
  p: Record<string, unknown>
) {
  if (typeof p.title !== 'string') return 'title'
  const duration = loading ? policy.loadingMs : (p.duration ?? policy.toastMs)
  if (typeof duration !== 'number' || !Number.isFinite(duration) || duration < 0) return 'duration'
  const icons: readonly ToastIcon[] = platform === 'pc' ? policy.pcIcons : policy.mobileIcons
  const requested = loading ? 'loading' : (p.icon ?? 'success')
  const icon: ToastIcon = icons.find((name) => name === requested) ?? 'none'
  return {
    text: p.title,
    icon,
    duration,
    mask: p.mask === true && policy.maskPlatforms.some((name) => name === platform)
  }
}
