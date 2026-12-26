import type { DevicePlatform } from '@shared/devices'
import type { SlideOptions } from '@shared/page-exit'
import { readOrientation, webMeta, type Display, type Orientation } from '@shared/orientation'

/** Keep only recognized options. Raw URLs, arbitrary HTML meta values and SDK
 * caches must never enter diagnostics, persistence, or the sidecar. */
export interface LeaveConfirm {
  back: boolean
  close: boolean
  title: string
  content: string
  confirmText: string
  cancelText: string
}
export type PagePolicy = SlideOptions & {
  initialized: boolean
  leave: LeaveConfirm | null
  orientationTag: Orientation | null
}
export const emptyPolicy: PagePolicy = {
  initialized: false,
  view: null,
  page: null,
  tag: null,
  orientationTag: null,
  leave: null
}

function bool(value: unknown) {
  if (value === 'true' || value === true) return true
  if (value === 'false' || value === false) return false
  return null
}

/** Feishu web-meta: only the first URL sets view-meta. Recompute page-meta
 * on history.pushState/replaceState too, but the same DOM keeps its tags. */
export function navigatePolicy(
  previous: PagePolicy,
  url: string,
  sameDocument = false
): PagePolicy {
  if (url === 'about:blank')
    return { ...emptyPolicy, initialized: previous.initialized, view: previous.view }
  const data = webMeta(url)
  const page = bool(data.page?.slideToClose)
  const view = bool(data.view?.slideToClose)
  return {
    ...(sameDocument ? previous : emptyPolicy),
    initialized: true,
    view: previous.initialized ? previous.view : view,
    page
  }
}

// H5 SDK 1.5.16 and 1.5.23 count UTF-16 code units outside Latin-1 twice.
// A direct WebViewJavascriptBridge call should observe the same limits.
export function fitsLabel(value: unknown, limit: number): value is string {
  if (typeof value !== 'string' || value.length > limit) return false
  for (let i = 0; i < value.length; i++) {
    limit -= value.charCodeAt(i) > 255 ? 2 : 1
    if (limit < 0) return false
  }
  return true
}

export function readLeaveConfirm(p: Record<string, unknown>): LeaveConfirm | null {
  if (
    !Array.isArray(p.effect) ||
    !p.effect.length ||
    p.effect.some((s) => s !== 'back' && s !== 'close')
  )
    return null
  const { title = '', content = '', confirmText = '', cancelText = '' } = p
  if (
    !fitsLabel(title, 16) ||
    !fitsLabel(content, 80) ||
    !fitsLabel(confirmText, 8) ||
    !fitsLabel(cancelText, 8) ||
    !(title.trim() || content.trim())
  )
    return null
  return {
    back: p.effect.includes('back'),
    close: p.effect.includes('close'),
    title,
    content,
    confirmText,
    cancelText
  }
}

export type NoticeDetails = {
  state: 'tags' | 'load' | 'reload' | 'history' | 'restore' | 'visible' | 'hidden'
  count: number
  source: 'tag' | 'page' | 'view' | 'default' | 'pc'
  slide: boolean
  orientation?: Pick<Display, 'source' | 'hint' | 'landscape' | 'locked' | 'angle' | 'supportsLock'>
}

export function readPageNotice(
  method: string,
  params: Record<string, unknown>,
  current: PagePolicy,
  platform: DevicePlatform
): { policy: PagePolicy; details: NoticeDetails } | null {
  let state: NoticeDetails['state']
  let policy = current
  const tags = method === 'updateMeta' ? params.metas : params.meta === undefined ? [] : params.meta
  if (!Array.isArray(tags)) return null
  let tag: boolean | null = null
  let orientationTag: Orientation | null = null
  for (const item of tags) {
    if (!item || typeof item.name !== 'string' || !item.name || typeof item.content !== 'string')
      return null
    if (item.name === 'slideToClose') tag = bool(item.content)
    if (item.name === 'orientation') orientationTag = readOrientation(item.content)
  }
  if (method === 'updateMeta') {
    state = 'tags'
    policy = { ...current, tag, orientationTag }
  } else if (method === 'pageshow') {
    if (
      typeof params.persisted !== 'boolean' ||
      ![0, 1, 2, 255].includes(params.navigationType as number)
    )
      return null
    state = params.persisted
      ? 'restore'
      : params.navigationType === 2
        ? 'history'
        : params.navigationType === 1
          ? 'reload'
          : 'load'
  } else if (
    method === 'visibilitychange' &&
    (params.visibilityState === 'visible' || params.visibilityState === 'hidden')
  ) {
    state = params.visibilityState
  } else return null
  // Cached navigation and confirmation fields can predate a rejected or
  // mocked call. Page notifications are not instructions to replay them.
  const source =
    platform === 'pc'
      ? 'pc'
      : policy.tag !== null
        ? 'tag'
        : policy.page !== null
          ? 'page'
          : policy.view !== null
            ? 'view'
            : 'default'
  return {
    policy,
    details: {
      state,
      count: tags.length,
      source,
      slide: platform !== 'pc' && (policy.tag ?? policy.page ?? policy.view ?? false)
    }
  }
}
