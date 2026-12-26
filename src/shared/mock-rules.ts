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

function paramMatches(rule: MockParamRule, params: Record<string, unknown>): boolean {
  // Legacy empty filters are unconditional in both startup plans and the editor.
  // JSON objects can shadow toString and fail conversion even for an empty pattern.
  if (rule.regExp === '') return true
  const value = Object.hasOwn(params, rule.name) ? params[rule.name] : undefined
  try {
    return new RegExp(rule.regExp).test(value === undefined ? '' : String(value))
  } catch {
    return false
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

export function mockHeader({ apiName, enable, paramRules, origin }: MockRule): MockHeader {
  // An empty JS expression also matches missing parameters.
  return {
    apiName,
    enable,
    ...(origin !== undefined ? { origin } : {}),
    filtered: paramRules.some((p) => p.regExp !== '')
  }
}

/** Warnings refer to the row numbers before editing. Do not count rules
 * already blocked by a previous default as newly hidden. */
export function planMockEdit(rules: readonly MockRule[], edit: MockEdit): MockEditPlan {
  const { draft, index } = edit
  const headers = rules.map(mockHeader)
  const firstDefault = headers.findIndex(
    (r) =>
      r.enable &&
      !r.filtered &&
      r.apiName === draft.apiName &&
      (r.origin === undefined || r.origin === draft.origin)
  )
  const at = index ?? (firstDefault === -1 ? rules.length : firstDefault)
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
  return planHeaders(rules.map(mockHeader))
}

/** A site default cannot hide an all-sites rule or a different site's default. */
function planHeaders(headers: readonly MockHeader[]): MockRoute[] {
  const defaults = new Map<string, Map<string | undefined, number>>()
  return headers.map(({ apiName, enable, filtered, origin }, i): MockRoute => {
    if (requiresRealAuth(apiName) || isMockSyncMethod(apiName)) return { kind: 'reserved' }
    if (!enable) return { kind: 'disabled' }
    const sites = defaults.get(apiName)
    const by = sites?.get(origin) ?? sites?.get(undefined)
    if (by !== undefined) return { kind: 'shadowed', by }
    if (!filtered) {
      if (sites) sites.set(origin, i)
      else defaults.set(apiName, new Map([[origin, i]]))
    }
    return { kind: 'candidate' }
  })
}

/** First enabled rule whose apiName matches and every paramRule hits, or null. */
export function matchMockRule(
  rules: readonly MockRule[],
  method: string,
  params: Record<string, unknown>,
  origin?: string
): MockHit | null {
  if (requiresRealAuth(method) || isMockSyncMethod(method)) return null
  for (const rule of rules) {
    if (!rule.enable || rule.apiName !== method) continue
    if (rule.origin !== undefined && rule.origin !== origin) continue
    if (!rule.paramRules.every((p) => paramMatches(p, params))) continue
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

/**
 * Tolerant normaliser for rules coming from the settings editor: keeps the
 * official shape, drops malformed entries, fixes defaults. Returns a
 * structural-clone-safe array (plain objects only).
 */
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
    const paramRules: MockParamRule[] = Array.isArray(r['paramRules'])
      ? r['paramRules']
          .map((p) => {
            const pr = (p ?? {}) as Record<string, unknown>
            return {
              name: typeof pr['name'] === 'string' ? pr['name'] : '',
              regExp: typeof pr['regExp'] === 'string' ? pr['regExp'] : ''
            }
          })
          .filter((p) => p.name || p.regExp)
      : []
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
