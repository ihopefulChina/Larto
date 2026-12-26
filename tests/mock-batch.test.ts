import { expect, it, vi } from 'vitest'
import { readMockBatch } from '../src/main/jsapi-routes'
import { RustSidecarClient } from '../src/main/rust-sidecar'
import { mockBatch, planMockBatch, type MockBatch } from '../src/shared/mock-batch'
import { parseMockRules } from '../src/shared/mock-rules'
import {
  parseRuleFields,
  ruleFields,
  validateMockDraft
} from '../src/renderer/src/jsapi/mock-editor'

const sample: MockBatch = {
  saved: [
    [1, 1],
    [1, 2],
    [2, 3],
    [3, 4]
  ],
  draft: [
    [1, 5],
    [1, 1],
    [1, 5],
    [2, 3],
    [4, 6]
  ]
}
const expected = { added: [2, 4], updated: [0], removed: [3], reordered: true, append: [0, 4] }
it('reserves exact matches before pairing edits and merges distinct values only once', () => {
  expect(planMockBatch(sample)).toEqual(expected)
  expect(
    planMockBatch({
      saved: [
        [1, 2],
        [1, 2],
        [1, 3]
      ],
      draft: [
        [1, 2],
        [1, 3]
      ]
    })
  ).toEqual({ added: [], updated: [], removed: [1], reordered: false, append: [] })
  expect(
    planMockBatch({
      saved: [
        [1, 1],
        [2, 2]
      ],
      draft: []
    })
  ).toEqual({ added: [], updated: [], removed: [0, 1], reordered: false, append: [] })
})

it('only sends opaque pair IDs, preserves response property order and distinguishes sites', async () => {
  const base = {
    apiName: 'getNetworkType',
    ruleName: 'tenant',
    origin: 'https://internal.example',
    paramRules: [{ name: 'name', regExp: 'private' }]
  }
  const body = (json: unknown) => ({ ...base, response: { data: [{ json }] } })
  const saved = parseMockRules([body({ a: 1, z: 2 }), { ...base, origin: 'http://localhost:1234' }])
  const draft = parseMockRules([
    body({ z: 2, a: 1 }),
    body({ a: 1, z: 2 }),
    { ...base, origin: 'https://other.example' }
  ])
  const input = mockBatch(saved, draft)
  expect(input).toEqual({
    saved: [
      [1, 1],
      [2, 2]
    ],
    draft: [
      [1, 3],
      [1, 1],
      [3, 4]
    ]
  })
  const plan = planMockBatch(input)
  const request = vi.fn().mockResolvedValue(plan)
  expect(await readMockBatch(input, { request })).toEqual({ ...plan, source: 'Rust' })
  expect(request).toHaveBeenCalledExactlyOnceWith('jsapi.mock_batch', input)
  expect(plan).toEqual({
    added: [0, 2],
    updated: [],
    removed: [1],
    reordered: false,
    append: [0, 2]
  })
  expect(planMockBatch(mockBatch(saved, draft.slice(0, 1))).updated).toEqual([0])
})

it('rejects malformed identifiers and additional properties before dispatch', async () => {
  const request = vi.fn()
  for (const input of [
    { ...sample, origin: 'https://private.example' },
    { ...sample, draft: [[0, 1]] },
    { ...sample, draft: [[1, 2, 3]] },
    { ...sample, draft: [[1, 2 ** 32]] },
    { ...sample, draft: [[5, 1]] },
    { ...sample, draft: [{ value: 3 }] }
  ]) {
    await expect(readMockBatch(input, { request })).rejects.toThrow()
  }
  expect(request).not.toHaveBeenCalled()
})
it('falls back independently on old, absent or inconsistent sidecars', async () => {
  for (const request of [
    vi.fn().mockRejectedValue(Error('unknown method')),
    vi.fn().mockResolvedValue({ ...expected, append: [0, 0] }),
    vi.fn().mockResolvedValue(null)
  ]) {
    expect(await readMockBatch(sample, { request })).toEqual({ ...expected, source: 'TypeScript' })
  }
  expect(await readMockBatch(sample)).toEqual({ ...expected, source: 'TypeScript' })
})
it.skipIf(!process.env.LARTO_TEST_SIDECAR)(
  'checks all short duplicate and reordered batches against native plans',
  async () => {
    const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR! })
    try {
      const lists: MockBatch['saved'][] = [[]]
      const rows: MockBatch['saved'] = [
        [1, 1],
        [1, 2],
        [2, 3]
      ]
      for (const row of rows) {
        lists.push([row])
        for (const other of rows) lists.push([row, other])
      }
      for (const saved of lists)
        for (const draft of lists) {
          const input = { saved, draft }
          expect(await readMockBatch(input, client)).toEqual({
            ...planMockBatch(input),
            source: 'Rust'
          })
        }
    } finally {
      await client.close()
    }
  }
)

