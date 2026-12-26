import { expect, it } from 'vitest'
import { PageConsole } from '../src/main/page-console'
import { consoleView } from '../src/renderer/src/lib/console-view'
import type { ConsoleLevel, ConsoleReport } from '../src/shared/page-console'

function session() {
  const log = new PageConsole(() => {})
  log.navigate('https://example.test/page')
  const add = (message: string, level: ConsoleLevel = 'error', ts = 50) => {
    log.append({ message, level, ts, line: 1, source: 'https://example.test/sync.js?secret=1' })
  }
  return { log, add, read: async () => (await log.read())! }
}

function view(report: ConsoleReport, options: Partial<Parameters<typeof consoleView>[1]> = {}) {
  return consoleView(report, {
    grouped: true,
    scope: 'current',
    currentDoc: report.document,
    filter: 'all',
    query: '',
    selected: undefined,
    anchor: undefined,
    ...options
  })
}

it('attributes omissions to the affected load before searching, including context and all loads', async () => {
  const { log, add, read } = session()
  add('first error')
  add('oldest survivor', 'info')
  log.navigate('https://example.test/retry')
  for (let i = 0; i < 499; i++) add('retries', 'info')
  const partial = await read()
  const first = partial.rows[0]!
  const loss = { total: 1, errors: 1 }
  expect(view(partial).omitted).toBeUndefined()
  expect(view(partial, { scope: first.document, query: 'no match' }).omitted).toEqual(loss)
  expect(view(partial, { scope: 'all', anchor: first.id }).omitted).toEqual(loss)
  expect(view(partial, { scope: 'all', anchor: partial.rows[1]!.id }).omitted).toBeUndefined()
  add('new error')
  const next = await read()
  expect(view(next).omitted).toBeUndefined()
  expect(view(next, { scope: 'all' }).omitted).toEqual({ total: 2, errors: 1 })
  add('after rollover')
  expect(view(await read()).omitted).toEqual({ total: 1, errors: 0 })
  log.navigate('https://other.test/')
  add('fresh')
  expect(view(await read(), { scope: 'all' }).omitted).toBeUndefined()
})

it('preserves the exact occurrence when grouping, even for identical timestamps and new arrivals', async () => {
  const { add, read } = session()
  for (const message of ['timeout', 'b', 'timeout', 'timeout', 'c']) add(message)
  const report = await read()
  const selected = report.rows[2]!.id
  expect(view(report, { selected }).focus).toMatchObject({ row: { id: selected }, position: 1 })
  expect(view(report, { selected, grouped: false }).focus?.row.id).toBe(selected)
  expect(view(report, { query: 'timeout' }).focus?.row.id).toBe(report.rows[3]!.id)
  add('timeout')
  const refreshed = await read()
  const next = view(refreshed, { selected })
  expect(next.items[0]?.row.id).toBe(selected)
  expect(next.focus?.occurrences.map((r) => r.id)).toEqual(
    refreshed.rows.filter((r) => r.message === 'timeout').map((r) => r.id)
  )
})

it('counts matching entries before the level filter, including repeats and hidden levels', async () => {
  const { add, read } = session()
  add('twice')
  add('twice', 'info')
  add('twice')
  add('other', 'warning')
  const report = await read()
  for (const grouped of [true, false]) {
    const result = view(report, { query: ' TWICE ', filter: 'info', grouped })
    expect(result.total).toBe(3)
    expect(result.counts).toEqual({ error: 2, info: 1, warning: 0, verbose: 0 })
    expect(result.items).toHaveLength(1)
    expect(view(report, { query: 'SYNC.js:1', grouped }).total).toBe(4)
    expect(view(report, { query: 'secret', grouped })).toMatchObject({
      hasLogs: true,
      total: 0,
      items: []
    })
  }
  expect(report.current).toEqual({ error: 2, info: 1, warning: 1, verbose: 0 })
})

it('temporarily expands just the selected load, including surrounding messages outside the filter', async () => {
  const { add, read, log } = session()
  add('failed')
  add('retry', 'warning')
  add('failed')
  const selected = (await read()).rows[0]!.id
  log.navigate('https://example.test/again')
  add('failed')
  const report = await read()
  const search = { query: 'failed', selected, scope: 'all' as const, filter: 'error' as const }
  const context = view(report, { ...search, anchor: selected })
  expect(context.items.map((item) => item.row.message)).toEqual(['failed', 'retry', 'failed'])
  expect(context.items.every((item) => item.row.document === report.document - 1)).toBe(true)
  expect(context.focus?.row.id).toBe(selected)
  expect(view(report, search).items).toHaveLength(2)
  const current = view(report, { ...search, anchor: selected, scope: 'current' })
  expect(current.context).toBeUndefined()
  expect(current.total).toBe(1)
  expect(current.focus).toBeUndefined()
  expect(current.hidden?.id).toBe(selected)
  log.clear()
  expect(view(await read(), { ...search, anchor: selected })).toMatchObject({
    context: undefined,
    hasLogs: false,
    items: []
  })
})

