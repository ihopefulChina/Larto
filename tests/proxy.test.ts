import { describe, expect, it, vi } from 'vitest'
import { deferredProfileRefresh } from '../src/main/account-work'

const electron = vi.hoisted(() => {
  const routes = { guest: vi.fn(), default: vi.fn(), images: vi.fn(), updater: vi.fn() }
  const defaultSetProxy = vi.fn().mockResolvedValue(undefined)
  const guestSetProxy = vi.fn().mockResolvedValue(undefined)
  const updaterSetProxy = vi.fn().mockResolvedValue(undefined)
  const defaultCloseConnections = vi.fn().mockResolvedValue(undefined)
  const guestCloseConnections = vi.fn().mockResolvedValue(undefined)
  const updaterCloseConnections = vi.fn().mockResolvedValue(undefined)
  const images = {
    resolveProxy: routes.images,
    setProxy: vi.fn().mockResolvedValue(undefined),
    closeAllConnections: vi.fn().mockResolvedValue(undefined)
  }
  const fromPartition = vi.fn((partition: string) =>
    partition === 'h5-images'
      ? images
      : {
          resolveProxy: partition === 'electron-updater' ? routes.updater : routes.guest,
          setProxy: partition === 'electron-updater' ? updaterSetProxy : guestSetProxy,
          closeAllConnections:
            partition === 'electron-updater' ? updaterCloseConnections : guestCloseConnections
        }
  )
  return {
    images,
    routes,
    session: {
      defaultSession: {
        resolveProxy: routes.default,
        setProxy: defaultSetProxy,
        closeAllConnections: defaultCloseConnections
      },
      fromPartition
    },
    defaultSetProxy,
    guestSetProxy,
    updaterSetProxy,
    defaultCloseConnections,
    guestCloseConnections,
    updaterCloseConnections,
    fromPartition
  }
})

vi.mock('electron', () => ({ session: electron.session }))

const { applyProxy, resolveProxyConfig, prepareStartupProxy } = await import('../src/main/proxy')

describe('proxy policy', () => {
  it('resolves system, direct and manual settings for Electron sessions', () => {
    expect(resolveProxyConfig({ mode: 'system', url: '', bypass: '<local>' })).toEqual({
      mode: 'system'
    })
    expect(resolveProxyConfig({ mode: 'none', url: '', bypass: '<local>' })).toEqual({
      mode: 'direct'
    })
    expect(
      resolveProxyConfig({
        mode: 'manual',
        url: ' http://127.0.0.1:8080 ',
        bypass: '<local>'
      })
    ).toEqual({
      mode: 'fixed_servers',
      proxyRules: 'http://127.0.0.1:8080',
      proxyBypassRules: '<local>'
    })
    expect(() => resolveProxyConfig({ mode: 'manual', url: '  ', bypass: '<local>' })).toThrow(
      'manual proxy address is required'
    )
  })

  it('applies one policy to default, guest, anonymous image and electron-updater sessions', async () => {
    const proxy = { mode: 'none' as const, url: '', bypass: '<local>' }
    await applyProxy(proxy)

    expect(electron.defaultSetProxy).toHaveBeenCalledWith({ mode: 'direct' })
    expect(electron.guestSetProxy).toHaveBeenCalledWith({ mode: 'direct' })
    expect(electron.updaterSetProxy).toHaveBeenCalledWith({ mode: 'direct' })
    expect(electron.defaultCloseConnections).toHaveBeenCalledOnce()
    expect(electron.guestCloseConnections).toHaveBeenCalledOnce()
    expect(electron.updaterCloseConnections).toHaveBeenCalledOnce()
    expect(electron.fromPartition).toHaveBeenCalledWith('persist:h5-guest')
    expect(electron.fromPartition).toHaveBeenCalledWith('h5-images', { cache: false })
    expect(electron.images.setProxy).toHaveBeenCalledWith({ mode: 'direct' })
    expect(electron.images.closeAllConnections).toHaveBeenCalledOnce()
    expect(electron.fromPartition).toHaveBeenCalledWith('electron-updater', { cache: false })
  })

  it('waits for every session before reporting a partial failure', async () => {
    let finishGuest!: () => void
    electron.defaultSetProxy.mockRejectedValueOnce(new Error('default failed'))
    electron.guestSetProxy.mockImplementationOnce(
      () => new Promise<void>((resolve) => (finishGuest = resolve))
    )
    const pending = applyProxy({ mode: 'none', url: '', bypass: '<local>' })
    let settled = false
    void pending.catch(() => {
      settled = true
    })
    await vi.waitFor(() => expect(finishGuest).toBeTypeOf('function'))
    expect(settled).toBe(false)

    finishGuest()
    await expect(pending).rejects.toThrow('one or more proxy sessions failed')
  })
})

