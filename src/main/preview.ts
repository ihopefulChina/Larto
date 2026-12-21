import QRCode from 'qrcode'
import { isLocalPreviewUrl } from '@shared/url'
import { LARK_OPEN_SCHEMA, buildMobilePreviewSchema } from '@shared/constants'
import type { PreviewQrResult } from '@shared/ipc'
import { shell } from 'electron'
import type { AccountService } from './account'
import type { SettingsStore } from './store'
import { getLanIp } from './jsapi-backend'
import { pushPcPreview } from './openapi'
import type { RustSidecarClient } from './rust-sidecar'

/** Replaces localhost/127.0.0.1 with the machine's LAN IP so a phone can reach the dev server. */
export function toLanUrl(
  url: string,
  localOverride = isLocalPreviewUrl(url)
): { url: string; replaced: boolean } {
  const ip = localOverride && getLanIp()
  if (!ip) return { url, replaced: false }
  const target = new URL(url)
  target.hostname = ip
  return { url: target.href, replaced: true }
}

export async function buildMobilePreviewQr(
  req: {
    url: string
    appId?: string
    useLanIp?: boolean
  },
  rustSidecar?: RustSidecarClient
): Promise<PreviewQrResult> {
  const warnings: string[] = []
  let target = req.url
  const localPreview =
    (
      await rustSidecar?.tryRequest<{ local: boolean }>('url.is_local_preview', {
        url: req.url
      })
    )?.local ?? isLocalPreviewUrl(req.url)
  if (req.useLanIp) {
    const r = toLanUrl(target, localPreview)
    target = r.url
    if (!r.replaced && localPreview)
      warnings.push('no LAN IPv4 address found; phone cannot reach localhost')
  } else if (localPreview) {
    warnings.push('localhost is not reachable from a phone; enable "Replace localhost with LAN IP"')
  }
  const schema = buildMobilePreviewSchema(target, req.appId)
  // Official layout: 240×240 canvas with a 200×200 code. `margin` is in modules; 4 modules ≈ 20px at this size.
  const dataUrl = await QRCode.toDataURL(schema, {
    width: 240,
    margin: 2,
    errorCorrectionLevel: 'M',
    color: { dark: '#000000ff', light: '#ffffffff' }
  })
  return { schema, dataUrl, warnings }
}

export async function pushPcPreviewAndOpen(
  deps: { account: AccountService; settings: SettingsStore },
  req: { url: string; appId?: string }
): Promise<{ ok: boolean; message?: string }> {
  const cookie = deps.account.getCookie()
  const session = deps.account.getSession()
  if (!cookie || !session) return { ok: false, message: 'not signed in' }
  const env = deps.settings.get().env
  const isCurrent = () => deps.settings.get().env === env && deps.account.getCookie() === cookie
  try {
    await pushPcPreview({ env, session, cookie, isCurrent }, req.url, req.appId)
    if (!isCurrent()) return { ok: false, message: 'account changed during preview' }
    await shell.openExternal(LARK_OPEN_SCHEMA)
    return { ok: true }
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) }
  }
}
