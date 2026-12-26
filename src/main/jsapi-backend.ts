/**
 * Main-process side of the JSAPI bridge: methods that need network or OS access.
 * Called by the shell renderer via `jsapi:backend` (see src/shared/jsapi.ts).
 */
import { networkInterfaces } from 'node:os'
import { clipboard } from 'electron'
import { translate } from '@shared/i18n'
import { matchesAuthNetworkCode } from '@shared/jsapi-diagnostics'
import { locationPayload } from '@shared/location'
import { requiresRealAuth } from '@shared/mock-rules'
import type { SimulatorSystemInfo } from '@shared/jsapi'
import { LEGACY_MOCK_DEVICE_ID } from '@shared/jsapi-mocks'
import { authAppIdKey, JSAPI_ERROR, jsapiFail, okMsg, type JsapiConfigParams } from '@shared/jsapi'
import type { JsapiBackendRequest, JsapiBackendResponse } from '@shared/ipc'
import type { ResolvedLanguage } from '@shared/settings'
import type { AccountService } from './account'
import type { SettingsStore } from './store'
import {
  confirmAccess,
  requestAccess,
  requestAuthCode,
  verifyCodeToJsapiError,
  verifyJsapiSignature,
  type OpenApiSession
} from './openapi'
import { consentBroker } from './consent'
import { HttpError } from './http'
import { authNetworkIssue } from './auth-network'
import { createLogger } from './logger'
import { summarizeErrorForLog } from './log-summary'
import { SessionExpiredError } from './passport'

const log = createLogger('jsapi')

export interface JsapiBackendDeps {
  account: AccountService
  settings: SettingsStore
  getLang: () => ResolvedLanguage
  getSystemInfo: () => SimulatorSystemInfo
  isCurrentDocument: () => boolean
  getGuestOrigin?: () => string | undefined
  requestGuestPermission: (
    permission: 'clipboard-read' | 'clipboard-write'
  ) => Promise<(() => boolean) | null>
}

const ok = (method: string, data: Record<string, unknown> = {}): JsapiBackendResponse => ({
  ok: true,
  data: { errMsg: okMsg(method), ...data }
})
const fail = (method: string, code: number, message: string): JsapiBackendResponse => ({
  ok: false,
  data: jsapiFail(method, code, message)
})

export function authNetworkFailure(
  method: string,
  code: number,
  message: string,
  cause: unknown
): JsapiBackendResponse {
  const result = fail(method, code, message)
  const issue = authNetworkIssue(cause)
  if (issue !== undefined && matchesAuthNetworkCode(code, issue, method === 'config'))
    result.authNetwork = issue
  return result
}

export function mapJsapiCaughtError(err: unknown): {
  code: number
  message: string
  sessionExpired: boolean
} {
  if (err instanceof SessionExpiredError || (err instanceof HttpError && err.status === 401)) {
    return {
      code: JSAPI_ERROR.NOT_LOGGED_IN,
      message: 'invalid session, please login',
      sessionExpired: true
    }
  }
  const value = (err as { code?: unknown } | null)?.code
  const code =
    typeof value === 'number' && Number.isSafeInteger(value) && value !== 0
      ? value
      : JSAPI_ERROR.NETWORK
  return {
    code,
    message: err instanceof Error ? err.message : String(err),
    sessionExpired: false
  }
}

export function getLanAddresses(): string[] {
  const addresses = new Set<string>()
  for (const infos of Object.values(networkInterfaces())) {
    for (const info of infos ?? []) {
      if (info.family === 'IPv4' && !info.internal) addresses.add(info.address)
    }
  }
  return [...addresses]
}

export function getLanIp(): string | null {
  return getLanAddresses()[0] ?? null
}