const { ProxyPolicy, planProxy, resolvePageProxy, inspectProxy, compareRoutes } =
  await import('../src/main/proxy')
const { RustSidecarClient } = await import('../src/main/rust-sidecar')
const { ProxySettingsSchema } = await import('../src/main/settings-schema')
const direct = { mode: 'none' as const, url: '', bypass: '<local>' }
const manual = {
  mode: 'manual' as const,
  url: ' http=localhost:7890, direct://; https=socks5://[::1]:1080/ ',
  bypass: ' <local>; *.example.test, <-loopback>, 10.0.0.0/8, fefe:13::abc/33 '
}
const fixed = {
  mode: 'fixed_servers',
  proxyRules: 'http=localhost:7890,direct://;https=socks5://[::1]:1080',
  proxyBypassRules: '<local>,*.example.test,<-loopback>,10.0.0.0/8,fefe:13::abc/33'
}

it('prepares the saved policy and one distinct system fallback before applying either', async () => {
  const system = { ...manual, mode: 'system' as const }
  const fallback = { mode: 'system' }
  const tryRequest = vi.fn().mockResolvedValue([fallback])
  const prepared = prepareStartupProxy(system, { tryRequest })
  expect(tryRequest).toHaveBeenCalledExactlyOnceWith('proxy.startup', {
    mode: 'system',
    url: '',
    bypass: ''
  })
  const plans = await prepared(system)
  expect(plans).toEqual([{ config: fallback, source: 'Rust' }])
  expect(await applyProxy(system, 'guest', { tryRequest }, plans[0])).toBe('Rust')
  expect(tryRequest).toHaveBeenCalledOnce()
  for (const reply of [
    null,
    [fallback, fixed],
    [fixed],
    [fixed, fallback, { mode: 'direct' }],
    [{ ...fixed, proxyBypassRules: '*' }, fallback],
    [fixed, { mode: 'direct' }]
  ]) {
    const client = { tryRequest: vi.fn().mockResolvedValue(reply) }
    expect(await prepareStartupProxy(manual, client)(manual)).toEqual([
      { config: fixed, source: 'TypeScript' },
      { config: fallback, source: 'TypeScript' }
    ])
  }
  expect(await prepared(direct)).toEqual([
    { config: { mode: 'direct' }, source: 'TypeScript' },
    { config: fallback, source: 'TypeScript' }
  ])
  expect(() =>
    prepareStartupProxy({ ...manual, url: 'http://user:password@server' }, { tryRequest })
  ).toThrow()
  expect(tryRequest).toHaveBeenCalledOnce()
})
it('bounds the remaining wait after session restore and ignores a late startup response', async () => {
  vi.useFakeTimers()
  const client = { tryRequest: vi.fn() }
  let release!: (v: unknown) => void
  client.tryRequest.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve
      })
  )
  const count = electron.guestSetProxy.mock.calls.length
  try {
    const ready = prepareStartupProxy(direct, client)
    await vi.advanceTimersByTimeAsync(1000)
    const selected = ready(direct)
    await vi.advanceTimersByTimeAsync(200)
    const plans = await selected
    expect(plans[0]).toEqual({ config: { mode: 'direct' }, source: 'TypeScript' })
    expect(await applyProxy(direct, 'guest', client, plans[0])).toBe('TypeScript')
    release([{ mode: 'direct' }, { mode: 'system' }])
    await vi.runAllTimersAsync()
    expect(electron.guestSetProxy).toHaveBeenCalledTimes(count + 1)
    expect(client.tryRequest).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})
