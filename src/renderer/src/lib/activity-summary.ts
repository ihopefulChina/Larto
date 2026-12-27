import {
  activitySources,
  type ActivitySelection,
  type ActivitySource,
  type ActivitySummary
} from '@shared/activity'
import type { I18nKey } from '@shared/i18n'
import { activitySamples, hasEnd, type ActivityItem, type ActivitySnapshot } from './activity'

export type ActivityFilter = 'all' | 'problems' | ActivitySource
type Translate = (key: I18nKey) => string

// Only local, fixed labels are permitted in the output. Translation falls
// back to the key itself, so never pass arbitrary strings through it.
const statuses: Record<ActivitySource, readonly I18nKey[]> = {
  console: ['console.verbose', 'console.info', 'console.warning', 'console.error'],
  network: [
    'network.pending',
    'network.complete',
    'network.failed',
    'network.cancelled',
    'network.redirect'
  ],
  jsapi: [
    'trace.state.pending',
    'trace.state.ok',
    'trace.state.failed',
    'trace.state.interrupted',
    'trace.sent',
    'access.mocked'
  ]
}

function safeCode({ source, code }: ActivityItem) {
  if (typeof code !== 'number' || !Number.isSafeInteger(code)) return
  if (source === 'network' && code >= 100 && code <= 599) return 'HTTP ' + code
  if (source === 'jsapi' && Math.abs(code) <= 99_999_999) return String(code)
}

export function activityDraft(
  data: ActivitySnapshot,
  rows: number[],
  selected: number,
  base: number,
  end: boolean,
  radius: number,
  filter: ActivityFilter
) {
  const anchor = data.items[base]!
  const center = anchor.at + (end ? anchor.durationMs : 0)
  const items = rows.map((i) => data.items[i]!)
  const reference = rows.indexOf(base)
  const selection: ActivitySelection = {
    events: activitySamples(items, center),
    selected: rows.indexOf(selected),
    reference: reference < 0 ? null : reference
  }
  // Project the snapshot once, before asking for a summary. The only data
  // sent for analysis is selection. Never keep labels, URLs or timestamps.
  const details = items.map((item) => ({
    status: statuses[item.source].find((key) => key === item.status),
    code: safeCode(item),
    callback: !!item.callback,
    previous: !!item.previous,
    count:
      item.source === 'jsapi' && Number.isSafeInteger(item.count) && item.count! > 1
        ? item.count
        : undefined,
    timed: item.durationMs > 0 || item.pending
  }))
  return {
    selection,
    details,
    radius,
    filter,
    omitted: data.omitted,
    edge: reference < 0 || !hasEnd(anchor) ? null : end ? ('end' as const) : ('start' as const)
  }
}
export type ActivityDraft = ReturnType<typeof activityDraft>

export function activityPreview(
  draft: ActivityDraft,
  summary: ActivitySummary,
  all: boolean,
  t: Translate
) {
  const {
    selection: { events, reference, selected },
    details,
    radius,
    filter,
    omitted,
    edge
  } = draft
  const name = (source: ActivitySource) => (source === 'jsapi' ? 'JSAPI' : t(`activity.${source}`))
  const scope =
    filter === 'all'
      ? t('trace.all')
      : filter === 'problems'
        ? t('activity.problems')
        : name(filter)
  const join = (parts: (string | false | undefined | null)[]) => parts.filter(Boolean).join(' · ')
  const compact = !all && summary.keyRows.length < events.length
  const heading = join(['Larto', t('activity.title'), '±' + radius / 1000 + ' s', scope])
  const breakdown = filter === 'all' || filter === 'problems'
  const context = [
    join([
      compact
        ? t('activity.keyRows') + ' ' + summary.keyRows.length + '/' + events.length
        : t('activity.total').replace('{n}', String(events.length)),
      filter !== 'problems' && t('activity.problems') + ' ' + summary.problems,
      summary.crossing > 0 && t('activity.crosses') + ' ' + summary.crossing
    ]),
    breakdown &&
      join(
        activitySources.map(
          (source, i) => summary.counts[i]! > 0 && name(source) + ' ' + summary.counts[i]
        )
      ),
    join([
      reference === null && t('activity.outside'),
      omitted > 0 && t('activity.historyLoss').replace('{n}', String(omitted))
    ]),
    t('activity.shareScope')
  ]
    .filter(Boolean)
    .join('\n')
  const rows = Array.from(compact ? summary.keyRows : events.keys(), (i) => {
    const { source, offsetMs, durationMs, problem } = events[i]!
    const detail = details[i]!
    const offset = (offsetMs > 0 ? '+' : '') + offsetMs + ' ms'
    const line = join([
      i + 1 + '. ' + offset,
      name(source),
      detail.status && t(detail.status),
      detail.code,
      detail.timed && durationMs + ' ms',
      detail.callback && t('activity.callback'),
      detail.callback &&
        problem &&
        detail.status !== 'trace.state.failed' &&
        t('activity.problems'),
      detail.previous && t('trace.previous'),
      detail.count ? detail.count + ' ' + t('activity.grouped') : null,
      offsetMs < 0 && offsetMs + durationMs > 0 && t('activity.crosses'),
      i === reference && t('activity.reference') + (edge ? ' (' + t(`activity.${edge}`) + ')' : ''),
      i === selected && t('activity.selected')
    ])
    return { index: i, problem, line }
  })
  const text = [heading, context, '', ...rows.map((row) => row.line)].join('\n')
  return { heading, context, rows, text }
}
