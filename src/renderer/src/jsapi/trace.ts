import {
  JSAPI_TRACE_LIMIT,
  isAuthRoute,
  authStops,
  validAuthDiagnostics,
  validFileDiagnostics,
  validPreviewDiagnostics,
  type TraceObservation,
  type TraceRoute
} from '@shared/jsapi-diagnostics'
import {
  JSAPI_FILE_METHODS,
  callbackIssues,
  type CallbackIssue,
  authAppIdKey,
  isAuthStringList,
  JSAPI_LOCATION_METHODS,
  JSAPI_LOCATION_UPDATES,
  PAGE_NOTICES,
  type JsapiHandlerKind,
  type LocalRuleTrace
} from '@shared/jsapi'
import type { AccessTrace } from '@shared/jsapi-access'
import type { ContactTrace } from '@shared/jsapi-contact'
import type { GuestEventName } from '@shared/jsapi-catalog'
import type { CustomNetwork, NetworkProfile } from '@shared/network'
import { accelerometerCommand } from '@shared/accelerometer'
import type { VibrationNotice } from './vibration'
import type { NoticeDetails } from './page'
import { JSAPI_MOCKS } from '@shared/jsapi-mocks'
import { requiresRealAuth } from '@shared/mock-rules'

export interface TraceRow extends TraceObservation {
  /** Local only. Distinguishes preserved documents even when the URL is unchanged. */
  load: number
  /** Document-local sequence. Excluded from diagnostics and MCP. */
  invocation?: number
  id: number
  method: string
  time: number
  durationMs: number | null
  observedAt?: number
  ruleNumber?: number
  ruleRevision?: number
  pageRuleRevision?: number
  authCheck?: AuthCheck
  contact?: ContactTrace
  access?: AccessTrace
  network?: NetworkProfile
  limits?: CustomNetwork
  acceleration?: 'start' | 'stop'
  loading?: true
  vibration?: VibrationNotice
  event?: { name: GuestEventName; count: number; index?: number }
  notice?: NoticeDetails
  leave?: 'back' | 'close' | 'both' | 'disabled'
  orientation?: NoticeDetails['orientation']
  navigation?: { retain: boolean; reversed: boolean; pcText: boolean }
}

export type TraceDetails = Pick<
  TraceRow,
  | 'notice'
  | 'leave'
  | 'navigation'
  | 'orientation'
  | 'authStop'
  | 'authNetwork'
  | 'fileIssue'
  | 'previewIssue'
>

interface AuthCheck {
  method: 'config' | 'requestAuthCode' | 'requestAccess'
  fields: string[]
  issues: string[]
}

// Only remember fixed field names. No user-provided keys, values or validation
// decisions reach the trace, and even a malformed call goes to the real backend.
function checkAuthFields(method: string, params: Record<string, unknown>): AuthCheck | undefined {
  if (method !== 'config' && method !== 'requestAuthCode' && method !== 'requestAccess') return
  const text = (v: unknown) => typeof v === 'string' && v.trim().length > 0
  const key = method === 'config' ? 'appId' : authAppIdKey(method, params)
  const checks: Record<string, boolean> = { [key]: text(params[key]) }
  if (method === 'config') {
    checks.timestamp = Number.isFinite(params.timestamp) || text(params.timestamp)
    checks.nonceStr = text(params.nonceStr)
    checks.signature = text(params.signature)
    checks.jsApiList = isAuthStringList(params.jsApiList)
  }
  if (method === 'requestAccess') checks.scopeList = isAuthStringList(params.scopeList)
  return {
    method,
    fields: Object.keys(checks),
    issues: Object.entries(checks)
      .filter(([, valid]) => !valid)
      .map(([name]) => name)
  }
}

// Match the backend's nullish precedence. An empty primary value is still
// selected, so changing the legacy value cannot fix that request.
function appKeyIssue(
  method: AuthCheck['method'],
  params: Record<string, unknown>
): TraceObservation['appKeyIssue'] {
  if (method === 'config') {
    return params.appId == null && (params.appID != null || params.appid != null)
      ? 'case'
      : undefined
  }
  const access = method === 'requestAccess'
  const primary = access ? params.appID : params.appId
  const legacy = access ? params.appId : params.appid
  if (primary == null && legacy == null && (access ? params.appid : params.appID) != null)
    return 'case'
  if (typeof primary === 'string' && typeof legacy === 'string' && primary !== legacy)
    return 'conflict'
}

