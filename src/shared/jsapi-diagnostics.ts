import { JSAPI_ERROR, type CallbackIssue, type JsapiInvoke } from './jsapi'

export const JSAPI_TRACE_LIMIT = 300
export const traceRoutes = [
  'config',
  'auth',
  'location',
  'clipboard',
  'files',
  'page',
  'event',
  'main',
  'shell',
  'fixed',
  'rule',
  'pageRule',
  'unsupported'
] as const
export const traceStates = ['pending', 'ok', 'failed', 'interrupted'] as const
export type TraceRoute = (typeof traceRoutes)[number]
export type TraceState = (typeof traceStates)[number]

export const clockShapes = ['text', 'seconds', 'invalid'] as const
type ClockShape = (typeof clockShapes)[number]
// Only local control flow can attach these to 20047. Remote messages and
// arbitrary codes from Mock rules are never interpreted as a local decision.
export const authStops = [
  'cancelled',
  'inactive',
  'superseded',
  'timeout',
  'refused',
  'closed'
] as const
export type AuthStop = (typeof authStops)[number]

// Only an actual HTTP failure carries a status. Never reinterpret a service's
// business error number or an SDK result as an HTTP response.
export const authTransportIssues = [
  'offline',
  'dns',
  'proxy',
  'timeout',
  'certificate',
  'connection',
  'blocked'
] as const
export type AuthNetwork = number | (typeof authTransportIssues)[number]
const authTransportHints = {
  offline: 'authOffline',
  dns: 'authDns',
  proxy: 'authProxy',
  timeout: 'authTimeout',
  certificate: 'authCertificate',
  connection: 'authConnection',
  blocked: 'authBlocked'
} as const satisfies Record<(typeof authTransportIssues)[number], string>

export function isAuthHttpError(status: number) {
  return Number.isInteger(status) && status >= 400 && status <= 599 && status !== 401
}
// Preserve the DOMException code from requestAuthCode / requestAccess. A
// business error with the same number has no local timeout observation.
export function matchesAuthNetworkCode(code: number | null, issue: AuthNetwork, config: boolean) {
  return (
    code === JSAPI_ERROR.NETWORK || (!config && issue === 'timeout' && (code === 20 || code === 23))
  )
}
function authNetworkHint(issue: AuthNetwork) {
  if (typeof issue !== 'number') return authTransportHints[issue]
  switch (issue) {
    case 403:
      return 'authForbidden'
    case 407:
      return 'authProxy'
    case 408:
      return 'authTimeout'
    case 429:
      return 'authRateLimit'
    default:
      return issue >= 500 ? 'authServer' : 'authRequest'
  }
}

// Only a local failure can disambiguate shared SDK error codes.
export const fileIssues = [
  'busy',
  'inactive',
  'temporary',
  'saved',
  'reads',
  'video',
  'image',
  'read',
  'io'
] as const
export type FileIssue = (typeof fileIssues)[number]
const fileHints = {
  busy: [107, 'fileBusy'],
  inactive: [109, 'fileInactive'],
  temporary: [208, 'tempQuota'],
  saved: [208, 'savedQuota'],
  reads: [208, 'readQuota'],
  video: [208, 'videoSize'],
  image: [210, 'imageSize'],
  read: [210, 'readSize'],
  io: [201, 'fileIo']
} as const satisfies Record<FileIssue, readonly [number, string]>

export function validFileDiagnostics({ route, state, errorCode, fileIssue }: TraceObservation) {
  return (
    fileIssue === undefined ||
    (route === 'files' &&
      state === 'failed' &&
      fileIssues.includes(fileIssue) &&
      fileHints[fileIssue][0] === errorCode)
  )
}

