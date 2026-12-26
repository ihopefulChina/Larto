/**
 * JSAPI mock rule engine, shaped after the official tool's guest-side mock
 * (extraResources/h5/preload.js; official tool reference §4.3):
 * a rule hits when `apiName` equals the invoked method AND every `paramRules`
 * entry matches its named parameter against `regExp`. On a hit the rule's
 * `response` is served directly and the real bridge is never touched.
 *
 * The rules live in settings (`mockRules`), are installed before page scripts
 * and refreshed on rule changes via the `mocks` message (or the official
 * `$syncMockList` invoke name), and are evaluated inside the guest preload.
 */

export interface MockParamRule {
  /** Parameter name. `String(value)` is tested; absent parameters test as ''. */
  name: string
  /** JS regular-expression source applied to the parameter value. */
  regExp: string
}

export interface MockResponse {
  status: 'success' | 'fail'
  /** The first entry's `json` is spread into the callback payload. */
  data: { type: string; json: Record<string, unknown> }[]
}

export interface MockRule {
  /** Absent on legacy rules. Match the exact HTTP(S) origin, including the port. */
  origin?: string
  ruleName: string
  enable: boolean
  apiName: string
  paramRules: MockParamRule[]
  response: MockResponse
}

export interface MockHit {
  rule: MockRule
  /** Complete callback payload including `errMsg`. */
  payload: Record<string, unknown>
  ok: boolean
}

type FilterFailure = 'missing' | 'mismatch' | 'invalidPattern' | 'unconvertible'
export type MockStep = {
  index: number
} & (
  | { state: 'disabled' | 'otherSite' | 'hit' | 'notReached' }
  | { state: FilterFailure; filter: number }
)

function filterFailure(
  rule: MockParamRule,
  params: Record<string, unknown>
): FilterFailure | undefined {
  // Legacy empty filters are unconditional, even for objects shadowing toString.
  if (rule.regExp === '') return
  const value = Object.hasOwn(params, rule.name) ? params[rule.name] : undefined
  let expression: RegExp
  try {
    expression = new RegExp(rule.regExp)
  } catch {
    return 'invalidPattern'
  }
  try {
    if (!expression.test(value === undefined ? '' : String(value))) {
      return value === undefined ? 'missing' : 'mismatch'
    }
  } catch {
    return 'unconvertible'
  }
}

export function requiresRealAuth(method: string): boolean {
  return method === 'config' || method === 'requestAuthCode' || method === 'requestAccess'
}

export function isMockSyncMethod(method: string): boolean {
  return method === '$syncMockList' || method === '$mockListUpdated'
}

export type MockRoute =
  { kind: 'candidate' | 'disabled' | 'reserved' } | { kind: 'shadowed'; by: number }

export function mockPageOrigin(url: string): string | undefined {
  const page = URL.parse(url)
  if (
    !page ||
    (page.protocol !== 'http:' && page.protocol !== 'https:') ||
    page.username ||
    page.password
  )
    return
  return page.origin
}

export function isMockOrigin(value: unknown): value is string {
  return typeof value === 'string' && mockPageOrigin(value) === value
}

export interface MockHeader {
  origin?: string | undefined
  apiName: string
  enable: boolean
  filtered: boolean
  /** First matching row (one-based) in this snapshot. Never a persistent rule ID. */
  condition?: number | undefined
}

export interface MockEdit {
  index: number | null
  draft: MockHeader
}

export interface MockEditPlan {
  index: number
  blockedBy: number | null
  hides: number[]
}

type MockSelector = Pick<MockRule, 'apiName' | 'enable' | 'paramRules' | 'origin'>

export function mockHeader({ apiName, enable, paramRules, origin }: MockSelector): MockHeader {
  // An empty JS expression also matches missing parameters.
  return {
    apiName,
    enable,
    ...(origin !== undefined ? { origin } : {}),
    filtered: paramRules.some((p) => p.regExp !== '')
  }
}

