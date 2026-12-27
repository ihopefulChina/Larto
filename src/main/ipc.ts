import { normalizeCustomDevices } from '@shared/custom-devices'
import { loadCustomProfiles } from './device-profiles'
import { normalizeShortcutOverrides, shortcutPlatform } from '@shared/shortcuts'
import { setShortcutContext } from './shortcuts'
import { normalizeToolbar } from '@shared/toolbar'
import { loadToolbarPlan } from './window-sizes'
import type { FitSteps } from '@shared/auto-fit'
import type { DeviceSearchRow } from '@shared/device-search'
import type { Connectivity, LimitPresets } from '@shared/network'
import type { BacklightProfile } from '@shared/backlight'
import type { AccelerometerProfile } from '@shared/accelerometer'
import type { CompassProfile } from '@shared/compass'
import { isDeepStrictEqual } from 'node:util'
import { app, clipboard, ipcMain, session, shell, type IpcMainInvokeEvent } from 'electron'
import {
  GUEST_PARTITION,
  IMAGE_PARTITION,
  REMOTE_DEBUGGING_PORT,
  URL_SCHEME
} from '@shared/constants'
import { imageUrl } from '@shared/image-preview'
import { translate } from '@shared/i18n'
import { decodeScan } from './scan'
import { ClearFailure, storageUsage } from './site-data'
import { STORAGE_AUTHORIZE, STORAGE_REPLY, type GuestStorageReply } from '@shared/web-storage'
import { storageAccess } from './web-storage'
import { analyzeActivity, readActivitySummary } from './activity'
import { readCallSummary } from './jsapi-summary'
import { analyzeOrigins, analyzeSelection } from './network-origins'
import { isPrivateDiagnosticHost, navigationIssue } from './network-log'
import { pageTiming } from './page-timing'
import { PageCapture } from './page-capture'
import { guestHashMode } from '@shared/url'
import type { AppInfo, IpcArgs, IpcRequestChannel, IpcResult, StartupStage } from '@shared/ipc'
import { GUEST_MOCK_SNAPSHOT, type GuestStartupSnapshot } from '@shared/ipc'
import {
  JSAPI_CHANNEL,
  JSAPI_FILE_METHODS,
  inactiveFileResult,
  type HostToGuest,
  type JsapiMockSync,
  mockSnapshotForPage,
  type MockTargets,
  type JsapiRoutes
} from '@shared/jsapi'
import {
  isMockOrigin,
  parseMockRules,
  validMockFilters,
  planMockRoutes,
  type MockRoute,
  type MockRule
} from '@shared/mock-rules'
import { WritableSettingKeys, type ResolvedLanguage, type Settings } from '@shared/settings'
import { LoginCancelledError, type AccountService } from './account'
import { loginIssue } from './login-issue'
import { devToolsDock } from './devtools-dock'
import { guestManager } from './guest'
import { systemInfo, type SystemInfoTable } from './system-info'
import { GuestFiles } from './guest-files'
import { fileScope } from './file-storage'
import { permissionOrigin } from './permissions'
import { findPassportCookies } from './guest-passport'
import { ImagePreviewService, type ImageFormats } from './image-preview'
import { handleJsapiBackend } from './jsapi-backend'
import { WebPreview } from './web-preview'
import {
  loadMethodCatalog,
  loadMockPlan,
  readJsapiReport,
  readExitPlan,
  readMockBatch,
  readMockEditPlan
} from './jsapi-routes'
import type { UpdatePolicy } from '@shared/location'
import type { FeedbackPolicy } from '@shared/feedback'
import { getLogDir } from './logger'
import type { McpService } from './mcp'
import { inspectNavigationAddress, resolveNavigationUrl } from './navigation'
import { checkPreviewLan, previewChecker } from './preview-check'
import { buildMobilePreviewQr, matchesPcTarget, pushPcPreviewAndOpen } from './preview'
import type { SettingsStore } from './store'
import { ProxySettingsSchema } from './settings-schema'
import { inspectProxy, type ProxyPolicy } from './proxy'
import { resolveTheme } from './theme'
import type { UpdaterService } from './updater'
import { consentBroker } from './consent'
import { IdeSplitController } from './ide-split-drag'
import { getMainWindow, isCurrentShellUrl, sendToRenderer } from './window'
import { RustSidecarClient } from './rust-sidecar'

export interface IpcDeps {
  shortcuts: AppInfo['shortcuts']
  settings: SettingsStore
  deviceSearch: DeviceSearchRow[]
  fitSteps: Promise<FitSteps>
  jsapiRoutes: JsapiRoutes
  locationUpdates: UpdatePolicy
  compass: CompassProfile
  connectivity: Connectivity
  limitPresets: LimitPresets
  accelerometer: AccelerometerProfile
  backlight: BacklightProfile
  feedback: FeedbackPolicy
  systems: SystemInfoTable
  imageFormats: ImageFormats
  mockPlan: MockRoute[]
  fitWindow: () => void
  account: AccountService
  updater: UpdaterService
  mcp: McpService
  getLang: () => ResolvedLanguage
  /** Whether the CDP remote-debugging switch took effect for this run (needs restart). */
  remoteDebuggingActive: boolean
  sessionReady: Promise<void>
  startupReady: Promise<void>
  mcpReady: Promise<void>
  startupLink: (id?: number) => Promise<IpcResult<'guest:startupLink'>>
  waitForGuestNetwork: () => Promise<void>
  proxies: ProxyPolicy
  rustSidecar?: RustSidecarClient
}

