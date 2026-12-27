/**
 * JSAPI bridge protocol between the guest preload (injected into the H5
 * <webview>), the shell renderer (simulator UI) and the main process
 * (network/system capabilities). See official tool reference §5.
 *
 *   H5 page (official JSSDK)
 *     └─ window.WebViewJavascriptBridge / __LarkPCSDK__ / LkWebViewJavascriptBridge   (main world, installed by preload)
 *          └─ preload (isolated world)  ── ipcRenderer.sendToHost(JSAPI_CHANNEL, GuestToHost) ──▶ shell renderer
 *                                        ◀── webview.send(JSAPI_CHANNEL, HostToGuest) ───────────┘
 *                                                                shell renderer ── ipc 'jsapi:backend' ──▶ main
 */
import type { AccessInput } from './jsapi-access'
import type { ContactShape } from './jsapi-contact'
import { LOCAL_FEEDBACK } from './feedback'
import { BACKLIGHT_METHODS } from './backlight'
import { ORIENTATION_METHODS } from './orientation'
import { ACCELEROMETER_METHODS, type Acceleration } from './accelerometer'
import { COMPASS_METHODS } from './compass'
import { isScanMethod, SCAN_METHODS } from './scan'
import { requiresRealAuth, mockPageOrigin, type MockRule } from './mock-rules'
import type { JsapiLogEntry } from './ipc'
import type { Connection, NetworkProfile } from './network'
import type { GuestImageRequest, GuestImageResult } from './image-preview'

export const JSAPI_CHANNEL = 'larto:jsapi'

/** How an invocation reached the preload; determines the callback style. */
export type BridgeFlavor = 'ios' | 'pc' | 'android'

export interface JsapiInvoke {
  kind: 'invoke'
  id: number
  method: string
  params: Record<string, unknown>
  /** Calling page URL. Empty for contact and permission or identity mocks. */
  url: string
  /** Relative to the loaded document. Only present for config. */
  signChange?: 'path' | 'query'
  /** Callback numbers restart on every navigation. Scope all replies to this preload. */
  documentId: string
  imageContext?: { base: string; documentId: string }
  contact?: ContactShape
  accessInput?: AccessInput
}

