import type { SdkCondition } from '@shared/jsapi-catalog'
import { classifyJsapi, type JsapiHandlerKind, type MockTargets } from '@shared/jsapi'
import type { TraceRow } from './trace'
import { JSAPI_MOCKS } from '@shared/jsapi-mocks'
import {
  isMockSyncMethod,
  isMockOrigin,
  matchMockRule,
  mockHeader,
  parseMockRules,
  requiresRealAuth,
  type MockRule,
  type MockEditPlan
} from '@shared/mock-rules'

export function canCreateRule(method: string): boolean {
  return (
    method.length > 0 &&
    method.length < 120 &&
    method.trim() === method &&
    !requiresRealAuth(method) &&
    !isMockSyncMethod(method)
  )
}

// Never resolve an old hit by method alone. Several candidates may share
// one API and a save can move an unrelated rule into the same numbered row.
export function editableRuleIndex(
  row: TraceRow,
  targets: MockTargets | undefined,
  rules: readonly MockRule[],
  origin?: string
): number | null {
  const { ruleNumber, ruleRevision, method } = row
  if (
    !row.current ||
    row.route !== 'rule' ||
    !canCreateRule(method) ||
    !targets ||
    !Number.isSafeInteger(targets.revision) ||
    targets.revision < 0 ||
    ruleRevision !== targets.revision ||
    !ruleNumber ||
    !Number.isSafeInteger(ruleNumber) ||
    ruleNumber < 1 ||
    !Array.isArray(targets.ruleNumbers) ||
    !targets.ruleNumbers.includes(ruleNumber)
  )
    return null
  const rule = rules[ruleNumber - 1]
  return rule?.enable && rule.apiName === method && (!rule.origin || rule.origin === origin)
    ? ruleNumber - 1
    : null
}

type DraftResult =
  | { rules: MockRule[] }
  | { error: 'invalid' | 'auth' | 'field' | 'regex'; row?: number; field?: string }

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function parseJson(text: string): unknown {
  return JSON.parse(text, (_key, value: unknown) => {
    if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('Invalid number')
    return value
  })
}

/** Inspect saved routing without calling the API, accessing a guest, or
 * sending the sample parameters anywhere. Use the same RegExp engine as preload. */
export function inspectMockRoute(
  rules: readonly MockRule[],
  method: string,
  sample: string,
  classify: (name: string) => JsapiHandlerKind = classifyJsapi,
  condition?: SdkCondition,
  origin?: string
) {
  const name = method.trim()
  if (requiresRealAuth(name)) return { kind: 'realAuth' } as const
  if (isMockSyncMethod(name)) return { kind: 'reserved' } as const
  let params: unknown
  try {
    params = parseJson(sample.trim() || '{}')
  } catch {
    return { kind: 'badSample' } as const
  }
  if (!object(params)) return { kind: 'badSample' } as const
  const hit = matchMockRule(rules, name, condition ? { ...params, ...condition } : params, origin)
  if (hit) return { kind: 'hit', row: rules.indexOf(hit.rule) + 1, payload: hit.payload } as const
  const handler = classify(name)
  if (handler === 'mock' && !Object.hasOwn(JSAPI_MOCKS, name))
    return { kind: 'unsupported' } as const
  return { kind: handler }
}

/** Loading legacy settings stays tolerant. An editor save must never silently drop a
 * rule, turn a broken filter into an unconditional hit, or discard response data. */