it('normalizes Chromium chains and rejects broken servers or embedded credentials before RPC', async () => {
  expect(resolveProxyConfig(manual)).toEqual(fixed)
  const tryRequest = vi.fn()
  for (const url of [
    'host:notaport',
    'foo:0',
    '127.0.0.1:65536',
    'https://example.test/path',
    'foo?x=1',
    'socks5://[::g]:1080',
    'user@host',
    'bad value',
    'http=;',
    'http=foo;misspelled=value'
  ]) {
    const input = { ...manual, url }
    expect(ProxySettingsSchema.safeParse(input).success).toBe(false)
    await expect(planProxy(input, { tryRequest })).rejects.toThrow()
  }
  for (const bypass of [
    '10.0.0.0/33',
    '::1/129',
    '<invalid>',
    '*.test:0',
    'http://foo/bar',
    'private@host',
    'a b'
  ]) {
    expect(ProxySettingsSchema.safeParse({ ...manual, bypass }).success).toBe(false)
  }
  expect(
    ProxySettingsSchema.safeParse({ ...direct, url: 'https://user:secret@server' }).success
  ).toBe(false)
  expect(tryRequest).not.toHaveBeenCalled()
})
it('rejects an altered proxy, bypass list or mode and tolerates an older sidecar', async () => {
  for (const plan of [
    null,
    { mode: 'direct' },
    { ...fixed, proxyRules: 'external' },
    { ...fixed, proxyBypassRules: '*' },
    { ...fixed, pacScript: 'extra' }
  ]) {
    const tryRequest = vi.fn().mockResolvedValue(plan)
    expect(await planProxy(manual, { tryRequest })).toEqual({ config: fixed, source: 'TypeScript' })
    expect(tryRequest).toHaveBeenCalledExactlyOnceWith('proxy.plan', manual)
  }
  const tryRequest = vi.fn().mockResolvedValue({ mode: 'direct' })
  expect((await planProxy({ ...manual, mode: 'none' }, { tryRequest })).source).toBe('Rust')
  expect(tryRequest).toHaveBeenCalledExactlyOnceWith('proxy.plan', {
    mode: 'none',
    url: '',
    bypass: ''
  })
})
it('only resolves the page origin and hides unsupported or private PAC results', async () => {
  const resolveProxy = vi.fn().mockResolvedValue('PROXY localhost:8080; SOCKS5 [::1]:1080; DIRECT')
  expect(await resolvePageProxy({ resolveProxy }, 'data:text/plain,test')).toBeNull()
  expect(
    await resolvePageProxy(
      { resolveProxy },
      'https://user:pass@site.test:8080/private?key=example#secret'
    )
  ).toEqual({
    origin: 'https://site.test:8080',
    routes: ['PROXY localhost:8080', 'SOCKS5 [::1]:1080', 'DIRECT']
  })
  expect(resolveProxy).toHaveBeenCalledExactlyOnceWith('https://site.test:8080/')
  for (const value of [
    '',
    'PROXY user:pass@host:8080',
    'PROXY host:80;unknown',
    'PROXY host:0',
    'HTTPS host:65536',
    'PROXY :80',
    'SOCKS a:b:c:90',
    'PROXY [::g]:88'
  ]) {
    resolveProxy.mockResolvedValue(value)
    expect(await resolvePageProxy({ resolveProxy }, 'http://site.test')).toBeNull()
  }
})
it('waits for a busy guest before rolling back a synchronous partition failure', async () => {
  const policy = new ProxyPolicy(async (p) => {
    await applyProxy(p)
  })
  await policy.change(direct, () => {})
  const original = electron.fromPartition.getMockImplementation()!
  let fail = true
  let finish!: () => void
  const order: string[] = []
  electron.fromPartition.mockImplementation((part) => {
    if (fail && part === 'h5-images') {
      fail = false
      throw new Error('partition unavailable')
    }
    return original(part)
  })
  electron.guestSetProxy
    .mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = () => {
            order.push('guest')
            resolve()
          }
        })
    )
    .mockImplementationOnce(async () => {
      order.push('rollback')
    })
  try {
    const status = await policy.settled()
    const changing = policy.change(manual, () => order.push('saved'))
    expect(status.current()).toBe(false)
    const rejection = expect(changing).rejects.toThrow('could not apply')
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    expect(order).toEqual([])
    finish()
    await rejection
    expect(order).toEqual(['guest', 'rollback'])
    expect(electron.guestSetProxy).toHaveBeenLastCalledWith({ mode: 'direct' })
    expect(policy.ready).toBe(true)
  } finally {
    electron.fromPartition.mockImplementation(original)
  }
})
it('does not resolve a failed policy automatically and bounds explicit route checks', async () => {
  vi.useFakeTimers()
  try {
    const raw = 'https://user:pass@site.test:8080/private?key=example#secret'
    const origin = 'https://site.test:8080'
    const routes = electron.routes
    const tryRequest = vi.fn().mockResolvedValue(null)
    expect(await inspectProxy(false, raw, 'guest', false)).toEqual({
      ready: false,
      origin,
      routes: []
    })
    expect(await inspectProxy(true, 'file:///private', 'guest', true)).toEqual({
      ready: true,
      origin: null,
      routes: []
    })
    for (const resolve of Object.values(routes)) expect(resolve).not.toHaveBeenCalled()
    routes.guest.mockResolvedValue('PROXY localhost:8080; DIRECT')
    routes.default.mockResolvedValue('PROXY localhost:8080; DIRECT')
    routes.images.mockRejectedValueOnce(new Error('unavailable'))
    routes.updater.mockImplementationOnce(() => new Promise(() => {}))
    const check = inspectProxy(false, raw, 'guest', true, { tryRequest })
    await vi.advanceTimersByTimeAsync(5000)
    const chain = ['PROXY localhost:8080', 'DIRECT']
    expect(await check).toEqual({
      ready: false,
      origin,
      routes: [chain, chain, null, null],
      comparison: { groups: [[0, 1]], missing: [2, 3], status: 'partial', source: 'TypeScript' }
    })
    for (const resolve of Object.values(routes))
      expect(resolve).toHaveBeenCalledExactlyOnceWith(origin + '/')
    expect(tryRequest).toHaveBeenCalledExactlyOnceWith('proxy.compare', {
      routes: [0, 0, null, null]
    })
    expect(vi.getTimerCount()).toBe(0)
    expect((await inspectProxy(true, raw, 'guest', false)).routes).toEqual([chain])
    expect(routes.default).toHaveBeenCalledOnce()
  } finally {
    vi.useRealTimers()
  }
})
it('refuses inconsistent comparison replies and keeps route order significant', async () => {
  const a = ['PROXY localhost:8080', 'DIRECT']
  const b = [...a].reverse()
  const expected = { groups: [[0, 2], [1]], missing: [3], status: 'different' }
  for (const result of [
    null,
    { ...expected, status: 'same' },
    { ...expected, groups: [[0, 1], [2]] },
    { ...expected, missing: [] }
  ]) {
    const tryRequest = vi.fn().mockResolvedValue(result)
    expect(await compareRoutes([a, b, [...a], null], { tryRequest })).toEqual({
      ...expected,
      source: 'TypeScript'
    })
    expect(tryRequest).toHaveBeenCalledExactlyOnceWith('proxy.compare', { routes: [0, 1, 0, null] })
  }
  await expect(compareRoutes([a])).rejects.toThrow('invalid session count')
})
it.each(['resync', 'newProfile', 'logout'] as const)(
  'rechecks only the restored profile after a failed proxy repair and %s',
  async (change) => {
    // Opaque ownership markers, no account or Passport session.
    let state: { account: object } | undefined = { account: {} }
    const refresh = vi.fn(async () => {})
    const repair = deferredProfileRefresh(() => state, refresh)!
    const apply = vi
      .fn()
      .mockRejectedValueOnce(new Error('unavailable'))
      .mockResolvedValue(undefined)
    const policy = new ProxyPolicy(apply)
    const pending = policy.afterRecovery().then(repair)
    await expect(policy.change(manual, () => {})).rejects.toThrow('could not apply')
    state =
      change === 'logout' ? undefined : change === 'newProfile' ? { account: {} } : { ...state }
    expect(refresh).not.toHaveBeenCalled()
    await policy.change(direct, () => {})
    await pending
    expect(refresh).toHaveBeenCalledTimes(change === 'resync' ? 1 : 0)
    await policy.change(manual, () => {})
    expect(refresh).toHaveBeenCalledTimes(change === 'resync' ? 1 : 0)
  }
)

