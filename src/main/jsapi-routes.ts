import { LOCAL_ACCELEROMETER, isAccelerometerProfile } from '@shared/accelerometer'
import { LOCAL_BACKLIGHT, isBacklightProfile } from '@shared/backlight'
import { LOCAL_COMPASS, isCompassProfile } from '@shared/compass'
import { isDeepStrictEqual } from 'node:util'
import { isUpdatePolicy, LOCAL_UPDATES } from '@shared/location'
import { z } from 'zod'
import { isFeedbackPolicy, LOCAL_FEEDBACK } from '@shared/feedback'
import {
  analyzeJsapi,
  authStops,
  authTransportIssues,
  fileIssues,
  validFileDiagnostics,
  previewIssues,
  validPreviewDiagnostics,
  appKeyIssues,
  validAuthDiagnostics,
  clockShapes,
  isMockRoute,
  JSAPI_TRACE_LIMIT,
  traceRoutes,
  traceStates,
  type TraceReport
} from '@shared/jsapi-diagnostics'
import { LOCAL_METHODS, localCatalogReport, type MethodCatalog } from '@shared/jsapi-catalog'
import { callbackIssues, isJsapiRoutes, LOCAL_JSAPI_ROUTES, type JsapiRoutes } from '@shared/jsapi'
import {
  isMockSyncMethod,
  isMockOrigin,
  type MockHeader,
  mockHeaders,
  planMockEdit,
  planMockRoutes,
  requiresRealAuth,
  type MockEditPlan,
  type MockRule,
  type MockRoute
} from '@shared/mock-rules'
import { planMockBatch, type BatchReport } from '@shared/mock-batch'
import type { RustSidecarClient } from './rust-sidecar'
import { planExit, type ExitReport, type ExitPlan } from '@shared/page-exit'

const exitOptions = z.strictObject({
  platform: z.enum(['ios', 'android', 'pc']),
  trigger: z.enum(['back', 'close', 'swipe']),
  canGoBack: z.boolean(),
  tag: z.boolean().nullable(),
  page: z.boolean().nullable(),
  view: z.boolean().nullable(),
  confirmBack: z.boolean(),
  confirmClose: z.boolean()
})

export async function readExitPlan(
  input: unknown,
  client?: Pick<RustSidecarClient, 'request'>
): Promise<ExitReport> {
  const parsed = exitOptions.safeParse(input)
  if (!parsed.success) throw new Error('Invalid page exit options')
  const expected = planExit(parsed.data)
  if (client) {
    try {
      const plan = await client.request<ExitPlan>('jsapi.exit_plan', parsed.data)
      if (isDeepStrictEqual(plan, expected)) return { ...plan, source: 'Rust' }
    } catch {
      // Older versions can still handle other routes.
    }
  }
  return { ...expected, source: 'TypeScript' }
}

const traceBatch = z
  .array(
    z
      .strictObject({
        route: z.enum(traceRoutes),
        state: z.enum(traceStates),
        current: z.boolean(),
        visibility: z.enum(['hidden', 'visible']).optional(),
        authFlow: z.enum(['code', 'access']).optional(),
        accessMock: z.boolean().optional(),
        signClock: z.union([z.enum(clockShapes), z.number().int().min(-11).max(11)]).optional(),
        signChange: z.enum(['path', 'query']).optional(),
        nonTextState: z.literal(true).optional(),
        authStop: z.enum(authStops).optional(),
        authNetwork: z.union([z.number().int(), z.enum(authTransportIssues)]).optional(),
        fileIssue: z.enum(fileIssues).optional(),
        previewIssue: z.enum(previewIssues).optional(),
        callbackIssue: z.enum(callbackIssues).optional(),
        appKeyIssue: z.enum(appKeyIssues).optional(),
        errorCode: z.number().int().nullable()
      })
      .refine((call) => !call.authFlow || call.route === 'auth')
      .refine(validAuthDiagnostics)
      .refine(validFileDiagnostics)
      .refine(validPreviewDiagnostics)
      .refine(
        ({ callbackIssue, route, state }) =>
          !callbackIssue || (route !== 'event' && (state === 'ok' || state === 'failed'))
      )
      .refine(
        (call) => call.route === 'config' || (call.signClock === undefined && !call.signChange)
      )
      .refine((call) => !call.nonTextState || call.authFlow === 'access')
      .refine((call) => !call.accessMock || isMockRoute(call.route))
  )
  .max(JSAPI_TRACE_LIMIT)