// Inspector-only categories. No URL, status text or raw Electron error.
export const previewIssues = [
  'busy',
  'external',
  'proxySetup',
  'proxyTimeout',
  'loadTimeout',
  'redirect',
  'empty',
  'download',
  'partial',
  'dns',
  'offline',
  'proxy',
  'timeout',
  'certificate',
  'connection',
  'restrictedPort',
  'redirectLimit',
  'blocked'
] as const
export type PreviewIssue = (typeof previewIssues)[number]
const previewHints = {
  busy: [1001, 'previewBusy'],
  external: [1001, 'previewExternal'],
  proxySetup: [1014, 'previewSetup'],
  proxyTimeout: [1014, 'previewSetupTimeout'],
  loadTimeout: [1014, 'previewLoadTimeout'],
  redirect: [1014, 'previewRedirect'],
  empty: [1014, 'previewEmpty'],
  download: [1014, 'previewDownload'],
  partial: [1014, 'previewPartial'],
  dns: [1014, 'previewDns'],
  offline: [1014, 'previewOffline'],
  proxy: [1014, 'previewProxy'],
  timeout: [1014, 'previewTimeout'],
  certificate: [1014, 'previewCertificate'],
  connection: [1014, 'previewConnection'],
  restrictedPort: [1014, 'previewPort'],
  redirectLimit: [1014, 'previewLoop'],
  blocked: [1014, 'previewBlocked']
} as const satisfies Record<PreviewIssue, readonly [number, string]>

export function validPreviewDiagnostics({
  route,
  state,
  errorCode,
  previewIssue
}: TraceObservation) {
  return (
    previewIssue === undefined ||
    (route === 'main' &&
      state === 'failed' &&
      previewIssues.includes(previewIssue) &&
      previewHints[previewIssue][0] === errorCode)
  )
}

export const appKeyIssues = ['case', 'conflict'] as const
export type AuthNote =
  | 'clockText'
  | 'clockSeconds'
  | 'clockInvalid'
  | 'checkAge'
  | 'checkAhead'
  | 'routeQuery'
  | 'routePath'
  | 'ignoredState'
  | 'codeAppConflict'
  | 'accessAppConflict'
  | 'codeAppCase'
  | 'accessAppCase'
  | 'configAppCase'

/** This is the entire data boundary for the diagnostics RPC. */
export interface TraceObservation {
  route: TraceRoute
  state: TraceState
  current: boolean
  errorCode: number | null
  visibility?: 'hidden' | 'visible' | undefined
  authFlow?: 'code' | 'access' | undefined
  accessMock?: boolean | undefined
  /** Invalid shape or whole minutes elapsed at invocation, capped at ±11. */
  signClock?: ClockShape | number | undefined
  signChange?: JsapiInvoke['signChange']
  nonTextState?: true | undefined
  appKeyIssue?: (typeof appKeyIssues)[number] | undefined
  authStop?: AuthStop | undefined
  authNetwork?: AuthNetwork | undefined
  fileIssue?: FileIssue | undefined
  previewIssue?: PreviewIssue | undefined
  callbackIssue?: CallbackIssue | undefined
}

export const isAuthRoute = (route: TraceRoute) => route === 'config' || route === 'auth'
export const isMockRoute = (route: TraceRoute) =>
  route === 'fixed' || route === 'rule' || route === 'pageRule'

// Feishu H5 config and requestAuthCode have different URL requirements.
// Keep their error namespaces separate, even when another API reuses the code.
const configHints = {
  1012: 'params',
  305: 'network',
  10001: 'network',
  10002: 'serverData',
  2601001: 'serverData',
  333430: 'userApp',
  333440: 'appId',
  333441: 'signature',
  333442: 'ticket',
  333443: 'duplicate',
  333444: 'expired',
  333445: 'apiDenied',
  333446: 'apiUnknown',
  333447: 'domainMissing',
  333448: 'domainMismatch',
  333449: 'visibility',
  333450: 'userApp'
} as const
const authHints = {
  code: {
    10200: 'appId',
    10207: 'login',
    10210: 'login',
    10233: 'login',
    10227: 'codeRetry',
    10228: 'visibility',
    10232: 'codeRetry',
    10234: 'codeRetry',
    10235: 'redirectMissing',
    10236: 'redirectMismatch'
  },
  access: { 2700001: 'login', 2700002: 'accessStopped' }
} as const

function lookup<T extends string>(table: Readonly<Record<number, T>>, code: number) {
  return table[code]
}

