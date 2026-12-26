import { afterEach, expect, it, vi } from 'vitest'
import {
  navigateTo,
  clearRecentAddresses,
  removeRecentAddress
} from '../src/renderer/src/components/UrlBar'

const { invoke, webview, loadUrlAndWait } = vi.hoisted(() => ({
  invoke: vi.fn(),
  webview: new EventTarget(),
  loadUrlAndWait: vi.fn(async (_url: string) => {})
}))
vi.mock('@/lib/bridge', () => ({ invoke }))
vi.mock('@/lib/popoverShield', () => ({}))
vi.mock('@/store/app', () => ({}))
vi.mock('@/store/simulator', () => ({
  useSimulator: { getState: () => ({ url: 'about:blank', webview }) },
  simulatorActions: { loadUrlAndWait }
}))

it('opens once without putting a private address in planner requests or history', async () => {
  const url = 'https://example.test/callback?code=private'
  await navigateTo(url, undefined, 'once')
  expect(invoke).not.toHaveBeenCalled()
  expect(loadUrlAndWait).toHaveBeenCalledExactlyOnceWith(url, undefined)
  const edit = vi.fn(() => true)
  await navigateTo('localhost:70000', edit, 'once')
  expect(edit).toHaveBeenCalledWith('invalidPort')
  expect(loadUrlAndWait).toHaveBeenCalledTimes(1)
})

afterEach(() => {
  invoke.mockReset()
  loadUrlAndWait.mockClear()
})

it('does not resurrect deleted entries when normalization finishes late, or save credentials', async () => {
  for (const action of ['clear', 'same', 'other', 'credentials']) {
    invoke.mockReset()
    const url =
      action === 'credentials' ? 'https://user:private@example.test' : 'https://example.test/'
    invoke.mockResolvedValueOnce({ url }).mockResolvedValue([])
    const navigation = navigateTo(url)
    expect(invoke).toHaveBeenNthCalledWith(1, 'url:inspect', url)
    if (action === 'clear') await clearRecentAddresses()
    if (action === 'same') await removeRecentAddress('https://example.test')
    if (action === 'other') await removeRecentAddress('https://other.test')
    await navigation
    expect(loadUrlAndWait).toHaveBeenLastCalledWith(url, action === 'other' ? {} : undefined)
    expect(invoke.mock.calls.filter(([method]) => method === 'settings:pushHistory')).toHaveLength(
      0
    )
  }
})

it('carries the initial deletion revision from inspection or the earlier OS event', async () => {
  const url = 'http://localhost:5173'
  invoke.mockResolvedValue({ url, history: { since: 7 } })
  await navigateTo(url)
  expect(loadUrlAndWait).toHaveBeenLastCalledWith(url, { since: 7 })
  await navigateTo(url, undefined, { since: 4 })
  expect(loadUrlAndWait).toHaveBeenLastCalledWith(url, { since: 4 })
})

it('uses local normalization if the IPC is missing, dropping older asynchronous submissions', async () => {
  let complete!: (result: { url: string }) => void
  invoke
    .mockReturnValueOnce(
      new Promise<{ url: string }>((resolve) => {
        complete = resolve
      })
    )
    .mockRejectedValueOnce(new Error('missing IPC'))
    .mockResolvedValue([])
  const stale = navigateTo('example.org')
  await navigateTo('localhost:5173')
  complete({ url: 'http://example.org' })
  await stale
  expect(loadUrlAndWait).toHaveBeenCalledExactlyOnceWith('http://localhost:5173', {})
})

it('rejects obsolete IPC destinations for broken schemes and pasted deep links', async () => {
  const finish = vi.fn(() => true)
  invoke.mockResolvedValueOnce({ url: 'http://https:/localhost:3000' })
  await navigateTo('https:/localhost:3000', finish)
  expect(finish).toHaveBeenLastCalledWith('invalidUrl')
  expect(loadUrlAndWait).not.toHaveBeenCalled()
  const raw = 'opdev://open?url=https%3A%2F%2Fexample.org%2Fdemo'
  invoke.mockResolvedValueOnce({ url: raw }).mockResolvedValue([])
  await navigateTo(raw, finish)
  expect(loadUrlAndWait).toHaveBeenCalledExactlyOnceWith('https://example.org/demo', {})
})

it('drops a slow result superseded by a main-frame navigation, ignoring child frames', async () => {
  invoke
    .mockResolvedValueOnce({ url: 'https://example.org/old' })
    .mockResolvedValueOnce({ url: 'https://example.org/current' })
    .mockResolvedValue([])
  for (const isMainFrame of [true, false]) {
    const pending = navigateTo(
      isMainFrame ? 'https://example.org/old' : 'https://example.org/current'
    )
    webview.dispatchEvent(Object.assign(new Event('did-start-navigation'), { isMainFrame }))
    await pending
  }
  expect(loadUrlAndWait).toHaveBeenCalledExactlyOnceWith('https://example.org/current', {})
})

it('preserves an invalid draft on missing or malformed IPC and never saves a cancelled edit', async () => {
  const finish = vi.fn(() => true)
  for (const result of [
    null,
    'https://wrong.test/',
    {},
    { error: 'wrong' },
    { url: 'bad', error: 'empty' }
  ]) {
    invoke.mockResolvedValueOnce(result)
    await navigateTo('localhost:9x', finish)
    expect(finish).toHaveBeenLastCalledWith('invalidPort')
  }
  invoke.mockResolvedValueOnce({ url: 'http://localhost:3000' })
  await navigateTo('localhost:3000', () => false)
  await navigateTo('x'.repeat(2049), finish)
  expect(finish).toHaveBeenLastCalledWith('tooLong')
  expect(invoke).toHaveBeenCalledTimes(6)
  expect(loadUrlAndWait).not.toHaveBeenCalled()
})