// Retain only a shape or a bounded whole-minute difference. Never recalculate
// an age when a user selects an older call or resumes a paused inspector.
function configClock(value: unknown, now: number): TraceObservation['signClock'] {
  if (value === undefined || value === null) return
  if (typeof value === 'string') return value.trim() ? 'text' : undefined
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) return 'invalid'
  if (value >= 1e9 && value < 1e10) return 'seconds'
  if (value < 1e12 || value >= 1e13) return 'invalid'
  const minutes = Math.trunc((now - value) / 60_000)
  return minutes ? Math.max(-11, Math.min(11, minutes)) : undefined
}

export function traceRoute(method: string, handler: JsapiHandlerKind): TraceRoute {
  if (method === 'config') return 'config'
  if (requiresRealAuth(method)) return 'auth'
  if (handler === 'mock') return Object.hasOwn(JSAPI_MOCKS, method) ? 'fixed' : 'unsupported'
  if (JSAPI_FILE_METHODS.has(method)) return 'files'
  if (PAGE_NOTICES.has(method)) return 'page'
  if (JSAPI_LOCATION_METHODS.has(method) || JSAPI_LOCATION_UPDATES.has(method)) return 'location'
  if (
    [
      'getClipboardData',
      'setClipboardData',
      'biz.util.copyText',
      'biz.util.getClipboardInfo'
    ].includes(method)
  )
    return 'clipboard'
  return handler
}

export function traceObservations(rows: TraceRow[]): TraceObservation[] {
  return rows.map((row) => {
    const { route, state, current, errorCode, notice, authFlow, access } = row
    const observation: TraceObservation = { route, state, current, errorCode }
    if (access) observation.accessMock = true
    if (route === 'auth' && authFlow) observation.authFlow = authFlow
    if (row.appKeyIssue) observation.appKeyIssue = row.appKeyIssue
    if (row.authStop) observation.authStop = row.authStop
    if (row.authNetwork !== undefined) observation.authNetwork = row.authNetwork
    if (row.fileIssue) observation.fileIssue = row.fileIssue
    if (row.previewIssue) observation.previewIssue = row.previewIssue
    if (row.callbackIssue) observation.callbackIssue = row.callbackIssue
    if (route === 'config') {
      if (row.signClock !== undefined) observation.signClock = row.signClock
      if (row.signChange) observation.signChange = row.signChange
    }
    if (authFlow === 'access' && row.nonTextState) observation.nonTextState = true
    if (
      current &&
      route === 'page' &&
      state === 'ok' &&
      (notice?.state === 'hidden' || notice?.state === 'visible')
    )
      observation.visibility = notice.state
    return observation
  })
}

function groupedEvent(name: GuestEventName) {
  return (
    name === 'onCompassChange' ||
    name === 'onAccelerometerChange' ||
    name === 'onLocationChange' ||
    name === 'onLocationChangeError'
  )
}

// Counts are local display details and do not affect jsapi.analyze.
export function onlyEventCountsChanged(previous: TraceRow[], next: TraceRow[]) {
  return (
    previous.length === next.length &&
    previous.every(
      (row, i) =>
        row === next[i] ||
        (row.route === 'event' && row.id === next[i]?.id && row.current === next[i]?.current)
    )
  )
}

function mockDetails(detail?: ContactTrace | AccessTrace) {
  if (!detail) return
  return 'shape' in detail ? { contact: detail } : { access: detail }
}

// Buffer only metadata. Replacing the array makes it possible to coalesce bursts
// into one snapshot, without triggering renders or IPC on the callback path.
// The head of the ring is the only retained document that can have lost a
// prefix. Keep two immutable tallies, never the evicted records or their IDs.
export interface TraceLoss {
  total: number
  failed: number
  auth: number
  config: boolean
  unfinished: number
}
export interface TraceHistory {
  all: TraceLoss
  firstLoad: TraceLoss | undefined
}

function countLoss(loss: TraceLoss | undefined, row: TraceRow): TraceLoss {
  return {
    total: (loss?.total ?? 0) + 1,
    failed: (loss?.failed ?? 0) + Number(row.state === 'failed'),
    auth: (loss?.auth ?? 0) + Number(isAuthRoute(row.route)),
    config: !!loss?.config || row.route === 'config',
    unfinished:
      (loss?.unfinished ?? 0) + Number(row.state === 'pending' || row.state === 'interrupted')
  }
}

function loseRow(history: TraceHistory | undefined, row: TraceRow, next?: TraceRow): TraceHistory {
  return {
    all: countLoss(history?.all, row),
    firstLoad: next?.load === row.load ? countLoss(history?.firstLoad, row) : undefined
  }
}