type Handler<C extends IpcRequestChannel> = (
  event: IpcMainInvokeEvent,
  ...args: IpcArgs<C>
) => IpcResult<C> | Promise<IpcResult<C>>

/** Type-safe `ipcMain.handle` that only accepts calls from the shell window. */
function handle<C extends IpcRequestChannel>(channel: C, handler: Handler<C>): void {
  ipcMain.handle(channel, (event, ...args) => {
    const win = getMainWindow()
    if (
      !win ||
      event.sender !== win.webContents ||
      event.senderFrame !== win.webContents.mainFrame ||
      !isCurrentShellUrl(event.senderFrame.url)
    )
      throw new Error(`ipc ${channel}: unauthorised sender`)
    return handler(event, ...(args as IpcArgs<C>))
  })
}

export function getAppInfo(
  remoteDebugging: AppInfo['remoteDebugging']
): Omit<AppInfo, 'shortcuts'> {
  return {
    name: app.name,
    systemLocale: app.getLocale(),
    version: app.getVersion(),
    electron: process.versions.electron ?? '',
    chrome: process.versions.chrome ?? '',
    node: process.versions.node ?? '',
    platform: process.platform,
    arch: process.arch,
    rosetta:
      process.platform === 'darwin' &&
      process.arch === 'x64' &&
      app.runningUnderARM64Translation === true,
    isPackaged: app.isPackaged,
    userDataPath: app.getPath('userData'),
    logPath: getLogDir(),
    guestPartition: guestManager.partition,
    accountStorage: guestManager.partition === GUEST_PARTITION ? 'protected' : 'memoryOnly',
    remoteDebugging
  }
}

