import type { ProxyInspection } from './proxy'
import type { PageTiming } from './network'
import type { OriginReport, OriginSample } from './network-origins'
import type {
  ActivityReport,
  ActivitySample,
  ActivitySelection,
  ActivitySummaryReport
} from './activity'
import type { CallSample, CallSummary } from './jsapi-summary'
import type { SocketFilter, SocketPreview, SocketSnapshot } from './sockets'
import type { NetworkCursor, NetworkRefresh } from './network-clock'
import type { SelectionReport } from './network-selection'
import type { ToolbarPlan } from './toolbar'
import type { FitSteps } from './auto-fit'
import type { BacklightProfile } from '@shared/backlight'
import type { AccelerometerProfile } from '@shared/accelerometer'
import type { CompassProfile } from '@shared/compass'
/**
 * Typed IPC contract between the shell renderer and the main process.
 *
 * - `IpcRequests`: request/response pairs (ipcRenderer.invoke / ipcMain.handle)
 * - `IpcEvents`:   main → renderer pushes (webContents.send / ipcRenderer.on)
 *
 * Add a new channel here first; `src/preload/shell.ts` and `src/main/ipc.ts` are
 * type-checked against this file so a missing handler is a compile error.
 */
import type { PermissionChange, SitePermissions } from './permissions'
import type { LocationStatus } from './location'
import type { ScanFrame, ScanCode } from './scan'
import type { StorageCommand, StorageResponse } from './web-storage'
import type { CacheSelection, SiteData } from './site-data'
import type { AccountState, LoginResult, RestoreResult, SaveRetryResult } from './account'
import type { AddressInspection } from './url'
import type { AddressEdit, AddressResult } from './addresses'
import type {
  ConsoleChanges,
  ConsoleCursor,
  ConsoleLine,
  ConsoleReport,
  ConsoleStatus
} from './page-console'
import type { DeviceSearchRow } from './device-search'
import type { DeviceProfile, DeviceSpec, FitCanvas } from './devices'
import type { Display, OrientationCommand } from './orientation'
import type { IdeSplitLayout, SplitPointer } from './ide-split'
import type { MethodCatalog } from './jsapi-catalog'
import type { JsapiMockSync, JsapiRoutes, MockTargets, SimulatorSystemInfo } from './jsapi'
import type { UpdatePolicy } from '@shared/location'
import type { FeedbackPolicy } from './feedback'
import type { PreviewContent, PreviewSave } from './image-preview'
import type {
  AuthStop,
  AuthNetwork,
  FileIssue,
  PreviewIssue,
  TraceObservation,
  TraceReport
} from './jsapi-diagnostics'
import type { ExitReport, ExitRequest } from './page-exit'
import type { MockBatch, BatchReport } from './mock-batch'
import type { MockEdit, MockEditPlan, MockRoute } from './mock-rules'
import type {
  Connectivity,
  LimitPresets,
  CustomNetwork,
  NetworkIssue,
  NetworkBaseline,
  NetworkComparison,
  NetworkEntry,
  NetworkProfile,
  NetworkPreparation,
  NetworkProfileChange,
  NetworkReport
} from './network'
import type { ResolvedLanguage, Settings, ThemeMode, WritableSettingKey } from './settings'

/** Isolated guest preload only. Registers its per-document token and reads the in-memory rules. */
export const GUEST_MOCK_SNAPSHOT = 'larto:guest-mock-snapshot'
/** A new document can start while its target is already simulating offline. */
export type GuestStartupSnapshot = JsapiMockSync & { offlineSimulation: boolean }

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface UpdateInfoLite {
  version: string
  releaseNotes: string
  releaseDate: string
}

export type UnsupportedUpdateReason =
  'development' | 'windowsPortable' | 'linuxPackage' | 'macUnsigned' | 'platform'