// Compare the same raw address that config verifies. Do not normalize query
// ordering, escaping, or an empty '?'. Never persist the original address.
export function configAddressChange(href: string, initial?: string): JsapiInvoke['signChange'] {
  if (!initial || !/^https?:\/\//i.test(href) || !/^https?:\/\//i.test(initial)) return
  const current = href.split('#', 1)[0]!
  const loaded = initial.split('#', 1)[0]!
  if (current === loaded) return
  return current.split('?', 1)[0] === loaded.split('?', 1)[0] ? 'query' : 'path'
}

/** Emitted whenever document.title changes in the guest page (mirrors official preload). */
export interface JsapiTitleChanged {
  kind: 'title'
  title: string
}

/** Preload finished installing the bridge into the main world. */
export interface JsapiBridgeReady {
  kind: 'ready'
  documentId: string
  flavor: BridgeFlavor
  hasMockSnapshot: boolean
  hidden: boolean
}

// SDK bookkeeping stays in the preload, including iOS aliases and progress handlers.
export const JSAPI_CALLBACK_KEYS = new Set([
  'onSuccess',
  'onFailed',
  'onFail',
  'success',
  'fail',
  'complete',
  'callback',
  'onProgress',
  'callbackId'
])

export const callbackIssues = [
  'sameName',
  'nameMissing',
  'invokeMissing',
  'subscribeMissing',
  'exception',
  'delivery'
] as const
export type CallbackIssue = (typeof callbackIssues)[number]

/** A local match has no host response and never enters the MCP invocation log. */
export interface LocalRuleTrace {
  kind: 'ruleHit'
  /** Document-local invocation sequence. Never the SDK callback ID. */
  id?: number
  contact?: ContactShape
  accessInput?: AccessInput
  documentId: string
  acceleration?: 'start' | 'stop'
  loading?: true
  /** Only present for a numbered candidate in a committed settings snapshot. */
  ruleRevision?: number
  /** Local sequence of rule lists supplied by this document, never a settings revision. */
  pageRuleRevision?: number
  method: string
  pageRule: boolean
  ruleNumber: number
  ok: boolean
  errorCode: number | null
}

export type GuestToHost =
  | JsapiInvoke
  | JsapiTitleChanged
  | JsapiBridgeReady
  | LocalRuleTrace
  | { kind: 'callbackIssue'; documentId: string; id: number; issue: CallbackIssue }
  | GuestImageResult
  | { kind: 'visibility'; documentId: string; hidden: boolean }
  | { kind: 'edgeBack'; documentId: string }

export interface JsapiResult {
  kind: 'result'
  id: number
  documentId: string
  /** Payload merged into the callback object; `errMsg` is added by the preload. */
  data: Record<string, unknown>
  ok: boolean
  /**
   * Official `callbackType: 'continued'` semantics (official tool reference §4.3):
   * deliver this result through the subscription channel and keep the callback alive so
   * later `push` messages with the same id keep flowing (geolocation updates, wifi lists…).
   */
  continued?: boolean
}

/** Continued callback for subscriptions (geolocation updates, navigation button clicks…). */
export interface JsapiPush {
  kind: 'push'
  id: number
  documentId: string
  data: Record<string, unknown>
}

/** Host → guest events not tied to an invocation (nav bar taps, session expiry). */
export type JsapiHostEvent = {
  kind: 'event'
  data: Record<string, unknown>
} & (
  | { name: 'setSessionExpired' }
  | {
      documentId: string
      name:
        | 'onLeftNavigationBarClick'
        | 'onRightNavigationBarClick'
        | 'onMenuItemClick'
        | 'onLeaveConfirmCancel'
    }
)

export interface MockTargets {
  revision: number
  ruleNumbers: number[]
}

/** Installs/replaces the guest-side mock rule set (official `$syncMockList` sync). */
export interface JsapiMockSync {
  kind: 'mocks'
  documentId?: string
  revision: number
  /** 1-based settings rows, before disabled and shadowed rules were dropped. */
  ruleNumbers?: number[]
  rules: MockRule[]
}

// Keep the original settings row numbers even when a different project is hidden.
export function mockSnapshotForPage(snapshot: JsapiMockSync, url: string): JsapiMockSync {
  if (!snapshot.rules.some((rule) => rule.origin !== undefined)) return snapshot
  const origin = mockPageOrigin(url)
  const indices = snapshot.rules.flatMap((rule, i) =>
    rule.origin === undefined || rule.origin === origin ? [i] : []
  )
  return {
    ...snapshot,
    rules: indices.map((i) => snapshot.rules[i]!),
    ...(snapshot.ruleNumbers ? { ruleNumbers: indices.map((i) => snapshot.ruleNumbers![i]!) } : {})
  }
}

export type HostToGuest =
  /** Main to isolated guest only. No JSAPI, DOM or SDK event is generated. */
  | { kind: 'offlineSimulation'; enabled: boolean }
  | JsapiResult
  | JsapiPush
  | { kind: 'endLocation'; documentId: string; id: number }
  | {
      kind: 'network'
      documentId: string
      name: 'onNetworkStatusChange'
      data: { isConnected: boolean; networkType: Connection['networkType'] }
    }
  | { kind: 'accelerometer'; documentId: string; name: 'onAccelerometerChange'; data: Acceleration }
  | { kind: 'compass'; documentId: string; name: 'onCompassChange'; data: { direction: number } }
  | {
      kind: 'location'
      documentId: string
      name: 'onLocationChange' | 'onLocationChangeError'
      data: Record<string, unknown>
    }
  | JsapiHostEvent
  | JsapiMockSync
  | GuestImageRequest
  | { kind: 'cancelImage'; id: string }

export function okMsg(method: string): string {
  return `${method}:ok`
}
export function failMsg(method: string): string {
  return `${method}:fail`
}

/** Standard failure payload. */
export function jsapiFail(
  method: string,
  errorCode: number,
  errorMessage: string
): Record<string, unknown> {
  return {
    errMsg: failMsg(method),
    errorCode,
    errorMessage,
    errCode: errorCode,
    errString: errorMessage
  }
}

export const JSAPI_ERROR = {
  /** Returned by `config` when there is no Feishu session. */
  NOT_LOGGED_IN: 99991691,
  NETWORK: 1014,
  INVALID_PARAM: 104,
  NOT_SUPPORTED: 1001,
  USER_CANCEL: 1002,
  /** Passport `ERRCODE_REFUSE_AUTHORIZATION`: user dismissed the requestAccess consent dialog. */
  ACCESS_REFUSED: 20047,
  /** Passport `ERRCODE_SYSTEM_INTERNAL_ERROR`: consent payload missing / confirm returned no code. */
  ACCESS_INTERNAL: 20050
} as const

/**
 * Where a JSAPI is handled.
 *  - `main`:  needs network/system access (verify signature, auth code, clipboard, geolocation…)
 *  - `shell`: rendered by the simulator UI (dialogs, toasts, navigation bar, image preview)
 *  - `mock`:  fixed response in the shell, or NOT_SUPPORTED for unknown methods
 */
export type JsapiHandlerKind = 'main' | 'shell' | 'mock'

/** Simulated screen coordinates, not host device details or a physical identifier. */
export interface SimulatorSystemInfo {
  platform: 'ios' | 'android' | 'darwin' | 'windows_nt'
  brand: string
  model: string
  system: string
  version: string
  appName: 'Feishu' | 'Lark'
  language: string
  pixelRatio: number
  screenWidth: number
  screenHeight: number
  windowWidth: number
  windowHeight: number
  statusBarHeight?: number
  safeArea?: {
    left: number
    right: number
    top: number
    bottom: number
    width: number
    height: number
  }
}

export function inactiveFileResult(method: string) {
  return {
    ok: false,
    fileIssue: 'inactive' as const,
    data: { ...jsapiFail(method, 109, 'inactive page'), errno: 109 }
  }
}

export const JSAPI_FILE_METHODS = new Set<string>([
  'filePicker',
  'chooseImage',
  'chooseVideo',
  'chooseMedia',
  'saveVideoToPhotosAlbum',
  'getVideoInfo',
  'getFileInfo',
  'readFile',
  'stat',
  'access',
  'saveFile',
  'getSavedFileInfo',
  'getSavedFileList',
  'removeSavedFile',
  'unlink',
  'compressImage',
  'getImageInfo',
  'saveImageToPhotosAlbum'
])

export const WIFI_METHODS = new Set([
  'getConnectedWifi',
  'device.connection.getConnectedWifi',
  'getWifiStatus'
])
export const JSAPI_NETWORK_METHODS = new Set([
  'getNetworkType',
  'device.connection.getNetworkType',
  ...WIFI_METHODS
])
export const NETWORK_LISTENERS = new Set(['onNetworkStatusChange', 'offNetworkStatusChange'])
export const JSAPI_LOCATION_UPDATES = new Set(['startLocationUpdate', 'stopLocationUpdate'])

export const JSAPI_LOCATION_METHODS = new Set([
  'device.geolocation.get',
  'device.geolocation.start',
  'device.geolocation.stop',
  'getLocation',
  'loadLocation'
])

export const JSAPI_MAIN_METHODS = new Set<string>([
  'config',
  'requestAuthCode',
  'requestAccess',
  'biz.util.copyText',
  'setClipboardData',
  'biz.util.getClipboardInfo',
  'getClipboardData',
  'device.connection.getGatewayIP',
  /** Internal alias of the gateway IP API (official internal channel name). */
  'getIp',
  ...JSAPI_LOCATION_METHODS,
  'biz.util.getAppLanguage',
  'getSystemInfo',
  'device.base.getSystemInfo',
  ...JSAPI_FILE_METHODS
])

export const PAGE_NOTICES = new Set(['updateMeta', 'pageshow', 'visibilitychange'])
export const PAGE_METHODS = new Set([...PAGE_NOTICES, 'enableLeaveConfirm', 'disableLeaveConfirm'])

export const JSAPI_SHELL_METHODS = new Set<string>([
  'device.notification.alert',
  'device.notification.confirm',
  'device.notification.prompt',
  'device.notification.toast',
  'device.notification.showPreloader',
  'device.notification.hidePreloader',
  'showModal',
  'showToast',
  'hideToast',
  ...NETWORK_LISTENERS,
  'enableAccelerometer',
  'showLoading',
  'hideLoading',
  'showActionSheet',
  'showPrompt',
  'biz.navigation.setTitle',
  'biz.navigation.setLeft',
  'biz.navigation.setRight',
  'biz.navigation.setMenu',
  'biz.navigation.close',
  'biz.navigation.goBack',
  ...PAGE_METHODS,
  'setNavigationBar',
  /** Internal navigation channel names (official internal channel layer). */
  'setNavigationInfo',
  'navigateBack',
  'navigateClose',
  'closeWindow',
  'biz.util.openLink',
  'previewImage'
])

/** Static routing metadata only. Guest rules and authentication stay independent of this snapshot. */
export interface JsapiRouteGroups {
  readonly main: readonly string[]
  readonly shell: readonly string[]
  readonly realAuth: readonly string[]
  readonly network: readonly string[]
  readonly scan: readonly string[]
  readonly webPreview: readonly string[]
  readonly locationUpdates: readonly string[]
  readonly compass: readonly string[]
  readonly accelerometer: readonly string[]
  readonly backlight: readonly string[]
  readonly orientation: readonly string[]
}

export const LOCAL_JSAPI_GROUPS: JsapiRouteGroups = {
  main: [...JSAPI_MAIN_METHODS],
  shell: [...JSAPI_SHELL_METHODS],
  network: [...JSAPI_NETWORK_METHODS],
  scan: [...SCAN_METHODS],
  webPreview: ['openSchema'],
  locationUpdates: [...JSAPI_LOCATION_UPDATES],
  compass: [...COMPASS_METHODS],
  accelerometer: [...ACCELEROMETER_METHODS],
  backlight: [...BACKLIGHT_METHODS],
  orientation: [...ORIENTATION_METHODS],
  realAuth: [...JSAPI_MAIN_METHODS].filter(requiresRealAuth)
}

export interface JsapiRoutes extends JsapiRouteGroups {
  readonly pageBack: readonly string[]
  readonly pageClose: readonly string[]
  readonly pageOpen: readonly string[]
}

export const LOCAL_JSAPI_ROUTES: JsapiRoutes = {
  ...LOCAL_JSAPI_GROUPS,
  pageBack: ['navigateBack', 'biz.navigation.goBack'],
  pageClose: ['closeWindow', 'navigateClose', 'biz.navigation.close'],
  pageOpen: ['biz.util.openLink']
}

const routeKeys = Object.keys(LOCAL_JSAPI_ROUTES) as (keyof JsapiRoutes)[]

/** Reject the entire snapshot on drift, including aliases, duplicates and auth overrides. */
export function isJsapiRoutes(value: unknown): value is JsapiRoutes {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== routeKeys.length)
    return false
  return routeKeys.every((key) => {
    const methods = (value as Partial<JsapiRoutes>)[key]
    const expected = LOCAL_JSAPI_ROUTES[key]
    return (
      Object.hasOwn(value, key) &&
      Array.isArray(methods) &&
      methods.length === expected.length &&
      expected.every((method, i) => methods[i] === method)
    )
  })
}

