import type { MockRule } from './mock-rules'

type Row = [group: number, value: number]
export interface MockBatch {
  saved: Row[]
  draft: Row[]
}
export interface BatchChanges {
  added: number[]
  updated: number[]
  removed: number[]
  reordered: boolean
  append: number[]
}
export type BatchReport = BatchChanges & { source: 'Rust' | 'TypeScript' }

// The comparison service never receives methods, origins, filters, labels or response data.
// Share IDs across the two lists for this preview only. Keep response key order observable.
export function mockBatch(saved: readonly MockRule[], draft: readonly MockRule[]): MockBatch {
  const groups = new Map<string, number>()
  const values = new Map<string, number>()
  function intern(pool: Map<string, number>, key: string) {
    const id = pool.get(key) ?? pool.size + 1
    pool.set(key, id)
    return id
  }
  const row = (r: MockRule): Row => [
    intern(groups, JSON.stringify([r.origin, r.apiName, r.ruleName])),
    intern(values, JSON.stringify(r))
  ]
  return { saved: saved.map(row), draft: draft.map(row) }
}

export function planMockBatch({ saved, draft }: MockBatch): BatchChanges {
  const added: number[] = [],
    updated: number[] = [],
    append: number[] = []
  const exact = new Map<number, number[]>()
  const groups = new Map<number, number[]>()
  const paired = new Set<number>()
  function indexBy(column: 0 | 1, table: Map<number, number[]>) {
    for (let i = saved.length - 1; i >= 0; i--) {
      if (paired.has(i)) continue
      const key = saved[i]![column]
      const indexes = table.get(key) ?? []
      indexes.push(i)
      table.set(key, indexes)
    }
  }
  indexBy(1, exact)
  const seen = new Set(exact.keys())
  const matches = draft.map(([, id], i) => {
    if (!seen.has(id)) append.push(i)
    seen.add(id)
    const hit = exact.get(id)?.pop()
    if (hit !== undefined) paired.add(hit)
    return hit
  })
  indexBy(0, groups)
  let last = -1,
    reordered = false
  draft.forEach(([group], i) => {
    let hit = matches[i]
    if (hit === undefined) {
      hit = groups.get(group)?.pop()
      if (hit === undefined) {
        added.push(i)
        return
      }
      updated.push(i)
      paired.add(hit)
    }
    if (hit < last) reordered = true
    last = hit
  })
  return {
    added,
    updated,
    removed: saved.map((_, i) => i).filter((i) => !paired.has(i)),
    reordered,
    append
  }
}
