import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RustSidecarClient } from '../src/main/rust-sidecar'
import {
  ProxyNotReadyError,
  requestJson,
  setHttpProxyPolicy,
  setHttpSidecar
} from '../src/main/http'
import { ProxyPolicy } from '../src/main/proxy'
import { authNetworkIssue } from '../src/main/auth-network'
import {
  confirmAccess,
  pushPcPreview,
  requestAccess,
  requestAuthCode,
  verifyJsapiSignature,
  type OpenApiSession
} from '../src/main/openapi'

const { fetch, warn, pool, fromPartition } = vi.hoisted(() => {
  const fetch = vi.fn()
  const pool = {
    fetch: vi.fn((...args: unknown[]) => fetch(...args)),
    setProxy: vi.fn(),
    closeAllConnections: vi.fn()
  }
  return { fetch, warn: vi.fn(), pool, fromPartition: vi.fn(() => pool) }
})
vi.mock('electron', () => ({
  app: { getVersion: () => 'test' },
  session: { defaultSession: { fetch }, fromPartition }
}))
vi.mock('../src/main/logger', () => ({ createLogger: () => ({ warn }) }))

// Capture the outgoing request only. No login, authorization result or server response is fabricated.
const stop = new Error('transport stopped')
const page = 'https://example.org/私有?key=private-url#fragment'
const access = { appId: 'cli_example', scopeList: ['b', 'a', 'b'], state: 'private-state' }
const cfg = {
  appId: access.appId,
  jsApiList: ['requestAccess', 'requestAuthCode'],
  nonceStr: 'private-nonce',
  signature: 'private-signature',
  timestamp: '00123'
}
const auth = { session: 'private-id', cookie: 'session=private-id; session_list=private-list' }

beforeEach(() => {
  warn.mockClear()
  pool.fetch.mockClear()
  pool.setProxy.mockReset()
  pool.closeAllConnections.mockReset()
  fromPartition.mockClear()
  fetch.mockReset().mockRejectedValue(stop)
})
afterEach(() => {
  setHttpSidecar()
  setHttpProxyPolicy()
})

