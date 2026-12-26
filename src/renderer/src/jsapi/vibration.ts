import { create } from 'zustand'
import type { FeedbackPolicy } from '@shared/feedback'
import type { DevicePlatform } from '@shared/devices'

type Policy = FeedbackPolicy['vibration']
type Pattern = Policy['patterns'][keyof Policy['patterns']]
export type VibrationNotice = Pattern & { state: 'shown' | 'background' | 'pc' }

interface Signal {
  pattern: Pattern
  count: number
  replay: boolean
  id: number
}

// The guest reports actual document visibility even when the simulator's
// foreground switch stays on, e.g. when the desktop window is minimized.
export const useVibration = create<{ visible: boolean; signal: Signal | null }>(() => ({
  visible: false,
  signal: null
}))
let expiry: ReturnType<typeof setTimeout> | undefined
let sequence = 0

export function clearVibration() {
  clearTimeout(expiry)
  expiry = undefined
  if (useVibration.getState().signal) useVibration.setState({ signal: null })
}

export function vibrationVisibility(visible: boolean) {
  if (!visible) clearVibration()
  useVibration.setState({ visible })
}

export function describeVibration(
  policy: Policy,
  method: string,
  platform: DevicePlatform,
  foreground: boolean
): VibrationNotice | undefined {
  const { patterns, platforms } = policy
  if (!Object.hasOwn(patterns, method)) return
  const mobile = platforms.some((name) => name === platform)
  return {
    ...patterns[method as keyof typeof patterns],
    state: !mobile ? 'pc' : foreground && useVibration.getState().visible ? 'shown' : 'background'
  }
}

// One slot for a burst. A replay never dispatches a page event, adds a
// trace row or increments the next real invocation's counter.
export function showVibration(policy: Policy, pattern: Pattern, replay = false) {
  const { visible, signal } = useVibration.getState()
  if (!visible) return
  const count =
    !replay && signal && !signal.replay && signal.pattern.kind === pattern.kind
      ? signal.count + 1
      : 1
  clearTimeout(expiry)
  const id = ++sequence
  useVibration.setState({ signal: { id, pattern, count, replay } })
  expiry = setTimeout(clearVibration, policy.holdMs)
}