export type UpdateState =
  | { status: 'idle' }
  | { status: 'checking' }
  /**
   * `manualInstall` is set when the install format cannot update itself in place: the check
   * still runs (so the user learns whether their version is current), but the dialog must send
   * them to the releases page to download and replace the app by hand.
   */
  | { status: 'available'; info: UpdateInfoLite; manualInstall?: UnsupportedUpdateReason }
  | { status: 'notAvailable'; currentVersion: string }
  | { status: 'unsupported'; currentVersion: string; reason: UnsupportedUpdateReason }
  | {
      status: 'downloading'
      info: UpdateInfoLite
      percent: number
      bytesPerSecond: number
      transferred: number
      total: number
    }
  | { status: 'downloaded'; info: UpdateInfoLite }
  | { status: 'error'; message: string; reason?: 'proxy' }

/** UI metadata only. Never pass selection paths, file bytes, or account keys. */
export interface VirtualFile {
  token: string
  path: string
  size: number
  modified: number
}

export interface VirtualFiles {
  origin: string
  limit: number
  source: 'Rust' | 'TypeScript' | 'memory'
  temporary: { used: number; entries: VirtualFile[] }
  saved: { used: number; entries: VirtualFile[] }
}

export type FileRemoval = 'removed' | 'changed' | 'failed'

export type SettingsIssue = 'invalid' | 'version' | 'unavailable' | 'changed'
export type SettingsCheck = Exclude<SettingsIssue, 'changed'> | 'missing' | 'ready' | 'incompatible'
export interface AppInfo {
  /** Validated factory bindings. Settings changes apply without refreshing this snapshot. */
  shortcuts: import('./shortcuts').Shortcuts
  name: string
  systemLocale: string
  version: string
  electron: string
  chrome: string
  node: string
  platform: NodeJS.Platform
  arch: string
  rosetta: boolean
  isPackaged: boolean
  userDataPath: string
  settingsMemoryOnly?: boolean
  settingsIssue?: SettingsIssue | null
  logPath: string
  guestPartition: string
  accountStorage: 'protected' | 'memoryOnly'
  /** Remote-debugging (CDP) exposure: persisted preference vs active for this run. */
  remoteDebugging: { setting: boolean; active: boolean; port: number }
}

export type PcPreviewHint =
  'account' | 'forbidden' | 'rateLimit' | 'server' | 'proxySetup' | Exclude<AuthNetwork, number>

export type PcPreviewResult =
  | { ok: true }
  | {
      ok: false
      reason: 'signedOut' | 'unsupported' | 'changed' | 'busy' | 'rejected' | 'unconfirmed' | 'sent'
      hint?: PcPreviewHint
      httpStatus?: number
    }

export type LanKind = 'private' | 'other' | 'virtual' | 'linkLocal'

export interface PreviewLanTarget {
  webContentsId: number
  documentId: string
  url: string
  address: string
  adapter: string
}

export type PreviewLanResult =
  | { state: 'changed' | 'missing' | 'busy' }
  | { state: 'connected' | 'refused' | 'timeout' | 'failed'; source: 'Rust' | 'TypeScript' }

export interface PcPreviewTarget {
  webContentsId: number
  documentId: string
  env: Settings['env']
  userId: string
  tenantId: string
}

export interface PreviewQrResult {
  /** lark:// deep link encoded in the QR. */
  schema: string
  /** Short links retain the 240px canvas. Empty when only the exact links are available. */
  dataUrl: string
  error?: 'capacity' | 'render'
  modules?: number
  qrSource?: 'Rust' | 'TypeScript'
  /** Same interface snapshot used to select the deep link destination. */
  addresses: string[]
  adapters: { name: string; kind: LanKind }[]
  /** Warnings shown under the QR, e.g. "localhost is not reachable from a phone". */
  warnings: string[]
}

export interface GuestEmulationRequest {
  /** webContents id of the <webview> (from `webview.getWebContentsId()`). */
  webContentsId: number
  deviceId: string
  /**
   * CSS size of the <webview> element (device size minus status/navigation bars). Passed as an
   * explicit CDP viewport override so `innerWidth/innerHeight` are correct from the first script.
   */
  viewport?: { width: number; height: number }
  /** Reload the current document after CDP emulation is fully applied. */
  reload?: boolean
  /** Adaptive PC ResizeObserver update; it must not supersede an explicit device command. */
  background?: boolean
  /** Correlates an MCP command with its exact device operation; omitted for normal UI updates. */
  requestId?: string
}

