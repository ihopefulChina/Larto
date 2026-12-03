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
