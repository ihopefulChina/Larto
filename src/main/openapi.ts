/**
 * Feishu Open Platform calls that back the JSAPI bridge and PC preview.
 * Endpoints and payloads follow the official tool's behaviour
 * (official tool reference §4.1, §5.3, §6). All of them need a signed-in session.
 */
import { ENV_ENDPOINTS } from '@shared/constants'
import type { AccessConsentInfo } from '@shared/ipc'
import { JSAPI_ERROR, type JsapiConfigParams } from '@shared/jsapi'
import type { FeishuEnv } from '@shared/settings'
import { requestJson } from './http'

export interface OpenApiSession {
  env: FeishuEnv
  session: string
  cookie: string
  isCurrent?: () => boolean
}

export interface VerifyResult {
  code: number
  msg?: string
}

export async function verifyJsapiSignature(
  s: OpenApiSession,
  url: string,
  cfg: JsapiConfigParams
): Promise<VerifyResult> {
  const ep = ENV_ENDPOINTS[s.env]
  const res = await requestJson<VerifyResult>(`${ep.open}/openapi/jssdk/verify`, {
    method: 'POST',
    headers: { 'X-Session-ID': s.session },
    cookie: s.cookie,
    isCurrent: s.isCurrent,
    openApi: {
      env: s.env,
      action: {
        operation: 'config',
        appId: cfg.appId,
        jsApiList: cfg.jsApiList,
        timestamp: cfg.timestamp
      }
    },
    body: {
      url,
      app_id: cfg.appId,
      js_api_list: cfg.jsApiList,
      nonce_str: cfg.nonceStr,
      signature: cfg.signature,
      timestamp: cfg.timestamp
    }
  })
  return res.data
}

/** Maps open platform verify codes to the JSAPI error code the JSSDK expects. */
export function verifyCodeToJsapiError(code: number): number {
  if (!Number.isSafeInteger(code) || code <= 0) return JSAPI_ERROR.NETWORK
  const str = String(code)
  return str.length >= 8 ? code : Number(`333${str.slice(2)}`)
}

function incomplete(message: string): never {
  throw Object.assign(new Error(message), { code: JSAPI_ERROR.ACCESS_INTERNAL })
}

/** These checks stay next to the real response. No credentials go to the planner. */
export function authorizationCode(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) incomplete('missing authorization code')
  return value
}

export function automaticConsent(flag: unknown): boolean {
  if (flag !== undefined && typeof flag !== 'boolean') incomplete('invalid auto_confirm')
  return flag === true
}

export async function requestAuthCode(
  s: OpenApiSession,
  appId: unknown,
  url: string
): Promise<{ code: string }> {
  const ep = ENV_ENDPOINTS[s.env]
  const res = await requestJson<{ code: number; msg?: string; data?: { code?: string } }>(
    `${ep.open}/open-platform/api/LoginH5`,
    {
      method: 'POST',
      cookie: s.cookie,
      isCurrent: s.isCurrent,
      openApi: {
        env: s.env,
        action: { operation: 'requestAuthCode', appId }
      },
      body: { appid: String(appId ?? ''), sessionid: s.session, url }
    }
  )
  if (res.data.code !== 0) {
    throw Object.assign(new Error(res.data.msg ?? 'LoginH5 failed'), { code: res.data.code })
  }
  return { code: authorizationCode(res.data.data?.code) }
}

export interface RequestAccessParams {
  appId: unknown
  scopeList: string[]
  state?: string
}

export interface RequestAccessResult {
  autoConfirm: boolean
  code?: string
  state?: string
  /** Present when the server wants the user to confirm the scopes first. */
  consent?: AccessConsentInfo
}

/** Raw shape of `get_auth_info_inner` / `confirm_inner` payloads (passport web SDK). */
export interface AuthInfoInnerData {
  auto_confirm?: boolean
  code?: string
  state?: string
  app_info?: { app_name?: string; app_icon_url?: string }
  suite_info?: { suite_icon_url?: string }
  current_user?: {
    user_name?: string
    tenant_icon_url?: string
    scope_list?: { name?: string; desc?: string }[]
  }
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '')

