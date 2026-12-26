import { it, expect, vi } from 'vitest'
import { buildLoginUrl } from '../src/shared/constants'
const f = vi.hoisted(() => ({
  cancel: () => {},
  ready: () => {},
  emit: vi.fn(),
  focus: vi.fn(),
  warn: vi.fn(),
  load: vi.fn(),
  reload: vi.fn(),
  close: vi.fn(),
  session: {
    setProxy: vi.fn(),
    closeAllConnections: vi.fn(),
    clearStorageData: vi.fn().mockResolvedValue(undefined),
    setPermissionCheckHandler: vi.fn(),
    setPermissionRequestHandler: vi.fn()
  }
}))
vi.mock('electron', async () => {
  const { EventEmitter: Events } = await import('node:events')
  return {
    app: { getPath: () => '.' },
    session: { fromPartition: () => f.session },
    BrowserWindow: class extends Events {
      constructor() {
        super()
        f.cancel = () => this.close()
        f.ready = () => {
          this.emit('ready-to-show')
        }
        f.emit = vi.fn((name: string, ...args: unknown[]) => this.webContents.emit(name, ...args))
      }
      static getAllWindows() {
        return []
      }
      webContents = Object.assign(new Events(), {
        session: f.session,
        setWindowOpenHandler: vi.fn(),
        reload: f.reload
      })
      show = vi.fn()
      focus = f.focus
      loadURL = f.load
      isDestroyed() {
        return false
      }
      close() {
        f.close()
        this.emit('closed')
      }
    }
  }
})
vi.mock('../src/main/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: f.warn, error: vi.fn() })
}))
const { AccountService, captureExtraCookies } = await import('../src/main/account')
const direct = { mode: 'none' as const, url: '', bypass: '' }
const manual = { mode: 'manual' as const, url: 'http://localhost:7890', bypass: '<local>' }
it('keeps a pending passport window open across a policy switch, but never ignores cancellation', async () => {
  f.warn.mockClear()
  let abort!: (error: Error) => void
  f.load
    .mockImplementationOnce(
      () =>
        new Promise<void>((_, reject) => {
          abort = reject
        })
    )
    .mockResolvedValue(undefined)
  const account = new AccountService(
    () => 'feishu',
    () => 'zh-CN',
    () => direct
  )
  const login = account.login()
  const done = expect(login).rejects.toThrow('login cancelled')
  await vi.waitFor(() => expect(f.load).toHaveBeenCalledOnce())
  expect(await account.login()).toEqual({ status: 'signingIn', stage: 'preparing' })
  expect(f.focus).not.toHaveBeenCalled()
  f.ready()
  expect(account.getState()).toEqual({ status: 'signingIn', stage: 'waiting' })
  await account.login()
  expect(f.focus).toHaveBeenCalledOnce()
  expect(f.load).toHaveBeenCalledOnce()
  expect(f.session.setProxy).toHaveBeenCalledWith({ mode: 'direct' })
  f.session.closeAllConnections.mockImplementationOnce(() => abort(new Error('ERR_ABORTED')))
  await account.applyProxy(manual)
  expect(f.close).not.toHaveBeenCalled()
  expect(f.load).toHaveBeenCalledTimes(2)
  expect(f.session.setProxy).toHaveBeenLastCalledWith({
    mode: 'fixed_servers',
    proxyRules: manual.url,
    proxyBypassRules: manual.bypass
  })
  expect(account.getState().status).toBe('signingIn')
  await account.applyProxy(direct)
  expect(f.reload).toHaveBeenCalledOnce()
  f.cancel()
  await done
  expect(f.warn).not.toHaveBeenCalledWith('login failed', expect.anything())
  expect(account.getState().status).toBe('signedOut')
})
it.each(['setProxy', 'closeAllConnections'] as const)(
  'reports a login partition %s failure as a proxy issue and permits a fresh attempt',
  async (operation) => {
    const account = new AccountService(
      () => 'feishu',
      () => 'en-US',
      () => manual
    )
    const { loginIssue } = await import('../src/main/login-issue')
    f.warn.mockClear()
    f.load.mockClear()
    f.session[operation].mockRejectedValueOnce(new Error('private-connection-info'))
    const err = await account.login().catch((err: unknown) => err)
    expect(await loginIssue(err)).toBe('proxy')
    expect(f.load).not.toHaveBeenCalled()
    expect(account.getState().status).toBe('signedOut')
    expect(JSON.stringify(f.warn.mock.calls)).not.toContain('private-connection-info')
    const next = account.login()
    await vi.waitFor(() => expect(f.load).toHaveBeenCalledOnce())
    account.cancelLogin()
    await expect(next).resolves.toEqual({ status: 'signedOut' })
  }
)

