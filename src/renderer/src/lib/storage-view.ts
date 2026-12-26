import type { StorageArea, StorageRow, StorageSnapshot } from '@shared/web-storage'

export type Change = 'added' | 'modified' | 'removed'
export type Entry = {
  row: StorageRow
  bytes: number
  beforeBytes?: number
} & (
  | { index: number; change?: 'added' | 'modified' }
  | { change: 'removed'; previous: number; index?: never }
)

/** The only retained history is the previous key preview and size for
 * removed entries. Mutations always use the current snapshot's indexes. */
export function storageEntries(
  data: StorageSnapshot,
  area: StorageArea,
  before?: StorageSnapshot
): Entry[] {
  const usage = data.usage[area]
  const diff = usage.changes
  const added = new Set(diff?.added)
  const modified = new Set(diff?.modified)
  const oldSizes = new Map<number, number>()
  if (before && diff?.complete) {
    diff.current.forEach((i, old) => {
      if (i !== null && modified.has(i)) oldSizes.set(i, before.usage[area].sizes[old]!)
    })
  }
  const entries: Entry[] = usage.largestFirst.map((index) => ({
    row: data.rows[area][index]!,
    index,
    bytes: usage.sizes[index]!,
    ...(added.has(index)
      ? { change: 'added' as const }
      : modified.has(index)
        ? { change: 'modified' as const, beforeBytes: oldSizes.get(index)! }
        : {})
  }))
  if (before && diff?.removed.length) {
    for (const previous of diff.removed) {
      entries.push({
        row: before.rows[area][previous]!,
        bytes: before.usage[area].sizes[previous]!,
        change: 'removed',
        previous
      })
    }
    entries.sort((a, b) => b.bytes - a.bytes)
  }
  return entries
}

export function orderedEntries(entries: Entry[], largest: boolean, query: string, filter?: Change) {
  const text = query.toLowerCase()
  const found = entries.filter(
    (e) => (!filter || filter === e.change) && e.row.key.toLowerCase().includes(text)
  )
  return largest ? found : found.sort((a, b) => a.row.key.localeCompare(b.row.key))
}

/** undefined means initial selection. null deliberately leaves actions empty. */
export function restoreEntry(
  entries: Entry[],
  data: StorageSnapshot,
  area: StorageArea,
  selected: Entry | null | undefined,
  savedKey?: string
): Entry | null | undefined {
  if (savedKey !== undefined) {
    return (
      entries.find(
        (e) =>
          e.change !== 'removed' && e.row.keyUnits === savedKey.length && e.row.key === savedKey
      ) ?? null
    )
  }
  if (!selected || selected.change === 'removed') return selected === undefined ? undefined : null
  const next = data.usage[area].changes?.current[selected.index]
  if (next === undefined) return null
  return (
    entries.find((e) =>
      next === null ? e.change === 'removed' && e.previous === selected.index : e.index === next
    ) ?? null
  )
}