export interface JsapiBackendRequest {
  documentId?: string
  method: string
  params: Record<string, unknown>
  url: string
}

export interface JsapiBackendResponse {
  /** Inspector only. Never included in data sent to the webview. */
  authStop?: AuthStop
  authNetwork?: AuthNetwork
  fileIssue?: FileIssue
  previewIssue?: PreviewIssue
  ok: boolean
  data: Record<string, unknown>
}

/**
 * What `/authen/v1/get_auth_info_inner` returns when the user has to confirm the scopes.
 * Mirrors the fields the official passport `AuthzModal` renders (app_info / suite_info /
 * current_user.scope_list); the shell shows the same dialog and reports the decision back.
 */
export interface AccessConsentInfo {
  appName: string
  appIconUrl: string
  suiteIconUrl: string
  userName: string
  tenantIconUrl: string
  scopes: { name: string; desc: string }[]
}

export interface AccessConsentPrompt {
  id: string
  expiresAt: number
  /** HTTP(S) origin from the current guest, never the full redirect URL. */
  origin?: string
  info: AccessConsentInfo
}

export type AccessConsentClosedReason = 'timeout' | 'superseded' | 'cancelled' | 'closed'

export interface AccessConsentClosed {
  id: string
  reason: AccessConsentClosedReason
}

export interface JsapiLogEntry {
  /** Oversized or non-JSON diagnostic payload. The page still received the original. */
  payloadOmitted?: true
  ts: number
  method: string
  params: unknown
  /** null while pending (subscriptions). */
  ok: boolean | null
  result?: unknown
  handler: 'main' | 'shell' | 'mock'
}

/** A queued destination is not the guest's current site. */
/** Remember only at dispatch, unless cleared since submission. */
export type HistoryIntent = { since?: number }
export type StartupLink = {
  revision: number
  url: string | null
  history?: HistoryIntent | undefined
}
export type WaitingNavigation = { id: number; order: number; url: string | null }
export type StartupStage = 'session' | 'network' | 'workspace'

/** request channel → [args, result] */
export interface IpcRequests {
  'app:getInfo': [[], AppInfo]
  'app:startup': [[], { stage: StartupStage; lang: ResolvedLanguage; dark: boolean }]
  'app:shortcutContext': [[import('./shortcuts').ShortcutContext], void]
  'app:openExternal': [[url: string], void]
  'app:openLogFolder': [[], void]
  'app:relaunch': [[expectedStage?: StartupStage | 'settings'], void]
  'app:copyText': [[text: string], void]

  'settings:get': [[], Settings]
  'settings:openFolder': [[], void]
  'settings:checkFile': [[], SettingsCheck]
  'settings:set': [[patch: Partial<Pick<Settings, WritableSettingKey>>], Settings]
  'url:inspect': [[input: string], AddressInspection & { history?: HistoryIntent }]
  'url:normalize': [[input: string], string | null]
  'settings:pushHistory': [[url: string, history?: HistoryIntent], string[]]
  'settings:clearHistory': [[], string[]]
  'settings:editAddress': [[edit: AddressEdit], AddressResult]

  'theme:resolve': [[], { mode: ThemeMode; dark: boolean }]

  'devices:list': [[], DeviceSpec[]]
  'devices:searchIndex': [[], DeviceSearchRow[]]
  'toolbar:plan': [[], { source: 'Rust' | 'TypeScript'; plan: ToolbarPlan }]
  'devices:fitSteps': [[], FitSteps]
  'devices:profiles': [[], readonly DeviceProfile[]]
  'devices:fitZoom': [[canvas: FitCanvas], void]
  'devices:systemInfo': [[], SimulatorSystemInfo]

