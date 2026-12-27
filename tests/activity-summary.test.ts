import { expect, it, vi } from 'vitest'
import { readActivitySummary } from '../src/main/activity'
import { RustSidecarClient } from '../src/main/rust-sidecar'
import {
  activitySources,
  summarizeActivity,
  type ActivitySelection,
  type ActivitySample
} from '../src/shared/activity'
import { translate, type I18nKey } from '../src/shared/i18n'
import { activityDraft, activityPreview } from '../src/renderer/src/lib/activity-summary'
import type { ActivityItem } from '../src/renderer/src/lib/activity'

const t = (key: I18nKey) => translate('en-US', key)
const activityText = (...args: Parameters<typeof activityPreview>) => activityPreview(...args).text
const log: ActivityItem = {
  id: 987654,
  at: 1798354347000,
  label: 'secret log body',
  detail: 'https://internal.test?access_token=secret',
  durationMs: 0,
  source: 'console',
  status: 'console.error',
  problem: true
}
const network: ActivityItem = {
  ...log,
  at: log.at - 600,
  source: 'network',
  status: 'network.failed',
  navigation: 9988111,
  label: 'POST /secret',
  code: 503,
  durationMs: 800
}
const jsapi: ActivityItem = {
  ...log,
  at: log.at + 100,
  source: 'jsapi',
  label: 'custom.method',
  status: 'trace.state.failed',
  callback: true,
  code: 99991691
}
const data = { items: [log, network, jsapi], anchor: 0, omitted: 17 }
const draft = activityDraft(data, [1, 0, 2], 1, 0, false, 500, 'all')
const input = draft.selection
const plan = summarizeActivity(input)
const secret =
  /secret|internal|custom\.method|access_token|https:|POST|987654|9988111|1798354347000/
it('projects the filtered list, without identifiers, labels, absolute times or error codes in RPC', async () => {
  const request = vi.fn().mockResolvedValue(plan)
  expect((await readActivitySummary(input, { request })).source).toBe('Rust')
  expect(request).toHaveBeenCalledWith('activity.summary', {
    selected: 0,
    reference: 1,
    events: [
      { source: 'network', offsetMs: -600, durationMs: 800, problem: true },
      { source: 'console', offsetMs: 0, durationMs: 0, problem: true },
      { source: 'jsapi', offsetMs: 100, durationMs: 0, problem: true }
    ]
  })
  expect(JSON.stringify(request.mock.calls)).not.toMatch(/503|99991691/)
  expect(JSON.stringify(draft)).not.toMatch(secret)
  expect(plan).toEqual({ keyRows: [0, 1, 2], problems: 3, crossing: 1, counts: [1, 1, 1] })
  const text = activityText(draft, plan, false, t)
  expect(text).not.toMatch(secret)
  expect(text).toContain('-600 ms · Network · Failed · HTTP 503 · 800 ms · Spans anchor · Selected')
  expect(text).toContain('0 ms · Logs · Error · Anchor')
  expect(text).toContain('JSAPI · Failed · 99991691 · Callback note')
  expect(text).toContain('across all sources (17)')
})
it('does not put a hidden reference back and aligns offsets to the chosen end', () => {
  const hidden = activityDraft(data, [2], 2, 1, true, 2000, 'jsapi')
  expect(hidden.selection).toMatchObject({
    selected: 0,
    reference: null,
    events: [{ offsetMs: -100 }]
  })
  const text = activityText(hidden, summarizeActivity(hidden.selection), false, t)
  expect(text).toContain('Anchor filtered out')
  expect(text).not.toContain('503')
  const end = activityDraft(data, [1, 0], 0, 1, true, 2000, 'problems')
  const result = activityText(end, summarizeActivity(end.selection), false, (k) =>
    translate('zh-CN', k)
  )
  expect(result).toContain('基准 (结束)')
  expect(result).toContain('-200 ms')
  expect(result).not.toContain('99991691')
  expect(result).not.toMatch(secret)
})