// A preserved navigation reconciles frozen rows with the live log. Count only
// losses from that snapshot, excluding newer calls still waiting to be shown.
export function retainSnapshot(
  previous: { rows: TraceRow[]; history: TraceHistory | undefined },
  retained: TraceRow[]
) {
  let { history } = previous
  const ids = new Set(previous.rows.map((row) => row.id))
  const rows = retained.filter((row) => ids.has(row.id))
  for (let i = 0; i < previous.rows.length - rows.length; i++)
    history = loseRow(history, previous.rows[i]!, previous.rows[i + 1])
  return { rows, history }
}

export class JsapiTrace {
  private sequence = 0
  private clearedThrough = 0
  private entries: TraceRow[] = []
  private losses: TraceHistory | undefined
  get history() {
    return this.losses
  }
  private readonly resets = new Set<(retained: TraceRow[]) => void>()
  onReset(listener: (retained: TraceRow[]) => void) {
    this.resets.add(listener)
    return () => {
      this.resets.delete(listener)
    }
  }
  generation = 0
  preserve = false
  read() {
    return this.entries
  }

  // Sequence IDs count admissions only. Settling a call or merging another
  // sensor event doesn't admit a row. A clear starts a new counting window.
  addedSince(cursor: number) {
    const total = this.sequence - Math.max(this.clearedThrough, cursor)
    return { total, dropped: Math.max(0, total - this.entries.length) }
  }

  private append(entry: Omit<TraceRow, 'id' | 'current' | 'load'>) {
    const id = ++this.sequence
    if (this.entries.length === JSAPI_TRACE_LIMIT)
      this.losses = loseRow(this.losses, this.entries[0]!, this.entries[1])
    this.entries = [
      ...this.entries.slice(1 - JSAPI_TRACE_LIMIT),
      { ...entry, id, current: true, load: this.generation }
    ]
    return id
  }

  // No labels, IDs, coordinates, sensor values or network data.
  event(name: GuestEventName, sent: boolean, index?: unknown) {
    const state = sent ? 'ok' : 'failed'
    if (groupedEvent(name)) {
      // Keep the first timestamp and ID stable when sensors alternate.
      for (let i = this.entries.length - 1; i >= 0; i--) {
        const row = this.entries[i]!
        if (!row.current || !row.event || !groupedEvent(row.event.name)) break
        if (row.method !== name) continue
        if (row.state !== state) break
        this.entries = this.entries.with(i, { ...row, event: { name, count: row.event.count + 1 } })
        return
      }
    }
    const button =
      (name === 'onLeftNavigationBarClick' || name === 'onRightNavigationBarClick') &&
      (index === 0 || index === 1)
    this.append({
      time: Date.now(),
      method: name,
      route: 'event',
      state,
      durationMs: null,
      errorCode: null,
      event: { name, count: 1, ...(button ? { index } : {}) }
    })
  }

  start(
    method: string,
    handler: JsapiHandlerKind,
    params: Record<string, unknown> = {},
    network?: NetworkProfile,
    limits?: CustomNetwork | null,
    vibration?: VibrationNotice,
    detail?: ContactTrace | AccessTrace,
    signChange?: TraceObservation['signChange'],
    invocation?: number
  ) {
    const time = Date.now()
    const authCheck = checkAuthFields(method, params)
    const keyIssue = authCheck && appKeyIssue(authCheck.method, params)
    const signClock = method === 'config' ? configClock(params.timestamp, time) : undefined
    const nonTextState =
      method === 'requestAccess' && params.state !== undefined && typeof params.state !== 'string'
    const acceleration = accelerometerCommand(method, params)
    return this.append({
      ...(invocation !== undefined ? { invocation } : {}),
      ...(authCheck ? { authCheck } : {}),
      ...(keyIssue ? { appKeyIssue: keyIssue } : {}),
      ...(signClock !== undefined ? { signClock } : {}),
      ...(method === 'config' && (signChange === 'path' || signChange === 'query')
        ? { signChange }
        : {}),
      ...(nonTextState ? { nonTextState: true as const } : {}),
      ...mockDetails(detail),
      ...(vibration ? { vibration } : {}),
      ...(network ? { network } : {}),
      ...(network && limits ? { limits } : {}),
      ...(acceleration ? { acceleration } : {}),
      ...(method === 'showToast' && params.icon === 'loading' ? { loading: true as const } : {}),
      // Paused history is reclassified locally without another RPC.
      ...(method === 'requestAuthCode' ? { authFlow: 'code' as const } : {}),
      ...(method === 'requestAccess' ? { authFlow: 'access' as const } : {}),
      method: method.slice(0, 120),
      route: traceRoute(method, handler),
      ...(method === 'visibilitychange' ? { observedAt: performance.now() } : {}),
      time,
      state: 'pending',
      errorCode: null,
      durationMs: null
    })
  }

