import { sdkFilters, type SdkCondition } from '@shared/jsapi-catalog'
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
  type MockStep,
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
  | {
      error: 'invalid' | 'auth' | 'field' | 'regex' | 'reserved' | 'duplicateKey' | 'precision'
      row?: number
      field?: string
    }

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

class MockJsonIssue extends Error {
  constructor(
    readonly reason: 'duplicateKey' | 'precision',
    readonly row: number
  ) {
    super(reason)
  }
}

// Compare base-10 digits after normalizing insignificant zeros and exponent notation.
// String(Number(x)) is the value the next JSON write would actually keep.
function decimalKey(text: string) {
  const [mantissa, exponent] = text.toLowerCase().split('e')
  const [whole, fraction = ''] = mantissa!.split('.')
  const digits = (whole + fraction).replace(/^-?0*/, '')
  if (!digits) return '0'
  let end = digits.length
  while (digits[end - 1] === '0') end--
  const significant = digits.slice(0, end)
  return (
    significant +
    'e' +
    (Number(exponent ?? 0) - fraction.length + digits.length - significant.length)
  )
}

function parseJson(text: string): unknown {
  const source = text.trim()
  const value: unknown = JSON.parse(source)
  // JSON.parse validates the syntax but silently takes the last duplicate key.
  // Scan only valid input, skipping quoted strings (including escaped quotes).
  const keys: Set<string>[] = []
  let depth = 0,
    row = 1
  for (let i = 0; i < source.length; i++) {
    const ch = source[i]!
    if (ch === '"') {
      const start = i
      for (i++; source[i] !== '"'; i++) if (source[i] === '\\') i++
      let end = i + 1
      while (end < source.length && /\s/.test(source[end]!)) end++
      if (source[end] !== ':') continue
      const key = JSON.parse(source.slice(start, i + 1)) as string
      const names = keys[keys.length - 1]!
      if (names.has(key)) throw new MockJsonIssue('duplicateKey', row)
      names.add(key)
    } else if (ch === '{' || ch === '[') {
      if (ch === '{') keys.push(new Set())
      depth++
    } else if (ch === '}' || ch === ']') {
      if (ch === '}') keys.pop()
      depth--
    } else if (ch === ',' && depth === 1 && Array.isArray(value)) row++
    else if (ch === '-' || (ch >= '0' && ch <= '9')) {
      const start = i
      while (i + 1 < source.length && /[0-9eE+.-]/.test(source[i + 1]!)) i++
      const literal = source.slice(start, i + 1)
      const num = Number(literal)
      if (!Number.isFinite(num)) throw new Error('Invalid number')
      if (
        (Number.isInteger(num) && !Number.isSafeInteger(num)) ||
        decimalKey(literal) !== decimalKey(String(num))
      )
        throw new MockJsonIssue('precision', row)
    }
  }
  return value
}

/** Inspect saved routing without calling the API, accessing a guest, or
 * sending the sample parameters anywhere. Use the same RegExp engine as preload. */
export function inspectMockRoute(
  rules: readonly MockRule[],
  method: string,
  sample: string,
  classify: (name: string) => JsapiHandlerKind = classifyJsapi,
  condition?: SdkCondition,
  origin?: string,
  trace?: MockStep[]
) {
  const name = method.trim()
  if (requiresRealAuth(name)) return { kind: 'realAuth' } as const
  if (isMockSyncMethod(name)) return { kind: 'reserved' } as const
  let params: unknown
  try {
    params = parseJson(sample.trim() || '{}')
  } catch (error) {
    if (error instanceof MockJsonIssue) return { kind: error.reason } as const
    return { kind: 'badSample' } as const
  }
  if (!object(params)) return { kind: 'badSample' } as const
  const hit = matchMockRule(
    rules,
    name,
    condition ? { ...params, ...condition } : params,
    origin,
    trace
  )
  if (hit) return { kind: 'hit', row: rules.indexOf(hit.rule) + 1, payload: hit.payload } as const
  const handler = classify(name)
  if (handler === 'mock' && !Object.hasOwn(JSAPI_MOCKS, name))
    return { kind: 'unsupported' } as const
  return { kind: handler }
}

