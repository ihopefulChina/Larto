/**
 * Typed IPC contract between the shell renderer and the main process.
 *
 * - `IpcRequests`: request/response pairs (ipcRenderer.invoke / ipcMain.handle)
 * - `IpcEvents`:   main → renderer pushes (webContents.send / ipcRenderer.on)
 *
 * Add a new channel here first; `src/preload/shell.ts` and `src/main/ipc.ts` are
 * type-checked against this file so a missing handler is a compile error.
 */
import type { AccountState } from './account'
import type { DeviceProfile, DeviceSpec } from './devices'
import type { IdeSplitLayout } from './ide-split'
import type { Settings, ThemeMode, WritableSettingKey } from './settings'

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
  | { status: 'error'; message: string }

export interface AppInfo {
  name: string
  version: string
  electron: string
  chrome: string
  node: string
  platform: NodeJS.Platform
  arch: string
  isPackaged: boolean
  userDataPath: string
  logPath: string
  guestPartition: string
  accountStorage: 'protected' | 'memoryOnly'
  /** Remote-debugging (CDP) exposure: persisted preference vs active for this run. */
  remoteDebugging: { setting: boolean; active: boolean; port: number }
}

export interface PreviewQrResult {
  /** lark:// deep link encoded in the QR. */
  schema: string
  /** PNG data URL (240×240 canvas with 200×200 QR, official layout). */
  dataUrl: string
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
  method: string
  params: Record<string, unknown>
  url: string
}

export interface JsapiBackendResponse {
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
  info: AccessConsentInfo
}

export type AccessConsentClosedReason = 'timeout' | 'superseded' | 'cancelled' | 'closed'

export interface AccessConsentClosed {
  id: string
  reason: AccessConsentClosedReason
}

export interface JsapiLogEntry {
  ts: number
  method: string
  params: unknown
  /** null while pending (subscriptions). */
  ok: boolean | null
  result?: unknown
  handler: 'main' | 'shell' | 'mock'
}

/** request channel → [args, result] */
export interface IpcRequests {
  'app:getInfo': [[], AppInfo]
  'app:openExternal': [[url: string], void]
  'app:openLogFolder': [[], void]
  'app:relaunch': [[], void]
  'app:copyText': [[text: string], void]

  'settings:get': [[], Settings]
  'settings:set': [[patch: Partial<Pick<Settings, WritableSettingKey>>], Settings]
  'settings:pushHistory': [[url: string], string[]]
  'settings:clearHistory': [[], string[]]

  'theme:resolve': [[], { mode: ThemeMode; dark: boolean }]

  'devices:list': [[], DeviceSpec[]]
  'devices:profiles': [[], readonly DeviceProfile[]]

  'guest:attach': [[webContentsId: number], void]
  'guest:ready': [[webContentsId: number], void]
  'guest:setDevice': [[req: GuestEmulationRequest], void]
  'guest:deviceCommandFailed': [
    [req: { deviceId: string; requestId: string; message: string }],
    void
  ]
  'guest:clearCache': [[webContentsId: number], void]
  /**
   * DevTools are hosted in a main-process WebContentsView overlaid on the shell at `bounds`
   * (CSS px relative to the window content). `setDevToolsWebContents` into a <webview> is
   * broken upstream (electron#15874/#17168), hence the overlay approach.
   */
  'guest:openDevTools': [[req: { guestWebContentsId: number; bounds: Rect }], void]
  'guest:setDevToolsBounds': [[req: { bounds: Rect; visible: boolean }], void]
  'guest:closeDevTools': [[], void]
  /**
   * PNG data URL of the DevTools overlay (null when unavailable). The renderer paints it into
   * the placeholder before hiding the overlay so popovers/modals can sit above DevTools
   * without the panel visibly disappearing.
   */
  'guest:snapshotDevTools': [[], string | null]
  /** Simulator / DevTools sash geometry in window-content CSS px. */
  'split:setLayout': [[layout: IdeSplitLayout], void]
  'split:pointer': [[req: { type: 'down' | 'move' | 'up' }], void]

  'account:getState': [[], AccountState]
  'account:login': [[], AccountState]
  'account:logout': [[], AccountState]
  'account:switchTenant': [[tenantUserId: string], AccountState]
  /**
   * Official `#mode=account` hash protocol: adopt the guest partition's own passport
   * session (set by a page-level login) as the tool account. Fails when the guest
   * partition holds no session cookies.
   */
  'account:adoptGuestSession': [[], AccountState]
  /** Official `#mode=debug` hash protocol: prefer the page-login identity for guest injection. */
  'guest:enableDebugIdentity': [[], Settings]

  'preview:mobileQr': [[req: { url: string; appId?: string; useLanIp?: boolean }], PreviewQrResult]
  'preview:pushPc': [[req: { url: string; appId?: string }], { ok: boolean; message?: string }]

  'jsapi:backend': [[req: JsapiBackendRequest], JsapiBackendResponse]
  /** Answer to a `jsapi:consent` prompt; unknown/expired ids are ignored. */
  'jsapi:consentDecision': [[req: { id: string; accept: boolean }], void]
  /** Guest navigated: refuse any requestAccess dialog still waiting in main. */
  'jsapi:cancelPending': [[], void]
  /** Renderer reports every JSAPI call (any handler kind) for the MCP `get_jsapi_log` tool. */
  'jsapi:log': [[entry: JsapiLogEntry], void]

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
  'settings:changed': Settings
  'theme:changed': { mode: ThemeMode; dark: boolean }
  'account:changed': AccountState
  'update:state': UpdateState
  /** Menu / MCP driven commands the renderer must execute. */
  'shell:command': ShellCommand
  'guest:titleChanged': { title: string }
  /** requestAccess needs the user to confirm scopes: show the consent dialog. */
  'jsapi:consent': AccessConsentPrompt
  /** Main settled a prompt the renderer did not decide (timeout, navigate, newer ask). */
  'jsapi:consentClosed': AccessConsentClosed
  /** Live sash drag from the native 10px strip. */
  'split:changed': { width: number; dragging: boolean }
}
export type IpcEventChannel = keyof IpcEvents

export type ShellCommand =
  | { type: 'reload' }
  | { type: 'navigate'; url: string }
  | { type: 'toggleDevTools'; show?: boolean }
  | { type: 'setDevice'; deviceId: string; requestId?: string }
  | { type: 'setZoom'; zoom: number }
  | { type: 'clearCache' }
  | { type: 'openPreview' }
  | { type: 'openSettings' }
  | { type: 'openAbout' }
  | { type: 'focusUrlBar' }
  | { type: 'showUpdateDialog' }
