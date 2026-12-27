import type { ActivitySample, ActivitySource } from '@shared/activity'
import type { ConsoleReport } from '@shared/page-console'
import type { NetworkReport } from '@shared/network'
import { traceStatus } from '../jsapi/trace-view'
import type { TraceRow } from '@/jsapi/trace'
import type { I18nKey } from '@shared/i18n'
import { logLocation } from './console-view'
import { readablePath } from './network-query'

export interface ActivityTarget {
  source: ActivitySource
  id: number
  at: number
}
export interface ActivityItem extends ActivityTarget {
  durationMs: number
  pending?: boolean
  problem: boolean
  previous?: boolean
  navigation?: number
  count?: number
  status: I18nKey
  code?: number | string | null
  callback?: boolean
  label: string
  detail?: string
}
export interface ActivitySnapshot {
  items: ActivityItem[]
  anchor: number
  omitted: number
}

// A visible notification needs preceding visibility changes in this document
// so the diagnostic engine can pair it with the first unmatched hide.
export function locateTraceActivity(target: ActivityTarget, calls: TraceRow[]) {
  if (target.source !== 'jsapi') return
  const index = calls.findIndex((r) => r.id === target.id && r.time === target.at)
  const row = calls[index]
  if (!row) return
  if (!row.current || row.route !== 'page' || row.state !== 'ok' || row.notice?.state !== 'visible')
    return { row, rows: [row] }
  const history = calls.slice(0, index + 1)
  const rows = history
    .slice(history.findLastIndex((entry) => !entry.current) + 1)
    .filter(
      (entry) =>
        entry.route === 'page' &&
        entry.state === 'ok' &&
        (entry.notice?.state === 'hidden' || entry.notice?.state === 'visible')
    )
  return { row, rows }
}

// Each source owns its IDs and navigation boundaries. Correlate only by
// time, without inferring shared documents or a causal relationship.
export function captureActivity(
  target: ActivityTarget,
  logs: ConsoleReport,
  network: NetworkReport,
  calls: readonly TraceRow[],
  dropped: number,
  now: number
): ActivitySnapshot | null {
  const items: ActivityItem[] = []
  for (const line of logs.rows) {
    items.push({
      source: 'console',
      id: line.id,
      at: line.ts,
      durationMs: 0,
      problem: line.level === 'error',
      previous: line.document !== logs.document,
      status: `console.${line.level}`,
      label: line.message,
      detail: logLocation(line)
    })
  }
  for (const row of network.rows.toReversed()) {
    const path = readablePath(row.path) + (row.pathTruncated ? '…' : '')
    items.push({
      source: 'network',
      id: row.id,
      at: row.startMs,
      ...(row.navigation !== undefined && { navigation: row.navigation }),
      durationMs: row.durationMs,
      pending: row.state === 'pending',
      problem: row.state === 'failed',
      status: `network.${row.state}`,
      code: row.status,
      label: row.method + ' ' + (path || row.origin),
      detail: [row.method + ' ' + row.origin + row.path + (row.pathTruncated ? '…' : ''), row.error]
        .filter(Boolean)
        .join(' · ')
    })
  }
  for (const row of calls) {
    const pending = row.state === 'pending'
    items.push({
      source: 'jsapi',
      id: row.id,
      at: row.time,
      durationMs: pending ? Math.max(0, now - row.time) : (row.durationMs ?? 0),
      pending,
      problem: row.state === 'failed' || (!!row.callbackIssue && row.callbackIssue !== 'sameName'),
      callback: !!row.callbackIssue,
      previous: !row.current,
      ...(row.event && { count: row.event.count }),
      status: traceStatus(row),
      code: row.errorCode,
      label: row.method
    })
  }
  const anchor = items.findIndex(
    (row) => row.source === target.source && row.id === target.id && row.at === target.at
  )
  return anchor < 0
    ? null
    : { items, anchor, omitted: (logs.omitted?.total ?? 0) + (network.omitted ?? 0) + dropped }
}

export function hasEnd(item: ActivityItem) {
  return !item.pending && item.durationMs > 0
}
export function activitySamples(items: readonly ActivityItem[], center: number): ActivitySample[] {
  return items.map(({ source, at, durationMs, problem }) => ({
    source,
    offsetMs: at - center,
    durationMs,
    problem
  }))
}

export function activityBar(offset: number, duration: number, radius: number) {
  const position = (value: number) => Math.min(100, Math.max(0, 50 + (50 * value) / radius))
  const start = position(offset)
  return { left: start + '%', width: position(offset + duration) - start + '%' }
}
