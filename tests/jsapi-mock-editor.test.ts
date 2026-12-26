import { expect, it } from 'vitest'
import { editableRuleIndex, validateMockDraft } from '../src/renderer/src/jsapi/mock-editor'
import { matchMockRule, parseMockRules } from '../src/shared/mock-rules'

it('edits only the original row of a committed current-document match, including revision zero', () => {
  const method = 'getNetworkType'
  const rules = parseMockRules([
    { apiName: method, enable: false },
    { apiName: method, paramRules: [{ name: 'probe', regExp: '^hit$' }] },
    { apiName: method },
    { apiName: method }
  ])
  const hit = {
    id: 7,
    load: 0,
    current: true,
    route: 'rule',
    state: 'ok',
    method,
    ruleNumber: 2,
    ruleRevision: 0,
    time: 1,
    errorCode: null,
    durationMs: null
  } as const
  const targets = { revision: 0, ruleNumbers: [2, 3] }
  expect(editableRuleIndex(hit, targets, rules)).toBe(1)
  const scoped = rules.map((rule) => ({ ...rule, origin: 'https://site.example' }))
  expect(editableRuleIndex(hit, targets, scoped)).toBeNull()
  expect(editableRuleIndex(hit, targets, scoped, 'https://site.example:8443')).toBeNull()
  expect(editableRuleIndex(hit, targets, scoped, 'https://site.example')).toBe(1)
  expect(editableRuleIndex({ ...hit, state: 'failed', ruleNumber: 3 }, targets, rules)).toBe(2)
  expect(editableRuleIndex(hit, undefined, rules)).toBeNull()
  expect(
    editableRuleIndex(hit, { ...targets, revision: 1 }, [rules[0], rules[2], rules[1]])
  ).toBeNull()
  expect(
    editableRuleIndex(hit, targets, [{ ...rules[0] }, { ...rules[1], apiName: 'other' }])
  ).toBeNull()
  expect(editableRuleIndex(hit, targets, [])).toBeNull()
  for (const change of [
    { current: false },
    { route: 'pageRule' as const },
    { route: 'fixed' as const },
    { ruleRevision: undefined },
    { ruleNumber: undefined },
    { ruleNumber: 0 },
    { ruleNumber: 1.5 },
    { ruleNumber: 4 }
  ])
    expect(editableRuleIndex({ ...hit, ...change }, targets, rules)).toBeNull()
  expect(
    editableRuleIndex({ ...hit, ruleNumber: 1 }, { ...targets, ruleNumbers: [1] }, rules)
  ).toBeNull()
  for (const apiName of [
    'config',
    'requestAuthCode',
    'requestAccess',
    '$syncMockList',
    '$mockListUpdated',
    'x'.repeat(120),
    '',
    ' test'
  ]) {
    expect(
      editableRuleIndex({ ...hit, method: apiName }, targets, [rules[0], { ...rules[1], apiName }])
    ).toBeNull()
  }
})

it('protects the entire list when a row is malformed or attempts to intercept auth', () => {
  const first = { apiName: 'getNetworkType' }
  for (const rule of [
    null,
    { apiNam: 'getSystemInfo' },
    { ...first, enabled: false },
    { ...first, enable: 'false' },
    { ...first, paramRules: [{}] },
    { ...first, paramRules: [{ name: 'key', regExp: '', regex: '^specific$' }] },
    { ...first, response: { status: ['fail'] } },
    { ...first, response: { data: [{ json: '{' }] } },
    { ...first, response: { data: [{ json: {}, value: 'ignored' }] } },
    { ...first, response: { data: [{}, {}] } }
  ]) {
    expect(validateMockDraft(JSON.stringify([first, rule]))).toMatchObject({
      error: 'field',
      row: 2
    })
  }
  for (const apiName of ['config', ' requestAuthCode ', 'requestAccess']) {
    expect(validateMockDraft(JSON.stringify([{ apiName }]))).toEqual({ error: 'auth', row: 1 })
  }
  expect(validateMockDraft('{')).toEqual({ error: 'invalid' })
  expect(validateMockDraft('{}')).toEqual({ error: 'invalid' })
  expect(validateMockDraft('[]')).toEqual({ rules: [] })
})

it('uses JavaScript regex semantics and preserves first enabled match order', () => {
  const rule = {
    apiName: 'getNetworkType',
    paramRules: [{ name: 'key', regExp: '^a(?=b)' }],
    response: { data: [{ json: '{"networkType":"wifi","networkAvailable":true}' }] }
  }
  const valid = validateMockDraft(
    JSON.stringify([{ ...rule, enable: false }, { ...rule, ruleName: 'first' }, rule])
  )
  if (!('rules' in valid)) throw new Error('valid draft rejected')
  expect(matchMockRule(valid.rules, 'getNetworkType', { key: 'ab' })?.rule.ruleName).toBe('first')
  expect(matchMockRule(valid.rules, 'getNetworkType', { key: 'a' })).toBeNull()
  expect(
    validateMockDraft(JSON.stringify([{ ...rule, paramRules: [{ name: 'key', regExp: '[' }] }]))
  ).toEqual({ error: 'regex', row: 1, field: 'paramRules[0].regExp' })
})