it('rejects free text disguised as a translation key, codes or counts and separates notes from issues', () => {
  const items: ActivityItem[] = [
    { ...log, status: 'secret key' as I18nKey, code: 12345 },
    { ...network, at: log.at, code: 999 },
    { ...network, at: log.at, code: 'secret' },
    {
      ...jsapi,
      status: 'trace.state.ok',
      code: 12345678901,
      problem: false,
      count: 1.5,
      previous: true
    },
    { ...jsapi, status: 'trace.sent', code: 'secret', count: 5, problem: false, callback: false },
    {
      ...jsapi,
      status: 'trace.state.pending',
      durationMs: 45,
      pending: true,
      code: null,
      problem: false,
      callback: false
    }
  ]
  const projected = activityDraft({ ...data, items }, [0, 1, 2, 3, 4, 5], 3, 0, false, 2000, 'all')
  const report = summarizeActivity(projected.selection)
  const text = activityText(projected, report, true, t)
  expect(text).not.toMatch(/secret|12345|HTTP|1\.5/)
  expect(text).toContain('Success · Callback note · Previous page')
  expect(text).toContain('5 events, first time shown')
  expect(text).toContain('Pending · 45 ms')
  expect(report.problems).toBe(3)
})

const events: ActivitySample[] = Array.from({ length: 61 }, (_, i) => ({
  source: 'console',
  problem: true,
  offsetMs: i - 30,
  durationMs: 0
}))
events[3] = { source: 'network', problem: false, offsetMs: -27, durationMs: 50 }
events[5] = { source: 'jsapi', problem: false, offsetMs: -25, durationMs: 25 }
it('keeps stable row numbers for the selected and reference contexts, endpoints and longest spans', () => {
  const selection = { events, reference: 30, selected: 50 }
  const report = summarizeActivity(selection)
  expect(report.keyRows).toEqual([0, 3, 5, 26, 27, 28, 29, 30, 31, 32, 33, 34, 49, 50, 51, 60])
  expect(report.counts).toEqual([59, 1, 1])
  expect(report.crossing).toBe(1)
  const details = events.map(() => draft.details[1]!)
  const short = activityText({ ...draft, selection, details }, report, false, t)
  const full = activityText({ ...draft, selection, details }, report, true, t)
  expect(short).toContain('Key entries 16/61')
  expect(full).not.toContain('Key entries')
  expect(short.split('\n').slice(-16)).toEqual(
    report.keyRows.map((i) => full.split('\n').slice(-61)[i])
  )
})

it('rejects unordered, empty, out-of-bounds and unprojected data before dispatch', async () => {
  const request = vi.fn()
  for (const bad of [
    { ...input, events: [] },
    { ...input, events: input.events.toReversed() },
    { ...input, selected: 3 },
    { ...input, reference: -1 },
    { ...input, reference: undefined },
    { ...input, events: [['console', 0, 0, false]], reference: null },
    { ...input, events: [{ ...input.events[1], source: { console: null } }], reference: null },
    { ...input, reference: 0 },
    { ...input, selected: 1.5 },
    { ...input, url: 'secret' },
    { ...input, events: [{ ...input.events[0], label: 'secret' }, ...input.events.slice(1)] },
    { ...input, events: Array(501).fill(input.events[1]) }
  ])
    await expect(readActivitySummary(bad, { request })).rejects.toThrow()
  expect(request).not.toHaveBeenCalled()
})
it('falls back as a whole for an old, unavailable, or inconsistent sidecar', async () => {
  const local = { ...plan, source: 'TypeScript' }
  expect(await readActivitySummary(input)).toEqual(local)
  for (const result of [
    null,
    { ...plan, keyRows: [0, 0, 4] },
    { ...plan, counts: [0, 0, 1] },
    { ...plan, label: 'secret' }
  ])
    expect(
      await readActivitySummary(input, { request: vi.fn().mockResolvedValue(result) })
    ).toEqual(local)
  expect(
    await readActivitySummary(input, { request: vi.fn().mockRejectedValue(new Error('unknown')) })
  ).toEqual(local)
})
it.runIf(process.env.LARTO_TEST_SIDECAR)(
  'compares native and fallback selections through 1100 records',
  async () => {
    const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR! })
    try {
      const full = activitySources.flatMap((source) =>
        Array.from({ length: source === 'console' ? 500 : 300 }, (_, i) => ({
          source,
          offsetMs: 0,
          durationMs: source === 'console' ? 0 : i % 13,
          problem: i % 7 === 2
        }))
      )
      const selections: ActivitySelection[] = [
        input,
        { events, selected: 50, reference: 30 },
        { events: full, selected: 1099, reference: 505 },
        { events: full.slice(0, 16), selected: 4, reference: null }
      ]
      for (const selection of selections)
        expect(await readActivitySummary(selection, client)).toEqual({
          ...summarizeActivity(selection),
          source: 'Rust'
        })
    } finally {
      await client.close()
    }
  }
)