// Predicates are ANDed. Order, duplicate clauses and legacy empty filters
// cannot affect coverage. Never guess whether two different regexes overlap.
function conditionKey(filters: MockParamRule[]) {
  const parts = filters
    .filter((p) => p.regExp !== '')
    .map((p) => JSON.stringify([p.name, p.regExp]))
  return JSON.stringify([...new Set(parts)].sort())
}

export function mockHeaders(rules: readonly MockRule[]): MockHeader[] {
  const groups = new Map<string, number>()
  return rules.map((rule, i) => {
    const header = mockHeader(rule)
    if (header.filtered) {
      const key = conditionKey(rule.paramRules)
      header.condition = groups.get(key) ?? i + 1
      groups.set(key, header.condition)
    }
    return header
  })
}

export function mockDraftHeader(rules: readonly MockRule[], rule: MockSelector): MockHeader {
  const header = mockHeader(rule)
  if (header.filtered) {
    const key = conditionKey(rule.paramRules)
    const at = rules.findIndex((r) => conditionKey(r.paramRules) === key)
    if (at >= 0) header.condition = at + 1
  }
  return header
}

/** Swap two enabled responses only when the exact same requests select them.
 * A global rule and a site rule must never trade places with this shortcut. */
export function canPreferCase(rule: MockRule, first: MockRule) {
  return (
    rule.enable &&
    first.enable &&
    rule.apiName === first.apiName &&
    rule.origin === first.origin &&
    conditionKey(rule.paramRules) === conditionKey(first.paramRules)
  )
}

export function preferMockCase(rules: readonly MockRule[], index: number) {
  const route = planMockRoutes(rules)[index]
  if (route?.kind !== 'shadowed' || !canPreferCase(rules[index]!, rules[route.by]!)) return
  const next = rules.slice()
  next[route.by] = rules[index]!
  next[index] = rules[route.by]!
  return next
}

/** Warnings refer to the row numbers before editing. Do not count rules
 * already blocked by a previous default as newly hidden. */
export function planMockEdit(rules: readonly MockRule[], edit: MockEdit): MockEditPlan {
  const { draft, index } = edit
  const headers = mockHeaders(rules)
  const firstBlocker = headers.findIndex(
    (r) =>
      r.enable &&
      (!r.filtered || (draft.condition !== undefined && r.condition === draft.condition)) &&
      r.apiName === draft.apiName &&
      (r.origin === undefined || r.origin === draft.origin)
  )
  const at = index ?? (firstBlocker === -1 ? rules.length : firstBlocker)
  const previous = planHeaders(headers)
  headers.splice(at, index === null ? 0 : 1, draft)
  const next = planHeaders(headers)
  const edited = next[at]
  const hides: number[] = []
  previous.forEach((row, i) => {
    if (i === index || row.kind !== 'candidate') return
    const now = next[index === null && i >= at ? i + 1 : i]
    if (now?.kind === 'shadowed' && now.by === at) hides.push(i)
  })
  return { index: at, blockedBy: edited?.kind === 'shadowed' ? edited.by : null, hides }
}

export function planMockRoutes(rules: readonly MockRule[]): MockRoute[] {
  return planHeaders(mockHeaders(rules))
}

/** A site default cannot hide an all-sites rule or a different site's default. */
function planHeaders(headers: readonly MockHeader[]): MockRoute[] {
  const first = new Map<string, Map<string | undefined, Map<number, number>>>()
  return headers.map(({ apiName, enable, filtered, origin, condition }, i): MockRoute => {
    if (requiresRealAuth(apiName) || isMockSyncMethod(apiName)) return { kind: 'reserved' }
    if (!enable) return { kind: 'disabled' }
    const sites = first.get(apiName) ?? new Map<string | undefined, Map<number, number>>()
    const group = filtered ? condition : 0
    const at = (site?: string) => {
      const rows = sites.get(site)
      return Math.min(rows?.get(0) ?? Infinity, group ? (rows?.get(group) ?? Infinity) : Infinity)
    }
    const by = Math.min(at(origin), at())
    if (by < i) return { kind: 'shadowed', by }
    if (group !== undefined) {
      const rows = sites.get(origin) ?? new Map<number, number>()
      rows.set(group, i)
      sites.set(origin, rows)
      first.set(apiName, sites)
    }
    return { kind: 'candidate' }
  })
}