it('still rejects the current login on an actual first navigation failure', async () => {
  const account = new AccountService(
    () => 'lark',
    () => 'en-US',
    () => direct
  )
  f.warn.mockClear()
  f.load.mockRejectedValueOnce(new Error('unreachable'))
  await expect(account.login()).rejects.toThrow('unreachable')
  expect(f.warn).toHaveBeenCalledWith('login failed', expect.any(Object))
  expect(account.getState().status).toBe('signedOut')
})

it('keeps SameSite on login context cookies and ignores unrelated domains', () => {
  const spec = {
    name: 'lang',
    value: 'zh',
    domain: '.feishu.cn',
    secure: true,
    httpOnly: true,
    path: '/',
    sameSite: 'strict' as const
  }
  expect(
    captureExtraCookies(
      [spec, { ...spec, domain: 'otherfeishu.cn' }, { ...spec, name: 'session' }],
      'feishu.cn'
    )
  ).toEqual([spec])
})

it.each(['missing', 'changed', 'extra', 'valid'])(
  'pins the whole passport table before navigation (%s)',
  async (variant) => {
    const entry = (env: 'feishu' | 'lark') => ({
      'zh-CN': buildLoginUrl(env, 'zh-CN'),
      'en-US': buildLoginUrl(env, 'en-US')
    })
    const routes = { feishu: entry('feishu'), lark: entry('lark') }
    const account = new AccountService(
      () => 'lark',
      () => 'zh-CN',
      () => direct
    )
    if (variant === 'changed') routes.lark['zh-CN'] = routes.feishu['zh-CN']
    if (variant === 'extra') Object.assign(routes.feishu, { extra: 'unknown' })
    const request =
      variant === 'missing'
        ? vi.fn().mockRejectedValue(Error('unknown method'))
        : vi.fn().mockResolvedValue(routes)
    expect(await account.prepareLoginRoutes({ request })).toBe(
      variant === 'valid' ? 'Rust' : 'TypeScript'
    )
    expect(request).toHaveBeenCalledExactlyOnceWith('passport.login_routes', {})
    f.load.mockRejectedValueOnce(Error('navigation stopped'))
    await expect(account.login()).rejects.toThrow('navigation stopped')
    expect(f.load).toHaveBeenLastCalledWith(buildLoginUrl('lark', 'zh-CN'))
    expect(request).toHaveBeenCalledOnce()
    expect(account.getState().status).toBe('signedOut')
  }
)

it('ignores subframe failures and superseded loads but ends sign-in on a later top-level failure', async () => {
  const account = new AccountService(
    () => 'feishu',
    () => 'zh-CN',
    () => direct
  )
  const pending = account.login()
  const done = expect(pending).rejects.toMatchObject({ code: 'ERR_CONNECTION_RESET' })
  await account.applyProxy(manual)
  await account.applyProxy(direct)
  const fail = (n: number, code: string, main: boolean) =>
    f.emit('did-fail-load', {}, n, code, 'https://example.invalid/private', main)
  fail(-102, 'ERR_CONNECTION_REFUSED', false)
  fail(-3, 'ERR_ABORTED', true)
  expect(account.getState().status).toBe('signingIn')
  fail(-101, 'ERR_CONNECTION_RESET', true)
  await done
  expect(account.getState().status).toBe('signedOut')
  expect(JSON.stringify(f.warn.mock.calls)).not.toContain('private')
})

it('cancels before first paint, ignores late navigation and never reports a user cancellation as failure', async () => {
  f.load.mockClear()
  f.warn.mockClear()
  let reject!: (e: Error) => void
  f.load.mockImplementationOnce(
    () =>
      new Promise((_, r) => {
        reject = r
      })
  )
  const account = new AccountService(
    () => 'feishu',
    () => 'zh-CN',
    () => direct
  )
  const pending = account.login()
  await vi.waitFor(() => expect(f.load).toHaveBeenCalledOnce())
  account.cancelLogin()
  expect(await pending).toEqual({ status: 'signedOut' })
  reject(new Error('stale load'))
  f.ready()
  await Promise.resolve()
  expect(f.warn).not.toHaveBeenCalled()
  expect(account.getState().status).toBe('signedOut')
})