  'guest:attach': [[webContentsId: number], void | 'proxy-unavailable']
  'guest:startupLink': [[webContentsId?: number], StartupLink]
  'guest:ready': [[webContentsId: number], void]
  'guest:cancelNavigation': [[webContentsId: number, order: number], void]
  'guest:loadPage': [
    [webContentsId: number, url: string, history?: HistoryIntent],
    'loaded' | 'aborted' | 'failed'
  ]
  'guest:deviceSwitch': [
    [id: number, generation: number, phase: 'begin' | 'applied' | 'failed'],
    void
  ]
  'guest:setDevice': [[req: GuestEmulationRequest], void]
  'guest:orientation': [[id: number, command: OrientationCommand], Display]
  'guest:visibility': [[id: number, documentId: string, hidden: boolean], boolean]
  'guest:deviceCommandFailed': [
    [req: { deviceId: string; requestId: string; message: string }],
    void
  ]
  'guest:siteData': [[id: number, documentId: string], SiteData | null]
  'storage:request': [
    [id: number, documentId: string, owner: string, command: StorageCommand],
    StorageResponse
  ]
  'storage:close': [[owner: string, painted?: boolean], void]
  'guest:clearCache': [
    [webContentsId: number, selection: CacheSelection, documentId?: string | null],
    'cleared' | 'changed' | 'interrupted' | 'reloadFailed'
  ]
  /**
   * DevTools are hosted in a main-process WebContentsView overlaid on the shell at `bounds`
   * (CSS px relative to the window content). `setDevToolsWebContents` into a <webview> is
   * broken upstream (electron#15874/#17168), hence the overlay approach.
   */
  'guest:openDevTools': [
    [req: { guestWebContentsId: number; bounds: Rect; inactive?: boolean; retry?: boolean }],
    void
  ]
  'guest:setDevToolsBounds': [[req: { bounds: Rect; visible: boolean; inactive?: boolean }], void]
  'guest:devToolsWindow': [[request: { id: number; action: 'detach' | 'dock' | 'focus' }], boolean]
  'guest:closeDevTools': [[], void]
  /**
   * PNG data URL of the DevTools overlay (null when unavailable). The renderer paints it into
   * the placeholder before hiding the overlay so popovers/modals can sit above DevTools
   * without the panel visibly disappearing.
   */
  'guest:snapshotDevTools': [[], string | null]
  /** Simulator / DevTools sash geometry in window-content CSS px. */
  'split:setLayout': [[layout: IdeSplitLayout], void]
  'split:pointer': [[req: { type: SplitPointer }], void]

  'account:getState': [[], AccountState]
  'account:login': [[], LoginResult]
  'account:cancelLogin': [[], void]
  'account:retryRestore': [[], RestoreResult]
  'account:retrySave': [[], SaveRetryResult]
  'account:retrySync': [[], void]
  'account:logout': [[], AccountState]
  'account:refreshTenants': [[], 'ignored' | 'updated' | 'partial']
  'account:switchTenant': [[tenantUserId: string], AccountState]
  /**
   * Official `#mode=account` hash protocol: adopt the guest partition's own passport
   * session (set by a page-level login) as the tool account. Fails when the guest
   * partition holds no session cookies.
   */
  'account:adoptGuestSession': [[], AccountState]
  /** Official `#mode=debug` hash protocol: prefer the page-login identity for guest injection. */
  'guest:enableDebugIdentity': [[], Settings]

  'preview:mobileQr': [
    [req: { url: string; appId?: string; useLanIp?: boolean; preferredLanIp?: string }],
    PreviewQrResult
  ]
  'preview:checkLan': [[req: PreviewLanTarget], PreviewLanResult]
  'preview:pushPc': [
    [req: { url: string; appId?: string; target: PcPreviewTarget }],
    PcPreviewResult
  ]

