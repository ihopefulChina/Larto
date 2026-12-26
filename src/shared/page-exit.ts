import type { DevicePlatform } from './devices'

export type ExitTrigger = 'back' | 'close' | 'swipe'
export type SlideOptions = { tag: boolean | null; page: boolean | null; view: boolean | null }
export type ExitRequest = SlideOptions & {
  platform: DevicePlatform
  trigger: ExitTrigger
  canGoBack: boolean
  confirmBack: boolean
  confirmClose: boolean
}
export type ExitPlan = { action: 'back' | 'close' | 'ignore'; confirm: boolean }
export type ExitReport = ExitPlan & { source: 'Rust' | 'TypeScript' }

export function planExit(options: ExitRequest): ExitPlan {
  const { platform, trigger, canGoBack, tag, page, view, confirmBack, confirmClose } = options
  if (trigger === 'swipe' && platform === 'pc') return { action: 'ignore', confirm: false }
  const slide = platform !== 'pc' && (tag ?? page ?? view ?? false)
  return {
    action: trigger === 'close' || !canGoBack || slide ? 'close' : 'back',
    confirm:
      trigger === 'close'
        ? confirmClose
        : confirmBack && !(platform === 'ios' && trigger === 'swipe')
  }
}