export function validAuthDiagnostics(call: TraceObservation) {
  const { route, authFlow, appKeyIssue, authStop } = call
  if (
    call.authNetwork !== undefined &&
    (!(route === 'config' || (route === 'auth' && authFlow)) ||
      call.state !== 'failed' ||
      !matchesAuthNetworkCode(call.errorCode, call.authNetwork, route === 'config') ||
      !(typeof call.authNetwork === 'number'
        ? isAuthHttpError(call.authNetwork)
        : authTransportIssues.includes(call.authNetwork)))
  )
    return false
  if (appKeyIssue && !authFlow && !(route === 'config' && appKeyIssue === 'case')) return false
  if (!authStop) return true
  if (
    !isAuthRoute(route) ||
    call.state !== 'failed' ||
    call.errorCode !== JSAPI_ERROR.ACCESS_REFUSED
  )
    return false
  return authStop === 'cancelled' || authStop === 'inactive' || authFlow === 'access'
}

const stopHints = {
  inactive: 'inactivePage',
  cancelled: 'authChanged',
  superseded: 'accessReplaced',
  timeout: 'accessTimeout',
  refused: 'accessDeclined',
  closed: 'promptClosed'
} as const satisfies Record<AuthStop, string>

function hint({
  route,
  state,
  errorCode,
  authFlow,
  authStop,
  authNetwork,
  fileIssue,
  previewIssue
}: TraceObservation) {
  if (state === 'pending' || state === 'interrupted') return state
  if (route === 'fixed' || route === 'rule' || route === 'pageRule' || route === 'unsupported')
    return route
  if (route === 'event') return state === 'ok' ? 'event' : 'eventFailed'
  if (state === 'ok') return route === 'page' ? 'page' : 'ok'
  if (isAuthRoute(route)) {
    if (errorCode !== null) {
      if (
        authNetwork !== undefined &&
        matchesAuthNetworkCode(errorCode, authNetwork, route === 'config')
      )
        return authNetworkHint(authNetwork)
      if (errorCode >= JSAPI_ERROR.NOT_LOGGED_IN && errorCode <= 99991694) return 'login'
      const specific =
        route === 'config'
          ? lookup(configHints, errorCode)
          : authFlow && lookup(authHints[authFlow], errorCode)
      if (specific) return specific
    }
    if (errorCode === JSAPI_ERROR.ACCESS_REFUSED) return authStop ? stopHints[authStop] : 'refused'
    if (route === 'auth' && errorCode === JSAPI_ERROR.ACCESS_INTERNAL) return 'incomplete'
  }
  if (route === 'main' && previewIssue) return previewHints[previewIssue][1]
  if (route === 'location' && errorCode === JSAPI_ERROR.NOT_SUPPORTED) return 'location'
  if (route === 'files') {
    if (fileIssue) return fileHints[fileIssue][1]
    switch (errorCode) {
      case 103:
        return 'camera'
      case 109:
        return 'reload'
      case 107:
      case 1300001:
      case 1301001:
        return 'cancel'
      case 203:
      case 201:
      case 207:
      case 213:
      case 214:
        return 'filePath'
      case 204:
        return 'fileExists'
      case 208:
        return 'fileQuota'
      case 210:
        return 'fileSize'
      case 1300003:
        return 'imageCompress'
      case 1300012:
        return 'imageSave'
      case 1300009:
      case 1300011:
        return 'fileImage'
      case 1301002:
      case 1301003:
      case 1301011:
        return 'fileVideo'
      case 1301004:
        return 'videoDuration'
      case 1301012:
        return 'videoSave'
    }
  }
  if (errorCode === JSAPI_ERROR.USER_CANCEL) return route === 'clipboard' ? 'permission' : 'cancel'
  if (errorCode === JSAPI_ERROR.INVALID_PARAM || errorCode === 1000001) return 'params'
  if (errorCode === JSAPI_ERROR.NETWORK) return 'network'
  if (route === 'config') return 'verify'
  return route === 'auth' ? 'auth' : 'failed'
}

export const traceFilters = ['all', 'failed', 'auth', 'mocked', 'pages', 'events'] as const
export type TraceFilter = (typeof traceFilters)[number]
type FilterIndex = Record<Exclude<TraceFilter, 'all'>, number[]>

