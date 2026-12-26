export const storageKinds = [
  'webStorage',
  'indexedDB',
  'cacheStorage',
  'serviceWorkers',
  'fileSystems'
] as const
export type StorageKind = (typeof storageKinds)[number]
export type CacheSelection = 'cache' | 'all' | { scope: 'origin'; kinds: StorageKind[] }
export interface SiteData {
  origin: string
  // Chrome's quota breakdown excludes Web Storage. Missing measurements are not zero.
  bytes: Partial<Record<StorageKind, number>>
}