function classifier(routes: JsapiRoutes) {
  const lookup = new Map<string, keyof JsapiRouteGroups>()
  const actions = new Map<string, 'pageBack' | 'pageClose' | 'pageOpen'>()
  for (const key of routeKeys) {
    if (key === 'realAuth') continue
    if (key === 'pageBack' || key === 'pageClose' || key === 'pageOpen') {
      for (const name of routes[key]) actions.set(name, key)
    } else {
      for (const name of routes[key]) lookup.set(name, key)
    }
  }
  const classify = (
    method: string,
    network: NetworkProfile = 'normal',
    scanEnabled = false,
    locationUpdates = false,
    compass = false,
    backlight = false,
    accelerometer = false,
    webPreview = false,
    phone = false
  ): JsapiHandlerKind => {
    if (requiresRealAuth(method)) return 'main'
    const route = lookup.get(method)
    if (route === 'main' || route === 'shell') return route
    if (route === 'locationUpdates' && locationUpdates) return 'shell'
    if (route === 'compass' && compass) return 'shell'
    if (route === 'accelerometer' && accelerometer) return 'shell'
    if (route === 'backlight' && backlight) return 'shell'
    if (route === 'orientation' && phone) return 'shell'
    if (route === 'scan' && scanEnabled) return 'shell'
    if (route === 'webPreview' && webPreview) return 'main'
    if (route === 'network' && network !== 'normal') return 'shell'
    return 'mock'
  }
  return Object.assign(classify, { navigation: (method: string) => actions.get(method) })
}

