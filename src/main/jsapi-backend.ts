/**
 * Main-process side of the JSAPI bridge: methods that need network or OS access.
 * Called by the shell renderer via `jsapi:backend` (see src/shared/jsapi.ts).
 */
import { networkInterfaces } from 'node:os'
import { clipboard } from 'electron'
import { translate } from '@shared/i18n'
import { requiresRealAuth } from '@shared/mock-rules'
import { JSAPI_ERROR, jsapiFail, okMsg, type JsapiConfigParams } from '@shared/jsapi'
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
import { createLogger } from './logger'
import { summarizeErrorForLog } from './log-summary'
import { SessionExpiredError } from './passport'

const log = createLogger('jsapi')

export interface JsapiBackendDeps {
  account: AccountService
  settings: SettingsStore
  getLang: () => ResolvedLanguage
  requestGuestPermission: (permission: 'clipboard-read' | 'clipboard-write') => Promise<boolean>
}

const ok = (method: string, data: Record<string, unknown> = {}): JsapiBackendResponse => ({
  ok: true,
  data: { errMsg: okMsg(method), ...data }
})
const fail = (method: string, code: number, message: string): JsapiBackendResponse => ({
  ok: false,
  data: jsapiFail(method, code, message)
})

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
  const code =
    typeof (err as { code?: unknown }).code === 'number'
      ? (err as { code: number }).code
      : JSAPI_ERROR.NETWORK
  return {
    code,
    message: err instanceof Error ? err.message : String(err),
    sessionExpired: false
  }
}

export function getLanIp(): string | null {
  for (const infos of Object.values(networkInterfaces())) {
    for (const info of infos ?? []) {
      if (info.family === 'IPv4' && !info.internal) return info.address
    }
  }
  return null
}

export async function handleJsapiBackend(
  deps: JsapiBackendDeps,
  req: JsapiBackendRequest
): Promise<JsapiBackendResponse> {
  const { method, params, url } = req
  const withSession = (): OpenApiSession | null => {
    const cookie = deps.account.getCookie()
    const session = deps.account.getSession()
    if (!cookie || !session) return null
    return { env: deps.settings.get().env, session, cookie, isCurrent: () => stillCurrent() }
  }

  const s = requiresRealAuth(method) ? withSession() : null
  const revision = consentBroker.revision
  const stillCurrent = () =>
    !!s &&
    revision === consentBroker.revision &&
    deps.settings.get().env === s.env &&
    deps.account.getSession() === s.session &&
    deps.account.getCookie() === s.cookie
  const cancelled = () =>
    fail(method, JSAPI_ERROR.ACCESS_REFUSED, translate(deps.getLang(), 'consent.refused'))
  try {
    switch (method) {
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
            await deps.account.refresh().catch(() => undefined)
            return fail(method, mapped.code, mapped.message)
          }
          return fail(method, JSAPI_ERROR.NETWORK, 'network error')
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
        const appId = String(params['appId'] ?? params['appid'] ?? '')
        const { code } = await requestAuthCode(s, appId, url)
        return stillCurrent() ? ok(method, { code }) : cancelled()
      }
      case 'requestAccess': {
        if (!s) return fail(method, JSAPI_ERROR.NOT_LOGGED_IN, 'invalid session, please login')
        const appId = String(params['appId'] ?? '')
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
        const accepted = await consentBroker.ask(res.consent)
        if (!accepted || !stillCurrent())
          return fail(
            method,
            JSAPI_ERROR.ACCESS_REFUSED,
            translate(deps.getLang(), 'consent.refused')
          )
        const confirmed = await confirmAccess(s, authParams, url)
        return stillCurrent() ? ok(method, confirmed) : cancelled()
      }
      case 'biz.util.copyText':
      case 'setClipboardData': {
        if (!(await deps.requestGuestPermission('clipboard-write')))
          return fail(method, JSAPI_ERROR.USER_CANCEL, 'clipboard permission denied')
        clipboard.writeText(String(params['text'] ?? params['data'] ?? ''))
        return ok(method)
      }
      case 'biz.util.getClipboardInfo':
      case 'getClipboardData': {
        if (!(await deps.requestGuestPermission('clipboard-read')))
          return fail(method, JSAPI_ERROR.USER_CANCEL, 'clipboard permission denied')
        const text = clipboard.readText()
        return ok(method, { text, data: text })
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
        const loc = deps.settings.get().mockLocation
        if (!loc)
          return fail(
            method,
            JSAPI_ERROR.NOT_SUPPORTED,
            'no mock location configured (Settings → Mock Location)'
          )
        return ok(method, {
          latitude: loc.latitude,
          longitude: loc.longitude,
          accuracy: 65,
          time: Date.now(),
          netType: 'wifi',
          operatorType: 'unknown'
        })
      }
      case 'device.geolocation.stop':
        return ok(method)
      default:
        return fail(method, JSAPI_ERROR.NOT_SUPPORTED, `not handler api ${method}`)
    }
  } catch (err) {
    if (s && !stillCurrent()) return cancelled()
    const mapped = mapJsapiCaughtError(err)
    if (mapped.sessionExpired) await deps.account.refresh().catch(() => undefined)
    log.warn(`jsapi ${method} failed`, {
      ...summarizeErrorForLog(err),
      resultCode: mapped.code
    })
    return fail(method, mapped.code, mapped.message)
  }
}
