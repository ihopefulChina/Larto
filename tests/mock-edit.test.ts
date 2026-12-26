import { describe, expect, it, vi } from 'vitest'
import { readMockEditPlan, loadMockPlan } from '../src/main/jsapi-routes'
import { RustSidecarClient } from '../src/main/rust-sidecar'
import {
  applyRuleEdit,
  inspectMockRoute,
  parseRuleFields,
  ruleFields,
  validateMockDraft
} from '../src/renderer/src/jsapi/mock-editor'
import {
  matchMockRule,
  mockHeader,
  planMockRoutes,
  planMockEdit,
  parseMockRules,
  type MockEdit
} from '../src/shared/mock-rules'

import { mockSnapshotForPage } from '../src/shared/jsapi'
import { isMockOrigin, mockPageOrigin } from '../src/shared/mock-rules'
const apiName = 'getNetworkType'
const conditions = [{ name: 'store', regExp: '^sha(?=nghai$)' }]
const rules = parseMockRules([
  { apiName, enable: false },
  {
    apiName,
    paramRules: conditions,
    ruleName: 'private-name',
    response: { data: [{ json: { secret: 'private-response' } }] }
  },
  { apiName: 'other' },
  { apiName, paramRules: conditions },
  { apiName },
  { apiName }
])
const proposal: MockEdit = { index: null, draft: { apiName, enable: true, filtered: true } }

it('inserts a condition before the default and preserves the position of an edit', () => {
  const plan = planMockEdit(rules, proposal)
  expect(plan).toEqual({ index: 4, blockedBy: null, hides: [] })
  expect(planMockEdit(rules, { ...proposal, index: 5 })).toEqual({
    index: 5,
    blockedBy: 4,
    hides: []
  })
  const edit = { ...proposal.draft, filtered: false }
  // Row 4 was already unreachable under row 2's identical condition.
  expect(planMockEdit(rules, { index: 1, draft: edit }).hides).toEqual([4])
  expect(planMockEdit(rules, { index: 4, draft: edit }).hides).toEqual([])
  expect(planMockEdit(rules, { index: null, draft: edit }).hides).toEqual([4])
  expect(planMockEdit(rules, { index: 0, draft: { ...edit, enable: false } }).hides).toEqual([])
  expect(planMockEdit(rules, { index: null, draft: { ...edit, apiName: 'new' } }).index).toBe(
    rules.length
  )
})

