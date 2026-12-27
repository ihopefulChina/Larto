import { isDeepStrictEqual } from 'node:util'
import { CONSOLE_LIMIT as LIMIT } from '@shared/page-console'
import type {
  ConsoleAnalysis,
  ConsoleChanges,
  ConsoleCursor,
  ConsoleEntry,
  ConsoleGroup,
  ConsoleLevel,
  ConsoleLine,
  ConsoleLoad,
  ConsoleReport,
  ConsoleStatus
} from '@shared/page-console'
import { copyDiagnosticText } from './diagnostic-text'
import { isPrivateDiagnosticHost } from './network-log'
import type { RustSidecarClient } from './rust-sidecar'

const MAX_TEXT = 16384
const MAX_BUFFER = 512 * 1024
const counts = () => ({ verbose: 0, info: 0, warning: 0, error: 0 })

function boundedText(value: string, limit: number) {
  const clipped = value.length > limit
  const text = clipped ? value.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, '') + '…' : value
  return { text: copyDiagnosticText(text), clipped }
}

function safeSource(raw: string) {
  if (!raw) return { text: '', clipped: false }
  const url = URL.parse(raw.startsWith('//') ? 'https:' + raw : raw)
  if (!url) return boundedText(raw.split(/[?#]/, 1)[0]!, 160)
  if (isPrivateDiagnosticHost(url)) return null
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return boundedText(url.protocol, 160)
  return boundedText(url.origin + url.pathname, 512)
}

// Rows never change after append. Keep the grouping key local to Electron
// and release it with the row after eviction.
const labels = new WeakMap<ConsoleLine, string | null>()

function observations(rows: ConsoleLine[], doc: number) {
  const keys = new Map<string, number>()
  const starts: number[] = []
  const entries = rows.map((row, index) => {
    const { level, document, source, line, message } = row
    if (rows[index - 1]?.document !== document) starts.push(index)
    // Compare only within a document. A truncated line isn't a proof of equality.
    let key = index
    let label = labels.get(row)
    if (label !== null) {
      if (label === undefined) {
        label = JSON.stringify([document, level, source, line, message])
        labels.set(row, label)
      }
      key = keys.get(label) ?? index
      if (key === index) keys.set(label, index)
    }
    return { key, level, current: document === doc }
  })
  return { rows: entries, starts }
}

function analyze({ rows, starts }: ReturnType<typeof observations>): ConsoleAnalysis {
  const all = counts(),
    current = counts()
  const groups = new Map<number, ConsoleGroup>()
  const loads: ConsoleLoad[] = []
  rows.forEach(({ key, level, current: isCurrent }, i) => {
    all[level]++
    if (starts[loads.length] === i)
      loads.push({ first: i, last: i, counts: counts(), firstError: null })
    const load = loads[loads.length - 1]!
    load.last = i
    load.counts[level]++
    if (level === 'error') load.firstError ??= i
    if (isCurrent) current[level]++
    const group = groups.get(key)
    if (!group) groups.set(key, { first: i, last: i, count: 1 })
    else {
      group.members ??= [group.first]
      group.members.push(i)
      group.last = i
      group.count++
    }
  })
  return { all, current, loads, groups: [...groups.values()].sort((a, b) => b.last - a.last) }
}

/** Sole in-memory source for MCP and the dock. Publishing is batched; clearing
 * invalidates pending reads immediately, including a paused renderer. */
export class PageConsole {
  private rows: ConsoleLine[] = []
  private size = 0
  private revision = 0
  private epoch = 0
  private document = 0
  private errors = 0
  private received = 0
  private receivedErrors = 0
  private evictedErrors = 0
  private earlierLoads = { total: 0, errors: 0 }
  private origin: string | null = null
  private excluded = false
  private notifyTimer: ReturnType<typeof setTimeout> | undefined
  constructor(private readonly notify: (status: ConsoleStatus) => void) {}

  status(): ConsoleStatus {
    return {
      size: this.rows.length,
      revision: this.revision,
      epoch: this.epoch,
      document: this.document,
      received: this.received,
      receivedErrors: this.receivedErrors,
      errors: this.errors
    }
  }
  private publish() {
    clearTimeout(this.notifyTimer)
    this.notifyTimer = undefined
    this.notify(this.status())
  }

  navigate(raw: string) {
    const url = URL.parse(raw)
    const origin = url && /^https?:$/.test(url.protocol) ? url.origin : null
    const keep = origin !== null && origin === this.origin
    this.origin = origin && copyDiagnosticText(origin)
    this.excluded = url !== null && isPrivateDiagnosticHost(url)
    this.document++
    this.errors = 0
    if (!keep) return this.clear()
    this.revision++
    this.publish()
  }

  append(entry: ConsoleEntry) {
    if (this.excluded) return
    const source = safeSource(entry.source)
    if (source === null) return
    // Ordinary console messages arrive intact from Chromium. Only a clipped
    // message or an extracted source needs to detach from a larger input.
    const message =
      entry.message.length > MAX_TEXT
        ? boundedText(entry.message, MAX_TEXT)
        : { text: entry.message, clipped: false }
    const row = {
      ...entry,
      message: message.text,
      source: source.text,
      document: this.document,
      id: ++this.revision
    }
    if (message.clipped || source.clipped) labels.set(row, null)
    this.rows.push(row)
    this.size += row.message.length + row.source.length
    this.received++
    if (entry.level === 'error') {
      this.errors++
      this.receivedErrors++
    }
    while (this.rows.length > LIMIT || this.size > MAX_BUFFER) {
      const removed = this.rows.shift()!
      this.size -= removed.message.length + removed.source.length
      if (removed.level === 'error') {
        this.evictedErrors++
        if (removed.document === this.document) this.errors--
      }
      // Once the last row from a load leaves, its losses belong only to
      // the origin-wide total. No per-document history needs to be stored.
      if (this.rows[0]?.document !== removed.document)
        this.earlierLoads = { total: this.received - this.rows.length, errors: this.evictedErrors }
    }
    this.notifyTimer ??= setTimeout(() => this.publish(), 150)
  }

  recent(limit = 100, level?: ConsoleLevel): ConsoleEntry[] {
    const matching = level ? this.rows.filter((row) => row.level === level) : this.rows
    return matching
      .slice(-limit)
      .map(({ ts, level, message, source, line }) => ({ ts, level, message, source, line }))
  }

  clear() {
    this.rows = []
    this.size = this.errors = 0
    this.received = this.receivedErrors = this.evictedErrors = 0
    this.earlierLoads = { total: 0, errors: 0 }
    this.epoch++
    this.revision++
    this.publish()
  }

  async changes(
    cursor?: ConsoleCursor,
    client?: Pick<RustSidecarClient, 'request'>
  ): Promise<ConsoleChanges | null> {
    const report = await this.read(client, true)
    if (!report || report.epoch !== this.epoch || report.document !== this.document) return null
    // Rows are immutable. The only mutations are prefix eviction, append and clear.
    if (cursor?.epoch !== report.epoch) return report
    const count = report.rows.findIndex((row) => row.id === cursor.lastId) + 1
    if (!count) return report
    return {
      ...report,
      reuse: { firstId: report.rows[0]!.id, lastId: cursor.lastId, count },
      rows: report.rows.slice(count)
    }
  }

  record(id: number, at: number): ConsoleLine | null {
    if (!Number.isSafeInteger(id) || !Number.isSafeInteger(at)) return null
    return this.rows.find((row) => row.id === id && row.ts === at) ?? null
  }

  async read(
    client?: Pick<RustSidecarClient, 'request'>,
    includeErrors = false
  ): Promise<ConsoleReport | null> {
    const status = this.status()
    const rows = this.rows.slice()
    const input = observations(rows, status.document)
    const expected = analyze(input)
    const omitted = status.received - rows.length
    const earlier = this.earlierLoads
    if (omitted) {
      expected.omitted = { total: omitted, errors: this.evictedErrors }
      if (omitted > earlier.total)
        expected.loads[0]!.omitted = {
          total: omitted - earlier.total,
          errors: this.evictedErrors - earlier.errors
        }
    }
    if (includeErrors)
      expected.errorRows = rows.flatMap((row, i) => (row.level === 'error' ? [i] : []))
    let analysis = expected
    if (client && input.rows.length) {
      try {
        const reply = await client.request<ConsoleAnalysis>('console.analyze', {
          ...input,
          ...(includeErrors && { includeErrors: true }),
          ...(omitted && {
            history: {
              received: { total: status.received, errors: status.receivedErrors },
              earlier
            }
          })
        })
        if (isDeepStrictEqual(reply, expected)) analysis = reply
      } catch {
        /* Legacy sidecars and timeouts use the local plan. */
      }
    }
    if (status.epoch !== this.epoch || status.document !== this.document) return null
    return { ...status, rows, ...analysis, source: analysis === expected ? 'TypeScript' : 'Rust' }
  }
}