/** First enabled rule whose apiName matches and every paramRule hits, or null. */
export function matchMockRule(
  rules: readonly MockRule[],
  method: string,
  params: Record<string, unknown>,
  origin?: string,
  // Only the local editor asks for a trace. Never evaluate a skipped filter.
  trace?: MockStep[]
): MockHit | null {
  if (requiresRealAuth(method) || isMockSyncMethod(method)) return null
  rulesLoop: for (let index = 0; index < rules.length; index++) {
    const rule = rules[index]!
    if (rule.apiName !== method) continue
    if (!rule.enable || (rule.origin !== undefined && rule.origin !== origin)) {
      trace?.push({ index, state: !rule.enable ? 'disabled' : 'otherSite' })
      continue
    }
    for (let filter = 0; filter < rule.paramRules.length; filter++) {
      const state = filterFailure(rule.paramRules[filter]!, params)
      if (state) {
        trace?.push({ index, state, filter })
        continue rulesLoop
      }
    }
    if (trace) {
      trace.push({ index, state: 'hit' })
      for (let i = index + 1; i < rules.length; i++) {
        if (rules[i]!.apiName === method) trace.push({ index: i, state: 'notReached' })
      }
    }
    const json = rule.response.data[0]?.json ?? {}
    const ok = rule.response.status !== 'fail'
    return {
      rule,
      ok,
      payload: { ...json, errMsg: `${method}:${ok ? 'ok' : 'fail'}` }
    }
  }
  return null
}

// A missing filter list is a legacy default. A damaged list cannot be
// repaired by dropping the broken clauses: that would broaden its match.
export function validMockFilters(value: unknown): value is MockParamRule[] | undefined {
  return (
    value === undefined ||
    (Array.isArray(value) &&
      value.every(
        (p) =>
          p !== null &&
          typeof p === 'object' &&
          typeof p.name === 'string' &&
          typeof p.regExp === 'string'
      ))
  )
}

/** Normalize one rule at a time. Preserve valid neighbors and the official shape. */
export function parseMockRules(value: unknown): MockRule[] {
  if (!Array.isArray(value)) return []
  const out: MockRule[] = []
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue
    const r = raw as Record<string, unknown>
    const origin = r['origin']
    // A broken site restriction must never become an all-sites rule.
    if (Object.hasOwn(r, 'origin') && !isMockOrigin(origin)) continue
    const apiName = typeof r['apiName'] === 'string' ? r['apiName'].trim() : ''
    if (!apiName || requiresRealAuth(apiName)) continue
    if (!validMockFilters(r.paramRules)) continue
    const paramRules = (r.paramRules ?? [])
      .filter((p) => p.name || p.regExp)
      .map(({ name, regExp }) => ({ name, regExp }))
    const rawResponse = (r['response'] ?? {}) as Record<string, unknown>
    const status = rawResponse['status'] === 'fail' ? 'fail' : 'success'
    const data: MockResponse['data'] = Array.isArray(rawResponse['data'])
      ? rawResponse['data']
          .map((d) => {
            const dr = (d ?? {}) as Record<string, unknown>
            let json: Record<string, unknown> = {}
            if (dr['json'] && typeof dr['json'] === 'object') json = { ...dr['json'] }
            else if (typeof dr['json'] === 'string') {
              try {
                const parsed: unknown = JSON.parse(dr['json'])
                if (parsed && typeof parsed === 'object') json = parsed as Record<string, unknown>
              } catch {
                /* keep {} */
              }
            }
            return { type: typeof dr['type'] === 'string' ? dr['type'] : 'json', json }
          })
          .slice(0, 1)
      : []
    out.push({
      ...(typeof origin === 'string' ? { origin } : {}),
      ruleName:
        typeof r['ruleName'] === 'string' && r['ruleName'].trim() ? r['ruleName'].trim() : apiName,
      enable: r['enable'] !== false,
      apiName,
      paramRules,
      response: { status, data: data.length ? data : [{ type: 'json', json: {} }] }
    })
  }
  return out
}