function inputNotes(call: TraceObservation, index: number, notes: [number, AuthNote][]) {
  if (call.appKeyIssue === 'case') {
    notes.push([
      index,
      call.route === 'config'
        ? 'configAppCase'
        : call.authFlow === 'access'
          ? 'accessAppCase'
          : 'codeAppCase'
    ])
  } else if (call.appKeyIssue === 'conflict') {
    notes.push([index, call.authFlow === 'access' ? 'accessAppConflict' : 'codeAppConflict'])
  }
  if (call.route === 'auth' && call.authFlow === 'access' && call.nonTextState)
    notes.push([index, 'ignoredState'])
  if (call.route !== 'config') return
  const clock = call.signClock
  if (clock === 'seconds') notes.push([index, 'clockSeconds'])
  else if (clock === 'text') notes.push([index, 'clockText'])
  else if (clock === 'invalid') notes.push([index, 'clockInvalid'])
  else if (clock !== undefined && clock >= 10) notes.push([index, 'checkAge'])
  else if (clock !== undefined && clock <= -10) notes.push([index, 'checkAhead'])
  if (call.signChange === 'query') notes.push([index, 'routeQuery'])
  if (call.signChange === 'path') notes.push([index, 'routePath'])
}

function callbackNote(issue: CallbackIssue, state: TraceState) {
  switch (issue) {
    case 'sameName':
      return 'sharedName'
    case 'nameMissing':
      return state === 'ok' ? 'missingSuccess' : 'missingFailure'
    case 'invokeMissing':
      return 'missingInvoke'
    case 'subscribeMissing':
      return 'missingSubscription'
    case 'exception':
      return state === 'ok' ? 'successException' : 'failureException'
    case 'delivery':
      return 'delivery'
  }
}
export function analyzeJsapi(calls: TraceObservation[]) {
  let configIndex: number | null = null
  let hidden: number | undefined
  const resumes: [number, number][] = []
  const authNotes: [number, AuthNote][] = []
  const callbackNotes: [number, ReturnType<typeof callbackNote>][] = []
  const byFilter: FilterIndex = { failed: [], auth: [], mocked: [], pages: [], events: [] }
  const byCode: Record<number, number[]> = {}
  const byHttp: Record<number, number[]> = {}
  const accessReview = calls.some((c) => c.accessMock)
    ? calls.flatMap((c, i) => (c.accessMock || isAuthRoute(c.route) ? [i] : []))
    : undefined
  const hints = calls.map((call, i) => {
    if (!call.current) hidden = undefined
    else if (call.route === 'page' && call.state === 'ok') {
      if (call.visibility === 'hidden') hidden ??= i
      if (call.visibility === 'visible' && hidden !== undefined) {
        resumes.push([hidden, i])
        hidden = undefined
      }
    }
    if (call.current && call.route === 'config') configIndex = i
    if (call.state === 'failed') {
      byFilter.failed.push(i)
      if (call.errorCode !== null) (byCode[call.errorCode] ??= []).push(i)
      if (typeof call.authNetwork === 'number') (byHttp[call.authNetwork] ??= []).push(i)
    }
    if (isMockRoute(call.route)) byFilter.mocked.push(i)
    if (isAuthRoute(call.route)) byFilter.auth.push(i)
    if (call.route === 'page') byFilter.pages.push(i)
    if (call.route === 'event') byFilter.events.push(i)
    inputNotes(call, i, authNotes)
    if (call.callbackIssue) callbackNotes.push([i, callbackNote(call.callbackIssue, call.state)])
    return hint(call)
  })
  return {
    byFilter,
    ...(Object.keys(byCode).length && { byCode }),
    ...(Object.keys(byHttp).length && { byHttp }),
    ...(accessReview && { accessReview }),
    failed: byFilter.failed.length,
    auth: byFilter.auth.length,
    mocked: byFilter.mocked.length,
    configIndex: configIndex as number | null,
    hints,
    ...(authNotes.length ? { authNotes } : {}),
    ...(callbackNotes.length ? { callbackNotes } : {}),
    ...(resumes.length ? { resumes } : {})
  }
}

export type TraceReport = ReturnType<typeof analyzeJsapi> & { source: 'Rust' | 'TypeScript' }