export const classifyJsapi = classifier(LOCAL_JSAPI_ROUTES)

const privateCalls = new Set([
  'setNavigationBar',
  'setNavigationInfo',
  'biz.navigation.setTitle',
  'biz.navigation.setLeft',
  'biz.navigation.setRight',
  'biz.navigation.setMenu',
  ...PAGE_METHODS,
  'biz.navigation.close',
  'biz.navigation.goBack',
  'biz.util.getAppLanguage',
  'device.screen.lockViewOrientation',
  'device.screen.unlockViewOrientation',
  'getSystemInfo',
  'device.base.getSystemInfo',
  ...JSAPI_FILE_METHODS,
  'biz.util.copyText',
  'setClipboardData',
  'biz.util.getClipboardInfo',
  'getClipboardData',
  ...JSAPI_LOCATION_METHODS,
  ...JSAPI_LOCATION_UPDATES,
  ...COMPASS_METHODS,
  ...WIFI_METHODS,
  ...NETWORK_LISTENERS,
  'chooseLocation',
  'openLocation',
  'reverseGeocode',
  'openSchema',
  'openDocument',
  'docsPicker',
  'getUserInfo',
  'getDeviceID',
  'getChatInfo',
  'chooseChat',
  'sendMessageCard',
  'authorize',
  'getSetting',
  'openSetting',
  'getSDKConfig',
  'startDeviceCredential',
  'startPasswordVerify',
  'checkWatermark',
  'monitorReport',
  ...Object.keys(LOCAL_FEEDBACK.vibration.patterns),
  'makePhoneCall',
  'mailto',
  ...ACCELEROMETER_METHODS,
  'enableAccelerometer',
  ...BACKLIGHT_METHODS,
  'device.connection.getGatewayIP',
  'getIp',
  'biz.util.openLink',
  'previewImage',
  'device.notification.prompt',
  'showPrompt',
  'device.notification.confirm',
  'device.notification.alert',
  'showModal',
  'showActionSheet',
  'showLoading',
  'hideLoading',
  'hideToast',
  'device.notification.toast',
  'showToast',
  'device.notification.showPreloader',
  'device.notification.hidePreloader'
])