export function registerIpc(deps: IpcDeps): void {
  const preview = new WebPreview()
  let plan = deps.mockPlan
  const snapshot = (rules: MockRule[], revision: number): JsapiMockSync => ({
    kind: 'mocks',
    revision,
    ruleNumbers: plan.flatMap((route, i) => (route.kind === 'candidate' ? [i + 1] : [])),
    rules: rules.filter((_, i) => plan[i]?.kind === 'candidate')
  })
  let mocks = snapshot(deps.settings.get().mockRules, 0)
  const targets = (): MockTargets => ({
    revision: mocks.revision,
    ruleNumbers: mocks.ruleNumbers ?? []
  })
  // Page scripts run before the shell can reply to bridge-ready. Only return
  // cached candidates to the current guest's isolated main frame. No I/O here.
  ipcMain.on(GUEST_MOCK_SNAPSHOT, (event, documentId: unknown) => {
    const guest = guestManager.contents
    const trusted =
      guest &&
      !guest.isDestroyed() &&
      event.sender === guest &&
      guest.getType() === 'webview' &&
      event.senderFrame === guest.mainFrame
    if (trusted && typeof documentId === 'string') guestManager.registerDocument(documentId)
    event.returnValue = trusted
      ? ({
          ...mockSnapshotForPage(mocks, guest.mainFrame.url),
          offlineSimulation: guestManager.offlineSimulation
        } satisfies GuestStartupSnapshot)
      : null
  })
  // Publish the applied traffic bit before CDP changes navigator.onLine.
  // This is guest state, never an SDK notification or a shell invocation.
  guestManager.on('networkChanged', ({ id }) => {
    const guest = guestManager.contents
    if (!guest || guest.id !== id || guest.getType() !== 'webview') return
    try {
      guest.send(JSAPI_CHANNEL, {
        kind: 'offlineSimulation',
        enabled: guestManager.offlineSimulation
      } satisfies HostToGuest)
    } catch {
      // The next document reads its own snapshot if this frame is gone.
    }
  })
  const ideSplit = new IdeSplitController(deps.settings, () =>
    translate(deps.getLang(), 'toolbar.splitHint')
  )
  guestManager.on('attached', () => ideSplit.refreshHooks())
  devToolsDock.on('ready', () => ideSplit.refreshHooks())
  devToolsDock.on('frontend', (id, phase) =>
    sendToRenderer('guest:devToolsFrontend', { id, phase })
  )
  devToolsDock.on('placement', (id, detached) => {
    sendToRenderer('guest:devToolsPlacement', { id, detached })
  })
  handle('app:shortcutContext', ({ sender }, context) => setShortcutContext(sender, context))
  let stage: StartupStage = 'session'
  const advance = (next: StartupStage) => {
    stage = next
    sendToRenderer('app:startupStage', next)
  }
  void deps.sessionReady.then(
    () => advance('network'),
    () => {}
  )
  void deps.startupReady.then(
    () => advance('workspace'),
    () => {}
  )
  handle('app:startup', () => ({ stage, lang: deps.getLang(), dark: resolveTheme().dark }))
  handle('app:getInfo', async () => {
    await deps.startupReady
    return {
      ...getAppInfo({
        setting: deps.settings.get().remoteDebugging,
        active: deps.remoteDebuggingActive,
        port: REMOTE_DEBUGGING_PORT
      }),
      settingsMemoryOnly: deps.settings.memoryOnly,
      settingsIssue: deps.settings.issue,
      shortcuts: deps.shortcuts
    }
  })
  handle('app:openExternal', (_e, url) => {
    if (/^(https?|mailto|lark):/i.test(url)) return shell.openExternal(url)
    throw new Error('blocked url scheme')
  })
  handle('app:openLogFolder', async () => {
    // Electron also reports failures as a resolved, path-bearing string.
    const failure = await shell.openPath(getLogDir()).catch(() => 'unavailable')
    if (failure) throw new Error('could not open log folder')
  })
  let restarting = false
  handle('app:relaunch', (_event, expectedStage) => {
    // A delayed confirmation must not quit an already recovered workspace.
    if (restarting) return
    const recovery = expectedStage === 'settings'
    if (recovery) {
      if (!deps.settings.canRestart()) throw new Error('settings check expired')
    } else if (expectedStage !== undefined && (expectedStage !== stage || guestManager.contents))
      return
    restarting = true
    try {
      if (recovery)
        app.relaunch({
          args: process.argv
            .slice(1)
            .filter((arg) => !arg.toLowerCase().startsWith(URL_SCHEME + ':'))
        })
      else app.relaunch()
    } catch {
      restarting = false
      throw new Error('could not restart')
    }
    app.quit()
  })
  handle('app:copyText', (_e, text) => clipboard.writeText(text))

  handle('settings:get', () => deps.settings.get())
  handle('settings:checkFile', () => {
    if (!deps.settings.memoryOnly) throw new Error('No settings recovery in progress')
    return deps.settings.checkFile()
  })
  handle('settings:openFolder', async () => {
    if (!deps.settings.memoryOnly) throw new Error('No settings recovery in progress')
    const failure = await shell.openPath(app.getPath('userData')).catch(() => 'unavailable')
    if (failure) throw new Error('Could not open settings folder')
  })
  handle('settings:set', async (_e, patch) => {
    // The proxy may contain a pasted credential. Reject before any RPC, log or write.
    if (Object.hasOwn(patch, 'proxy')) {
      const result = ProxySettingsSchema.safeParse(patch.proxy)
      if (!result.success) throw new Error('invalid proxy settings')
      patch = { ...patch, proxy: result.data }
    }
    if (Object.hasOwn(patch, 'toolbar'))
      patch = { ...patch, toolbar: normalizeToolbar(patch.toolbar) }
    const before = deps.settings.get()
    if (Object.hasOwn(patch, 'shortcutOverrides')) {
      const changes = normalizeShortcutOverrides(patch.shortcutOverrides)
      const platform = shortcutPlatform(process.platform)
      const expected = { ...before.shortcutOverrides }
      if (changes[platform]) expected[platform] = changes[platform]
      else delete expected[platform]
      if (!isDeepStrictEqual(expected, patch.shortcutOverrides))
        throw new Error('Invalid shortcut preferences')
    }
    if (
      Array.isArray(patch.mockRules) &&
      patch.mockRules.some(
        (rule) => rule && Object.hasOwn(rule, 'origin') && !isMockOrigin(rule.origin)
      )
    )
      throw new Error('Invalid mock rule origin')
    if (
      Array.isArray(patch.mockRules) &&
      patch.mockRules.some((rule) => !validMockFilters(rule?.paramRules))
    )
      throw new Error('Invalid mock conditions')
    const rules = patch.mockRules === undefined ? undefined : parseMockRules(patch.mockRules)
    // Normalize only changed preferences. Rust JSON maps sort keys, whereas
    // Object.keys() in the guest observes the order in a rule's response.
    const preferences = Object.fromEntries(
      WritableSettingKeys.filter((key) => key !== 'mockRules' && Object.hasOwn(patch, key)).map(
        (key) => [key, patch[key]]
      )
    )
    if (
      Object.hasOwn(patch, 'customDevices') &&
      !isDeepStrictEqual(normalizeCustomDevices(patch.customDevices), patch.customDevices)
    )
      throw new Error('invalid custom simulator devices')
    const [normalized, prepared, custom] = await Promise.all([
      Object.keys(preferences).length
        ? deps.rustSidecar?.tryRequest<Settings>('settings.normalize', {
            settings: preferences
          })
        : undefined,
      rules && loadMockPlan(rules, deps.rustSidecar),
      patch.customDevices && loadCustomProfiles(patch.customDevices, deps.rustSidecar)
    ])
    // Do not replay a full pre-RPC snapshot over a concurrent menu or MCP update.
    let current = deps.settings.get()
    const save = () => {
      current = deps.settings.get()
      if (
        patch.shortcutOverrides &&
        !isDeepStrictEqual(current.shortcutOverrides, before.shortcutOverrides)
      )
        throw new Error('Shortcut preferences changed during save')
      if (rules && JSON.stringify(current.mockRules) !== JSON.stringify(before.mockRules))
        throw new Error('Mock rules changed during save')
      const target = patch.deviceId ?? current.deviceId
      const records = patch.customDevices ?? current.customDevices
      if (
        (patch.deviceId !== undefined || custom) &&
        !records.some((r) => r.id === target) &&
        !guestManager.deviceProfiles.some((p) => !p.device.baseId && p.device.id === target)
      )
        throw new Error('unknown simulator device')
      if (
        custom &&
        (!isDeepStrictEqual(current.customDevices, before.customDevices) ||
          current.deviceId !== before.deviceId)
      )
        throw new Error('device selection changed during save')
      // Install the checked profiles before the synchronous settings event publishes them.
      const previous = custom && guestManager.deviceProfiles.filter((p) => p.device.baseId)
      if (custom) guestManager.replaceCustomProfiles(custom.profiles)
      try {
        return deps.settings.patchWritable(
          normalized &&
            current === before &&
            (!custom || isDeepStrictEqual(normalized.customDevices, patch.customDevices)) &&
            (patch.deviceId === undefined || normalized.deviceId === patch.deviceId) &&
            (patch.toolbar === undefined || isDeepStrictEqual(normalized.toolbar, patch.toolbar)) &&
            (patch.shortcutOverrides === undefined ||
              isDeepStrictEqual(normalized.shortcutOverrides, patch.shortcutOverrides)) &&
            (patch.proxy === undefined || isDeepStrictEqual(normalized.proxy, patch.proxy)) &&
            (patch.startupPanel === undefined || normalized.startupPanel === patch.startupPanel) &&
            (patch.reopenLastUrl === undefined ||
              normalized.reopenLastUrl === patch.reopenLastUrl) &&
            (patch.simulateLocationUpdates === undefined ||
              normalized.simulateLocationUpdates === patch.simulateLocationUpdates) &&
            (patch.syncBrowserLocation === undefined ||
              normalized.syncBrowserLocation === patch.syncBrowserLocation) &&
            (patch.mockLocation === undefined ||
              isDeepStrictEqual(normalized.mockLocation, patch.mockLocation))
            ? {
                ...patch,
                ...Object.fromEntries(
                  Object.entries(normalized).filter(([key]) => Object.hasOwn(preferences, key))
                )
              }
            : patch
        )
      } catch (error) {
        if (previous) guestManager.replaceCustomProfiles(previous)
        throw error
      }
    }
    const commitProxy = async (proxy: Settings['proxy']) => {
      await deps.startupReady
      const pending = deps.proxies.change(proxy, save)
      sendToRenderer('proxy:changing', undefined)
      return pending
    }
    const saved = patch.proxy ? await commitProxy(patch.proxy) : save()
    if (patch.proxy || saved.deviceId !== current.deviceId) preview.close()
    if (prepared && JSON.stringify(current.mockRules) !== JSON.stringify(saved.mockRules)) {
      plan = isDeepStrictEqual(rules, saved.mockRules)
        ? prepared.plan
        : planMockRoutes(saved.mockRules)
      mocks = snapshot(saved.mockRules, mocks.revision + 1)
      sendToRenderer('jsapi:mockTargetsChanged', targets())
      const guest = guestManager.contents
      if (guest && !guest.isDestroyed() && guest.getType() === 'webview') {
        try {
          guest.send(JSAPI_CHANNEL, mockSnapshotForPage(mocks, guest.mainFrame.url))
        } catch {
          // A frame may disappear during navigation. Its successor will read the
          // committed snapshot at preload, and the settings write already succeeded.
        }
      }
    }
    if (saved.env !== current.env) await guestManager.waitForCookieSync()
    if (saved.language !== current.language) await guestManager.languageReady
    if ('mockLocation' in patch || 'syncBrowserLocation' in patch) await guestManager.locationReady
    return saved
  })
  handle('url:inspect', async (_e, input) => {
    const since = deps.settings.historyRevision
    const inspected = await inspectNavigationAddress(input, deps.rustSidecar)
    return 'url' in inspected ? { ...inspected, history: { since } } : inspected
  })
  handle('url:normalize', (_e, input) => resolveNavigationUrl('address', input, deps.rustSidecar))
  handle('settings:pushHistory', (_e, url, history) =>
    deps.settings.updateHistory(url, history?.since)
  )
  handle('settings:clearHistory', () => deps.settings.updateHistory(null))
  handle('settings:editAddress', (_e, edit) => deps.settings.editAddress(edit))

  handle('theme:resolve', () => resolveTheme())
  handle('devices:list', () => guestManager.deviceProfiles.map((p) => p.device))
  handle('devices:searchIndex', () => deps.deviceSearch)
  handle('toolbar:plan', () => loadToolbarPlan(deps.settings.get().toolbar, deps.rustSidecar))
  handle('devices:fitSteps', () => deps.fitSteps)
  handle('devices:profiles', () => guestManager.deviceProfiles)
  handle('devices:fitZoom', (_e, canvas) => {
    const d = guestManager.currentDisplay
    if (canvas.deviceId !== d.deviceId) return
    // The fit RPC uses the natural portrait preset. Rotate the available box
    // instead to keep both the native and fallback math identical.
    return deps.settings.fitZoom(
      d.landscape ? { ...canvas, width: canvas.height, height: canvas.width } : canvas
    )
  })
  const getSystemInfo = () =>
    systemInfo(
      deps.systems,
      guestManager.currentDevice,
      guestManager.currentViewport,
      deps.getLang(),
      deps.settings.get().env,
      guestManager.currentDisplay
    )
  handle('devices:systemInfo', getSystemInfo)

  handle('guest:attach', async (_e, id) => {
    await deps.startupReady
    const status = await deps.proxies.settled()
    if (!status.current() || !status.ready) return 'proxy-unavailable' as const
    return guestManager.attach(id)
  })
  handle('guest:startupLink', (event, id) => {
    if (id !== undefined && guestManager.contents?.hostWebContents !== event.sender)
      throw new Error('startup guest was replaced')
    return deps.startupLink(id)
  })
  handle('guest:ready', (_e, id) => guestManager.markRendererReady(id))
  guestManager.on('navigationWaiting', (status) =>
    sendToRenderer('guest:navigationWaiting', status)
  )
  handle('guest:cancelNavigation', (event, id, order) =>
    guestManager.cancelNavigation(event.sender, id, order)
  )
  handle('guest:loadPage', (event, id, url, history) => {
    const since = history?.since ?? deps.settings.historyRevision
    const record = history
      ? () =>
          deps.settings
            .updateHistory(url, since)
            .catch(() => sendToRenderer('settings:historyFailed', undefined))
      : undefined
    return guestManager.loadPage(event.sender, id, url, record)
  })
  handle('guest:orientation', (_e, id, command) => guestManager.setOrientation(id, command))
  handle('guest:visibility', (event, id, documentId, hidden) =>
    guestManager.setPageVisibility(event.sender, id, documentId, hidden)
  )
  handle('guest:deviceSwitch', (event, id, generation, phase) => {
    if (guestManager.contents?.hostWebContents === event.sender && Number.isSafeInteger(generation))
      guestManager.deviceSwitch(id, 'shell-' + generation, phase)
  })
  handle('guest:setDevice', async (_e, req) => {
    await guestManager.setDevice(req.webContentsId, req.deviceId, req.viewport, {
      reload: req.reload,
      background: req.background,
      requestId: req.requestId
    })
    // ResizeObserver / drag previews can fire every frame. They only change an existing PC
    // viewport and must not repeatedly query displays or animate the outer application window.
    if (!req.background) deps.fitWindow()
  })
  handle('guest:deviceCommandFailed', (_e, req) => guestManager.failDeviceRequest(req))
  handle('guest:siteData', async (event, id, documentId) => {
    const guest = guestManager.contents
    const current = () =>
      guestManager.isCurrentDocument(event.sender, id, documentId) && !guest?.isLoadingMainFrame()
    if (!guest || !current()) return null
    const origin = permissionOrigin(guest.getURL())
    if (!origin) return null
    const info = await storageUsage(guest, origin)
    return current() && permissionOrigin(guest.getURL()) === origin ? info : null
  })
  ipcMain.on(STORAGE_AUTHORIZE, (event, token: string) => {
    try {
      event.returnValue =
        event.sender === guestManager.contents &&
        event.senderFrame === event.sender.mainFrame &&
        storageAccess.authorize(event.sender, token)
    } catch {
      event.returnValue = false
    }
  })
  ipcMain.on(STORAGE_REPLY, (event, token: string, reply: GuestStorageReply) => {
    if (event.sender === guestManager.contents && event.senderFrame === event.sender.mainFrame)
      storageAccess.receive(event.sender, token, reply)
  })
  handle('storage:request', async (event, id, documentId, owner, command) => {
    const guest = guestManager.contents
    const origin = guest && permissionOrigin(guest.getURL())
    if (!guest || !origin || isPrivateDiagnosticHost(new URL(origin)))
      return { kind: 'error', reason: 'unavailable' }
    const current = () =>
      !guestManager.clearingSiteData &&
      guestManager.isCurrentDocument(event.sender, id, documentId) &&
      !guest.isLoadingMainFrame() &&
      permissionOrigin(guest.getURL()) === origin
    try {
      return await storageAccess.request(
        { guest, origin, documentId, owner },
        command,
        current,
        deps.rustSidecar
      )
    } catch {
      return { kind: 'error', reason: 'unknown' }
    }
  })
  handle('storage:close', (_event, owner, painted) =>
    painted ? storageAccess.release(owner) : storageAccess.forget(owner)
  )
  const expireStorage = () => {
    storageAccess.forget()
    getMainWindow()?.webContents.send('storage:expired')
  }
  guestManager.on('documentEnded', expireStorage)
  guestManager.on('identityChanged', expireStorage)
  guestManager.on('clearingSite', expireStorage)
  handle('guest:clearCache', async (event, id, selection, documentId) => {
    if (
      (typeof selection === 'object' || documentId != null) &&
      (!documentId || !guestManager.isCurrentDocument(event.sender, id, documentId))
    )
      return 'changed'
    try {
      await guestManager.clearCache(id, selection, documentId)
      return 'cleared'
    } catch (error) {
      if (error instanceof ClearFailure) return error.reason
      throw error
    }
  })
  handle('jsapi:consentDecision', (_e, req) => consentBroker.decide(req.id, req.accept))
  handle('jsapi:cancelPending', (event, documentId) =>
    guestManager.closeDocument(event.sender, documentId)
  )
  handle('guest:openDevTools', (event, req) => {
    const guest = guestManager.contents
    if (!guest || guest.id !== req.guestWebContentsId || guest.hostWebContents !== event.sender)
      throw new Error('inactive guest')
    const win = getMainWindow()
    if (!win) throw new Error('no main window')
    const ready = devToolsDock.open(win, req.guestWebContentsId, req.bounds, req.retry === true)
    // A direct jump to a diagnostics tab should not cover it while CDP is starting.
    if (req.inactive) devToolsDock.setBounds(req.bounds, false, true)
    ideSplit.refreshHooks()
    setTimeout(() => ideSplit.refreshHooks(), 400)
    return ready
  })
  handle('split:setLayout', (_e, layout) => ideSplit.setLayout(layout))
  handle('split:pointer', (_e, req) => ideSplit.handleRendererPointer(req.type))
  handle('guest:setDevToolsBounds', (_e, req) => {
    devToolsDock.setBounds(req.bounds, req.visible, req.inactive)
    ideSplit.refreshHooks()
  })
  handle('guest:devToolsWindow', (_event, req) => {
    if (!req || req.id !== guestManager.contents?.id) return false
    return devToolsDock.move(req.id, req.action)
  })
  handle('guest:closeDevTools', () => devToolsDock.close())
  handle('guest:snapshotDevTools', async () => {
    if (devToolsDock.detached) return null
    try {
      const img = await devToolsDock.capture()
      return img && !img.isEmpty() ? img.toDataURL() : null
    } catch {
      return null
    }
  })

  handle('account:getState', async () => {
    await deps.startupReady
    return deps.account.getState()
  })
  handle('account:login', async () => {
    // A focus request can arrive just before the renderer receives the sign-in event.
    const state = deps.account.getState()
    if (state.status === 'signedIn') return state
    try {
      return await deps.account.login(deps.waitForGuestNetwork)
    } catch (err) {
      if (err instanceof LoginCancelledError) return deps.account.getState()
      const failed = deps.account.getState()
      const reason = await loginIssue(err, deps.rustSidecar)
      // A retry, environment change or a completed sign-in supersedes the diagnostic.
      if (deps.account.getState() !== failed) return deps.account.getState()
      return { status: 'failed', reason }
    }
  })
  handle('account:cancelLogin', () => deps.account.cancelLogin())
  handle('account:retryRestore', async () => {
    const result = deps.account.retryRestore()
    if (result === 'ignored') return result
    const refresh = result === 'restored' ? deps.account.restoredProfileRefresh() : undefined
    await guestManager.waitForCookieSync()
    if (refresh)
      void deps.proxies
        .afterRecovery()
        .then(refresh)
        .catch(() => undefined)
    return result
  })
  handle('account:retrySave', () => deps.account.retrySave())
  handle('account:retrySync', async () => {
    deps.account.retrySync()
    await guestManager.waitForCookieSync()
  })
  handle('account:logout', async () => {
    deps.account.logout()
    // The account change listener reports cleanup failures with a bounded
    // reason. Wait for that listener even when the file could not be cleared.
    await guestManager.waitForCookieSync()
    return deps.account.getState()
  })
  const waitForTenantNetwork = async () => {
    const state = deps.account.getState()
    await deps.waitForGuestNetwork()
    if (state !== deps.account.getState()) throw new Error('account changed')
  }
  handle('account:refreshTenants', async () => {
    await waitForTenantNetwork()
    return deps.account.refreshTenants()
  })
  handle('account:switchTenant', async (_e, userId) => {
    await waitForTenantNetwork()
    await deps.account.switchTenant(userId)
    await guestManager.waitForCookieSync()
    return deps.account.getState()
  })
  handle('account:adoptGuestSession', async () => {
    const guest = guestManager.contents
    const revision = consentBroker.revision
    const isCurrent = () =>
      !!guest &&
      guest === guestManager.contents &&
      !guest.isDestroyed() &&
      !guestManager.pageClosed &&
      guestHashMode(guest.getURL()) === 'account' &&
      revision === consentBroker.revision
    if (!isCurrent()) throw new Error('page no longer requests account adoption')
    const adopted = await deps.account.adoptSession(async () => {
      const env = deps.settings.get().env
      const jar = session.fromPartition(guestManager.partition).cookies
      const cookies = await jar.get({})
      const pair = findPassportCookies(cookies, env)
      if (!pair) throw new Error('no page login session to adopt')
      // Keep the exact originating scopes under account management for rotation and logout.
      const extra = pair.map((c) => ({
        name: c.name,
        value: '',
        domain: c.domain!,
        path: c.path || '/',
        secure: true,
        httpOnly: true,
        sameSite: c.sameSite
      }))
      return {
        session: pair[0].value,
        sessionList: pair[1].value.split('_').filter(Boolean),
        extra
      }
    }, isCurrent)
    await guestManager.waitForCookieSync()
    if (deps.account.getState() !== adopted) throw new Error('account adoption superseded')
    return adopted
  })
  handle('guest:enableDebugIdentity', () => {
    if (guestManager.pageClosed || guestHashMode(guestManager.contents?.getURL() ?? '') !== 'debug')
      throw new Error('page no longer requests debug identity')
    return deps.settings.patchWritable({ guestDebugIdentity: true })
  })

  handle('preview:mobileQr', (_e, req) => buildMobilePreviewQr(req, deps.rustSidecar))
  let lanCheckPending = false
  handle('preview:checkLan', async (event, req) => {
    if (lanCheckPending) return { state: 'busy' } as const
    const samePage = guestManager.previewGuard(req.url)
    const current = () =>
      samePage() && guestManager.isCurrentDocument(event.sender, req.webContentsId, req.documentId)
    lanCheckPending = true
    try {
      return await checkPreviewLan(req, current, deps.rustSidecar ? previewChecker : undefined)
    } finally {
      lanCheckPending = false
    }
  })
  let pcPreviewPending = false
  handle('preview:pushPc', async (event, req) => {
    if (pcPreviewPending) return { ok: false, reason: 'busy' } as const
    if (deps.account.getState().status !== 'signedIn')
      return { ok: false, reason: 'signedOut' } as const
    const samePage = guestManager.previewGuard(req.url)
    const current = () => {
      const state = deps.account.getState()
      if (
        state.status !== 'signedIn' ||
        !samePage() ||
        deps.settings.get().env !== state.account.env
      )
        return false
      const { env, user, tenant } = state.account
      return matchesPcTarget(
        req.target,
        { env, userId: user.id, tenantId: tenant.id },
        (id, documentId) => guestManager.isCurrentDocument(event.sender, id, documentId)
      )
    }
    pcPreviewPending = true
    try {
      return await pushPcPreviewAndOpen(deps, req, current)
    } finally {
      pcPreviewPending = false
    }
  })

  const profile = app.getPath('userData')
  const catalog =
    deps.rustSidecar && new RustSidecarClient({ dataDir: profile, mode: '--saved-files' })
  if (catalog) app.once('will-quit', () => void catalog.close())
  const files = new GuestFiles(
    profile,
    deps.imageFormats,
    () => {
      const guest = guestManager.contents
      const win = getMainWindow()
      if (!guest || guest.isDestroyed() || !win) return null
      const origin = permissionOrigin(guest.getURL())
      const { env, guestDebugIdentity } = deps.settings.get()
      const state = deps.account.getState()
      if (!origin || state.status === 'signingIn' || state.status === 'expired') return null
      const identity = guestDebugIdentity
        ? ['guest']
        : state.status === 'signedIn'
          ? [state.status, state.account.user.id, state.account.tenant.id]
          : [state.status]
      return {
        win,
        origin,
        scope: fileScope(origin, env, identity),
        memoryOnly: guestDebugIdentity || deps.settings.isolated,
        platform: guestManager.currentDevice.platform,
        lang: deps.getLang()
      }
    },
    deps.rustSidecar,
    catalog,
    (reason) => getMainWindow()?.webContents.send('files:changed', reason)
  )
  const fileDocument = (event: IpcMainInvokeEvent, id: number, documentId: string) => () =>
    guestManager.isCurrentDocument(event.sender, id, documentId) &&
    !guestManager.contents?.isLoadingMainFrame()
  handle('files:inspect', async (event, id, documentId) => {
    try {
      return await files.inspect(fileDocument(event, id, documentId))
    } catch {
      // OS diagnostics may include a real profile path.
      return null
    }
  })
  handle('files:remove', (event, id, documentId, token) =>
    files.removeInspected(token, fileDocument(event, id, documentId))
  )
  const images = new ImagePreviewService(deps.imageFormats, (path) => files.readForPreview(path))
  // Only anonymous image traffic uses this session. Recheck the URL at every CDN hop.
  session
    .fromPartition(IMAGE_PARTITION, { cache: false })
    .webRequest.onBeforeRequest(({ url }, done) => {
      done({ cancel: !/^https?:/.test(url) || !imageUrl(url, 'about:blank') })
    })
  handle('scan:decode', async (event, id, documentId, frame) => {
    if (!deps.rustSidecar || !guestManager.isCurrentDocument(event.sender, id, documentId))
      return null
    const result = await decodeScan(frame)
    return guestManager.isCurrentDocument(event.sender, id, documentId) ? result : null
  })
  handle('permissions:read', (event, id, documentId) =>
    guestManager.isCurrentDocument(event.sender, id, documentId)
      ? guestManager.permissions.snapshot(guestManager.contents!.getURL())
      : null
  )
  handle('permissions:change', (event, id, documentId, change) =>
    guestManager.isCurrentDocument(event.sender, id, documentId)
      ? guestManager.permissions.edit(guestManager.contents!.getURL(), change)
      : null
  )
  const capture = new PageCapture(deps.rustSidecar)
  handle('capture:page', (event, req) => capture.page(event.sender, req))
  handle('capture:clear', (_e, id) => capture.clear(id))
  handle('capture:save', (_e, id) =>
    capture.save(id, getMainWindow(), translate(deps.getLang(), 'capture.save'))
  )
  handle('capture:copy', (_e, id) => capture.copy(id))
  guestManager.on('documentEnded', (committed) => {
    preview.close()
    capture.expire()
    files.reset(committed)
    images.clear()
  })
  const clearJsapiLog = () => {
    const revision = deps.mcp.clearJsapiLog()
    getMainWindow()?.webContents.send('jsapi:logCleared', revision)
  }
  guestManager.on('identityChanged', () => {
    preview.close()
    clearJsapiLog()
    getMainWindow()?.webContents.send('guest:identityChanged')
    guestManager.permissions.clear()
    capture.expire()
    guestManager.clearConsole()
    guestManager.resetNetwork()
    files.identityChanged()
    images.clear()
  })
  guestManager.clearFiles = () => {
    clearJsapiLog()
    capture.expire()
    images.clear()
    if (deps.settings.isolated) {
      files.identityChanged()
      return Promise.resolve()
    }
    return files.clearAll()
  }
  handle('image:load', (_e, req) =>
    images.load(req.id, req.input, req.save, guestManager.currentDevice.platform)
  )
  handle('image:clear', (_e, id) => images.clear(id))
  handle('image:save', (_e, id) => images.save(id, getMainWindow()))
  let methodCatalog: ReturnType<typeof loadMethodCatalog> | undefined
  handle('jsapi:catalog', () => (methodCatalog ??= loadMethodCatalog(deps.rustSidecar)))
  handle('jsapi:routes', () => deps.jsapiRoutes)
  handle('jsapi:locationUpdates', () => deps.locationUpdates)
  handle('devices:compass', () => deps.compass)
  handle('devices:accelerometer', () => deps.accelerometer)
  handle('devices:backlight', () => deps.backlight)
  handle('jsapi:feedback', () => deps.feedback)
  handle('jsapi:mockPlan', () => plan)
  handle('jsapi:mockTargets', targets)
  handle('jsapi:mockBatch', (_event, batch) => readMockBatch(batch, deps.rustSidecar))
  handle('jsapi:mockEditPlan', (_e, edit) =>
    readMockEditPlan(deps.settings.get().mockRules, edit, deps.rustSidecar)
  )
  handle('jsapi:analyze', (_e, calls) => readJsapiReport(calls, deps.rustSidecar))
  handle('jsapi:summary', (_e, calls) => readCallSummary(calls, deps.rustSidecar))
  handle('jsapi:exitPlan', (_e, options) => readExitPlan(options, deps.rustSidecar))
  const inspectNetwork = async (scope: 'status' | 'guest' | 'all') => {
    if (scope !== 'status' && scope !== 'guest' && scope !== 'all') return null
    await deps.startupReady
    const policy = await deps.proxies.settled()
    if (!policy.current()) return null
    if (scope === 'status') return { ready: policy.ready, origin: null, routes: [] }
    const guest = guestManager.contents
    const url = guest && !guest.isDestroyed() ? guest.getURL() : ''
    const report = await inspectProxy(
      policy.ready,
      url,
      guestManager.partition,
      scope === 'all',
      deps.rustSidecar
    )
    if (
      !policy.current() ||
      guest !== guestManager.contents ||
      (guest && (guest.isDestroyed() || guest.getURL() !== url))
    )
      return null
    return report
  }
  handle('proxy:inspect', (_event, scope) => inspectNetwork(scope))
  handle('proxy:resolve', async () => {
    const result = await inspectNetwork('guest')
    const routes = result?.routes[0]
    return result?.ready && result.origin && routes ? { origin: result.origin, routes } : null
  })
  handle('network:connectivity', () => deps.connectivity)
  handle('network:limitPresets', () => deps.limitPresets)
  handle('network:loadIssue', (_e, code) => navigationIssue(code, null, deps.rustSidecar))
  handle('network:timing', (event, id, documentId) => {
    const guest = guestManager.contents
    if (!guest) return null
    return pageTiming(
      guest,
      () => guestManager.isCurrentDocument(event.sender, id, documentId),
      deps.rustSidecar
    )
  })
  handle('sockets:start', ({ sender }, id, documentId, text) =>
    guestManager.startSockets(sender, id, documentId, text)
  )
  handle('sockets:stop', () => guestManager.sockets.stop())
  handle('sockets:clear', () => guestManager.sockets.clear())
  handle('sockets:read', (_event, since, filter) =>
    guestManager.sockets.read(since, deps.rustSidecar, filter)
  )
  handle('sockets:preview', (_event, id) => guestManager.sockets.preview(id))
  handle('network:read', () => guestManager.network.read(deps.rustSidecar))
  handle('network:record', (_event, id, at) =>
    guestManager.network.record(id, at, deps.rustSidecar)
  )
  handle('network:watch', (_event, cursor) => guestManager.network.watch(cursor, deps.rustSidecar))
  handle('network:poll', (_event, since) => guestManager.network.poll(since, deps.rustSidecar))
  handle('location:status', () => guestManager.location.status)
  handle('network:origins', (_event, groups) => analyzeOrigins(groups, deps.rustSidecar))
  handle('activity:timeline', (_event, events) => analyzeActivity(events, deps.rustSidecar))
  handle('activity:summary', (_event, input) => readActivitySummary(input, deps.rustSidecar))
  handle('network:selection', (_event, rows) => analyzeSelection(rows, deps.rustSidecar))
  handle('network:mark', () => guestManager.network.setBaseline(deps.rustSidecar))
  handle('network:unmark', (_event, id) => guestManager.network.discardBaseline(id))
  handle('network:compare', (_event, id) => guestManager.network.compare(id, deps.rustSidecar))
  handle('network:clear', () => guestManager.network.clear())
  handle('console:status', () => guestManager.pageConsole.status())
  handle('console:read', () => guestManager.pageConsole.read(deps.rustSidecar))
  handle('console:record', (_event, id, at) => guestManager.pageConsole.record(id, at))
  handle('console:changes', (_event, cursor) =>
    guestManager.pageConsole.changes(cursor, deps.rustSidecar)
  )
  handle('console:clear', () => guestManager.clearConsole())
  handle('network:cancelPending', (event, id, request) =>
    guestManager.cancelNetworkChange(event.sender, id, request)
  )
  handle('network:setProfile', (event, id, profile) =>
    guestManager.setNetworkProfile(event.sender, id, profile, deps.rustSidecar)
  )
  handle('jsapi:closePreview', () => preview.close())
  handle('jsapi:backend', (event, req) => {
    if (req.method === 'openSchema')
      return preview.open(
        getMainWindow()!,
        req,
        deps.getLang(),
        deps.settings.get().proxy,
        deps.rustSidecar
      )
    const guestId = guestManager.contents?.id
    const current = () =>
      guestId !== undefined &&
      !!req.documentId &&
      guestManager.isCurrentDocument(event.sender, guestId, req.documentId)
    if (JSAPI_FILE_METHODS.has(req.method))
      return current() ? files.handle(req) : inactiveFileResult(req.method)
    return handleJsapiBackend(
      {
        account: deps.account,
        settings: deps.settings,
        getLang: deps.getLang,
        getSystemInfo,
        getGuestOrigin: () => permissionOrigin(guestManager.contents?.getURL() ?? '') ?? undefined,
        isCurrentDocument: current,
        requestGuestPermission: (permission) =>
          guestManager.requestPagePermission(event.sender, req.documentId, permission)
      },
      req
    )
  })
  handle('jsapi:logRevision', () => deps.mcp.jsapiLogRevision)
  handle('jsapi:clearLog', clearJsapiLog)
  handle('jsapi:log', (_e, entry, revision) => deps.mcp.recordJsapi(entry, revision))

  handle('update:check', () => deps.updater.check())
  handle('update:download', () => deps.updater.download())
  handle('update:install', () => deps.updater.install())
  handle('update:skip', () => deps.updater.skip())
  handle('update:getState', () => deps.updater.getState())

  handle('mcp:getStatus', async () => {
    await deps.mcpReady
    return deps.mcp.settledStatus()
  })
}