  finish(
    id: number,
    ok: boolean,
    code: unknown,
    {
      notice,
      leave,
      navigation,
      orientation,
      authStop,
      authNetwork,
      fileIssue,
      previewIssue
    }: TraceDetails = {}
  ) {
    const index = this.entries.findIndex((row) => row.id === id)
    const row = this.entries[index]
    if (!row?.current || row.state !== 'pending') return
    const state = ok ? 'ok' : 'failed'
    const errorCode = !ok && typeof code === 'number' && Number.isSafeInteger(code) ? code : null
    const localStop =
      authStop &&
      authStops.includes(authStop) &&
      validAuthDiagnostics({
        route: row.route,
        authFlow: row.authFlow,
        current: true,
        state,
        errorCode,
        authStop
      })
    this.entries = this.entries.with(index, {
      ...row,
      ...(localStop ? { authStop } : {}),
      ...(authNetwork !== undefined &&
      validAuthDiagnostics({
        route: row.route,
        authFlow: row.authFlow,
        current: true,
        state,
        errorCode,
        authNetwork
      })
        ? { authNetwork }
        : {}),
      ...(fileIssue &&
      validFileDiagnostics({ route: row.route, state, current: true, errorCode, fileIssue })
        ? { fileIssue }
        : {}),
      ...(previewIssue &&
      row.method === 'openSchema' &&
      validPreviewDiagnostics({ route: row.route, state, current: true, errorCode, previewIssue })
        ? { previewIssue }
        : {}),
      ...(notice ? { notice } : {}),
      ...(leave ? { leave } : {}),
      ...(navigation ? { navigation } : {}),
      ...(orientation ? { orientation } : {}),
      state,
      errorCode,
      durationMs: Math.max(0, Date.now() - row.time)
    })
  }

  rule(hit: LocalRuleTrace, detail?: ContactTrace | AccessTrace) {
    this.append({
      method: hit.method.slice(0, 120),
      ...(hit.id !== undefined ? { invocation: hit.id } : {}),
      ...mockDetails(detail),
      ...(hit.acceleration ? { acceleration: hit.acceleration } : {}),
      ...(hit.loading ? { loading: true as const } : {}),
      route: hit.pageRule ? 'pageRule' : 'rule',
      time: Date.now(),
      durationMs: null,
      ruleNumber: hit.ruleNumber,
      ...(!hit.pageRule && hit.ruleRevision !== undefined
        ? { ruleRevision: hit.ruleRevision }
        : {}),
      ...(hit.pageRule && hit.pageRuleRevision !== undefined
        ? { pageRuleRevision: hit.pageRuleRevision }
        : {}),
      state: hit.ok ? 'ok' : 'failed',
      errorCode: hit.errorCode
    })
  }

  // A late diagnostic replaces the row in the live list. A paused copy of
  // the same admission is still valid for the committed rule editor.
  isCurrent(id: number) {
    return this.entries.some((row) => row.id === id && row.current)
  }

  callback(invocation: number, issue: CallbackIssue) {
    if (!Number.isSafeInteger(invocation) || invocation < 1 || !callbackIssues.includes(issue))
      return
    const index = this.entries.findLastIndex((row) => row.current && row.invocation === invocation)
    const row = this.entries[index]
    if (!row || (row.state !== 'ok' && row.state !== 'failed')) return
    // A continued callback can fail after an earlier ambiguous name. Keep the
    // first concrete failure and do not append another invocation on each tick.
    if (row.callbackIssue && (row.callbackIssue !== 'sameName' || issue === 'sameName')) return
    this.entries = this.entries.with(index, { ...row, callbackIssue: issue })
  }

  private reset(entries: TraceRow[]) {
    this.generation++
    this.entries = entries
    for (const listener of this.resets) listener(entries)
  }

  clear() {
    this.clearedThrough = this.sequence
    this.losses = undefined
    this.reset([])
  }

  navigate() {
    if (!this.preserve) return this.clear()
    const now = Date.now()
    this.reset(
      this.entries.map((row) => ({
        ...row,
        current: false,
        ...(row.state === 'pending'
          ? {
              state: 'interrupted' as const,
              durationMs: Math.max(0, now - row.time)
            }
          : {})
      }))
    )
  }
}

export const jsapiTrace = new JsapiTrace()
