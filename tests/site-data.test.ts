import type { WebContents } from 'electron'
import { expect, it, vi } from 'vitest'
import { readClearPlan, storageUsage } from '../src/main/site-data'
import { storageKinds, type CacheSelection } from '../src/shared/site-data'
import { RustSidecarClient } from '../src/main/rust-sidecar'
import { guestManager } from '../src/main/guest'

const selection: CacheSelection = { scope: 'origin', kinds: [...storageKinds] }
const localPlan = {
  caches: false,
  partition: false,
  cacheStorage: true,
  dataTypes: ['localStorage', 'indexedDB', 'serviceWorkers', 'fileSystems']
}

it('rejects implicit wipes, empty and duplicate lists, unknown data and supplied origins before IPC', async () => {
  const request = vi.fn()
  for (const value of [
    null,
    undefined,
    '',
    'origin',
    {},
    { scope: 'all' },
    { scope: 'origin', kinds: [] },
    { scope: 'origin', kinds: ['cookies'] },
    { scope: 'origin', kinds: ['indexedDB', 'indexedDB'] },
    { ...selection, origin: 'https://other.test' }
  ]) {
    await expect(readClearPlan(value as CacheSelection, { request })).rejects.toThrow('invalid')
  }
  expect(request).not.toHaveBeenCalled()
})

it('checks the exact deletion scope before execution and falls back without sending origin or cookie data', async () => {
  const request = vi
    .fn()
    .mockRejectedValueOnce(new Error('unknown method'))
    .mockResolvedValueOnce({ ...localPlan, partition: true })
    .mockResolvedValueOnce({ ...localPlan, dataTypes: ['cookies'] })
    .mockResolvedValueOnce({ ...localPlan, cacheStorage: false })
    .mockResolvedValueOnce(localPlan)
  for (const source of ['TypeScript', 'TypeScript', 'TypeScript', 'TypeScript', 'Rust']) {
    expect(await readClearPlan(selection, { request })).toEqual({ ...localPlan, source })
    expect(request).toHaveBeenLastCalledWith('site_data.plan', selection)
  }
})

it('returns only measured sizes, never reports missing data as zero or reads keys', async () => {
  const sendCommand = vi
    .fn()
    .mockResolvedValueOnce({
      usageBreakdown: [
        { storageType: 'indexeddb', usage: 0 },
        { storageType: 'file_systems', usage: -5 },
        { storageType: 'cache_storage', usage: 65536 },
        { storageType: 'cookies', usage: 1337 },
        { storageType: 'service_workers', usage: Infinity }
      ]
    })
    .mockRejectedValueOnce(new Error('detached'))
  const guest = { debugger: { sendCommand } } as unknown as WebContents
  const origin = 'http://127.0.0.1:8000'
  expect(await storageUsage(guest, origin)).toEqual({
    origin,
    bytes: { indexedDB: 0, cacheStorage: 65536 }
  })
  expect(await storageUsage(guest, origin)).toEqual({ origin, bytes: {} })
  expect(sendCommand).toHaveBeenCalledWith('Storage.getUsageAndQuota', { origin })
})

function fixture() {
  const session = {
    clearCache: vi.fn(),
    clearCodeCaches: vi.fn(),
    clearStorageData: vi.fn(),
    clearData: vi.fn()
  }
  const guest = {
    session,
    id: 9,
    isDestroyed: () => false,
    getURL: () => 'https://example.test:8443/page?a=1#abc',
    isLoadingMainFrame: vi.fn(() => false),
    isLoading: vi.fn(() => false),
    reload: vi.fn(),
    stop: vi.fn()
  }
  const manager = new (guestManager.constructor as new () => typeof guestManager)()
  Object.assign(manager, { guest, rendererReady: true, documentId: 'current' })
  manager.clearFiles = vi.fn()
  const restore = vi.spyOn(manager, 'adoptAccountCookies').mockResolvedValue(undefined)
  return { manager, session, guest, restore }
}

