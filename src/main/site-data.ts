import { isDeepStrictEqual } from 'node:util'
import type { Session, WebContents } from 'electron'
import { storageKinds, type CacheSelection, type SiteData } from '@shared/site-data'
import type { RustSidecarClient } from './rust-sidecar'

export class ClearFailure extends Error {
  constructor(
    readonly reason: 'changed' | 'interrupted' | 'reloadFailed',
    cause?: unknown
  ) {
    super(
      reason === 'reloadFailed' ? 'data cleared but reload failed' : 'site data target changed',
      { cause }
    )
  }
}

const dataTypes = ['localStorage', 'indexedDB', 'serviceWorkers', 'fileSystems'] as const
type Plan = {
  caches: boolean
  partition: boolean
  dataTypes: (typeof dataTypes)[number][]
  cacheStorage: boolean
}

export async function readClearPlan(
  selection: CacheSelection,
  client?: Pick<RustSidecarClient, 'request'>
) {
  let expected: Plan
  let params: Record<string, unknown>
  if (selection === 'cache' || selection === 'all') {
    expected = { caches: true, partition: selection === 'all', dataTypes: [], cacheStorage: false }
    params = { scope: selection }
  } else {
    if (
      !selection ||
      selection.scope !== 'origin' ||
      Object.keys(selection).length !== 2 ||
      !Array.isArray(selection.kinds) ||
      !selection.kinds.length ||
      selection.kinds.length > storageKinds.length ||
      new Set(selection.kinds).size !== selection.kinds.length ||
      !Array.from(selection.kinds).every((kind) => storageKinds.includes(kind))
    ) {
      throw new Error('invalid site data selection')
    }
    const kinds = selection.kinds
    expected = {
      caches: false,
      partition: false,
      dataTypes: dataTypes.filter((type) =>
        kinds.includes(type === 'localStorage' ? 'webStorage' : type)
      ),
      cacheStorage: kinds.includes('cacheStorage')
    }
    params = { scope: 'origin', kinds: [...kinds] }
  }
  if (client) {
    try {
      const result = await client.request<Plan>('site_data.plan', params)
      if (isDeepStrictEqual(result, expected)) return { ...result, source: 'Rust' as const }
    } catch {
      // A missing method or timeout is safe to fall back from: no data has been removed yet.
    }
  }
  return { ...expected, source: 'TypeScript' as const }
}

// Do not read keys, values, database names or cookies for this preview.
export async function storageUsage(guest: WebContents, origin: string): Promise<SiteData> {
  const bytes: SiteData['bytes'] = {}
  let timer: NodeJS.Timeout | undefined
  try {
    const result = await Promise.race([
      guest.debugger.sendCommand('Storage.getUsageAndQuota', { origin }),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), 1200)
      })
    ])
    for (const item of result?.usageBreakdown ?? []) {
      const kind = storageKinds.find(
        (k) => k !== 'webStorage' && k.toLowerCase() === item.storageType?.replaceAll('_', '')
      )
      if (kind && Number.isSafeInteger(item.usage) && item.usage >= 0) bytes[kind] = item.usage
    }
  } catch {
    // The inspector can disconnect. The host can still clear this origin without CDP.
  } finally {
    clearTimeout(timer)
  }
  return { origin, bytes }
}

export async function clearOriginData(ses: Session, origin: string, plan: Plan, check: () => void) {
  // Electron 44: clearStorageData({origin}) skips sessionStorage, while clearData
  // doesn't offer Cache Storage. Never omit the type list or include shared cookies.
  if (plan.dataTypes.length) {
    check()
    await ses.clearData({
      origins: [origin],
      originMatchingMode: 'origin-in-all-contexts',
      dataTypes: plan.dataTypes
    })
  }
  if (plan.cacheStorage) {
    check()
    await ses.clearStorageData({ origin, storages: ['cachestorage'] })
  }
}