  'jsapi:catalog': [[], MethodCatalog]
  'jsapi:routes': [[], JsapiRoutes]
  'jsapi:locationUpdates': [[], UpdatePolicy]
  'devices:compass': [[], CompassProfile]
  'devices:accelerometer': [[], AccelerometerProfile]
  'devices:backlight': [[], BacklightProfile]
  'jsapi:feedback': [[], FeedbackPolicy]
  'image:load': [[req: { id: string; input: string | Uint8Array; save: boolean }], PreviewContent]
  'image:clear': [[id: string], void]
  'image:save': [[id: string], PreviewSave]
  'scan:decode': [[id: number, documentId: string, frame: ScanFrame], ScanCode | null]
  'permissions:read': [[id: number, documentId: string], SitePermissions | null]
  'files:inspect': [[id: number, documentId: string], VirtualFiles | null]
  'files:remove': [[id: number, documentId: string, token: string], FileRemoval]
  'permissions:change': [
    [id: number, documentId: string, change: PermissionChange],
    SitePermissions | null
  ]
  'capture:page': [[request: CaptureRequest], CaptureResult]
  'capture:clear': [[id: string], void]
  'capture:copy': [[id: string], boolean]
  'capture:save': [[id: string], PreviewSave]
  'jsapi:mockPlan': [[], MockRoute[]]
  'jsapi:mockTargets': [[], MockTargets]
  'jsapi:mockBatch': [[batch: MockBatch], BatchReport]
  'jsapi:mockEditPlan': [[edit: MockEdit], MockEditPlan & { source: 'Rust' | 'TypeScript' }]
  'jsapi:analyze': [[calls: TraceObservation[]], TraceReport]
  'jsapi:summary': [[calls: CallSample[]], CallSummary]
  'jsapi:exitPlan': [[options: ExitRequest], ExitReport]
  'proxy:inspect': [[scope: 'status' | 'guest' | 'all'], ProxyInspection | null]
  'proxy:resolve': [[], { origin: string; routes: string[] } | null]
  'network:connectivity': [[], Connectivity]
  'network:limitPresets': [[], LimitPresets]
  'network:loadIssue': [[code: string], NetworkIssue | null]
  'network:timing': [[id: number, documentId: string], PageTiming | null]
  'sockets:start': [[id: number, documentId: string, text: boolean], boolean]
  'sockets:stop': [[], void]
  'sockets:clear': [[], void]
  'sockets:read': [[since?: number, filter?: SocketFilter], SocketSnapshot | null]
  'sockets:preview': [[id: number], SocketPreview | null]
  'network:read': [[], NetworkReport]
  'network:record': [[id: number, at: number], NetworkEntry | null]
  'network:watch': [[cursor?: NetworkCursor], NetworkRefresh | null]
  'network:poll': [
    [since?: number],
    { revision: number; report: NetworkReport; baseline?: NetworkBaseline } | null
  ]
  'network:origins': [[groups: OriginSample[][]], OriginReport]
  'activity:timeline': [[events: ActivitySample[]], ActivityReport]
  'activity:summary': [[input: ActivitySelection], ActivitySummaryReport]
  'network:selection': [[rows: OriginSample[]], SelectionReport]
  'network:mark': [[], NetworkBaseline | null]
  'network:unmark': [[id: number], boolean]
  'network:compare': [[id: number], NetworkComparison | null]
  'location:status': [[], LocationStatus]
  'console:status': [[], ConsoleStatus]
  'console:read': [[], ConsoleReport | null]
  'console:record': [[id: number, at: number], ConsoleLine | null]
  'console:changes': [[cursor?: ConsoleCursor], ConsoleChanges | null]
  'console:clear': [[], void]
  'network:clear': [[], void]
  'network:setProfile': [[id: number, profile: NetworkProfile | CustomNetwork], boolean]
  'network:cancelPending': [[id: number, request: number], boolean]
  'jsapi:backend': [[req: JsapiBackendRequest], JsapiBackendResponse]
  'jsapi:closePreview': [[], void]
  /** Answer to a `jsapi:consent` prompt; unknown/expired ids are ignored. */
  'jsapi:consentDecision': [[req: { id: string; accept: boolean }], void]
  /** Guest navigated: refuse any requestAccess dialog still waiting in main. */
  'jsapi:cancelPending': [[documentId?: string | undefined], void]
  /** Renderer reports every JSAPI call (any handler kind) for the MCP `get_jsapi_log` tool. */
  'jsapi:log': [[entry: JsapiLogEntry | JsapiLogEntry[], revision: number], void]
  'jsapi:logRevision': [[], number]
  'jsapi:clearLog': [[], void]

