import { beforeEach, describe, expect, it, vi } from 'vitest'
import { JSAPI_ERROR } from '@shared/jsapi'
import { LEGACY_MOCK_DEVICE_ID } from '@shared/jsapi-mocks'
import { loadSystemInfo, systemInfo } from '../src/main/system-info'

const clipboard = vi.hoisted(() => ({
  readText: vi.fn(async () => 'private clipboard value'),
  writeText: vi.fn(async (_value: string) => {})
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
const consent = vi.hoisted(() => ({ revision: 0, beginAccess: () => () => true, ask: vi.fn() }))
vi.mock('../src/main/consent', () => ({ consentBroker: consent }))
vi.mock('../src/main/logger', () => ({
  createLogger: () => logger
}))

const { handleJsapiBackend, mapJsapiCaughtError, authNetworkFailure } =
  await import('../src/main/jsapi-backend')
const { HttpError } = await import('../src/main/http')
const { authNetworkIssue } = await import('../src/main/auth-network')
const { SessionExpiredError } = await import('../src/main/passport')

describe('authentication transport observations', () => {
  it('only accepts HTTP statuses from the HTTP client and whitelisted transport failures', () => {
    expect(authNetworkIssue(new HttpError(429, 'http://localhost', 'private'))).toBe(429)
    expect(authNetworkIssue(new HttpError(401, 'http://localhost', ''))).toBeUndefined()
    expect(authNetworkIssue({ status: 429 })).toBeUndefined()
    expect(authNetworkIssue(new Error('net::ERR_NAME_NOT_RESOLVED'))).toBe('dns')
    expect(authNetworkIssue(new Error('net::ERR_UNEXPECTED_PROXY_AUTH'))).toBe('proxy')
    expect(
      authNetworkIssue(Object.assign(new Error('net::ERR_NAME_NOT_RESOLVED'), { code: 1014 }))
    ).toBeUndefined()
    expect(authNetworkIssue(new Error('private net::ERR_NAME_NOT_RESOLVED'))).toBeUndefined()
    expect(authNetworkIssue(new Error('net::ERR_UNSAFE_PORT'))).toBeUndefined()
  })
  it('preserves real DOMException callback codes and keeps the diagnosis outside page data', () => {
    const controller = new AbortController()
    controller.abort()
    for (const error of [controller.signal.reason, new DOMException('deadline', 'TimeoutError')]) {
      const { code, message } = mapJsapiCaughtError(error)
      expect([20, 23]).toContain(code)
      const result = authNetworkFailure('requestAccess', code, message, error)
      expect(result.authNetwork).toBe('timeout')
      expect(result.data).toMatchObject({ errorCode: code, errCode: code, errorMessage: message })
      expect(result.data).not.toHaveProperty('authNetwork')
      expect(
        authNetworkFailure(
          'requestAccess',
          code,
          message,
          Object.assign(new Error(message), { code })
        )
      ).not.toHaveProperty('authNetwork')
    }
  })
})

function deps(permission: boolean) {
  return {
    account: { getCookie: () => null, getSession: () => null },
    settings: { get: () => ({ env: 'feishu', mockLocation: null }) },
    getLang: () => 'en-US' as const,
    isCurrentDocument: () => true,
    requestGuestPermission: vi.fn(async () => (permission ? () => true : null))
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

it.each(['getLocation', 'loadLocation', 'device.geolocation.get', 'device.geolocation.start'])(
  '%s reports 1001 when no mock location is configured',
  async (method) => {
    const result = await handleJsapiBackend(deps(true), {
      method,
      params: {},
      url: 'https://example.org/'
    })
    expect(result.ok).toBe(false)
    expect(result.data.errorCode).toBe(JSAPI_ERROR.NOT_SUPPORTED)
  }
)

it('returns the applied device for modern and legacy callers without consulting the account', async () => {
  const dependencies = deps(false)
  const table = await loadSystemInfo()
  const info = systemInfo(table, 'iphone-13', { width: 390, height: 753 }, 'en-US', 'lark')
  dependencies.getSystemInfo = () => info
  const cookie = vi.spyOn(dependencies.account, 'getCookie')
  const call = (method: string) =>
    handleJsapiBackend(dependencies, {
      method,
      params: { model: 'private', deviceId: 'private' },
      url: 'https://example.org/'
    })
  expect(await call('device.base.getSystemInfo')).toEqual({
    ok: true,
    data: {
      ...info,
      language: 'en-US',
      deviceId: LEGACY_MOCK_DEVICE_ID,
      errMsg: 'device.base.getSystemInfo:ok'
    }
  })
  expect(await call('getSystemInfo')).toEqual({
    ok: true,
    data: { ...info, errMsg: 'getSystemInfo:ok' }
  })
  expect(cookie).not.toHaveBeenCalled()
  expect(dependencies.requestGuestPermission).not.toHaveBeenCalled()
})

it.each(['config', 'requestAuthCode', 'requestAccess'])(
  '%s refuses an obsolete document before reading the session',
  async (method) => {
    const dependencies = deps(false)
    const cookie = vi.spyOn(dependencies.account, 'getCookie')
    const session = vi.spyOn(dependencies.account, 'getSession')
    const request = { method, params: {}, url: 'https://example.org/' }
    dependencies.isCurrentDocument = () => false
    const denied = await handleJsapiBackend(dependencies, request)
    expect(denied.data.errorCode).toBe(JSAPI_ERROR.ACCESS_REFUSED)
    expect(denied.authStop).toBe('cancelled')
    expect(denied.data).not.toHaveProperty('authStop')
    expect(denied.data.errorMessage).toContain('page or identity changed')
    expect(cookie).not.toHaveBeenCalled()
    expect(session).not.toHaveBeenCalled()
    dependencies.isCurrentDocument = () => true
    const live = await handleJsapiBackend(dependencies, request)
    expect(live.data.errorCode).toBe(JSAPI_ERROR.NOT_LOGGED_IN)
    expect(live).not.toHaveProperty('authStop')
  }
)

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

  it.each([
    { appID: 'cli_target' },
    { appId: 'cli_target' },
    { appID: 'cli_target', appId: 'cli_other' }
  ])(
    'uses the SDK app ID for %j and discards outstanding authorization on navigation',
    async (id) => {
      let finish!: () => void
      openapi.requestAccess.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () => resolve({})
          })
      )
      const waiting = handleJsapiBackend(signedInDeps(), {
        method: 'requestAccess',
        params: { ...id, scopeList: [], state: 'opaque' },
        url: 'https://example.com/'
      })
      expect(openapi.requestAccess).toHaveBeenCalledExactlyOnceWith(
        expect.anything(),
        { appId: 'cli_target', scopeList: [], state: 'opaque' },
        'https://example.com/'
      )
      consent.revision++
      finish()
      expect((await waiting).data).toMatchObject({ errorCode: JSAPI_ERROR.ACCESS_REFUSED })
      expect(consent.ask).not.toHaveBeenCalled()
      expect(openapi.confirmAccess).not.toHaveBeenCalled()
    }
  )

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
  it('keeps missing and invalid error values out of the success path', () => {
    for (const value of [
      null,
      undefined,
      { code: 0 },
      { code: Infinity },
      { code: NaN },
      { code: '0' }
    ])
      expect(mapJsapiCaughtError(value)).toMatchObject({
        code: JSAPI_ERROR.NETWORK,
        sessionExpired: false
      })
  })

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
  const url = 'https://spoofed.example'
  it.each(['getClipboardData', 'biz.util.getClipboardInfo'])(
    'resolves %s to cloneable fields',
    async (method) => {
      const reply = await handleJsapiBackend(deps(true), { method, params: {}, url })
      expect(structuredClone(reply)).toMatchObject({
        ok: true,
        data: { text: 'private clipboard value', data: 'private clipboard value' }
      })
    }
  )

  it.each(['setClipboardData', 'biz.util.copyText'])(
    'does not acknowledge %s before the write finishes',
    async (method) => {
      let complete!: () => void
      clipboard.writeText.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            complete = resolve
          })
      )
      let replied = false
      const pending = handleJsapiBackend(deps(true), {
        method,
        params: { text: 'value' },
        url
      }).then((result) => {
        replied = true
        return result
      })
      await vi.waitFor(() => expect(clipboard.writeText).toHaveBeenCalledWith('value'))
      expect(replied).toBe(false)
      complete()
      expect((await pending).ok).toBe(true)
    }
  )

  it('drops a pending read on revoked access and masks OS errors', async () => {
    const dependencies = deps(true)
    let valid = true
    dependencies.requestGuestPermission = async () => () => valid
    clipboard.readText.mockImplementationOnce(async () => {
      valid = false
      return 'private'
    })
    const read = await handleJsapiBackend(dependencies, {
      method: 'getClipboardData',
      params: {},
      url
    })
    expect(read).toMatchObject({ ok: false, data: { errorCode: JSAPI_ERROR.USER_CANCEL } })
    expect(JSON.stringify(read)).not.toContain('private')
    for (const fn of [clipboard.readText, clipboard.writeText])
      fn.mockRejectedValueOnce(new Error('private'))
    for (const method of ['biz.util.copyText', 'getClipboardData']) {
      const result = await handleJsapiBackend(deps(true), {
        method,
        params: { text: 'private' },
        url
      })
      expect(result.ok).toBe(false)
      expect(JSON.stringify(result)).not.toContain('private')
    }
    expect(logger.warn).not.toHaveBeenCalled()
  })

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
