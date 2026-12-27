import { PAGE_NOTICES } from '@shared/jsapi'
import { traceCondition } from '@shared/jsapi-catalog'
import type { CallGroup, CallSample } from '@shared/jsapi-summary'
import type { TraceRow } from './trace'

export function isInvocation(row: TraceRow) {
  return row.route !== 'event' && row.route !== 'page' && !PAGE_NOTICES.has(row.method)
}

// Keep names, SDK conditions, document and rule identities inside the shell.
// A full-length label may have been truncated. Never merge ambiguous prefixes.
export function captureCalls(visible: readonly TraceRow[]) {
  const rows = visible.filter(isInvocation)
  const keys = new Map<string, number>()
  const calls = rows.map((row): CallSample => {
    const key = JSON.stringify([
      row.load,
      row.method,
      traceCondition(row),
      row.route,
      row.ruleNumber,
      row.ruleRevision,
      row.pageRuleRevision,
      row.method.length === 120 ? row.id : null
    ])
    if (!keys.has(key)) keys.set(key, keys.size)
    const done = row.state === 'ok' || row.state === 'failed'
    return {
      group: keys.get(key)!,
      state: row.state,
      durationMs: done ? row.durationMs : null,
      callback: done && !!row.callbackIssue
    }
  })
  return { rows, calls, excluded: visible.length - rows.length }
}

export type CallBatch = ReturnType<typeof captureCalls>
export const callOrders = ['failed', 'count', 'duration', 'recent'] as const
export type CallOrder = (typeof callOrders)[number]

export function orderedGroups(groups: CallGroup[], batch: CallBatch, order: CallOrder) {
  const value = (group: CallGroup) => {
    switch (order) {
      case 'failed':
        return group.failed
      case 'count':
        return group.members.length
      case 'duration':
        return group.longest === null ? -1 : batch.calls[group.longest]!.durationMs!
      case 'recent':
        return -group.members[0]!
    }
  }
  return groups.toSorted((a, b) => value(b) - value(a))
}