it('holds a restored profile through failed repairs but keeps manual sign-in fail-fast', async () => {
  const apply = vi.fn().mockRejectedValueOnce(new Error('unavailable')).mockResolvedValue(undefined)
  const policy = new ProxyPolicy(apply)
  const refresh = vi.fn()
  const pending = policy.afterRecovery().then(refresh)
  await expect(policy.wait()).rejects.toThrow('could not configure')
  await expect(policy.change(manual, () => {})).rejects.toThrow('could not apply')
  await expect(
    policy.change(direct, () => {
      throw Error('storage')
    })
  ).rejects.toThrow('could not apply')
  await expect(policy.wait()).rejects.toThrow('could not configure')
  expect(refresh).not.toHaveBeenCalled()
  await policy.change(direct, () => {})
  await pending
  await policy.change(manual, () => {})
  expect(refresh).toHaveBeenCalledOnce()
  await expect(policy.afterRecovery()).resolves.toBeUndefined()
})
it('holds the save and network barrier until activation, then serializes and skips identical writes', async () => {
  let release!: () => void
  const order: string[] = []
  const policy = new ProxyPolicy(async (input) => {
    order.push(input.mode)
    if (input.mode === 'manual')
      await new Promise<void>((resolve) => {
        release = resolve
      })
  })
  const one = policy.change(manual, () => order.push('commit'))
  const ready = policy.wait().then(() => order.push('ready'))
  const two = policy.change(direct, () => order.push('commit'))
  await Promise.resolve()
  expect(order).toEqual(['manual'])
  release()
  await Promise.all([one, two, ready])
  expect(order).toEqual(['manual', 'commit', 'none', 'commit', 'ready'])
  await policy.change({ ...direct }, () => {})
  expect(order).toHaveLength(5)
})
it('rolls back both activation and disk failures and blocks sign-in after failed rollback', async () => {
  const apply = vi.fn().mockResolvedValue(undefined)
  const policy = new ProxyPolicy(apply)
  const save = vi.fn()
  await policy.change(direct, save)
  apply.mockRejectedValueOnce(new Error('temporary'))
  await expect(policy.change(manual, save)).rejects.toThrow('could not apply')
  expect(save).toHaveBeenCalledOnce()
  await expect(
    policy.change(manual, () => {
      throw new Error('permission denied')
    })
  ).rejects.toThrow('could not apply')
  expect(apply.mock.calls.map(([v]) => v.mode)).toEqual([
    'none',
    'manual',
    'none',
    'manual',
    'none'
  ])
  await expect(policy.wait()).resolves.toBeUndefined()
  apply.mockRejectedValueOnce(new Error('failed')).mockRejectedValueOnce(new Error('rollback'))
  await expect(policy.change(manual, save)).rejects.toThrow('could not restore')
  await expect(policy.wait()).rejects.toThrow('could not configure')
  const failed = await policy.settled()
  expect(failed.ready).toBe(false)
  await policy.change(direct, save)
  expect(policy.ready).toBe(true)
  expect(failed.current()).toBe(false)
  await expect(policy.wait()).resolves.toBeUndefined()
})
if (process.env.LARTO_TEST_SIDECAR)
  it('checks complete, split, missing and unavailable routes using Rust', async () => {
    const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR })
    const a = ['DIRECT']
    const b = ['PROXY localhost:8080']
    try {
      for (const routes of [
        [a, a, a, a],
        [a, b, a, null],
        [null, a, a, a],
        [null, null, null, null]
      ]) {
        const local = await compareRoutes(routes)
        expect(await compareRoutes(routes, client)).toEqual({ ...local, source: 'Rust' })
      }
    } finally {
      await client.close()
    }
  })
if (process.env.LARTO_TEST_SIDECAR)
  it('uses a real Rust proxy plan and preserves the same rules on settings round trips', async () => {
    const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR })
    try {
      for (const input of [
        direct,
        { ...direct, mode: 'system' as const },
        manual,
        ...[
          'http://127.0.0.1:7890/',
          'HTTPS://测试.中国:1234',
          'socks4://foo,bar,direct://',
          'socks=[::1]:7890;ftp=foo',
          'http=one;http=two;'
        ].map((url) => ({ ...manual, url }))
      ]) {
        const expected = resolveProxyConfig(input)
        expect(await planProxy(input, { tryRequest: client.tryRequest.bind(client) })).toEqual({
          source: 'Rust',
          config: expected
        })
        const plans = await prepareStartupProxy(input, client)(input)
        expect(plans).toEqual([
          { config: expected, source: 'Rust' },
          ...(expected.mode === 'system' ? [] : [{ config: { mode: 'system' }, source: 'Rust' }])
        ])
        const normalized = await client.request<{ proxy: unknown }>('settings.normalize', {
          settings: { proxy: input }
        })
        expect(normalized.proxy).toEqual(ProxySettingsSchema.parse(input))
      }
    } finally {
      await client.close()
    }
  })