it('does not transmit samples, payloads, names or regular expressions in edit plans', async () => {
  const plan = planMockEdit(rules, proposal)
  const request = vi.fn().mockResolvedValue(plan)
  expect(await readMockEditPlan(rules, proposal, { request })).toEqual({ ...plan, source: 'Rust' })
  expect(request).toHaveBeenCalledExactlyOnceWith('jsapi.mock_edit', {
    rules: rules.map((r, i) => ({
      ...mockHeader(r),
      ...(i === 1 || i === 3 ? { condition: 2 } : {})
    })),
    ...proposal
  })
  expect(JSON.stringify(request.mock.calls)).not.toMatch(/private|store|nghai/)
  for (const invalid of [
    null,
    { ...proposal, sample: {} },
    { ...proposal, index: -1 },
    { ...proposal, index: 6 },
    { ...proposal, draft: { ...proposal.draft, response: 'secret' } },
    ...[
      '',
      'config',
      'requestAccess',
      ' requestAuthCode ',
      '$syncMockList',
      '$mockListUpdated'
    ].map((apiName) => ({ ...proposal, draft: { ...proposal.draft, apiName } }))
  ]) {
    await expect(readMockEditPlan(rules, invalid, { request })).rejects.toThrow('Invalid mock edit')
  }
  expect(request).toHaveBeenCalledTimes(1)
})
it('falls back on drift, unknown methods, timeouts and absence', async () => {
  const expected = await readMockEditPlan(rules, proposal)
  expect(expected.source).toBe('TypeScript')
  for (const reply of [
    null,
    {},
    { ...expected, index: 5 },
    { ...expected, hides: [4] },
    { index: 4, blockedBy: 0, hides: [] }
  ]) {
    expect(
      await readMockEditPlan(rules, proposal, { request: vi.fn().mockResolvedValue(reply) })
    ).toEqual(expected)
  }
  for (const message of ['-32601', 'timeout'])
    expect(
      await readMockEditPlan(rules, proposal, {
        request: vi.fn().mockRejectedValue(new Error(message))
      })
    ).toEqual(expected)
})
it('previews JS lookahead with other saved conditions and preserves the old default until saved', () => {
  const defaults = parseMockRules([{ apiName }])
  const fields = {
    ...ruleFields(undefined, apiName),
    status: 'fail' as const,
    body: '{"z":1,"a":2,"errMsg":"ignored"}',
    paramRules: conditions
  }
  const result = parseRuleFields(fields)
  if (!result.rule) throw new Error(result.error)
  const next = applyRuleEdit(defaults, planMockEdit(defaults, proposal), false, result.rule)
  const sample = '{"store":"shanghai"}'
  expect(inspectMockRoute(next, apiName, sample)).toEqual({
    kind: 'hit',
    row: 1,
    payload: { z: 1, a: 2, errMsg: 'getNetworkType:fail' }
  })
  expect(inspectMockRoute(next, apiName, '{}')).toMatchObject({ row: 2 })
  expect(inspectMockRoute(defaults, apiName, sample)).toMatchObject({
    row: 1,
    payload: { errMsg: 'getNetworkType:ok' }
  })
  expect(Object.keys(result.rule.response.data[0]!.json)).toEqual(['z', 'a', 'errMsg'])
  expect(parseRuleFields(ruleFields(result.rule)).rule).toEqual(result.rule)
})
it('rejects bad filters, non-object bodies and JSON that would change to null on disk', () => {
  const good = ruleFields(undefined, apiName)
  for (const body of ['[]', '"a"', 'null', '{', '{"a":[{"b":1e400}]}'])
    expect(parseRuleFields({ ...good, body })).toEqual({ error: 'body' })
  expect(
    validateMockDraft('[{"apiName":"x","response":{"data":[{"json":{"v":1e400}}]}}]')
  ).toHaveProperty('error')
  for (const name of [
    'config',
    'requestAuthCode',
    'requestAccess',
    '$syncMockList',
    '$mockListUpdated'
  ])
    expect(parseRuleFields({ ...good, apiName: name })).toHaveProperty('error')
  for (const regExp of ['', '['])
    expect(
      parseRuleFields({ ...good, paramRules: [...conditions, { name: 'x', regExp }] })
    ).toMatchObject({ index: 1 })
  const legacy = parseMockRules([{ apiName, paramRules: [{ name: 'x', regExp: '' }] }, { apiName }])
  expect(planMockRoutes(legacy)[1]).toEqual({ kind: 'shadowed', by: 0 })
  expect(inspectMockRoute(legacy, apiName, '{}')).toMatchObject({ row: 1 })
})
it('keeps empty legacy filters unconditional in previews, startup candidates and page replacements', () => {
  const rules = parseMockRules([
    { apiName, paramRules: [{ name: 'x', regExp: '^yes$' }] },
    { apiName, paramRules: [{ name: 'x', regExp: '' }] },
    { apiName }
  ])
  const params = { x: { toString: false } }
  const plan = planMockRoutes(rules)
  const candidates = rules.filter((_, i) => plan[i]?.kind === 'candidate')
  expect(candidates).toEqual(rules.slice(0, 2))
  expect(matchMockRule(rules, apiName, params)?.rule).toBe(rules[1])
  expect(matchMockRule(candidates, apiName, params)?.rule).toBe(rules[1])
  expect(inspectMockRoute(rules, apiName, JSON.stringify(params))).toMatchObject({
    kind: 'hit',
    row: 2
  })
  expect(matchMockRule(candidates, apiName, { x: 'yes' })?.rule).toBe(rules[0])
})
const a = 'http://127.0.0.1:3000'
const b = 'http://127.0.0.1:3001'
const sites = parseMockRules(
  [a, b, a, undefined, b].map((origin) => (origin ? { apiName, origin } : { apiName }))
)

it('does not promote a broken site restriction to a global rule', () => {
  expect(mockPageOrigin('HTTPS://Example.COM:443/docs?query#hash')).toBe('https://example.com')
  expect(isMockOrigin('https://[::1]:8443')).toBe(true)
  for (const origin of [
    null,
    true,
    0,
    '',
    '*',
    'file://',
    'null',
    'blob:' + a + '/file',
    'https://a:pass@example.com',
    a + '/',
    a + '?token',
    a + '#tab',
    'https://EXAMPLE.COM',
    'http://host:80'
  ]) {
    expect(parseMockRules([{ apiName, origin }, { apiName }])).toEqual(
      parseMockRules([{ apiName }])
    )
    expect(validateMockDraft(JSON.stringify([{ apiName, origin }]))).toEqual({
      error: 'field',
      field: 'origin',
      row: 1
    })
  }
  expect(mockPageOrigin('blob:' + a + '/file')).toBeUndefined()
  expect(mockPageOrigin('https://a:pass@example.com')).toBeUndefined()
  expect(validateMockDraft(JSON.stringify(sites))).toEqual({ rules: sites })
  for (const rule of sites) expect(parseRuleFields(ruleFields(rule)).rule).toEqual(rule)
})