export async function readJsapiReport(
  input: unknown,
  client?: Pick<RustSidecarClient, 'request'>
): Promise<TraceReport> {
  const parsed = traceBatch.safeParse(input)
  if (!parsed.success) throw new Error('Invalid JSAPI snapshot')
  const calls = parsed.data
  const expected = analyzeJsapi(calls)
  if (client) {
    try {
      const report = await client.request<typeof expected>('jsapi.analyze', { calls })
      if (isDeepStrictEqual(report, expected)) return { ...report, source: 'Rust' }
    } catch {
      // Earlier sidecars support classification without diagnostics.
    }
  }
  return { ...expected, source: 'TypeScript' }
}

export async function loadFeedback(client?: Pick<RustSidecarClient, 'request'>) {
  if (client) {
    try {
      const policy = await client.request<unknown>('jsapi.feedback', {})
      if (isFeedbackPolicy(policy)) return { policy, source: 'Rust' }
    } catch {
      // Feedback policy and method routing can fall back independently.
    }
  }
  return { policy: LOCAL_FEEDBACK, source: 'TypeScript' }
}

export async function loadMethodCatalog(
  client?: Pick<RustSidecarClient, 'request'>
): Promise<MethodCatalog> {
  if (client) {
    try {
      const entries = await client.request<MethodCatalog['entries']>('jsapi.catalog', {})
      if (isDeepStrictEqual(entries, LOCAL_METHODS)) return { entries, source: 'Rust' }
    } catch {
      // Lookup is independent of the route table and real bridge dispatch.
    }
  }
  return localCatalogReport
}

export async function loadJsapiRoutes(
  client?: Pick<RustSidecarClient, 'request'>
): Promise<{ source: 'Rust' | 'TypeScript'; routes: JsapiRoutes }> {
  if (client) {
    try {
      const routes = await client.request<unknown>('jsapi.routes', { navigation: true })
      if (isJsapiRoutes(routes)) return { source: 'Rust', routes }
    } catch {
      // An old or unavailable sidecar only disables native routing for this run.
    }
  }
  return { source: 'TypeScript', routes: LOCAL_JSAPI_ROUTES }
}

const batchId = z.number().int().positive().max(0xffffffff)
const batchRows = z.array(z.tuple([batchId, batchId]))
const batchInput = z.strictObject({ saved: batchRows, draft: batchRows })

export async function readMockBatch(
  input: unknown,
  client?: Pick<RustSidecarClient, 'request'>
): Promise<BatchReport> {
  const parsed = batchInput.safeParse(input)
  if (!parsed.success) throw new Error('Invalid batch identifiers')
  const owner = new Map<number, number>()
  for (const rows of [parsed.data.saved, parsed.data.draft]) {
    for (const [group, value] of rows) {
      if (owner.has(value) && owner.get(value) !== group)
        throw new Error('Inconsistent batch identifiers')
      owner.set(value, group)
    }
  }
  const expected = planMockBatch(parsed.data)
  if (client) {
    try {
      const native = await client.request<typeof expected>('jsapi.mock_batch', parsed.data)
      if (isDeepStrictEqual(native, expected)) return { ...native, source: 'Rust' }
    } catch {
      // Older binaries still support planning the active routes.
    }
  }
  return { ...expected, source: 'TypeScript' }
}

const mockEdit = z.strictObject({
  index: z.number().int().nonnegative().nullable(),
  draft: z.strictObject({
    origin: z.string().refine(isMockOrigin).optional(),
    apiName: z.string().trim().min(1),
    enable: z.boolean(),
    filtered: z.boolean(),
    condition: z.number().int().positive().optional()
  })
})

