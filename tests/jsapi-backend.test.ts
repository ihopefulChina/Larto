import { beforeEach, describe, expect, it, vi } from 'vitest'
import { JSAPI_ERROR } from '@shared/jsapi'

const clipboard = vi.hoisted(() => ({
  readText: vi.fn(() => 'private clipboard value'),
  writeText: vi.fn()
}))
const openapi = vi.hoisted(() => ({
  confirmAccess: vi.fn(),
  requestAccess: vi.fn(),
  requestAuthCode: vi.fn(),
  verifyCodeToJsapiError: vi.fn(),
  verifyJsapiSignature: vi.fn()
}))
const logger = vi.hoisted(() => ({
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn()
}))

vi.mock('electron', () => ({
  clipboard,
  app: { getVersion: () => '0.1.0', isPackaged: false },
  session: { defaultSession: { fetch: vi.fn() } }
}))
vi.mock('../src/main/openapi', () => openapi)
const consent = vi.hoisted(() => ({ revision: 0, ask: vi.fn() }))
vi.mock('../src/main/consent', () => ({ consentBroker: consent }))
vi.mock('../src/main/logger', () => ({
  createLogger: () => logger
}))

const { handleJsapiBackend, mapJsapiCaughtError } = await import('../src/main/jsapi-backend')
const { HttpError } = await import('../src/main/http')
const { SessionExpiredError } = await import('../src/main/passport')

function deps(permission: boolean) {
  return {
    account: { getCookie: () => null, getSession: () => null },
    settings: { get: () => ({ env: 'feishu', mockLocation: null }) },
    getLang: () => 'en-US' as const,
    requestGuestPermission: vi.fn(async () => permission)
  } as unknown as Parameters<typeof handleJsapiBackend>[0]
}

function signedInDeps() {
  const dependencies = deps(true)
  dependencies.account = {
    getCookie: () => 'session=secret',
    getSession: () => 'secret',
    refresh: vi.fn(async () => ({ status: 'expired' }))
  } as never
  return dependencies
}

beforeEach(() => {
  clipboard.readText.mockClear()
  clipboard.writeText.mockClear()
  for (const fn of Object.values(openapi)) fn.mockReset()
  for (const fn of Object.values(logger)) fn.mockClear()
})

describe('JSAPI error logging', () => {
  it('passes the document and account guard to the transport for every real auth method', async () => {
    for (const method of ['config', 'requestAuthCode', 'requestAccess'] as const) {
      const dependencies = signedInDeps()
      const send = method === 'config' ? openapi.verifyJsapiSignature : openapi[method]
      const current: boolean[] = []
      send.mockImplementationOnce(async (session) => {
        current.push(session.isCurrent())
        const getCookie = dependencies.account.getCookie
        dependencies.account.getCookie = () => null
        current.push(session.isCurrent())
        dependencies.account.getCookie = getCookie
        consent.revision++
        current.push(session.isCurrent())
        throw new Error('request superseded')
      })
      const result = await handleJsapiBackend(dependencies, {
        method,
        params: {},
        url: 'https://example.org/#fragment'
      })
      expect(send).toHaveBeenCalledOnce()
      expect(current).toEqual([true, false, false])
      expect(send.mock.calls[0]?.at(method === 'config' ? 1 : 2)).toBe(
        method === 'config' ? 'https://example.org/' : 'https://example.org/#fragment'
      )
      expect(result.data).toMatchObject({ errorCode: JSAPI_ERROR.ACCESS_REFUSED })
    }
    expect(consent.ask).not.toHaveBeenCalled()
    expect(openapi.confirmAccess).not.toHaveBeenCalled()
  })

  it('discards an outstanding authorization lookup after the document changes', async () => {
    let finish!: () => void
    openapi.requestAccess.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({})
        })
    )
    const waiting = handleJsapiBackend(signedInDeps(), {
      method: 'requestAccess',
      params: {},
      url: 'https://example.com/'
    })
    consent.revision++
    finish()
    expect((await waiting).data).toMatchObject({ errorCode: JSAPI_ERROR.ACCESS_REFUSED })
    expect(consent.ask).not.toHaveBeenCalled()
    expect(openapi.confirmAccess).not.toHaveBeenCalled()
  })

  it('logs only an incomplete-response summary, never the authorization payload', async () => {
    const sensitive = 'Private User at Secret Tenant'
    openapi.requestAccess.mockResolvedValueOnce({
      autoConfirm: false,
      raw: { current_user: { user_name: sensitive } }
    })

    const result = await handleJsapiBackend(signedInDeps(), {
      method: 'requestAccess',
      params: { appId: 'cli_a', scopeList: ['contact:user.base:readonly'] },
      url: 'https://example.com/'
    })

    expect(result.data).toEqual(expect.objectContaining({ errorCode: JSAPI_ERROR.ACCESS_INTERNAL }))
    expect(logger.warn).toHaveBeenCalledWith('get_auth_info_inner returned incomplete data', {
      autoConfirm: false,
      hasCode: false,
      hasConsent: false
    })
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(sensitive)
  })

  it('retains a numeric error code but drops server messages and response objects', async () => {
    const sensitive = 'Private User at Secret Tenant'
    openapi.requestAuthCode.mockRejectedValueOnce(
      Object.assign(new Error(sensitive), {
        code: 230001,
        response: { data: { tenant: sensitive } }
      })
    )

    await handleJsapiBackend(signedInDeps(), {
      method: 'requestAuthCode',
      params: { appId: 'cli_a' },
      url: 'https://example.com/'
    })

    expect(logger.warn).toHaveBeenCalledWith('jsapi requestAuthCode failed', {
      kind: 'Error',
      code: 230001,
      resultCode: 230001
    })
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(sensitive)
  })
})