  'update:check': [[], UpdateState]
  'update:download': [[], UpdateState]
  'update:install': [[], void]
  'update:skip': [[], UpdateState]
  'update:getState': [[], UpdateState]

  'mcp:getStatus': [[], { running: boolean; url: string | null; error?: string }]
}

export type IpcRequestChannel = keyof IpcRequests
export type IpcArgs<C extends IpcRequestChannel> = IpcRequests[C][0]
export type IpcResult<C extends IpcRequestChannel> = IpcRequests[C][1]

/** event channel → payload */
export interface IpcEvents {
  'sockets:recording': boolean
  'network:cleared': undefined
  'console:changed': ConsoleStatus
  'network:preparation': NetworkPreparation
  'network:changed': NetworkProfileChange
  'location:changed': LocationStatus
  'proxy:changing': void
  'app:startupStage': StartupStage
  'settings:changed': Settings
  'settings:conflict': void
  'theme:changed': { mode: ThemeMode; dark: boolean }
  'account:changed': AccountState
  'update:state': UpdateState
  /** Menu / MCP driven commands the renderer must execute. */
  'shell:command': ShellCommand
  'guest:navigationWaiting': WaitingNavigation
  'settings:historyFailed': void
  'guest:titleChanged': { title: string }
  'jsapi:logCleared': number
  'guest:identityChanged': void
  'storage:expired': void
  'guest:devToolsFrontend': { id: number; phase: 'loading' | 'connecting' | 'ready' | 'lost' }
  'guest:devToolsPlacement': { id: number; detached: boolean }
  'permissions:changed': void
  'files:changed': 'contents' | 'expired'
  'capture:expired': string
  'jsapi:mockTargetsChanged': MockTargets
  'devices:changed': readonly DeviceProfile[]
  'guest:display': Display
  /** requestAccess needs the user to confirm scopes: show the consent dialog. */
  'jsapi:consent': AccessConsentPrompt
  /** Main settled a prompt the renderer did not decide (timeout, navigate, newer ask). */
  'jsapi:consentClosed': AccessConsentClosed
  /** Live sash drag from the native 10px strip. */
  'split:changed': { width: number; dragging: boolean; failed?: true }
}
export type IpcEventChannel = keyof IpcEvents

export type CaptureRequest = {
  id: string
  guestId: number
  documentId: string
  mode: 'viewport' | 'full'
}

export type CaptureResult =
  | { status: 'failed' | 'large' | 'changed' }
  | {
      status: 'ready'
      src: string
      width: number
      height: number
      bytes: number
      source: 'Rust' | 'TypeScript'
    }

export type ShellCommand =
  | { type: 'findInPage'; action: 'open' | 'next' | 'previous' }
  | { type: 'quickActions' }
  | { type: 'capture' }
  | { type: 'reload'; ignoreCache?: boolean }
  | { type: 'history'; direction: 'back' | 'forward' }
  | { type: 'startupLink'; link: StartupLink }
  | { type: 'navigate'; url: string; history?: HistoryIntent }
  | { type: 'toggleDevTools'; show?: boolean }
  | { type: 'selectDevTools' }
  | { type: 'setDevice'; deviceId: string; requestId?: string }
  | { type: 'setZoom'; zoom: number }
  | { type: 'setAutoFit'; enabled: boolean }
  | { type: 'clearCache' }
  | { type: 'openPreview' }
  | { type: 'openSettings' }
  | { type: 'openAbout' }
  | { type: 'focusUrlBar' }
  | { type: 'bookmark' }
  | { type: 'showUpdateDialog' }