export const JSAPI_LOG_LIMIT = 300
export const JSAPI_LOG_BATCH = 32
const LOG_BYTES = 4096
const encoder = new TextEncoder()

/** Bound the work before JSON encoding. IPC can carry cycles, binary blobs and
 * shared subtrees whose JSON expansion dwarfs the original structured clone. */
function fitsLog(entry: JsapiLogEntry): boolean {
  let fields = 256
  let remaining = LOG_BYTES
  function fits(value: unknown, depth: number): boolean {
    if (--fields < 0 || depth > 10) return false
    if (typeof value === 'string') return (remaining -= value.length) >= 0
    if (value == null || typeof value === 'number' || typeof value === 'boolean') return true
    if (typeof value !== 'object') return false
    if (Array.isArray(value)) {
      if (value.length > fields) return false
    } else {
      const prototype = Object.getPrototypeOf(value)
      if (prototype !== Object.prototype && prototype !== null) return false
    }
    for (const key in value) {
      if (!Object.hasOwn(value, key)) continue
      remaining -= key.length
      if (remaining < 0 || !fits((value as Record<string, unknown>)[key], depth + 1)) return false
    }
    return true
  }
  return fits(entry, 0) && encoder.encode(JSON.stringify(entry, null, 2)).byteLength <= LOG_BYTES
}