it('keeps port, priority and original row numbers in preview and startup candidates', () => {
  expect(planMockRoutes(sites)).toEqual([
    { kind: 'candidate' },
    { kind: 'candidate' },
    { kind: 'shadowed', by: 0 },
    { kind: 'candidate' },
    { kind: 'shadowed', by: 1 }
  ])
  const snapshot = {
    kind: 'mocks' as const,
    revision: 7,
    rules: [sites[0]!, sites[1]!, sites[3]!],
    ruleNumbers: [1, 2, 4]
  }
  for (const [url, number] of [
    [a + '/test?secret', 1],
    [b, 2],
    ['https://127.0.0.1:3000', 4],
    ['about:blank', 4]
  ] as const) {
    const origin = mockPageOrigin(url)
    const filtered = mockSnapshotForPage(snapshot, url)
    expect(filtered.ruleNumbers).toEqual(number === 4 ? [4] : [number, 4])
    expect(filtered.rules[0]).toBe(sites[number - 1])
    expect(inspectMockRoute(sites, apiName, '', undefined, undefined, origin)).toMatchObject({
      kind: 'hit',
      row: number
    })
    expect(matchMockRule(sites, apiName, {}, origin)?.rule).toBe(sites[number - 1])
  }
  expect(mockSnapshotForPage({ ...snapshot, rules: [sites[0]!], ruleNumbers: [1] }, b)).toEqual({
    kind: 'mocks',
    revision: 7,
    rules: [],
    ruleNumbers: []
  })
})

it('sends only anonymous site numbers including the edit draft, falling back on a stale plan', async () => {
  const edit = { index: null, draft: mockHeader(sites[1]!) }
  const request = vi.fn().mockResolvedValue([])
  expect(await readMockEditPlan(sites, edit, { request })).toEqual({
    index: 1,
    blockedBy: null,
    hides: [1],
    source: 'TypeScript'
  })
  expect((await loadMockPlan(sites, { request })).source).toBe('TypeScript')
  const global = { apiName, enable: true, filtered: false }
  const headers = [1, 2, 1, null, 2].map((scope) => (scope ? { ...global, scope } : global))
  expect(request.mock.calls).toEqual([
    ['jsapi.mock_edit', { rules: headers, index: null, draft: headers[1] }],
    ['jsapi.mock_plan', { rules: headers }]
  ])
  expect(planMockEdit(sites, { index: 0, draft: global }).hides).toEqual([1, 3])
  await expect(
    readMockEditPlan(
      sites,
      { index: null, draft: { ...global, origin: a + '/partial' } },
      { request }
    )
  ).rejects.toThrow()
  expect(request).toHaveBeenCalledTimes(2)
})

describe.runIf(!!process.env.LARTO_TEST_SIDECAR)('Rust rule edits', () => {
  it('agrees on site defaults, moving rules between sites and changing scope', async () => {
    const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR! })
    try {
      expect(await loadMockPlan(sites, client)).toEqual({
        source: 'Rust',
        plan: planMockRoutes(sites)
      })
      for (const index of [null, 0, 1, 2, 3, 4])
        for (const seed of [
          sites[0]!,
          sites[1]!,
          sites[3]!,
          { ...sites[1]!, origin: 'https://other.example' }
        ]) {
          for (const filtered of [true, false]) {
            const edit = { index, draft: { ...mockHeader(seed), filtered } }
            expect(await readMockEditPlan(sites, edit, client)).toEqual({
              ...planMockEdit(sites, edit),
              source: 'Rust'
            })
          }
        }
      const match = (origin?: string) =>
        client.request('mock.match', { origin, rules: sites, method: apiName, params: {} })
      expect(await match(b)).toMatchObject({ rule: sites[1] })
      expect(await match()).toEqual(matchMockRule(sites, apiName, {}))
    } finally {
      await client.close()
    }
  })
  it('agrees with TS across priority changes, API renames and disabled defaults', async () => {
    const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR! })
    try {
      for (const index of [null, 0, 1, 2, 3, 4, 5])
        for (const name of [apiName, 'other', 'new'])
          for (const enable of [true, false])
            for (const filtered of [true, false]) {
              const edit = { index, draft: { apiName: name, enable, filtered } }
              expect(await readMockEditPlan(rules, edit, client)).toEqual({
                ...planMockEdit(rules, edit),
                source: 'Rust'
              })
            }
    } finally {
      await client.close()
    }
  })
})