describe('JSAPI session errors', () => {
  it('maps HTTP 401 and passport expiry to the not-logged-in JSAPI code', () => {
    expect(mapJsapiCaughtError(new HttpError(401, 'https://open.feishu.cn/x', ''))).toEqual({
      code: JSAPI_ERROR.NOT_LOGGED_IN,
      message: 'invalid session, please login',
      sessionExpired: true
    })
    expect(mapJsapiCaughtError(new SessionExpiredError(4401))).toMatchObject({
      code: JSAPI_ERROR.NOT_LOGGED_IN,
      sessionExpired: true
    })
    expect(mapJsapiCaughtError(new HttpError(500, 'https://open.feishu.cn/x', ''))).toMatchObject({
      code: JSAPI_ERROR.NETWORK,
      sessionExpired: false
    })
  })

  it('refreshes the account and returns 99991691 when verify gets HTTP 401', async () => {
    openapi.verifyJsapiSignature.mockRejectedValueOnce(
      new HttpError(401, 'https://open.feishu.cn/openapi/jssdk/verify', '')
    )
    const dependencies = signedInDeps()
    const result = await handleJsapiBackend(dependencies, {
      method: 'config',
      params: { appId: 'cli_a', jsApiList: [], nonceStr: 'n', signature: 's', timestamp: 1 },
      url: 'https://example.com/#hash'
    })
    expect(dependencies.account.refresh).toHaveBeenCalledOnce()
    expect(result).toEqual({
      ok: false,
      data: expect.objectContaining({ errorCode: JSAPI_ERROR.NOT_LOGGED_IN })
    })
  })

  it.each(['config', 'requestAuthCode', 'requestAccess'] as const)(
    'ignores a late %s session error after the requesting context changes',
    async (method) => {
      const fn = method === 'config' ? openapi.verifyJsapiSignature : openapi[method]
      let reject!: (reason: Error) => void
      fn.mockImplementationOnce(
        () =>
          new Promise((_, fail) => {
            reject = fail
          })
      )
      const dependencies = signedInDeps()
      const waiting = handleJsapiBackend(dependencies, {
        method,
        params: {},
        url: 'https://example.com/'
      })
      consent.revision++
      reject(new SessionExpiredError(4401))
      expect((await waiting).data).toMatchObject({ errorCode: JSAPI_ERROR.ACCESS_REFUSED })
      expect(dependencies.account.refresh).not.toHaveBeenCalled()
    }
  )

  it('refreshes the account when requestAuthCode sees an expired session', async () => {
    openapi.requestAuthCode.mockRejectedValueOnce(
      new HttpError(401, 'https://open.feishu.cn/x', '')
    )
    const dependencies = signedInDeps()
    const result = await handleJsapiBackend(dependencies, {
      method: 'requestAuthCode',
      params: { appId: 'cli_a' },
      url: 'https://example.com/'
    })
    expect(dependencies.account.refresh).toHaveBeenCalledOnce()
    expect(result.data).toEqual(expect.objectContaining({ errorCode: JSAPI_ERROR.NOT_LOGGED_IN }))
  })
})

describe('JSAPI clipboard permissions', () => {
  it('does not read clipboard contents when the active guest denies access', async () => {
    const dependencies = deps(false)
    const result = await handleJsapiBackend(dependencies, {
      method: 'getClipboardData',
      params: {},
      url: 'https://spoofed.example/'
    })

    expect(dependencies.requestGuestPermission).toHaveBeenCalledWith('clipboard-read')
    expect(clipboard.readText).not.toHaveBeenCalled()
    expect(result).toEqual({
      ok: false,
      data: expect.objectContaining({ errorCode: JSAPI_ERROR.USER_CANCEL })
    })
  })

  it('requires a separate approval before writing the clipboard', async () => {
    const denied = deps(false)
    await handleJsapiBackend(denied, {
      method: 'setClipboardData',
      params: { data: 'replacement' },
      url: 'https://spoofed.example/'
    })
    expect(denied.requestGuestPermission).toHaveBeenCalledWith('clipboard-write')
    expect(clipboard.writeText).not.toHaveBeenCalled()

    const allowed = deps(true)
    const result = await handleJsapiBackend(allowed, {
      method: 'setClipboardData',
      params: { data: 'replacement' },
      url: 'https://spoofed.example/'
    })
    expect(clipboard.writeText).toHaveBeenCalledWith('replacement')
    expect(result.ok).toBe(true)
  })
})
