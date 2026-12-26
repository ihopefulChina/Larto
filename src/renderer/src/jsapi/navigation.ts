import type { DevicePlatform } from '@shared/devices'
import { LOCAL_FEEDBACK, type FeedbackPolicy } from '@shared/feedback'
import type { NavBarState, NavItem } from '../store/simulator'

export const DEFAULT_NAV: NavBarState = {
  title: '',
  showBack: true,
  showClose: true,
  left: null,
  right: null,
  menu: null
}

// Only the configured button sides can outlive a page. Never carry a title,
// menu, subscription or button across origins, including opaque URLs.
export function nextNavigationBar(bar: NavBarState, previous: string, next?: string): NavBarState {
  if (bar.autoResetNavigationBar !== false || !next) return DEFAULT_NAV
  const from = URL.parse(previous)
  const to = URL.parse(next)
  if (
    !from ||
    !to ||
    !/^https?:$/.test(from.protocol) ||
    from.protocol !== to.protocol ||
    from.origin !== to.origin
  )
    return DEFAULT_NAV
  return {
    ...DEFAULT_NAV,
    left: bar.left,
    right: bar.right,
    showBack: bar.showBack,
    autoResetNavigationBar: false
  }
}

type NavigationPolicy = FeedbackPolicy['navigation']

function validItem(
  value: unknown,
  policy: NavigationPolicy,
  sdk: boolean,
  checkImage = sdk
): value is NavItem {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const item = value as NavItem
  if (
    sdk &&
    (typeof item.id !== 'string' ||
      !item.id.trim() ||
      !((typeof item.text === 'string' && item.text.trim()) || item.imageBase64))
  )
    return false
  const image = item.imageBase64
  if (image !== undefined) {
    if (typeof image !== 'string' || image.length > policy.imageUnits) return false
    if (checkImage && image) {
      const prefix = policy.imagePrefixes.find((p) => image.startsWith(p))
      // SDK examples also use plain base64 PNG data.
      const body = prefix ? image.slice(prefix.length) : image
      if (!/^[a-zA-Z0-9+/]+={0,2}$/.test(body)) return false
    }
  }
  return (
    // Display metadata is derived locally, never taken from bridge payloads.
    item.imageLabel === undefined &&
    item.sourceIndex === undefined &&
    (item.id === undefined || typeof item.id === 'string') &&
    (item.text === undefined || typeof item.text === 'string') &&
    (item.control === undefined || typeof item.control === 'boolean')
  )
}

/** Public SDK sides use { items: [...] }. Internal bridge calls also use flat arrays
 * and visibility flags. Validate the whole patch before touching the current bar. */
export function navigationPatch(
  p: Record<string, unknown>,
  current?: NavBarState,
  platform: DevicePlatform = 'ios',
  policy: NavigationPolicy = LOCAL_FEEDBACK.navigation
): Partial<NavBarState> | null {
  const patch: Partial<NavBarState> = {}
  const client = policy[platform]
  if (p.iosRightItemsFlipped !== undefined && typeof p.iosRightItemsFlipped !== 'boolean')
    return null
  if (p.autoResetNavigationBar !== undefined) {
    if (typeof p.autoResetNavigationBar !== 'boolean') return null
    patch.autoResetNavigationBar = p.autoResetNavigationBar
  }
  if (typeof p.title === 'string') patch.title = p.title
  for (const side of ['left', 'right'] as const) {
    const raw = side === 'right' && p.right === undefined ? p.items : p[side]
    const show = side === 'left' ? p.showLeft : p.showRight
    if (show === false || raw === false) {
      if (side === 'left') patch.showBack = false
      patch[side] = []
      continue
    }
    if (raw === undefined) {
      // Visibility-only updates can restore defaults without discarding visible buttons.
      if (show === true && !current?.[side]?.length) {
        if (side === 'left') patch.showBack = true
        patch[side] = null
      }
      continue
    }
    const nested = !Array.isArray(raw)
    const items = nested ? (raw as { items?: unknown } | null)?.items : raw
    if (
      !Array.isArray(items) ||
      items.length > policy.maxItems ||
      !items.every((item) => validItem(item, policy, nested))
    )
      return null
    if (side === 'left' && !items.length) patch.showBack = nested && client.emptyLeftBack
    if (!nested) {
      patch[side] = items
      continue
    }
    // Use the visual order for both pointer and keyboard navigation, but
    // return the SDK's original index in click events.
    const buttons = items.map(({ id, text, imageBase64 }): NavItem => ({
      ...(id ? { id } : {}),
      control: true,
      ...(imageBase64 ? { imageBase64 } : {}),
      ...(text ? (imageBase64 && !client.imageText ? { imageLabel: text } : { text }) : {})
    }))
    if (side === 'right' && buttons.length === 2) {
      const order = p.iosRightItemsFlipped ? client.flipped : client.right
      patch.right = order.map((index) => ({ ...buttons[index], sourceIndex: index }))
    } else patch[side] = buttons
  }
  if (p.menu !== undefined) {
    if (!Array.isArray(p.menu) || !p.menu.every((item) => validItem(item, policy, false, true)))
      return null
    patch.menu = p.menu
  }
  return patch
}
