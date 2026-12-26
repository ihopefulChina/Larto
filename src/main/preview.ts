import { isDeepStrictEqual } from 'node:util'
import { isLocalPreviewUrl, isPreviewableUrl } from '@shared/url'
import { LARK_OPEN_SCHEMA, buildMobilePreviewSchema } from '@shared/constants'
import type { IpcArgs, PcPreviewResult, PcPreviewTarget, PreviewQrResult } from '@shared/ipc'
import { shell } from 'electron'
import type { AccountService } from './account'
import type { SettingsStore } from './store'
import { getLanIp } from './jsapi-backend'
import { previewLan } from './preview-lan'
import { HttpError, ProxyNotReadyError } from './http'
import { authNetworkIssue } from './auth-network'
import type { AuthNetwork } from '@shared/jsapi-diagnostics'
import { PreviewRejected, pushPcPreview } from './openapi'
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

function interfaces({ useLanIp, url, appId }: MobileRequest, client?: PreviewClient) {
  if (!useLanIp || !isLocalPreviewUrl(url)) return { addresses: [], adapters: [] }
  return previewLan(
    useLanIp === true && (appId === undefined || typeof appId === 'string') ? client : undefined
  )
}

export async function prepareMobilePreview(
  req: MobileRequest,
  client?: PreviewClient
): Promise<MobilePreview> {
  const { addresses } = await interfaces(req, client)
  return prepare(req, addresses, client)
}

async function prepare(
  { url, appId, useLanIp = false, preferredLanIp }: MobileRequest,
  addresses: string[],
  client?: PreviewClient
): Promise<MobilePreview> {
  const local = isLocalPreviewUrl(url)
  // A removed VPN or Wi-Fi address must not silently reroute an explicitly chosen QR code.
  const lanIp =
    preferredLanIp === undefined
      ? (addresses[0] ?? null)
      : (addresses.find((ip) => ip === preferredLanIp) ?? null)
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
  if (!isPreviewableUrl(req.url)) throw new Error('unsupported preview address')
  const { addresses, adapters } = await interfaces(req, rustSidecar)
  const link = await prepare(req, addresses, rustSidecar)
  if (req.useLanIp && link.warnings.length) return { ...link, addresses, adapters, dataUrl: '' }
  try {
    const { renderPreviewQr } = await import('./preview-qr')
    return { ...link, addresses, adapters, ...(await renderPreviewQr(link.schema, rustSidecar)) }
  } catch {
    return { ...link, addresses, adapters, dataUrl: '', error: 'render' }
  }
}

// A failed handoff must never be retried by issuing another PUT.
export async function launchPreviewClient(): Promise<PcPreviewResult> {
  try {
    await shell.openExternal(LARK_OPEN_SCHEMA)
    return { ok: true }
  } catch {
    return { ok: false, reason: 'sent' }
  }
}

// Bind the displayed recipient to the active page before reading any credentials.
// A same-URL reload can have a different document, and the shell may still be
// showing the previous account while its replacement's cookies are syncing.
export function matchesPcTarget(
  target: PcPreviewTarget | undefined,
  current: { env: PcPreviewTarget['env']; userId: string; tenantId: string },
  isDocument: (id: number, documentId: string) => boolean
): boolean {
  return (
    !!target &&
    Number.isSafeInteger(target.webContentsId) &&
    typeof target.documentId === 'string' &&
    !!target.documentId &&
    !!current.userId &&
    current.userId === target.userId &&
    current.tenantId === target.tenantId &&
    current.env === target.env &&
    isDocument(target.webContentsId, target.documentId)
  )
}

type Failure = AuthNetwork | 'proxySetup' | 'rejected' | 'unknown'
type Feedback = Pick<Extract<PcPreviewResult, { ok: false }>, 'hint' | 'httpStatus'> & {
  reason: 'unconfirmed' | 'rejected'
}

function pcFailure(error: unknown): Failure {
  if (error instanceof ProxyNotReadyError) return 'proxySetup'
  if (error instanceof PreviewRejected) return 'rejected'
  if (error instanceof HttpError && error.status === 401) return 401
  return authNetworkIssue(error) ?? 'unknown'
}

// A timeout or server error does not establish whether the PUT arrived.
function localFeedback(issue: Failure): Feedback {
  if (issue === 'proxySetup') return { reason: 'rejected', hint: issue }
  if (issue === 'rejected') return { reason: 'rejected' }
  if (issue === 'unknown') return { reason: 'unconfirmed' }
  if (typeof issue !== 'number') return { reason: 'unconfirmed', hint: issue }
  const feedback: Feedback = {
    reason: issue === 408 || issue >= 500 ? 'unconfirmed' : 'rejected',
    httpStatus: issue
  }
  if (issue === 401) feedback.hint = 'account'
  else if (issue === 403) feedback.hint = 'forbidden'
  else if (issue === 407) feedback.hint = 'proxy'
  else if (issue === 408) feedback.hint = 'timeout'
  else if (issue === 429) feedback.hint = 'rateLimit'
  else if (issue >= 500) feedback.hint = 'server'
  return feedback
}

export async function previewFailureFeedback(error: unknown, client?: PreviewClient) {
  const issue = pcFailure(error)
  const fallback = localFeedback(issue)
  if (client) {
    try {
      const plan = await client.request<Feedback>('preview.pc_failure', { issue })
      if (isDeepStrictEqual(plan, fallback)) return plan
    } catch {
      // Only the advice is replayable. Never retry the PUT or expose raw errors.
    }
  }
  return fallback
}

export async function pushPcPreviewAndOpen(
  deps: { account: AccountService; settings: SettingsStore; rustSidecar?: PreviewClient },
  req: Pick<IpcArgs<'preview:pushPc'>[0], 'url' | 'appId'>,
  currentPage: () => boolean
): Promise<PcPreviewResult> {
  if (!isPreviewableUrl(req.url)) return { ok: false, reason: 'unsupported' }
  if (!currentPage()) return { ok: false, reason: 'changed' }
  const cookie = deps.account.getCookie()
  const session = deps.account.getSession()
  if (!cookie || !session) return { ok: false, reason: 'signedOut' }
  const env = deps.settings.get().env
  const isCurrent = () =>
    currentPage() &&
    deps.settings.get().env === env &&
    deps.account.getSession() === session &&
    deps.account.getCookie() === cookie
  if (!isCurrent()) return { ok: false, reason: 'changed' }
  try {
    await pushPcPreview({ env, session, cookie, isCurrent }, req.url, req.appId)
  } catch (err) {
    if (!isCurrent()) return { ok: false, reason: 'changed' }
    if (err instanceof HttpError && err.status === 401) {
      // Only the account service can establish expiry. Its state change retires
      // this target and gives the dialog a sign-in action. A PUT alone cannot.
      await deps.account.refresh().catch(() => undefined)
      if (!isCurrent()) return { ok: false, reason: 'changed' }
    }
    const feedback = await previewFailureFeedback(err, deps.rustSidecar)
    if (!isCurrent()) return { ok: false, reason: 'changed' }
    return { ok: false, ...feedback }
  }
  if (!isCurrent()) return { ok: false, reason: 'changed' }
  return launchPreviewClient()
}