// Share identifiers only within this request. Even the draft's address stays local.
function anonymousHeaders() {
  const ids = new Map<string, number>()
  return ({ origin, ...header }: MockHeader) => {
    if (origin === undefined) return header
    const scope = ids.get(origin) ?? ids.size + 1
    ids.set(origin, scope)
    return { ...header, scope }
  }
}

export async function readMockEditPlan(
  rules: readonly MockRule[],
  input: unknown,
  client?: Pick<RustSidecarClient, 'request'>
): Promise<MockEditPlan & { source: 'Rust' | 'TypeScript' }> {
  const parsed = mockEdit.safeParse(input)
  const headers = mockHeaders(rules)
  if (
    !parsed.success ||
    (parsed.data.draft.condition !== undefined &&
      (!parsed.data.draft.filtered ||
        headers[parsed.data.draft.condition - 1]?.condition !== parsed.data.draft.condition)) ||
    (parsed.data.index !== null && parsed.data.index >= rules.length) ||
    requiresRealAuth(parsed.data.draft.apiName) ||
    isMockSyncMethod(parsed.data.draft.apiName)
  )
    throw new Error('Invalid mock edit')
  const expected = planMockEdit(rules, parsed.data)
  if (client) {
    try {
      const anonymize = anonymousHeaders()
      const result = await client.request<MockEditPlan>('jsapi.mock_edit', {
        rules: headers.map(anonymize),
        index: parsed.data.index,
        draft: anonymize(parsed.data.draft)
      })
      if (isDeepStrictEqual(result, expected)) return { ...result, source: 'Rust' }
    } catch {
      // An older binary can still plan saved rules.
    }
  }
  return { ...expected, source: 'TypeScript' }
}

/** Plan once at startup and on explicit edits. Never send a rule body, filter
 * expression, live URL or invocation arguments to the routing RPC. */
export async function loadMockPlan(
  rules: readonly MockRule[],
  client?: Pick<RustSidecarClient, 'request'>
): Promise<{ source: 'Rust' | 'TypeScript'; plan: MockRoute[] }> {
  const expected = planMockRoutes(rules)
  if (client) {
    const headers = mockHeaders(rules).map(anonymousHeaders())
    try {
      const plan = await client.request<MockRoute[]>('jsapi.mock_plan', { rules: headers })
      if (isDeepStrictEqual(plan, expected)) return { source: 'Rust', plan }
    } catch {
      // A stale binary may support the static routing table but not rule plans.
    }
  }
  return { source: 'TypeScript', plan: expected }
}

export async function loadBacklight(client?: Pick<RustSidecarClient, 'request'>) {
  try {
    const profile = await client?.request('devices.backlight', {})
    if (isBacklightProfile(profile)) return { profile, source: 'Rust' }
  } catch {
    // Backlight simulation remains available with older sidecars.
  }
  return { profile: LOCAL_BACKLIGHT, source: 'TypeScript' }
}

export async function loadAccelerometer(client?: Pick<RustSidecarClient, 'request'>) {
  try {
    const profile = await client?.request('devices.accelerometer', {})
    if (isAccelerometerProfile(profile)) return { profile, source: 'Rust' }
  } catch {
    // Startup profile only. Sampling does not depend on the process staying alive.
  }
  return { profile: LOCAL_ACCELEROMETER, source: 'TypeScript' }
}

export async function loadCompass(client?: Pick<RustSidecarClient, 'request'>) {
  try {
    const profile = await client?.request('devices.compass', {})
    if (isCompassProfile(profile)) return { profile, source: 'Rust' }
  } catch {
    // Older sidecars may still supply the device list and orientation.
  }
  return { profile: LOCAL_COMPASS, source: 'TypeScript' }
}

export async function loadLocationUpdates(client?: Pick<RustSidecarClient, 'request'>) {
  try {
    const policy = await client?.request('location.updates', {})
    if (isUpdatePolicy(policy)) return { policy, source: 'Rust' }
  } catch {
    // A previous sidecar may still supply the browser location policy.
  }
  return { policy: LOCAL_UPDATES, source: 'TypeScript' }
}
