import { isDeepStrictEqual } from 'node:util'
import type { DevicePlatform } from '@shared/devices'
import { MAX_URL_LENGTH } from '@shared/settings'
import { hasUnpairedSurrogate, isPreviewableUrl } from '@shared/url'
import type { RustSidecarClient } from './rust-sidecar'

/** Do not normalize a missing scheme or silently truncate a signed link. */
export function previewTarget(raw: unknown): URL | null {
  if (
    typeof raw !== 'string' ||
    raw.length > MAX_URL_LENGTH ||
    /[\\\s]/u.test(raw) ||
    hasUnpairedSurrogate(raw) ||
    !isPreviewableUrl(raw)
  )
    return null
  const authority = raw.split(/[/?#]/, 4)[2]
  if (!authority || authority.includes('@')) return null
  const target = new URL(raw)
  return target.href.length <= MAX_URL_LENGTH ? target : null
}

type Size = { width: number; height: number }

export async function previewSize(
  platform: DevicePlatform,
  defaultSize: Size,
  workArea: Size,
  options: unknown,
  client?: Pick<RustSidecarClient, 'request'>
): Promise<Size | null> {
  if (
    platform === 'pc' &&
    options !== undefined &&
    (!options || typeof options !== 'object' || Array.isArray(options))
  )
    return null
  const request: { platform: DevicePlatform; defaultSize: Size; workArea: Size } & Partial<Size> = {
    platform,
    defaultSize: { width: defaultSize.width, height: defaultSize.height },
    workArea: { width: workArea.width, height: workArea.height }
  }
  const size = { ...request.defaultSize }
  for (const key of ['width', 'height'] as const) {
    if (platform === 'pc') {
      const value = (options as Record<string, unknown> | undefined)?.[key]
      if (value !== undefined) {
        if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null
        request[key] = Math.max(1, Math.min(Math.round(value), 0xffffffff))
      }
      size[key] = Math.max(key === 'width' ? 640 : 480, request[key] ?? size[key])
    }
    size[key] = Math.min(workArea[key], size[key])
  }
  if (client) {
    try {
      const plan = await client.request<Size>('jsapi.preview_size', request)
      if (isDeepStrictEqual(plan, size)) return plan
    } catch {
      // Older sidecars can still handle other JSAPI requests.
    }
  }
  return size
}
