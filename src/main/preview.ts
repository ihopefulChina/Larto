import { isDeepStrictEqual } from 'node:util'
import QRCode from 'qrcode'
import { isLocalPreviewUrl } from '@shared/url'
import { LARK_OPEN_SCHEMA, buildMobilePreviewSchema } from '@shared/constants'
import type { IpcArgs, PreviewQrResult } from '@shared/ipc'
import { shell } from 'electron'
import type { AccountService } from './account'
import type { SettingsStore } from './store'
import { getLanIp } from './jsapi-backend'
import { pushPcPreview } from './openapi'
import type { RustSidecarClient } from './rust-sidecar'

type MobileRequest = IpcArgs<'preview:mobileQr'>[0]
type MobilePreview = Pick<PreviewQrResult, 'schema' | 'warnings'>
type PreviewClient = Pick<RustSidecarClient, 'request'>

export function toLanUrl(
  url: string,
  local = isLocalPreviewUrl(url),
  ip = local ? getLanIp() : null
): { url: string; replaced: boolean } {
  if (!local || !ip) return { url, replaced: false }
  const target = new URL(url)
  target.hostname = ip
  return { url: target.href, replaced: true }
}

export async function prepareMobilePreview(
  { url, appId, useLanIp = false }: MobileRequest,
  client?: PreviewClient
): Promise<MobilePreview> {
  // Both implementations must see the same interface, even if the network changes mid-RPC.
  const local = isLocalPreviewUrl(url)
  const lanIp = useLanIp && local ? getLanIp() : null
  const target = toLanUrl(url, local, lanIp)
  const warnings: string[] = []
  if (local && !target.replaced) {
    warnings.push(
      useLanIp
        ? 'no LAN IPv4 address found; phone cannot reach localhost'
        : 'localhost is not reachable from a phone; enable "Replace localhost with LAN IP"'
    )
  }
  const fallback = { schema: buildMobilePreviewSchema(target.url, appId), warnings }
  if (
    client &&
    typeof url === 'string' &&
    typeof useLanIp === 'boolean' &&
    (appId === undefined || typeof appId === 'string')
  ) {
    try {
      const preview = await client.request<MobilePreview>('preview.mobile', {
        url,
        useLanIp,
        ...(appId ? { appId } : {}),
        ...(lanIp ? { lanIp } : {})
      })
      // Pin the entire link and warnings before encoding a scannable destination.
      if (isDeepStrictEqual(preview, fallback)) return preview
    } catch {
      // Missing method, timeout or process exit. URLs and RPC errors may carry private data.
    }
  }
  return fallback
}

export async function buildMobilePreviewQr(
  req: MobileRequest,
  rustSidecar?: PreviewClient
): Promise<PreviewQrResult> {
  const { schema, warnings } = await prepareMobilePreview(req, rustSidecar)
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