/** Extracts the consent dialog data; `null` when the payload carries no `app_info`. */
export function parseAccessConsent(d: AuthInfoInnerData): AccessConsentInfo | null {
  if (!d.app_info) return null
  return {
    appName: str(d.app_info.app_name),
    appIconUrl: str(d.app_info.app_icon_url),
    suiteIconUrl: str(d.suite_info?.suite_icon_url),
    userName: str(d.current_user?.user_name),
    tenantIconUrl: str(d.current_user?.tenant_icon_url),
    scopes: (Array.isArray(d.current_user?.scope_list) ? d.current_user.scope_list : [])
      .map((sc) => ({
        name: str(sc?.name).trim(),
        desc: str(sc?.desc).trim() || str(sc?.name).trim()
      }))
      .filter((sc) => sc.desc)
  }
}

async function postAuthen(
  s: OpenApiSession,
  path: 'get_auth_info_inner' | 'confirm_inner',
  p: RequestAccessParams,
  url: string
): Promise<AuthInfoInnerData> {
  const ep = ENV_ENDPOINTS[s.env]
  const res = await requestJson<{ code: number; msg?: string; data?: AuthInfoInnerData }>(
    `${ep.open}/authen/v1/${path}`,
    {
      method: 'POST',
      cookie: s.cookie,
      isCurrent: s.isCurrent,
      openApi: {
        env: s.env,
        action: {
          operation: path === 'confirm_inner' ? 'confirmAccess' : 'requestAccess',
          appId: p.appId,
          scopeList: p.scopeList
        }
      },
      body: {
        app_id: String(p.appId ?? ''),
        scope: p.scopeList.join(' '),
        state: p.state ?? '',
        open_app_type: 2,
        redirect_uri: url
      }
    }
  )
  if (res.data.code !== 0)
    throw Object.assign(new Error(res.data.msg ?? `${path} failed`), { code: res.data.code })
  return res.data.data ?? {}
}

export async function requestAccess(
  s: OpenApiSession,
  p: RequestAccessParams,
  url: string
): Promise<RequestAccessResult> {
  const d = await postAuthen(s, 'get_auth_info_inner', p, url)
  if (automaticConsent(d.auto_confirm)) {
    return {
      autoConfirm: true,
      code: authorizationCode(d.code),
      ...(typeof d.state === 'string' && d.state ? { state: d.state } : {})
    }
  }
  const consent = parseAccessConsent(d)
  const rows = d.current_user?.scope_list
  if (
    !consent?.appName.trim() ||
    !consent.userName.trim() ||
    (rows !== undefined && (!Array.isArray(rows) || rows.length !== consent.scopes.length)) ||
    (p.scopeList.length > 0 && !consent.scopes.length)
  )
    incomplete('incomplete authorization prompt')
  return { autoConfirm: false, consent }
}

/**
 * Second step after the user accepted the consent dialog. The official AuthzModal posts the
 * very same auth params to `/authen/v1/confirm_inner` and reads `data.code`.
 */
export async function confirmAccess(
  s: OpenApiSession,
  p: RequestAccessParams,
  url: string
): Promise<{ code: string; state: string }> {
  const d = await postAuthen(s, 'confirm_inner', p, url)
  return {
    code: authorizationCode(d.code),
    state: typeof d.state === 'string' ? d.state : (p.state ?? '')
  }
}

export class PreviewRejected extends Error {}

export async function pushPcPreview(
  s: OpenApiSession,
  previewUrl: string,
  appId?: string
): Promise<void> {
  const ep = ENV_ENDPOINTS[s.env]
  const res = await requestJson<{ code: number; msg?: string }>(
    `${ep.open}/miniprogram/api/v4/h5/push_preview`,
    {
      method: 'PUT',
      cookie: s.cookie,
      isCurrent: s.isCurrent,
      openApi: {
        env: s.env,
        action: { operation: 'pushPcPreview', appId }
      },
      body: { preview_url: previewUrl, app_id: appId ?? '' }
    }
  )
  if (!Number.isInteger(res.data?.code)) throw new Error('invalid preview response')
  if (res.data.code !== 0) throw new PreviewRejected('preview rejected')
}