export function validateMockDraft(text: string): DraftResult {
  let list: unknown
  try {
    list = parseJson(text)
  } catch {
    return { error: 'invalid' }
  }
  if (!Array.isArray(list)) return { error: 'invalid' }
  for (const [i, rule] of list.entries()) {
    const row = i + 1
    const invalid = (field: string): DraftResult => ({ error: 'field', row, field })
    if (!object(rule) || typeof rule.apiName !== 'string' || !rule.apiName.trim())
      return invalid('apiName')
    if (requiresRealAuth(rule.apiName.trim())) return { error: 'auth', row }
    if (Object.hasOwn(rule, 'origin') && !isMockOrigin(rule.origin)) return invalid('origin')
    if (rule.ruleName !== undefined && typeof rule.ruleName !== 'string') return invalid('ruleName')
    if (rule.enable !== undefined && typeof rule.enable !== 'boolean') return invalid('enable')
    const unknown = Object.keys(rule).find(
      (key) => !['apiName', 'origin', 'ruleName', 'enable', 'paramRules', 'response'].includes(key)
    )
    if (unknown !== undefined) return invalid(unknown)
    if (rule.paramRules !== undefined) {
      if (!Array.isArray(rule.paramRules)) return invalid('paramRules')
      for (const [index, filter] of rule.paramRules.entries()) {
        const path = 'paramRules[' + index + ']'
        if (!object(filter) || typeof filter.name !== 'string' || !filter.name.trim())
          return invalid(path + '.name')
        if (typeof filter.regExp !== 'string') return invalid(path + '.regExp')
        if (Object.keys(filter).some((key) => key !== 'name' && key !== 'regExp'))
          return invalid(path)
        try {
          new RegExp(filter.regExp)
        } catch {
          return { error: 'regex', row, field: path + '.regExp' }
        }
      }
    }
    const response = rule.response
    if (response === undefined) continue
    if (!object(response)) return invalid('response')
    if (
      response.status !== undefined &&
      response.status !== 'success' &&
      response.status !== 'fail'
    )
      return invalid('response.status')
    if (Object.keys(response).some((key) => key !== 'status' && key !== 'data'))
      return invalid('response')
    if (response.data === undefined) continue
    if (!Array.isArray(response.data) || response.data.length > 1) return invalid('response.data')
    if (!response.data.length) continue
    const entry = response.data[0]
    if (!object(entry) || (entry.type !== undefined && typeof entry.type !== 'string'))
      return invalid('response.data[0]')
    if (Object.keys(entry).some((key) => key !== 'type' && key !== 'json'))
      return invalid('response.data[0]')
    const json = entry.json
    try {
      if (object(typeof json === 'string' ? parseJson(json) : json)) continue
    } catch {
      // Point to the response field without echoing its contents.
    }
    return invalid('response.data[0].json')
  }
  return { rules: parseMockRules(list) }
}

export function ruleFields(rule?: MockRule, method = '') {
  const data = rule?.response.data[0]
  return {
    apiName: rule?.apiName ?? method,
    origin: rule?.origin ?? '',
    ruleName: rule?.ruleName ?? '',
    enable: rule?.enable ?? true,
    paramRules: rule?.paramRules ?? [],
    status: rule?.response.status ?? 'success',
    type: data?.type ?? 'json',
    body: JSON.stringify(data?.json ?? {}, null, 2)
  }
}
export type RuleFields = ReturnType<typeof ruleFields>

export function parseRuleFields(fields: RuleFields) {
  const apiName = fields.apiName.trim()
  if (!apiName) return { error: 'apiName' } as const
  if (requiresRealAuth(apiName)) return { error: 'realAuth' } as const
  if (isMockSyncMethod(apiName)) return { error: 'reserved' } as const
  for (const [index, condition] of fields.paramRules.entries()) {
    if (!condition.name.trim() || !condition.regExp) return { error: 'condition', index } as const
  }
  const result = validateMockDraft(
    JSON.stringify([
      {
        apiName,
        ...(fields.origin ? { origin: fields.origin } : {}),
        ruleName: fields.ruleName,
        enable: fields.enable,
        paramRules: fields.paramRules,
        response: { status: fields.status, data: [{ type: fields.type, json: fields.body }] }
      }
    ])
  )
  if ('error' in result) {
    if (result.error === 'regex')
      return { error: 'regex', index: Number(result.field?.match(/\d+/)?.[0]) } as const
    return { error: 'body' } as const
  }
  const rule = result.rules[0]!
  return { rule, header: mockHeader(rule) } as const
}

export function applyRuleEdit(
  rules: readonly MockRule[],
  plan: MockEditPlan,
  replace: boolean,
  rule: MockRule
) {
  const next = rules.slice()
  next.splice(plan.index, replace ? 1 : 0, rule)
  return next
}
