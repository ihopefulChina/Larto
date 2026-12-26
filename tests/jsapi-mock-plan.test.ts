import { expect, it, vi } from 'vitest'
import { loadMockPlan } from '../src/main/jsapi-routes'
import { RustSidecarClient } from '../src/main/rust-sidecar'
import { inspectMockRoute } from '../src/renderer/src/jsapi/mock-editor'
import { jsapiLogEntry } from '../src/shared/jsapi'
import {
  planMockRoutes,
  parseMockRules,
  matchMockRule,
  type MockRule
} from '../src/shared/mock-rules'

const any = { apiName: 'getNetworkType' }
const filter = {
  ...any,
  ruleName: 'local only',
  paramRules: [{ name: 'key', regExp: '^a(?=b)' }],
  response: { status: 'fail', data: [{ json: { message: 'private' } }] }
}
const rules = parseMockRules([
  { ...any, enable: false },
  filter,
  { apiName: 'toString' },
  any,
  filter,
  { apiName: '$syncMockList' },
  { apiName: '$mockListUpdated' }
])
const expected = [
  { kind: 'disabled' },
  { kind: 'candidate' },
  { kind: 'candidate' },
  { kind: 'candidate' },
  { kind: 'shadowed', by: 1 },
  { kind: 'reserved' },
  { kind: 'reserved' }
]

it('sends anonymous equality identifiers instead of filters, parameters and responses', async () => {
  const request = vi.fn().mockResolvedValue(expected)
  const result = await loadMockPlan(rules, { request })
  expect(result.source).toBe('Rust')
  expect(result.plan).toBe(expected)
  expect(request).toHaveBeenCalledExactlyOnceWith('jsapi.mock_plan', {
    rules: rules.map(({ apiName, enable }, i) => ({
      apiName,
      enable,
      filtered: i === 1 || i === 4,
      ...(i === 1 || i === 4 ? { condition: 2 } : {})
    }))
  })
})

it('rejects drift, disabled sidecars, timeouts and old RPC versions without dropping rules', async () => {
  const local = { source: 'TypeScript', plan: expected }
  expect(await loadMockPlan(rules)).toEqual(local)
  for (const reply of [
    null,
    {},
    [],
    expected.slice(1),
    [...expected].reverse(),
    expected.map((r, i) => (i === 4 ? { kind: 'shadowed', by: 0 } : r)),
    expected.map((r, i) => (i === 3 ? { kind: 'disabled' } : r)),
    expected.map((r, i) => (i === 6 ? { kind: 'candidate' } : r))
  ]) {
    expect(await loadMockPlan(rules, { request: vi.fn().mockResolvedValue(reply) })).toEqual(local)
  }
  for (const message of ['timeout', 'Method not found', 'exit']) {
    expect(
      await loadMockPlan(rules, { request: vi.fn().mockRejectedValue(new Error(message)) })
    ).toEqual(local)
  }
})

it('keeps the same first hit after dropping statically unreachable candidates', () => {
  const plan = planMockRoutes(rules)
  const candidates = rules.filter((_, i) => plan[i]?.kind === 'candidate')
  expect(plan).toEqual(expected)
  for (const key of ['ab', 'a', '', undefined, ['ab'], {}, null]) {
    expect(matchMockRule(candidates, any.apiName, { key })).toEqual(
      matchMockRule(rules, any.apiName, { key })
    )
  }
  expect(inspectMockRoute(rules, any.apiName, '{"key":"ab"}')).toEqual({
    kind: 'hit',
    row: 2,
    payload: { message: 'private', errMsg: 'getNetworkType:fail' }
  })
  expect(inspectMockRoute(rules, any.apiName, '{}')).toMatchObject({ kind: 'hit', row: 4 })
  expect(inspectMockRoute(rules, '$syncMockList', '')).toEqual({ kind: 'reserved' })
  for (const sample of ['[1]', 'null', '{', '1', '"q"'])
    expect(inspectMockRoute(rules, any.apiName, sample)).toEqual({ kind: 'badSample' })
})

it.each(['constructor', 'toString', '__proto__'])(
  'treats inherited %s as an absent argument',
  (name) => {
    const list = parseMockRules([{ ...any, paramRules: [{ name, regExp: '^$' }] }])
    expect(matchMockRule(list, any.apiName, {})).not.toBeNull()
    expect(matchMockRule(list, any.apiName, { [name]: 'own' })).toBeNull()
  }
)

it('reports fallback destinations without executing system or network operations', () => {
  for (const [name, kind] of [
    ['getNetworkType', 'mock'],
    ['constructor', 'unsupported'],
    ['showToast', 'shell'],
    ['setClipboardData', 'main'],
    ['$mockListUpdated', 'reserved']
  ] as const)
    expect(inspectMockRoute([], name, '')).toEqual({ kind })
})

it.each(['$syncMockList', '$mockListUpdated'])('prevents rules from intercepting %s', (apiName) => {
  const list = parseMockRules([{ apiName, response: { status: 'fail' } }])
  expect(planMockRoutes(list)).toEqual([{ kind: 'reserved' }])
  expect(matchMockRule(list, apiName, {})).toBeNull()
  expect(inspectMockRoute(list, apiName, '{}')).toEqual({ kind: 'reserved' })
})

it.each(['config', 'requestAuthCode', 'requestAccess'])(
  'protects %s routing and scrubs both sides of its log',
  (method) => {
    const force = [{ ...rules[1], apiName: method, enable: true, paramRules: [] }] as MockRule[]
    expect(planMockRoutes(force)).toEqual([{ kind: 'reserved' }])
    expect(matchMockRule(force, method, {})).toBeNull()
    expect(inspectMockRoute(force, method, '{}')).toEqual({ kind: 'realAuth' })
    const entry = {
      ts: 11,
      method,
      handler: 'main' as const,
      ok: false,
      params: { signature: 'private', nonceStr: 'private' },
      result: { errorCode: 99991691, errorMessage: 'private', state: 'private' }
    }
    const safe = {
      ts: 11,
      method,
      handler: 'main',
      ok: false,
      params: {},
      result: { errorCode: 99991691 }
    }
    expect(jsapiLogEntry(entry)).toEqual(safe)
    expect(jsapiLogEntry(jsapiLogEntry(entry))).toEqual(safe)
    expect(
      jsapiLogEntry({ ...entry, result: { errorCode: 'private', code: 'private' } }).result
    ).toEqual({})
    expect(entry.params.signature).toBe('private')
  }
)

if (process.env.LARTO_TEST_SIDECAR) {
  it('reads real native plans without changing guest RegExp semantics', async () => {
    const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR })
    try {
      expect(await loadMockPlan(rules, client)).toEqual({ source: 'Rust', plan: expected })
      expect(await loadMockPlan([], client)).toEqual({ source: 'Rust', plan: [] })
    } finally {
      await client.close()
    }
  })
}
