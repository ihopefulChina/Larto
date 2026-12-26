import { expect, it, vi } from 'vitest'
import { ENV_ENDPOINTS, GUEST_PARTITION } from '../src/shared/constants'

const sessions = vi.hoisted(() => {
  const legacy = { clearData: vi.fn(async () => undefined) }
  const cookies = { set: vi.fn(), remove: vi.fn(), get: vi.fn(async () => []) }
  return { legacy, cookies }
})
vi.mock('electron', () => ({
  session: {
    fromPartition: (name: string) =>
      name.startsWith('persist:') ? sessions.legacy : { cookies: sessions.cookies }
  }
}))

it('purges legacy identity storage and orders sign-out after a pending memory-jar write', async () => {
  const { guestManager } = await import('../src/main/guest')
  await guestManager.configureSession(false, () => 'feishu')
  expect(guestManager.partition).not.toBe(GUEST_PARTITION)
  expect(guestManager.partition.startsWith('persist:')).toBe(false)
  expect(sessions.legacy.clearData).toHaveBeenCalledWith({
    dataTypes: ['cookies'],
    origins: [ENV_ENDPOINTS.feishu.passport, ENV_ENDPOINTS.lark.passport],
    originMatchingMode: 'origin-in-all-contexts'
  })
  const cookie = {
    name: 'device',
    value: 'fixture',
    domain: '.feishu.cn',
    path: '/',
    httpOnly: true,
    secure: true,
    expirationDate: 2e9
  }
  guestManager.setAdoptProvider(() => [cookie])
  let finishWrite!: () => void
  sessions.cookies.set.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finishWrite = resolve
      })
  )
  const first = guestManager.adoptAccountCookies()
  await vi.waitFor(() => expect(sessions.cookies.set).toHaveBeenCalledOnce())
  guestManager.setAdoptProvider(() => null)
  const clear = guestManager.adoptAccountCookies()
  expect(sessions.cookies.remove).not.toHaveBeenCalled()
  expect(sessions.cookies.set.mock.calls[0]?.[0]).not.toHaveProperty('expirationDate')
  finishWrite()
  await Promise.all([first, clear, guestManager.waitForCookieSync()])
  expect(sessions.cookies.remove).toHaveBeenCalledWith('https://feishu.cn/', 'device')
})

it('tries every account cookie even after an error, then retries only the failed removals', async () => {
  const { guestManager } = await import('../src/main/guest')
  const jar = sessions.cookies
  jar.remove.mockClear()
  const cookies = ['device-one', 'device-two', 'device-three'].map((name) => ({
    domain: '.feishu.cn',
    path: '/',
    name,
    value: 'fixture',
    secure: true,
    httpOnly: true
  }))
  guestManager.setAdoptProvider(() => cookies)
  await guestManager.adoptAccountCookies()
  guestManager.setAdoptProvider(() => null)
  jar.remove.mockRejectedValueOnce(new Error('private'))
  await expect(guestManager.adoptAccountCookies()).rejects.toThrow()
  const attempts = jar.remove.mock.calls.map((a) => a[1])
  await guestManager.adoptAccountCookies()
  expect(attempts).toEqual(cookies.map((c) => c.name))
  expect(jar.remove.mock.calls.map((a) => a[1])).toEqual([
    'device-one',
    'device-two',
    'device-three',
    'device-one'
  ])
})

// Cookie API only. Empty values never represent a login.
it.each([0, 1])('retracts the whole mirrored pair on failure at position %i', async (position) => {
  const { guestManager } = await import('../src/main/guest')
  const jar = sessions.cookies
  const cookies = ['session', 'session_list', 'device'].map((name) => ({
    domain: '.feishu.cn',
    path: '/',
    name,
    value: '',
    secure: true,
    httpOnly: true
  }))
  guestManager.setAdoptProvider(() => cookies)
  await guestManager.adoptAccountCookies()
  jar.remove.mockClear()
  jar.set.mockClear()
  if (position === 1) jar.set.mockResolvedValueOnce(undefined)
  jar.set.mockRejectedValueOnce(new Error('write failed'))
  const sync = guestManager.adoptAccountCookies()
  // Identity changes have already committed. Only the owner reports the
  // failure, while IPC callers wait for it without requesting a second login.
  await expect(sync).rejects.toThrow('synchronization incomplete')
  await expect(guestManager.waitForCookieSync()).resolves.toBeUndefined()
  expect(jar.set.mock.calls.map((args) => args[0].name)).toEqual(
    position === 0 ? ['session', 'device'] : ['session', 'session_list', 'device']
  )
  expect(jar.remove.mock.calls.map((args) => args[1])).toEqual(['session', 'session_list'])
  jar.set.mockClear()
  await guestManager.adoptAccountCookies()
  expect(jar.set.mock.calls.map((args) => args[0].name)).toEqual(cookies.map((c) => c.name))
  guestManager.setAdoptProvider(() => null)
  await guestManager.adoptAccountCookies()
})

it.each(['device', 'session', 'session_list'])(
  'reads the next web cookie change only after a non-credential failure (%s)',
  async (name) => {
    const { guestManager } = await import('../src/main/guest')
    const manager = new (guestManager.constructor as new () => typeof guestManager)()
    await manager.configureSession(false, () => 'feishu')
    const jar = sessions.cookies
    manager.setAdoptProvider(() => [
      { domain: '.feishu.cn', path: '/', name, value: '', secure: true, httpOnly: true }
    ])
    await manager.adoptAccountCookies()
    manager.setAdoptProvider(() => null)
    jar.remove.mockRejectedValueOnce(new Error('incomplete removal'))
    await expect(manager.adoptAccountCookies()).rejects.toThrow('synchronization incomplete')
    jar.get.mockClear()
    vi.useFakeTimers()
    try {
      manager['passportCookieChanged']('accounts.feishu.cn')
      manager['passportCookieChanged']('accounts.feishu.cn')
      await vi.advanceTimersByTimeAsync(201)
      expect(jar.get).toHaveBeenCalledTimes(name === 'device' ? 1 : 0)
      await manager.adoptAccountCookies()
      jar.get.mockClear()
      manager['passportCookieChanged']('accounts.feishu.cn')
      await vi.advanceTimersByTimeAsync(201)
      expect(jar.get).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  }
)