export function probeMockRoute(
  rules: readonly MockRule[],
  method: string,
  sample: string,
  classify: (name: string) => JsapiHandlerKind,
  condition?: SdkCondition,
  origin?: string
) {
  const steps: MockStep[] = []
  const result = inspectMockRoute(rules, method, sample, classify, condition, origin, steps)
  const invalid = ['badSample', 'duplicateKey', 'precision'].includes(result.kind)
  return { result, steps, invalid }
}

/** Loading legacy settings stays tolerant. An editor save must never silently drop a
 * rule, turn a broken filter into an unconditional hit, or discard response data. */
export function validateMockDraft(text: string): DraftResult {
  let list: unknown
  try {
    list = parseJson(text)
  } catch (err) {
    if (err instanceof MockJsonIssue) return { error: err.reason, row: err.row }
    return { error: 'invalid' }
  }
  if (!Array.isArray(list)) return { error: 'invalid' }
  for (const [i, rule] of list.entries()) {
    const row = i + 1
    const invalid = (field: string): DraftResult => ({ error: 'field', row, field })
    if (!object(rule) || typeof rule.apiName !== 'string' || !rule.apiName.trim())
      return invalid('apiName')
    if (requiresRealAuth(rule.apiName.trim())) return { error: 'auth', row }
    if (isMockSyncMethod(rule.apiName.trim())) return { error: 'reserved', row }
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
      const body = typeof json === 'string' ? parseJson(json) : json
      if (object(body)) {
        // A normalized rule must still fit the serializer before preview or persistence.
        JSON.stringify([{ response: { data: [{ json: body }] } }])
        // Carry the validated object through normalization, including a string body with a BOM.
        entry.json = body
        continue
      }
    } catch (err) {
      if (err instanceof MockJsonIssue)
        return { error: err.reason, row, field: 'response.data[0].json' }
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

/** Keep user-supplied fields when mapping an SDK alias. A generated selector
 * belongs to its previous alias only while it is still unchanged. */
export function sdkRuleMapping(
  filters: RuleFields['paramRules'],
  sample: string,
  condition?: SdkCondition,
  previous?: SdkCondition
) {
  const generated = sdkFilters(previous)[0]
  const target = sdkFilters(condition)[0]
  const retained = filters.filter(
    (f) => f.name !== generated?.name || f.regExp !== generated.regExp
  )
  const replaces =
    target && retained.some((f) => f.name === target.name && f.regExp !== target.regExp)
  const paramRules = target ? [target, ...retained.filter((f) => f.name !== target.name)] : retained
  let next = sample
  let replacesSample = false
  if (generated || target) {
    try {
      const params = parseJson(sample.trim() || '{}')
      if (object(params)) {
        if (generated && params[generated.name] === Object.values(previous!)[0])
          delete params[generated.name]
        if (target && Object.hasOwn(params, target.name))
          replacesSample = params[target.name] !== Object.values(condition!)[0]
        const merged = { ...params, ...condition }
        next = Object.keys(merged).length ? JSON.stringify(merged) : ''
      }
    } catch {
      // Keep invalid input available for editing. The probe reports the error.
    }
  }
  return {
    paramRules,
    sample: next,
    replaces: replaces || replacesSample ? target?.name : undefined
  }
}

export function parseRuleFields(fields: RuleFields, original?: RuleFields) {
  const apiName = fields.apiName.trim()
  if (!apiName) return { error: 'apiName' } as const
  if (requiresRealAuth(apiName)) return { error: 'realAuth' } as const
  if (isMockSyncMethod(apiName)) return { error: 'reserved' } as const
  for (const [index, condition] of fields.paramRules.entries()) {
    // A legacy explicit empty expression is unconditional. Do not accept a new unfinished row.
    const legacy =
      !condition.regExp && original?.paramRules.some((p) => p === condition && p.regExp === '')
    if (!condition.name.trim() || (!condition.regExp && !legacy))
      return { error: 'condition', index } as const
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
    if (result.error === 'duplicateKey' || result.error === 'precision')
      return { error: result.error } as const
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