it('binds an origin to the confirmed document and never clears a replacement while waiting for the sidecar', async () => {
  const { manager, session, guest } = fixture()
  const request = vi.fn(async () => {
    manager.registerDocument('replacement')
    return localPlan
  })
  manager.siteDataClient = { request }
  for (const token of [undefined, '', 'stale'])
    await expect(manager.clearCache(9, selection, token)).rejects.toThrow('target')
  expect(request).not.toHaveBeenCalled()
  await expect(manager.clearCache(9, selection, 'current')).rejects.toMatchObject({
    reason: 'changed'
  })
  expect(request).toHaveBeenCalledOnce()
  expect(session.clearData).not.toHaveBeenCalled()
  expect(session.clearStorageData).not.toHaveBeenCalled()
  expect(guest.reload).not.toHaveBeenCalled()
})

it('does not reset other origins or queue a reload after an intervening navigation', async () => {
  const { manager, session, restore, guest } = fixture()
  session.clearData.mockImplementation(() => guest.isLoadingMainFrame.mockReturnValue(true))
  await expect(manager.clearCache(9, selection, 'current')).rejects.toMatchObject({
    reason: 'interrupted'
  })
  expect(session.clearData).toHaveBeenCalledWith({
    origins: ['https://example.test:8443'],
    originMatchingMode: 'origin-in-all-contexts',
    dataTypes: localPlan.dataTypes
  })
  expect(session.clearStorageData).not.toHaveBeenCalled()
  expect(manager.clearFiles).not.toHaveBeenCalled()
  expect(restore).not.toHaveBeenCalled()
  expect(guest.stop).not.toHaveBeenCalled()
  expect(guest.reload).not.toHaveBeenCalled()
})

it('rejects concurrent clearing and checks the queued reload before stopping any newer load', async () => {
  const { manager, session, guest } = fixture()
  let finish!: () => void
  Object.assign(manager, {
    reloadQueue: new Promise<void>((resolve) => {
      finish = resolve
    })
  })
  const pending = manager.clearCache(9, 'cache')
  await expect(manager.clearCache(9, 'all')).rejects.toThrow('not ready')
  await vi.waitFor(() => expect(session.clearCodeCaches).toHaveBeenCalledOnce())
  guest.isLoadingMainFrame.mockReturnValue(true)
  finish()
  await expect(pending).rejects.toMatchObject({ reason: 'reloadFailed' })
  expect(guest.isLoading).not.toHaveBeenCalled()
  expect(guest.stop).not.toHaveBeenCalled()
  expect(guest.reload).not.toHaveBeenCalled()
})

it('avoids wiping storage when cache eviction fails and restores the account mirror even on a partial partition failure', async () => {
  const { manager, session, restore, guest } = fixture()
  session.clearCodeCaches.mockRejectedValueOnce(new Error('eviction failed'))
  await expect(manager.clearCache(9, 'all')).rejects.toThrow('eviction failed')
  expect(session.clearStorageData).not.toHaveBeenCalled()
  expect(manager.clearFiles).not.toHaveBeenCalled()
  session.clearStorageData.mockRejectedValueOnce(new Error('partial wipe'))
  await expect(manager.clearCache(9, 'all')).rejects.toThrow('partial wipe')
  expect(restore).toHaveBeenCalledOnce()
  expect(guest.reload).not.toHaveBeenCalled()
})

it('reports exactly the failed cookie restore after a full wipe and never reloads the broken session', async () => {
  const { manager, session, restore, guest } = fixture()
  const observed = vi.fn()
  manager.on('restoringCookies', observed)
  const failure = new Error('cookie mirror failed')
  restore.mockRejectedValueOnce(failure)
  await expect(manager.clearCache(9, 'all')).rejects.toBe(failure)
  expect(session.clearStorageData).toHaveBeenCalledOnce()
  expect(guest.reload).not.toHaveBeenCalled()
  expect(restore).toHaveBeenCalledOnce()
  expect(observed).toHaveBeenCalledExactlyOnceWith(restore.mock.results[0]!.value)
})

if (process.env.LARTO_TEST_SIDECAR) {
  it('agrees with the built Rust sidecar on both global scopes and all 31 origin subsets', async () => {
    const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR })
    try {
      const inputs: CacheSelection[] = ['cache', 'all']
      for (let i = 1; i < 32; i++)
        inputs.push({
          scope: 'origin',
          kinds: storageKinds.filter((_, j) => i & (1 << j)).reverse()
        })
      for (const selection of inputs)
        expect(await readClearPlan(selection, client)).toEqual({
          ...(await readClearPlan(selection)),
          source: 'Rust'
        })
    } finally {
      await client.close()
    }
  })
}
