import {
  MAX_STORAGE_ROWS,
  MAX_KEY_UNITS,
  MAX_VALUE_UNITS,
  areas,
  type GuestStorageReply,
  type AreaComparison,
  type StorageArea,
  type StorageRequest,
  type StorageList
} from '@shared/web-storage'

type Entry = { key: string; value: string }

function compare(before: Entry[], after: Entry[], complete: boolean): AreaComparison {
  const indexes = new Map(before.map(({ key }, i) => [key, i]))
  return {
    previousCount: before.length,
    complete,
    links: after.map(({ key, value }) => {
      const i = indexes.get(key)
      return i === undefined ? null : [i, before[i]!.value !== value]
    })
  }
}

/** The isolated world keeps the original values. Even for a delete the value
 * never needs to leave the page. Storage keys may shadow built-in methods. */
export class WebStorageInspector {
  private cache:
    | undefined
    | {
        owner: string
        snapshot: string
        entries: Record<StorageArea, Entry[]>
        counts: Record<StorageArea, number>
      }

  handle({ id, owner, command }: StorageRequest, page: Window): GuestStorageReply {
    const invalid = { kind: 'error', reason: 'expired' } as const
    if (command.op === 'forget') {
      if (this.cache?.owner === owner) this.cache = undefined
      return invalid
    }
    try {
      const storage = (area: StorageArea) =>
        area === 'local' ? page.localStorage : page.sessionStorage
      const proto = Storage.prototype
      if (command.op === 'list') {
        const previous =
          this.cache?.owner === owner && this.cache.snapshot === command.previous
            ? this.cache
            : undefined
        this.cache = undefined
        const entries: Record<StorageArea, Entry[]> = { local: [], session: [] }
        const rows: StorageList = { local: [], session: [] }
        const counts = { local: 0, session: 0 }
        for (const area of areas) {
          const store = storage(area)
          counts[area] = store.length
          for (let i = 0; i < Math.min(counts[area], MAX_STORAGE_ROWS); i++) {
            const key = proto.key.call(store, i)
            if (key === null) continue
            const value = proto.getItem.call(store, key)
            if (value === null) continue
            entries[area].push({ key, value })
            rows[area].push({
              key: key.slice(0, MAX_KEY_UNITS),
              keyUnits: key.length,
              valueUnits: value.length
            })
          }
        }
        this.cache = { owner, snapshot: id, entries, counts }
        if (!previous) return { kind: 'rows', rows, counts }
        const changes = (area: StorageArea) =>
          compare(
            previous.entries[area],
            entries[area],
            previous.entries[area].length === previous.counts[area] &&
              entries[area].length === counts[area]
          )
        return {
          kind: 'rows',
          rows,
          counts,
          comparison: { local: changes('local'), session: changes('session') }
        }
      }
      const cache = this.cache
      if (
        !cache ||
        cache.owner !== owner ||
        cache.snapshot !== command.snapshot ||
        !areas.includes(command.area)
      )
        return invalid
      const store = storage(command.area)
      if (command.op === 'add') {
        if (command.key.length > MAX_KEY_UNITS || command.value.length > MAX_VALUE_UNITS)
          return { kind: 'error', reason: 'large' }
        if (proto.getItem.call(store, command.key) !== null)
          return { kind: 'error', reason: 'exists' }
        proto.setItem.call(store, command.key, command.value)
      } else {
        if (!Number.isInteger(command.index)) return invalid
        const entry = cache.entries[command.area][command.index]
        if (!entry) return invalid
        const { key, value } = entry
        // One synchronous turn. A different same-origin process can still race
        // us: localStorage provides no cross-process transaction.
        if (proto.getItem.call(store, key) !== value) return { kind: 'error', reason: 'changed' }
        if (command.op === 'read')
          return {
            kind: 'value',
            value: value.slice(0, MAX_VALUE_UNITS),
            truncated: value.length > MAX_VALUE_UNITS
          }
        if (key.length > MAX_KEY_UNITS) return { kind: 'error', reason: 'large' }
        if (command.op === 'delete') proto.removeItem.call(store, key)
        else if (command.op === 'update') {
          if (value.length > MAX_VALUE_UNITS || command.value.length > MAX_VALUE_UNITS)
            return { kind: 'error', reason: 'large' }
          proto.setItem.call(store, key, command.value)
        } else return invalid
      }
      this.cache = undefined
      return { kind: 'saved' }
    } catch (error) {
      return {
        kind: 'error',
        reason:
          error instanceof DOMException && error.name === 'QuotaExceededError'
            ? 'quota'
            : 'unavailable'
      }
    }
  }
}