/** Keep private payloads out of both the log IPC and the MCP buffer. */
export function jsapiLogEntry(entry: JsapiLogEntry): JsapiLogEntry {
  const { ts, method, ok, handler } = entry
  const truncated = method.length > 120
  const publicPayload =
    !requiresRealAuth(method) &&
    !privateCalls.has(method) &&
    !isScanMethod(method) &&
    !(JSAPI_NETWORK_METHODS.has(method) && handler === 'shell') &&
    (handler !== 'mock' || ok)
  if (!truncated && !entry.payloadOmitted && publicPayload && fitsLog(entry)) {
    // Also guard the renderer log writer and main-process MCP buffer when
    // accepting calls from an older guest. Never modify the page's arguments.
    const { params } = entry
    if (
      params &&
      typeof params === 'object' &&
      !Array.isArray(params) &&
      Object.keys(params).some((key) => JSAPI_CALLBACK_KEYS.has(key))
    ) {
      return {
        ...entry,
        params: Object.fromEntries(
          Object.entries(params).filter(([key]) => !JSAPI_CALLBACK_KEYS.has(key))
        )
      }
    }
    return entry
  }
  const errorCode = (entry.result as { errorCode?: unknown } | null)?.errorCode
  return {
    ts,
    method: truncated ? method.slice(0, 119).replace(/[\uD800-\uDBFF]$/, '') + '…' : method,
    ...(truncated || publicPayload || entry.payloadOmitted ? { payloadOmitted: true } : {}),
    ok,
    handler,
    params: {},
    result: Number.isSafeInteger(errorCode) ? { errorCode } : {}
  }
}

/** Compile once before mounting the webview. No IPC or async boundary in handleInvoke. */
export function createJsapiClassifier(routes: unknown): typeof classifyJsapi {
  if (!isJsapiRoutes(routes)) return classifyJsapi
  return classifier(routes)
}

// The H5 SDK sends appID for requestAccess and appId for requestAuthCode.
// Legacy bridge callers use appId / appid respectively. Use the same precedence
// for the outgoing request and the inspector's field checks.
export function authAppIdKey(
  method: 'requestAccess' | 'requestAuthCode',
  params: Record<string, unknown>
): 'appID' | 'appId' | 'appid' {
  const primary = method === 'requestAccess' ? 'appID' : 'appId'
  const legacy = method === 'requestAccess' ? 'appId' : 'appid'
  return params[primary] == null && params[legacy] != null ? legacy : primary
}

/** Both the inspector and request planner accept empty lists, but never nested values. */
export function isAuthStringList(value: unknown): value is string[] {
  if (!Array.isArray(value)) return false
  for (const item of value) if (typeof item !== 'string') return false
  return true
}

/** Payload of `config`, as sent by the JSSDK (`h5sdk.config`). */
export interface JsapiConfigParams {
  appId: string
  timestamp: number | string
  nonceStr: string
  signature: string
  jsApiList: string[]
}