it('finishes a crashed login child without waiting for timeout', async () => {
  const account = new AccountService(
    () => 'feishu',
    () => 'zh-CN',
    () => direct
  )
  const pending = account.login()
  f.emit('render-process-gone', {}, { reason: 'crashed' })
  await expect(pending).rejects.toMatchObject({ code: 'LOGIN_RENDERER_GONE' })
  expect(account.getState().status).toBe('signedOut')
})

it('rejects a main document HTTP failure even when the browser can render its error page', async () => {
  const account = new AccountService(
    () => 'lark',
    () => 'en-US',
    () => direct
  )
  const pending = account.login()
  f.emit('did-navigate', {}, 'https://example.invalid/private', 502)
  await expect(pending).rejects.toMatchObject({ status: 502 })
  expect(account.getState()).toEqual({ status: 'signedOut' })
})

it.each([
  ['ERR_INTERNET_DISCONNECTED', 'offline'],
  ['ERR_NAME_NOT_RESOLVED', 'dns'],
  ['ERR_CERT_DATE_INVALID', 'certificate'],
  ['ERR_SSL_PROTOCOL_ERROR', 'certificate'],
  ['ERR_PROXY_CONNECTION_FAILED', 'proxy'],
  ['ERR_CONNECTION_TIMED_OUT', 'timeout'],
  ['ERR_CONNECTION_REFUSED', 'connection'],
  ['ERR_CONNECTION_PRIVATE_FIELD', 'unknown'],
  ['ERR_PRIVATE_STRING', 'unknown'],
  ['ACCOUNT_WRITE_FAILED', 'storage'],
  ['LOGIN_TIMEOUT', 'timeout']
])(
  'classifies %s without sending exception text, URLs or arbitrary codes',
  async (code, expected) => {
    const { loginIssue } = await import('../src/main/login-issue')
    const request = vi.fn().mockRejectedValue(new Error('old sidecar'))
    const cause = Object.assign(new Error('https://example.invalid/private'), { code })
    expect(await loginIssue(cause, { request })).toEqual(expected)
    expect(await loginIssue(cause)).toEqual(expected)
    expect(JSON.stringify(request.mock.calls)).not.toMatch(/PRIVATE|private|example|URL|Error/)
    if (expected === 'unknown' || expected === 'storage') expect(request).not.toHaveBeenCalled()
  }
)

it('discards stale classifications and only sends a numeric HTTP status to network analysis', async () => {
  const { loginIssue } = await import('../src/main/login-issue')
  const { HttpError } = await import('../src/main/http')
  const request = vi.fn().mockResolvedValue({ rows: [{ issue: 'proxy' }] })
  for (const [n, expected] of [
    [429, 'rateLimit'],
    [502, 'server'],
    [403, 'unknown'],
    [407, 'proxy']
  ] as const) {
    expect(
      await loginIssue(new HttpError(n, 'https://example.invalid/private', 'secret'), { request })
    ).toEqual(expected)
    expect(request).toHaveBeenLastCalledWith('network.analyze', {
      nowMs: 0,
      observations: [
        { startMs: 0, endMs: 0, error: null, status: n, redirect: false, cached: false }
      ]
    })
  }
})

it('cancels a pending network wait without opening the login child on a later focus request', async () => {
  const account = new AccountService(
    () => 'feishu',
    () => 'zh-CN',
    () => direct
  )
  f.load.mockClear()
  let ready!: () => void
  const wait = vi.fn(
    () =>
      new Promise<void>((r) => {
        ready = r
      })
  )
  const pending = account.login(wait)
  expect(account.getState().status).toBe('signingIn')
  expect(await account.login(wait)).toEqual({ status: 'signingIn', stage: 'preparing' })
  expect(wait).toHaveBeenCalledOnce()
  account.cancelLogin()
  ready()
  expect(await pending).toEqual({ status: 'signedOut' })
  expect(f.load).not.toHaveBeenCalled()
})