describe('dispatch while changing proxy settings', () => {
  const direct = { mode: 'none' as const, url: '', bypass: '' }
  const system = { ...direct, mode: 'system' as const }
  const s = { ...auth, env: 'feishu' as const }

  it('checks the latest policy after RPC and holds all credentials through rollback', async () => {
    const restore = Promise.withResolvers<void>()
    const apply = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(Error('broken partition'))
      .mockReturnValueOnce(restore.promise)
    const policy = new ProxyPolicy(apply)
    await policy.change(system, () => {})
    setHttpProxyPolicy(policy)
    const plan = Promise.withResolvers<null>()
    const request = vi.fn().mockReturnValue(plan.promise)
    setHttpSidecar({ request })
    const captureCalls = capture('feishu')
    expect(request).toHaveBeenCalledOnce()
    const change = expect(policy.change(direct, () => {})).rejects.toThrow('could not apply')
    plan.resolve(null)
    await vi.waitFor(() => expect(apply).toHaveBeenCalledTimes(3))
    expect(fetch).not.toHaveBeenCalled()
    restore.resolve()
    await change
    await captureCalls
    expect(fetch).toHaveBeenCalledTimes(10)
    expect(request).toHaveBeenCalledTimes(10)
    expect(pool.fetch).toHaveBeenCalledTimes(2)
    expect(pool.setProxy.mock.calls).toEqual([[{ mode: 'system' }], [{ mode: 'system' }]])
    expect(pool.closeAllConnections).toHaveBeenCalledTimes(2)
    expect(fromPartition.mock.calls).toEqual(Array(2).fill(['larto-pc-preview', { cache: false }]))
    for (const [, init] of pool.fetch.mock.calls) {
      expect(init).toMatchObject({
        method: 'PUT',
        credentials: 'omit',
        redirect: 'manual',
        headers: { Cookie: auth.cookie }
      })
    }
  })

  it('never sends a pending auth, preview or passport request after its owner changes', async () => {
    const finish = Promise.withResolvers<void>()
    const policy = new ProxyPolicy(() => finish.promise)
    setHttpProxyPolicy(policy)
    const change = policy.change(system, () => {})
    let current = true
    const scoped = { ...s, isCurrent: () => current }
    const sends = [
      verifyJsapiSignature(scoped, page, cfg),
      requestAuthCode(scoped, access.appId, page),
      requestAccess(scoped, access, page),
      confirmAccess(scoped, access, page),
      pushPcPreview(scoped, page),
      requestJson('https://example.org/', {
        passport: { env: 'feishu', locale: 'zh-CN', operation: 'switch' },
        isCurrent: scoped.isCurrent
      })
    ]
    const stopped = Promise.all(sends.map((p) => expect(p).rejects.toThrow('superseded')))
    await new Promise((resolve) => setImmediate(resolve))
    expect(fetch).not.toHaveBeenCalled()
    current = false
    finish.resolve()
    await change
    await stopped
    expect(fetch).not.toHaveBeenCalled()
  })

  it('blocks every platform route on an unsuccessful rollback, then allows a new request after repair', async () => {
    const apply = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(Error('failed'))
      .mockRejectedValueOnce(Error('failed'))
      .mockResolvedValueOnce(undefined)
    const policy = new ProxyPolicy(apply)
    await policy.change(system, () => {})
    setHttpProxyPolicy(policy)
    await expect(policy.change(direct, () => {})).rejects.toThrow('could not restore')
    for (const send of [
      () => verifyJsapiSignature(s, page, cfg),
      () => requestAuthCode(s, access.appId, page),
      () => requestAccess(s, access, page),
      () => confirmAccess(s, access, page),
      () => pushPcPreview(s, page),
      () =>
        requestJson('https://example.org/', {
          passport: { env: 'feishu', locale: 'zh-CN', operation: 'user' }
        })
    ]) {
      const failure = await send().catch((e) => e)
      expect(failure).toBeInstanceOf(ProxyNotReadyError)
      expect(authNetworkIssue(failure)).toBe('proxy')
    }
    expect(fetch).not.toHaveBeenCalled()
    await policy.change(system, () => {})
    await expect(pushPcPreview(s, page)).rejects.toBe(stop)
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('does not let a late policy resolution restart a timed-out PUT', async () => {
    const route = Promise.withResolvers<void>()
    const policy = new ProxyPolicy(() => route.promise)
    setHttpProxyPolicy(policy)
    const change = policy.change(system, () => {})
    await expect(
      requestJson('https://example.org/', {
        timeoutMs: 25,
        method: 'PUT',
        openApi: { env: 'feishu', action: { operation: 'pushPcPreview' } }
      })
    ).rejects.toBeInstanceOf(ProxyNotReadyError)
    route.resolve()
    await change
    await new Promise((resolve) => setImmediate(resolve))
    expect(fetch).not.toHaveBeenCalled()
  })

  it('rechecks the active proxy after preparing the preview connection pool', async () => {
    const policy = new ProxyPolicy(async () => {})
    await policy.change(system, () => {})
    setHttpProxyPolicy(policy)
    const manual = { mode: 'manual' as const, url: '127.0.0.1:8080', bypass: '<local>' }
    pool.closeAllConnections.mockImplementationOnce(() => policy.change(manual, () => {}))
    await expect(pushPcPreview(s, page)).rejects.toBe(stop)
    expect(pool.setProxy.mock.calls).toEqual([
      [{ mode: 'system' }],
      [{ mode: 'fixed_servers', proxyRules: manual.url, proxyBypassRules: manual.bypass }]
    ])
    expect(pool.closeAllConnections).toHaveBeenCalledTimes(2)
    expect(pool.fetch).toHaveBeenCalledOnce()
    expect(pool.fetch.mock.invocationCallOrder[0]).toBeGreaterThan(
      pool.closeAllConnections.mock.invocationCallOrder[1]!
    )
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('waits for a timed-out pool reset to actually finish before preparing another PUT', async () => {
    const policy = new ProxyPolicy(async () => {})
    await policy.change(direct, () => {})
    setHttpProxyPolicy(policy)
    const pending = Promise.withResolvers<void>()
    pool.setProxy.mockReturnValueOnce(pending.promise)
    const short = () =>
      requestJson('https://example.org/', {
        timeoutMs: 25,
        method: 'PUT',
        openApi: { env: 'feishu', action: { operation: 'pushPcPreview' } }
      })
    await expect(short()).rejects.toBeInstanceOf(ProxyNotReadyError)
    await expect(short()).rejects.toBeInstanceOf(ProxyNotReadyError)
    const retry = expect(pushPcPreview(s, page)).rejects.toBe(stop)
    await new Promise((resolve) => setImmediate(resolve))
    expect(pool.setProxy).toHaveBeenCalledOnce()
    expect(pool.closeAllConnections).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
    pending.resolve()
    await retry
    expect(pool.setProxy).toHaveBeenCalledTimes(2)
    expect(pool.closeAllConnections).toHaveBeenCalledTimes(2)
    expect(pool.fetch).toHaveBeenCalledOnce()
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('never falls through to the default session on a pool failure or a superseded page', async () => {
    const policy = new ProxyPolicy(async () => {})
    await policy.change(direct, () => {})
    setHttpProxyPolicy(policy)
    pool.closeAllConnections.mockRejectedValueOnce(new Error('network service failed'))
    await expect(pushPcPreview(s, page)).rejects.toBeInstanceOf(ProxyNotReadyError)
    let current = true
    pool.closeAllConnections.mockImplementationOnce(() => {
      current = false
    })
    await expect(pushPcPreview({ ...s, isCurrent: () => current }, page)).rejects.toThrow(
      'superseded'
    )
    expect(fetch).not.toHaveBeenCalled()
    await expect(requestAuthCode(s, access.appId, page)).rejects.toBe(stop)
    expect(pool.fetch).not.toHaveBeenCalled()
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('checks again if another policy is queued immediately after settlement', async () => {
    const settled = vi
      .fn()
      .mockResolvedValueOnce({ ready: true, current: () => false })
      .mockResolvedValueOnce({ ready: false, current: () => true })
    setHttpProxyPolicy({ settled, preparePcPreview: vi.fn() })
    await expect(confirmAccess(s, access, page)).rejects.toBeInstanceOf(ProxyNotReadyError)
    expect(settled).toHaveBeenCalledTimes(2)
    expect(fetch).not.toHaveBeenCalled()
  })
})

it('keeps malformed nested JSAPI inputs out of RPC', async () => {
  const request = vi.fn()
  setHttpSidecar({ request })
  await expect(
    verifyJsapiSignature({ ...auth, env: 'feishu' }, page, {
      ...cfg,
      jsApiList: [{ secret: 'private-data' } as never]
    })
  ).rejects.toBe(stop)
  expect(request).not.toHaveBeenCalled()
  expect(fetch).toHaveBeenCalledOnce()
})

it('keeps non-string app IDs out of the planner before legacy conversion', async () => {
  const request = vi.fn()
  setHttpSidecar({ request })
  const appId = ['nested-value']
  const session = { ...auth, env: 'feishu' as const }
  await expect(requestAuthCode(session, appId, page)).rejects.toBe(stop)
  await expect(requestAccess(session, { ...access, appId }, page)).rejects.toBe(stop)
  await expect(confirmAccess(session, { ...access, appId }, page)).rejects.toBe(stop)
  expect(request).not.toHaveBeenCalled()
  expect(fetch).toHaveBeenCalledTimes(3)
  for (const [, init] of fetch.mock.calls) {
    const body = JSON.parse(init.body)
    expect(body.appid ?? body.app_id).toBe('nested-value')
  }
})

async function capture(env: OpenApiSession['env']) {
  const s = { ...auth, env }
  const calls = [
    () => verifyJsapiSignature(s, page, cfg),
    () => requestAuthCode(s, access.appId, page),
    () => requestAccess(s, access, page),
    () => confirmAccess(s, access, page),
    () => pushPcPreview(s, page),
    () => pushPcPreview(s, page, 'cli_preview')
  ]
  for (const send of calls) await expect(send()).rejects.toBe(stop)
  const domain = env === 'lark' ? 'larksuite.com' : 'feishu.cn'
  const locale = env === 'lark' ? 'en-US' : 'zh-CN'
  for (const operation of ['user', 'web_list', 'user_center', 'switch'] as const) {
    const path =
      operation === 'user'
        ? 'web/user?app_id=7'
        : operation === 'switch'
          ? 'web/switch'
          : 'security/user/' + operation
    await expect(
      requestJson('https://passport.' + domain + '/accounts/' + path, {
        method: operation === 'user' ? 'GET' : 'POST',
        passport: { env, locale, operation },
        cookie: auth.cookie,
        body:
          operation === 'user'
            ? undefined
            : operation === 'switch'
              ? { user_id: 'private-user', credential_id: 'private-credential' }
              : { app_id: 7 }
      })
    ).rejects.toBe(stop)
  }
  expect(fetch).toHaveBeenCalledTimes(10)
  return fetch.mock.calls.map(([target, init]) => {
    expect(init).toMatchObject({ credentials: 'omit', redirect: 'manual' })
    expect(init.signal).toBeInstanceOf(AbortSignal)
    return {
      target,
      method: init.method,
      headers: init.headers,
      body: init.body === undefined ? undefined : JSON.parse(init.body)
    }
  })
}

describe.each(['feishu', 'lark'] as const)('%s platform requests', (env) => {
  const domain = env === 'lark' ? 'larksuite.com' : 'feishu.cn'
  const base = 'https://open.' + domain
  it('preserves exact destinations, scoped credentials and body keys on RPC failure', async () => {
    const request = vi.fn().mockRejectedValue(new Error('private-error'))
    setHttpSidecar({ request })
    const rows = await capture(env)
    expect(rows.slice(0, 6).map((x) => [x.method, x.target])).toEqual([
      ['POST', base + '/openapi/jssdk/verify'],
      ['POST', base + '/open-platform/api/LoginH5'],
      ['POST', base + '/authen/v1/get_auth_info_inner'],
      ['POST', base + '/authen/v1/confirm_inner'],
      ['PUT', base + '/miniprogram/api/v4/h5/push_preview'],
      ['PUT', base + '/miniprogram/api/v4/h5/push_preview']
    ])
    for (const [i, row] of rows.entries()) {
      expect(row.headers.Cookie).toBe(auth.cookie)
      expect(row.headers['X-Session-ID']).toBe(i === 0 ? auth.session : undefined)
      expect(row.headers['X-Device-Info']).toBe('platform=websdk')
      expect(row.headers['Content-Type']).toBe(i === 6 ? undefined : 'application/json')
    }
    expect(rows[0]!.body).toEqual({
      url: page,
      app_id: cfg.appId,
      js_api_list: cfg.jsApiList,
      nonce_str: cfg.nonceStr,
      signature: cfg.signature,
      timestamp: '00123'
    })
    expect(rows[1]!.body).toEqual({ url: page, appid: access.appId, sessionid: auth.session })
    expect(rows[2]!.body).toEqual({
      app_id: access.appId,
      scope: 'b a b',
      state: access.state,
      open_app_type: 2,
      redirect_uri: page
    })
    expect(rows[3]!.body).toEqual(rows[2]!.body)
    expect(rows[4]!.body).toEqual({ app_id: '', preview_url: page })
    expect(rows[5]!.body).toEqual({ app_id: 'cli_preview', preview_url: page })
    expect(rows[6]!.headers).toMatchObject({
      'X-App-Id': '7',
      'X-Terminal-Type': '2',
      'X-Locale': env === 'feishu' ? 'zh-CN' : 'en-US'
    })
    expect(rows[9]!.body).toEqual({ user_id: 'private-user', credential_id: 'private-credential' })
    expect(JSON.stringify([request.mock.calls, warn.mock.calls])).not.toContain('private-')
  })

  if (process.env.LARTO_TEST_SIDECAR)
    it('matches the local transport and checks every native plan against the outgoing request', async () => {
      const baseline = await capture(env)
      const serialized = fetch.mock.calls.map(([, init]) => init.body)
      fetch.mockClear()
      const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR })
      const request = vi.spyOn(client, 'request')
      setHttpSidecar(client)
      try {
        const actual = await capture(env)
        expect(actual).toEqual(baseline)
        expect(fetch.mock.calls.map(([, init]) => init.body)).toEqual(serialized)
        expect(warn).not.toHaveBeenCalledWith(
          'unexpected request plan, using local HTTP preparation'
        )
        expect(request).toHaveBeenCalledTimes(actual.length)
        const plans = await Promise.all(request.mock.results.map((r) => r.value))
        for (const [i, plan] of plans.entries()) {
          const { Cookie, 'X-Session-ID': sessionId, ...headers } = actual[i]!.headers
          const body = { ...actual[i]!.body }
          for (const key of [
            'url',
            'nonce_str',
            'signature',
            'sessionid',
            'redirect_uri',
            'state',
            'preview_url',
            'user_id',
            'credential_id'
          ])
            delete body[key]
          expect(plan).toEqual({
            method: actual[i]!.method,
            url: actual[i]!.target,
            timeoutMs: 15000,
            headers,
            ...(Object.keys(body).length ? { body } : {})
          })
        }
        expect(JSON.stringify([request.mock.calls, plans])).not.toContain('private-')
      } finally {
        await client.close()
      }
    })
})

it.each([
  { url: 'https://open.larksuite.com/authen/v1/confirm_inner' },
  { url: 'https://open.feishu.cn/authen/v1/get_auth_info_inner' },
  { method: 'GET' },
  { body: { app_id: access.appId, scope: 'extra', open_app_type: 2 } },
  { headers: { Cookie: 'injected' } }
])('rejects an altered confirmation plan before binding any secrets: %j', async (change) => {
  const request = vi.fn().mockResolvedValue({
    url: 'https://open.feishu.cn/authen/v1/confirm_inner',
    method: 'POST',
    timeoutMs: 15000,
    headers: {
      Accept: 'application/json',
      'X-Device-Info': 'platform=websdk',
      'User-Agent': 'opdev-ide/test Larto',
      'Content-Type': 'application/json'
    },
    body: { app_id: access.appId, scope: 'b a b', open_app_type: 2 },
    ...change
  })
  setHttpSidecar({ request })
  await expect(confirmAccess({ ...auth, env: 'feishu' }, access, page)).rejects.toBe(stop)
  expect(warn).toHaveBeenCalledWith('unexpected request plan, using local HTTP preparation')
  expect(fetch).toHaveBeenCalledTimes(1)
  const [url, init] = fetch.mock.calls[0]!
  expect(url).toBe('https://open.feishu.cn/authen/v1/confirm_inner')
  expect(init.method).toBe('POST')
  expect(init.headers.Cookie).toBe(auth.cookie)
  expect(JSON.parse(init.body).scope).toBe('b a b')
})

it('does not send an approved confirm_inner if the document changes during preparation', async () => {
  let current = true
  let resume!: () => void
  const request = vi.fn().mockReturnValue(
    new Promise((resolve) => {
      resume = () => resolve(null)
    })
  )
  setHttpSidecar({ request })
  const pending = confirmAccess({ ...auth, env: 'feishu', isCurrent: () => current }, access, page)
  expect(request).toHaveBeenCalledOnce()
  current = false
  resume()
  await expect(pending).rejects.toThrow('superseded')
  expect(fetch).not.toHaveBeenCalled()
})
