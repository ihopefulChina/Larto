import { expect, it, vi } from 'vitest'
import { loadMockPlan, readMockEditPlan } from '../src/main/jsapi-routes'
import { RustSidecarClient } from '../src/main/rust-sidecar'
import { sdkRuleMapping } from '../src/renderer/src/jsapi/mock-editor'
import {
  matchMockRule,
  parseMockRules,
  planMockRoutes,
  planMockEdit,
  mockDraftHeader,
  preferMockCase
} from '../src/shared/mock-rules'

const apiName = 'getNetworkType'
it('updates the SDK discriminator in both the draft and the sample, retaining unrelated data', () => {
  const title = { name: 'title', regExp: '^A$' }
  const loading = sdkRuleMapping([title], '{"title":"A"}', { icon: 'loading' })
  expect(loading.paramRules).toEqual([{ name: 'icon', regExp: '^loading$' }, title])
  expect(JSON.parse(loading.sample)).toEqual({ title: 'A', icon: 'loading' })
  const stop = sdkRuleMapping(
    loading.paramRules,
    loading.sample,
    { enable: false },
    { icon: 'loading' }
  )
  expect(stop.paramRules).toEqual([{ name: 'enable', regExp: '^false$' }, title])
  expect(JSON.parse(stop.sample)).toEqual({ title: 'A', enable: false })
  const changed = sdkRuleMapping(
    [{ name: 'enable', regExp: 'custom' }, title],
    stop.sample,
    { enable: true },
    { enable: false }
  )
  expect(changed.replaces).toBe('enable')
  expect(changed.paramRules).toEqual([{ name: 'enable', regExp: '^true$' }, title])
  expect(sdkRuleMapping([title], '{', { enable: false }).sample).toBe('{')
  expect(sdkRuleMapping([title], '{"enable":false}', { enable: true }).replaces).toBe('enable')
})
const origin = 'https://example.org:9800'
const filters = [
  { name: 'page', regExp: '^ord(?=er$)' },
  { name: 'id', regExp: '^1$' }
]
const base = { apiName, paramRules: filters }
const fail = {
  ...base,
  paramRules: [filters[1], filters[0], filters[1], { name: 'unused', regExp: '' }],
  response: { status: 'fail', data: [{ json: { secret: 'private' } }] }
}
const rules = parseMockRules([
  { ...base, origin },
  { ...base, origin: 'http://localhost:8080' },
  { ...fail, origin },
  base,
  fail,
  { ...base, origin },
  { apiName, paramRules: [filters[0]] },
  { apiName },
  { ...fail, enable: false }
])
const expected = [
  { kind: 'candidate' },
  { kind: 'candidate' },
  { kind: 'shadowed', by: 0 },
  { kind: 'candidate' },
  { kind: 'shadowed', by: 3 },
  { kind: 'shadowed', by: 0 },
  { kind: 'candidate' },
  { kind: 'candidate' },
  { kind: 'disabled' }
]
it('identifies repeated conditions without inferring regex equivalence or collapsing different sites', () => {
  expect(planMockRoutes(rules)).toEqual(expected)
  const candidates = rules.filter((_, i) => expected[i]?.kind === 'candidate')
  for (const site of [origin, 'http://localhost:8080', undefined])
    for (const page of ['order', 'store', undefined])
      for (const id of [1, 0, undefined]) {
        expect(matchMockRule(candidates, apiName, { page, id }, site)).toEqual(
          matchMockRule(rules, apiName, { page, id }, site)
        )
      }
  const more = parseMockRules([
    base,
    { ...base, origin },
    { ...base, apiName: 'scanCode' },
    { ...base, paramRules: [{ name: 'page', regExp: '^order$' }, filters[1]] },
    {
      ...base,
      paramRules: [
        { name: 'page', regExp: '^ord(?=er$)' },
        { name: 'ID', regExp: '^1$' }
      ]
    }
  ])
  expect(planMockRoutes(more).map((r) => r.kind)).toEqual([
    'candidate',
    'shadowed',
    'candidate',
    'candidate',
    'candidate'
  ])
})
it('cannot turn a malformed filter into a default or remove a valid sibling', () => {
  const valid = { apiName, ruleName: 'fallback' }
  for (const paramRules of [
    null,
    '',
    {},
    [null],
    [{ name: 'x', regex: '^y$' }],
    [{ name: 'x', regExp: null }],
    [{ regExp: '^x$' }],
    [...filters, { name: 'x', regExp: 3 }]
  ]) {
    const parsed = parseMockRules([{ apiName, paramRules }, valid])
    expect(parsed.map((r) => r.ruleName)).toEqual(['fallback'])
  }
  expect(parseMockRules([{ apiName, paramRules: [{ name: 'ok', regExp: '' }] }])).toHaveLength(1)
})
it('switches equivalent cases without touching a default, disabled rules or another website', () => {
  const next = preferMockCase(rules, 2)
  expect(next).toEqual([rules[2], rules[1], rules[0], ...rules.slice(3)])
  expect(matchMockRule(next!, apiName, { page: 'order', id: 1 }, origin)?.ok).toBe(false)
  expect(matchMockRule(next!, apiName, { page: 'order', id: 1 })?.ok).toBe(true)
  expect(preferMockCase(next!, 2)).toEqual(rules)
  for (const row of [0, 1, 6, 7, 8, 9, -1]) expect(preferMockCase(rules, row)).toBeUndefined()
  expect(preferMockCase(parseMockRules([base, { ...base, origin }]), 1)).toBeUndefined()
  expect(preferMockCase(parseMockRules([{ apiName }, base]), 1)).toBeUndefined()
})
it('inserts a new variant before its exact match and sends only anonymous condition identifiers', async () => {
  const draft = mockDraftHeader(rules, { ...rules[2]!, enable: true })
  const edit = { index: null, draft }
  const plan = { index: 0, blockedBy: null, hides: [0] }
  expect(planMockEdit(rules, edit)).toEqual(plan)
  expect(planMockEdit(rules, { index: 2, draft })).toEqual({ index: 2, blockedBy: 0, hides: [] })
  const request = vi.fn().mockResolvedValueOnce(expected).mockResolvedValueOnce(plan)
  expect((await loadMockPlan(rules, { request })).source).toBe('Rust')
  expect(await readMockEditPlan(rules, edit, { request })).toEqual({ ...plan, source: 'Rust' })
  expect(JSON.stringify(request.mock.calls)).not.toMatch(
    /private|secret|unused|ord|localhost|example|page/
  )
  const legacy = vi.fn().mockRejectedValue(new Error('unknown field'))
  expect(await loadMockPlan(rules, { request: legacy })).toEqual({
    plan: expected,
    source: 'TypeScript'
  })
  expect(await readMockEditPlan(rules, edit, { request: legacy })).toEqual({
    ...plan,
    source: 'TypeScript'
  })
})
if (process.env.LARTO_TEST_SIDECAR)
  it('agrees on live candidate pruning, retargeting and insertion with the packaged planner', async () => {
    const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR! })
    try {
      expect(await loadMockPlan(rules, client)).toEqual({ plan: expected, source: 'Rust' })
      for (const row of rules)
        for (const index of [0, 2, 4, null]) {
          const edit = { index, draft: mockDraftHeader(rules, row) }
          expect(await readMockEditPlan(rules, edit, client)).toEqual({
            ...planMockEdit(rules, edit),
            source: 'Rust'
          })
        }
    } finally {
      await client.close()
    }
  })
