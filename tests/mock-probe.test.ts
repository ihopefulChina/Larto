import { describe, expect, it } from 'vitest'
import { RustSidecarClient } from '../src/main/rust-sidecar'
import { classifyJsapi } from '../src/shared/jsapi'
import { matchMockRule, parseMockRules, type MockStep } from '../src/shared/mock-rules'
import { probeMockRoute } from '../src/renderer/src/jsapi/mock-editor'

const method = 'getNetworkType'
const filter = (regExp: string, name = 'v') => ({ name, regExp })
const rule = (...paramRules: ReturnType<typeof filter>[]) => ({ apiName: method, paramRules })

it('identifies the first failing condition and keeps original row numbers', () => {
  const rules = parseMockRules([
    { apiName: 'other' },
    { ...rule(), enable: false },
    { ...rule(), origin: 'https://example.org' },
    rule(filter('^$', 'absent'), filter('^ok$', 'code')),
    rule(filter('^ok$')),
    rule(filter('[')),
    rule(filter('.', 'object')),
    rule(filter('^$', 'missing')),
    rule()
  ])
  const probe = probeMockRoute(rules, method, '{"v":"no","object":{"toString":1}}', classifyJsapi)
  expect(probe.result).toMatchObject({ kind: 'hit', row: 8 })
  expect(probe.steps).toEqual([
    { index: 1, state: 'disabled' },
    { index: 2, state: 'otherSite' },
    { index: 3, state: 'missing', filter: 1 },
    { index: 4, state: 'mismatch', filter: 0 },
    { index: 5, state: 'invalidPattern', filter: 0 },
    { index: 6, state: 'unconvertible', filter: 0 },
    { index: 7, state: 'hit' },
    { index: 8, state: 'notReached' }
  ])
  expect(
    probeMockRoute(rules, method, '', classifyJsapi, undefined, 'https://example.org').result
  ).toMatchObject({ row: 3 })
})

it('does not evaluate a skipped rule or a later condition when explaining a match', () => {
  const skip = filter('x', 'unused')
  const rules = parseMockRules([
    { ...rule(skip), enable: false },
    { ...rule(skip), origin: 'https://other.example' },
    rule(filter('no'), skip),
    rule(filter('', 'unused')),
    rule(skip)
  ])
  const params = {
    get unused() {
      throw Error('must not read')
    }
  }
  const steps: MockStep[] = []
  const hit = matchMockRule(rules, method, params)
  expect(hit?.rule).toBe(rules[3])
  expect(matchMockRule(rules, method, params, undefined, steps)).toEqual(hit)
  expect(steps.map((step) => step.state)).toEqual([
    'disabled',
    'otherSite',
    'missing',
    'hit',
    'notReached'
  ])
})

it('never tests protected methods or treats malformed samples as a miss', () => {
  for (const [name, text, kind] of [
    ['config', '{', 'realAuth'],
    ['requestAuthCode', '{}', 'realAuth'],
    ['requestAccess', '{}', 'realAuth'],
    ['$syncMockList', '{}', 'reserved'],
    ['$mockListUpdated', '{}', 'reserved'],
    [method, '{"a":1,"\\u0061":2}', 'duplicateKey'],
    [method, '{"id":9007199254740993}', 'precision'],
    [method, '[]', 'badSample']
  ] as const) {
    const probe = probeMockRoute(parseMockRules([{ apiName: name }]), name, text, classifyJsapi)
    expect(probe).toEqual({ result: { kind }, steps: [], invalid: name === method })
  }
})

const executablePath = process.env.LARTO_TEST_SIDECAR
describe.runIf(!!executablePath)('standalone Rust mock matching', () => {
  it('agrees with the preload on JSON coercion, UTF-16, assertions and invalid patterns', async () => {
    const client = new RustSidecarClient({ executablePath: executablePath!, timeoutMs: 5000 })
    try {
      for (const [regExp, value] of [
        ['^a,b$', ['a', 'b']],
        ['^a,,b,true,$', ['a', null, ['b', true], []]],
        ['^null$', null],
        ['^\\[object Object\\]$', { x: 1 }],
        ['^.*$', { toString: 1 }],
        ['', { toString: 1 }],
        ['^$', undefined],
        ['^a(?=b)', 'ab'],
        ['^(a)\\1$', 'aa'],
        ['\\d', '１２３'],
        ['^\\s$', '\ufeff'],
        ['\\s', '\u0085'],
        ['^.$', '😀'],
        ['^..$', '😀'],
        ['^\\uD83D\\uDE00$', '😀'],
        ['^\\u{61}$', 'a'],
        ['\\w', '汉'],
        ['^1e-7$', 1e-7],
        ['^0\\.000001$', 1e-6],
        ['^1e\\+21$', 1e21],
        ['^0$', -0],
        ['[', 'x']
      ] as const) {
        const rules = parseMockRules([rule(filter(regExp)), { ...rule(), ruleName: 'later' }])
        const params = { v: value }
        expect(await client.request('mock.match', { rules, method, params }), regExp).toEqual(
          matchMockRule(rules, method, params)
        )
      }
    } finally {
      await client.close()
    }
  }, 20000)
  it('aborts excessive backtracking without selecting a later default or hanging the RPC stream', async () => {
    const client = new RustSidecarClient({ executablePath: executablePath!, timeoutMs: 5000 })
    try {
      const nested = '(?:'.repeat(256) + 'a' + ')'.repeat(256)
      await expect(
        client.request('mock.match', {
          rules: [rule(filter(nested)), rule()],
          method,
          params: { v: 'a' }
        })
      ).rejects.toMatchObject({ code: -32010 })
      const rules = [rule(filter('^(a+)+$')), rule()]
      await expect(
        client.request('mock.match', { rules, method, params: { v: 'a'.repeat(65) + '!' } })
      ).rejects.toMatchObject({ code: -32011 })
      expect(
        await client.request('mock.match', { rules, method, params: { v: 'a' } })
      ).toMatchObject({ ok: true })
    } finally {
      await client.close()
    }
  }, 12000)
})