export async function handleJsapiBackend(
  deps: JsapiBackendDeps,
  req: JsapiBackendRequest
): Promise<JsapiBackendResponse> {
  const { method, params, url } = req
  const refused = (
    reason: 'cancelled' | 'superseded' | 'timeout' | 'refused' | 'closed'
  ): JsapiBackendResponse => ({
    ...fail(
      method,
      JSAPI_ERROR.ACCESS_REFUSED,
      translate(deps.getLang(), `consent.${reason === 'closed' ? 'cancelled' : reason}`)
    ),
    authStop: reason
  })
  const auth = requiresRealAuth(method)
  // A request queued by the previous page must never inherit the new page's session.
  if (auth && !deps.isCurrentDocument()) return refused('cancelled')
  const withSession = (): OpenApiSession | null => {
    const cookie = deps.account.getCookie()
    const session = deps.account.getSession()
    if (!cookie || !session) return null
    return { env: deps.settings.get().env, session, cookie, isCurrent: () => stillCurrent() }
  }

  const s = auth ? withSession() : null
  const revision = consentBroker.revision
  const currentAccess = s && method === 'requestAccess' ? consentBroker.beginAccess() : undefined
  const cancelled = () =>
    refused(
      currentAccess && !currentAccess() && revision === consentBroker.revision
        ? 'superseded'
        : 'cancelled'
    )
  const currentPage = () => !!s && deps.isCurrentDocument() && deps.settings.get().env === s.env
  const stillCurrent = () =>
    !!s &&
    currentPage() &&
    revision === consentBroker.revision &&
    (currentAccess?.() ?? true) &&
    deps.account.getSession() === s.session &&
    deps.account.getCookie() === s.cookie
  const refreshExpired = async () => {
    const state = await deps.account.refresh().catch(() => undefined)
    // Expiration itself clears credentials. Keep the login error in that case,
    // but never forward the old error to another page or an active replacement.
    return (
      stillCurrent() ||
      (state?.status === 'expired' &&
        currentPage() &&
        !deps.account.getSession() &&
        !deps.account.getCookie())
    )
  }
  try {
    switch (method) {
      case 'getSystemInfo':
        return ok(method, { ...deps.getSystemInfo() })
      case 'device.base.getSystemInfo': {
        const info = deps.getSystemInfo()
        return ok(method, {
          ...info,
          language: info.language.replace('_', '-'),
          deviceId: LEGACY_MOCK_DEVICE_ID
        })
      }
      case 'config': {
        if (!s) return fail(method, JSAPI_ERROR.NOT_LOGGED_IN, 'invalid session, please login')
        const cfg = params as unknown as JsapiConfigParams
        const cleanUrl = url.split('#')[0] ?? url
        let result
        try {
          result = await verifyJsapiSignature(s, cleanUrl, cfg)
        } catch (err) {
          if (!stillCurrent()) return cancelled()
          log.warn('verify failed', summarizeErrorForLog(err))
          const mapped = mapJsapiCaughtError(err)
          if (mapped.sessionExpired) {
            if (!(await refreshExpired())) return cancelled()
            return fail(method, mapped.code, mapped.message)
          }
          return authNetworkFailure(method, JSAPI_ERROR.NETWORK, 'network error', err)
        }
        if (!stillCurrent()) return cancelled()
        if (result.code === 0) return ok(method)
        return fail(
          method,
          verifyCodeToJsapiError(result.code),
          result.msg ?? 'signature verify failed'
        )
      }
      case 'requestAuthCode': {
        if (!s) return fail(method, JSAPI_ERROR.NOT_LOGGED_IN, 'invalid session, please login')
        const appId = params[authAppIdKey(method, params)] ?? ''
        const { code } = await requestAuthCode(s, appId, url)
        return stillCurrent() ? ok(method, { code }) : cancelled()
      }
      case 'requestAccess': {
        if (!s) return fail(method, JSAPI_ERROR.NOT_LOGGED_IN, 'invalid session, please login')
        const appId = params[authAppIdKey(method, params)] ?? ''
        const scopeList = Array.isArray(params['scopeList'])
          ? (params['scopeList'] as string[])
          : []
        const state = typeof params['state'] === 'string' ? params['state'] : undefined
        const authParams = { appId, scopeList, ...(state !== undefined ? { state } : {}) }
        const res = await requestAccess(s, authParams, url)
        if (!stillCurrent()) return cancelled()
        if (res.autoConfirm && res.code)
          return ok(method, { code: res.code, state: res.state ?? state ?? '' })
        if (res.autoConfirm || !res.consent) {
          log.warn('get_auth_info_inner returned incomplete data', {
            autoConfirm: res.autoConfirm,
            hasCode: Boolean(res.code),
            hasConsent: Boolean(res.consent)
          })
          return fail(method, JSAPI_ERROR.ACCESS_INTERNAL, 'get_auth_info_inner returned no code')
        }
        // Official passport SDK flow: show the AuthzModal, then POST the same params to confirm_inner.
        const decision = await consentBroker.ask(
          res.consent,
          currentAccess,
          deps.getGuestOrigin?.()
        )
        if (decision === 'superseded') return refused(decision)
        if (!stillCurrent()) return cancelled()
        if (decision !== 'accepted') return refused(decision)
        const confirmed = await confirmAccess(s, authParams, url)
        return stillCurrent() ? ok(method, confirmed) : cancelled()
      }
      case 'biz.util.copyText':
      case 'setClipboardData':
      case 'biz.util.getClipboardInfo':
      case 'getClipboardData': {
        const read = method === 'getClipboardData' || method === 'biz.util.getClipboardInfo'
        const denied = () => fail(method, JSAPI_ERROR.USER_CANCEL, 'clipboard permission denied')
        const current = await deps.requestGuestPermission(
          read ? 'clipboard-read' : 'clipboard-write'
        )
        if (!current?.()) return denied()
        try {
          if (read) {
            const text = await clipboard.readText()
            return current() ? ok(method, { text, data: text }) : denied()
          }
          await clipboard.writeText(String(params['text'] ?? params['data'] ?? ''))
          return current() ? ok(method) : denied()
        } catch {
          return fail(method, JSAPI_ERROR.NETWORK, 'clipboard unavailable')
        }
      }
      case 'device.connection.getGatewayIP':
      case 'getIp':
        return ok(method, { ip: getLanIp() ?? '127.0.0.1' })
      case 'biz.util.getAppLanguage': {
        const lang = deps.getLang()
        return ok(method, { name: lang === 'zh-CN' ? '简体中文' : 'English', code: lang })
      }
      case 'device.geolocation.get':
      case 'device.geolocation.start':
      case 'getLocation':
      case 'loadLocation': {
        const loc = locationPayload(deps.settings.get(), method)
        if (!loc)
          return fail(
            method,
            JSAPI_ERROR.NOT_SUPPORTED,
            'no mock location configured (Settings → Mock Location)'
          )
        return ok(method, loc)
      }
      case 'device.geolocation.stop':
        return ok(method)
      default:
        return fail(method, JSAPI_ERROR.NOT_SUPPORTED, `not handler api ${method}`)
    }
  } catch (err) {
    if (s && !stillCurrent()) return cancelled()
    const mapped = mapJsapiCaughtError(err)
    if (mapped.sessionExpired && !(await refreshExpired())) return cancelled()
    log.warn(`jsapi ${method} failed`, {
      ...summarizeErrorForLog(err),
      resultCode: mapped.code
    })
    if (auth && !mapped.sessionExpired)
      return authNetworkFailure(method, mapped.code, mapped.message, err)
    return fail(method, mapped.code, mapped.message)
  }
}
