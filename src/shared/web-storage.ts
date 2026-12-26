/** Internal only. No storage API is installed in the guest main world. */
export const STORAGE_COMMAND = 'larto:inspect-web-storage'
export const STORAGE_AUTHORIZE = 'larto:authorize-web-storage-write'
export const STORAGE_REPLY = 'larto:web-storage-result'
export const MAX_STORAGE_ROWS = 4096
export const MAX_KEY_UNITS = 512
export const MAX_VALUE_UNITS = 131072
export const areas = ['local', 'session'] as const
export type StorageArea = (typeof areas)[number]
export interface StorageRow {
  key: string
  keyUnits: number
  valueUnits: number
}
export type StorageList = Record<StorageArea, StorageRow[]>
export type StorageCommand =
  | { op: 'list'; previous?: string }
  | { op: 'add'; snapshot: string; area: StorageArea; key: string; value: string }
  | { op: 'read' | 'delete'; snapshot: string; area: StorageArea; index: number }
  | { op: 'update'; snapshot: string; area: StorageArea; index: number; value: string }
export function changesStorage(command: StorageCommand) {
  return command.op === 'add' || command.op === 'update' || command.op === 'delete'
}

export function exceedsStorageLimit(key: string, value: string) {
  return key.length > MAX_KEY_UNITS || value.length > MAX_VALUE_UNITS
}

export interface StorageRequest {
  id: string
  documentId: string
  origin: string
  owner: string
  deadline?: number
  command: StorageCommand | { op: 'forget' }
}
export type StorageFailure =
  'changed' | 'exists' | 'quota' | 'unavailable' | 'expired' | 'large' | 'unknown'
export type StorageResult =
  | { kind: 'saved' }
  | { kind: 'value'; value: string; truncated: boolean }
  | { kind: 'error'; reason: StorageFailure }
export interface AreaComparison {
  previousCount: number
  links: ([previous: number, changed: boolean] | null)[]
  complete: boolean
}
export interface StorageChanges {
  /** Current index for each old row, or null when missing. */
  current: (number | null)[]
  added: number[]
  modified: number[]
  /** Old indexes. These are never valid storage operation targets. */
  removed: number[]
  complete: boolean
}
export type StorageComparison = Record<StorageArea, AreaComparison>
interface ListedStorage {
  kind: 'rows'
  rows: StorageList
  counts: Record<StorageArea, number>
}
export type GuestStorageReply = StorageResult | (ListedStorage & { comparison?: StorageComparison })
export interface AreaUsage {
  bytes: number
  sizes: number[]
  largestFirst: number[]
  changes?: StorageChanges
}
export type StorageUsage = Record<StorageArea, AreaUsage> & { bytes: number }
export type StorageSnapshot = ListedStorage & {
  snapshot: string
  origin: string
  usage: StorageUsage
  source: 'Rust' | 'TypeScript'
}
export type StorageResponse = StorageResult | StorageSnapshot