it('reindexes active repeats when the head of the 500-entry buffer rolls over', async () => {
  const { add, read } = session()
  add('target')
  add('target')
  add('target')
  const first = await read()
  const selected = first.rows[1]!.id
  for (let i = 0; i < 498; i++) add('noise')
  const report = await read()
  expect(view(report, { selected }).focus).toMatchObject({ row: { id: selected }, position: 0 })
  expect(view(report, { selected, anchor: selected }).items).toHaveLength(500)
  add('one more')
  expect(view(await read(), { selected, anchor: selected })).toMatchObject({
    context: undefined,
    expired: true,
    focus: undefined
  })
})

it('keeps a hidden selection across reloads, filters, regrouping and a paused snapshot', async () => {
  const { log, add, read } = session()
  add('same')
  add('same')
  const old = await read()
  const selected = old.rows[0]!.id
  log.navigate('https://example.test/no-logs')
  log.navigate('https://example.test/page')
  add('same')
  add('different', 'info')
  const report = await read()
  const paused = view(old, { selected, currentDoc: report.document })
  expect(paused).toMatchObject({
    total: 0,
    hasLogs: false,
    hidden: { id: selected },
    expired: false,
    focus: undefined,
    firstError: undefined
  })
  expect(
    view(old, { currentDoc: report.document, scope: old.document, selected }).focus?.row.id
  ).toBe(selected)
  expect(view(report, { selected }).loads.map((load) => load.document)).toEqual([
    old.document,
    report.document
  ])
  for (const grouped of [false, true]) {
    for (const options of [
      {},
      { scope: 'all' as const, filter: 'info' as const },
      { scope: 'all' as const, query: 'different' }
    ]) {
      expect(view(report, { ...options, selected, grouped })).toMatchObject({
        focus: undefined,
        hidden: { id: selected },
        expired: false
      })
    }
    const restored = view(report, { scope: old.document, selected, grouped })
    expect(restored).toMatchObject({
      total: 2,
      focus: { row: { id: selected } },
      firstError: { id: selected }
    })
    expect(view(report, { scope: 'all', grouped, selected }).focus?.row.id).toBe(selected)
    expect(view(report, { grouped }).focus?.row.message).toBe('different')
  }
})

it('locates the earliest matching occurrence, even when groups sort by their last', async () => {
  const { add, read, log } = session()
  add('init')
  add('net one')
  add('net two')
  add('net one')
  const old = await read()
  log.navigate('https://example.test/other')
  add('net next')
  const report = await read()
  expect(view(report).firstError).toEqual(report.rows[4])
  expect(view(report, { scope: 'all' }).firstError).toEqual(report.rows[0])
  expect(view(report, { scope: old.document, query: 'NET' }).firstError).toEqual(report.rows[1])
  expect(view(report, { scope: 'all', filter: 'info' }).firstError).toBeUndefined()
  const selected = old.rows[1]!.id
  for (let i = 0; i < 34; i++) add('x'.repeat(16384))
  expect(view(await read(), { scope: old.document, selected })).toMatchObject({
    total: 0,
    missingLoad: true,
    expired: true,
    focus: undefined,
    hidden: undefined,
    firstError: undefined
  })
})

it('navigates interleaved errors by occurrence across loads with or without the error index', async () => {
  const { add, log, read } = session()
  add('retry')
  add('waiting', 'warning')
  add('timeout')
  add('retry')
  const old = await read()
  log.navigate('https://example.test/after')
  add('retry')
  for (const report of [await log.changes(), await read()]) {
    const [first, waiting, second, repeat, latest] = report!.rows
    for (const grouped of [true, false]) {
      const options = { grouped, scope: 'all' as const, selected: second!.id }
      const middle = view(report!, options)
      expect(middle.errors).toEqual([first, second, repeat, latest])
      expect(middle.errorIndex).toBe(1)
      expect(middle.previousError).toEqual(first)
      expect(middle.nextError).toEqual(repeat)
      const between = view(report!, { ...options, selected: waiting!.id })
      expect(between.errorIndex).toBe(-1)
      expect(between.previousError).toEqual(first)
      expect(between.nextError).toEqual(second)
      const end = view(report!, {
        ...options,
        selected: repeat!.id,
        scope: old.document,
        query: 'RETRY'
      })
      expect(end.errors).toEqual([first, repeat])
      expect(end.previousError).toEqual(first)
      expect(end.nextError).toBeUndefined()
      expect(end.focus?.position).toBe(grouped ? 1 : 0)
      expect(view(report!, { grouped }).errors).toEqual([latest])
      expect(view(report!, { ...options, filter: 'info' }).errors).toEqual([])
      expect(view(report!, { ...options, anchor: second!.id }).errors).toEqual([])
    }
  }
})