it('rejects a repeated field even when escaped without echoing names or values', () => {
  const duplicate = String.raw`[{"apiName":"x"},{"apiName":"a","paramRules":[{"name":"a","regExp":"^y$"}],"param\u0052ules":[]}]`
  expect(validateMockDraft(duplicate)).toEqual({ error: 'duplicateKey', row: 2 })
  for (const body of [
    '{"a":1,"a":2}',
    '{"nested":[{"a":2,"\\u0061":1}]}',
    '{"__proto__":{},"__proto__":{}}'
  ]) {
    const result = validateMockDraft(
      JSON.stringify([{ apiName: 'a', response: { data: [{ json: body }] } }])
    )
    expect(result).toEqual({ error: 'duplicateKey', row: 1, field: 'response.data[0].json' })
    expect(parseRuleFields({ ...ruleFields(undefined, 'x'), body })).toEqual({
      error: 'duplicateKey'
    })
  }
  const valid = JSON.stringify([
    {
      apiName: 'a',
      response: { data: [{ json: { a: 1, b: { a: 2 }, str: '",{} "a":9 \\\\9007199254740993' } }] }
    }
  ])
  expect(validateMockDraft('\uFEFF' + valid)).toHaveProperty('rules')
  const nested = JSON.stringify([
    { apiName: 'x', response: { data: [{ json: '\uFEFF{"id":"9007199254740993"}' }] } }
  ])
  expect(validateMockDraft(nested)).toMatchObject({
    rules: [{ response: { data: [{ json: { id: '9007199254740993' } }] } }]
  })
})
it('protects unsafe numeric literals in bulk, string responses and single-rule forms', () => {
  for (const literal of [
    '9007199254740993',
    '-9007199254740999',
    '9.007199254740993e15',
    '1e-400',
    '0.1234567890123456789'
  ]) {
    const body = '{"id":' + literal + '}'
    const input = '[{"apiName":"x","response":{"data":[{"json":' + body + '}]}}]'
    expect(validateMockDraft(input)).toEqual({ error: 'precision', row: 1 })
    expect(parseRuleFields({ ...ruleFields(undefined, 'x'), body })).toEqual({ error: 'precision' })
  }
  for (const literal of [
    '"9007199254740993"',
    '9007199254740991',
    '3.14000',
    '0.00005',
    '1.23E-7',
    '12000e-3',
    '0e-800',
    '-5.02e+3'
  ]) {
    expect(
      parseRuleFields({ ...ruleFields(undefined, 'x'), body: '{"id":' + literal + '}' })
    ).toHaveProperty('rule')
  }
})
it('refuses internal sync rules in JSON and allows renaming only existing empty filters', () => {
  for (const apiName of ['$syncMockList', '$mockListUpdated']) {
    expect(validateMockDraft(JSON.stringify([{ apiName }]))).toEqual({ error: 'reserved', row: 1 })
  }
  const original = ruleFields(
    parseMockRules([{ apiName: 'x', paramRules: [{ name: 'k', regExp: '' }] }])[0]
  )
  expect(parseRuleFields({ ...original, ruleName: 'copy' }, original)).toHaveProperty('rule')
  expect(
    parseRuleFields({ ...original, paramRules: [{ name: 'k', regExp: '' }] }, original)
  ).toHaveProperty('error', 'condition')
})
