import { accountTransition } from './account-work'
import { isFitSteps } from '@shared/auto-fit'
import { isDeviceSearchIndex } from '@shared/device-search'
import { isConnectivity, isLimitPresets } from '@shared/network'
import { isBacklightProfile } from '@shared/backlight'
import { isAccelerometerProfile } from '@shared/accelerometer'
import { isCompassProfile } from '@shared/compass'
import { cpSync, existsSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { app, BrowserWindow, dialog, nativeImage, protocol } from 'electron'
import {
  APP_ID,
  APP_NAME,
  REMOTE_DEBUGGING_PORT,
  URL_SCHEME,
  buildMobilePreviewSchema
} from '@shared/constants'
import { loadLanguages, localLanguages } from './languages'
import type { PreviewQrResult, ShellCommand, StartupLink } from '@shared/ipc'
import type { ConsoleReport } from '@shared/page-console'
import { isJsapiRoutes } from '@shared/jsapi'
import { isMethodCatalog } from '@shared/jsapi-catalog'
import { planMockRoutes, planMockEdit } from '@shared/mock-rules'
import { DEFAULT_SETTINGS, type ResolvedLanguage, type Settings } from '@shared/settings'
import { AccountService } from './account'
import { AccountStorage, hasSecureAccountStorage, temporaryAccountStorage } from './account-storage'
import { loadCustomProfiles, loadDeviceProfiles, loadDeviceSearch } from './device-profiles'
import { loadOrientations } from './orientation'
import { loadPermissionPolicy, GuestPermissionPolicy } from './permissions'
import { BrowserLocation, loadLocationPolicy } from './browser-location'
import { loadConnectivity, loadNetworkProfiles, loadLimitPresets } from './network-emulation'
import { loadSystemInfo } from './system-info'
import { devToolsDock } from './devtools-dock'
import { captureWorkspace, inspectorPainted } from './workspace-capture'
import { guestManager } from './guest'
import { planFile } from './file-plan'
import { setHttpProxyPolicy, setHttpSidecar } from './http'
import { getAppInfo, registerIpc } from './ipc'
import { isUpdatePolicy } from '@shared/location'
import {
  loadCompass,
  loadAccelerometer,
  loadBacklight,
  loadLocationUpdates,
  loadFeedback,
  loadJsapiRoutes,
  loadMockPlan
} from './jsapi-routes'
import { isFeedbackPolicy } from '@shared/feedback'
import { loadImageFormats } from './image-preview'
import { createLogger, initLogger, shutdownLogger } from './logger'
import { redactNavigationWarning, summarizeErrorForLog } from './log-summary'
import { McpService } from './mcp'
import { buildMenu, showErrorDialog } from './menu'
import { resolveNavigationUrl } from './navigation'
import { applyProxy, prepareStartupProxy, ProxyPolicy } from './proxy'
import { hasSandboxOptOut } from './security'
import { SettingsStore } from './store'
import { resolveRustSidecarPath, RustSettingsFile, RustSidecarClient } from './rust-sidecar'
import { applyThemeMode, onThemeUpdated, resolveTheme, windowBackgroundColor } from './theme'
import { UpdaterService } from './updater'
import { createMainWindow, fitWindowToDevice, getMainWindow, sendToRenderer } from './window'
import { shortcutPlatform } from '@shared/shortcuts'
import { loadShortcuts, setShortcutContext, yieldShortcut } from './shortcuts'
import { loadFitSteps, loadWindowSizes } from './window-sizes'

app.setName(APP_NAME)
if (process.platform === 'win32') app.setAppUserModelId(APP_ID)

// `native-resource://` must be declared privileged before app ready so pages can fetch it.
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'native-resource',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true }
  }
])

// Tests (scripts/e2e.mjs, --smoke-test runs) point this at a scratch directory so they never
// touch the real settings/account/session of an installed copy. Must precede the instance lock.
const userDataOverride = process.env['LARTO_USER_DATA']
if (userDataOverride) {
  app.setPath('userData', userDataOverride)
  app.setPath('sessionData', userDataOverride)
} else {
  migrateLegacyUserData()
}

// Single instance: a second launch focuses the existing window.
if (hasSandboxOptOut(process.argv, process.env, app.commandLine)) {
  dialog.showErrorBox(
    `${APP_NAME} refused an unsafe launch`,
    `A Chromium sandbox opt-out was detected. Remove --no-sandbox or ELECTRON_DISABLE_SANDBOX, install user-namespace support, or use another package format; ${APP_NAME} will not open in this mode.`
  )
  app.exit(1)
} else if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  void bootstrap()
}

async function bootstrap(): Promise<void> {
  const dataDir = app.getPath('userData')
  const executablePath = resolveRustSidecarPath()
  // Keep log transport separate from domain traffic and its own diagnostic output.
  const logDir = initLogger(
    executablePath ? new RustSidecarClient({ executablePath, dataDir }) : undefined
  )
  const log = createLogger('main')
  log.info(`starting ${app.getVersion()} (${process.arch}) logs=${logDir}`)
  log.debug(`rust sidecar candidate=${executablePath ?? 'none'}`)
  const rustSidecar = new RustSidecarClient({ logger: log, recoverOnTimeout: true })
  if (executablePath) setHttpSidecar(rustSidecar)
  const client = executablePath ? rustSidecar : undefined

  const smoke = process.argv.some((a) => a.startsWith('--smoke-test='))
  // CI runs Electron from the checkout on each native host. Exercise the
  // same Rust, inspector and compositor checks there as in the release ZIP.
  const rustSmoke = process.env.LARTO_SMOKE_RUST_MCP === '1'
  const localFixture =
    smoke &&
    (app.isPackaged || rustSmoke) &&
    process.env.LARTO_SMOKE_URL?.startsWith('data:text/html,')
  const strictSmoke = app.isPackaged || localFixture
  process.prependListener('warning', redactNavigationWarning)
  process.on('uncaughtException', (err) => {
    log.error('uncaughtException', err)
    if (smoke) void shutdownLogger().finally(() => app.exit(1))
  })
  process.on('unhandledRejection', (reason) => {
    log.error('unhandledRejection', reason)
    if (smoke) void shutdownLogger().finally(() => app.exit(1))
  })
  // A smoke run is an isolated CI process. Keep a hard process watchdog because some Electron
  // builds can finish app teardown yet leave the main process alive waiting on native helpers.
  // Only the local CI fixture also waits for a cold Chromium inspector.
  if (smoke) setTimeout(() => process.exit(1), localFixture ? 240_000 : 75_000)

  const settings = new SettingsStore(
    join(dataDir, 'settings.json'),
    new RustSettingsFile(dataDir, executablePath),
    client
  )
  const presetsReady = Promise.all([
    loadDeviceProfiles(client),
    loadDeviceSearch(client),
    loadWindowSizes(client),
    loadShortcuts(client),
    loadJsapiRoutes(client),
    loadLocationUpdates(client),
    loadCompass(client),
    loadAccelerometer(client),
    loadBacklight(client),
    loadFeedback(client),
    loadMockPlan(settings.get().mockRules, client),
    loadImageFormats(client),
    loadSystemInfo(client),
    loadOrientations(client),
    loadConnectivity(client),
    loadLimitPresets(client),
    loadNetworkProfiles(client),
    loadPermissionPolicy(client),
    loadLocationPolicy(client)
  ])
  let languages = localLanguages('en-US')
  const getLang = (): ResolvedLanguage => languages[settings.get().language].language
  applyThemeMode(settings.get().theme)

  // CDP remote debugging must be requested before ready; a later settings change applies on
  // the next launch (the Settings dialog says so). Chromium binds it to 127.0.0.1 only.
  const remoteDebuggingActive = settings.get().remoteDebugging
  if (remoteDebuggingActive)
    app.commandLine.appendSwitch('remote-debugging-port', String(REMOTE_DEBUGGING_PORT))

  // Official `opdev://` deep links: register the scheme and route wrapped http(s) targets
  // into the simulator (macOS delivers via open-url, Windows/Linux via second-instance argv).
  // Scratch profiles run alongside the installed application without changing the OS handler.
  if (!smoke && !userDataOverride) {
    if (process.defaultApp && process.argv.length >= 2)
      app.setAsDefaultProtocolClient(URL_SCHEME, process.execPath, [
        resolve(process.argv[1] ?? '.')
      ])
    else app.setAsDefaultProtocolClient(URL_SCHEME)
  }
  const sendCommand = (cmd: ShellCommand) => sendToRenderer('shell:command', cmd)
  let deepLinkGeneration = 0
  let pendingDeepLink: StartupLink | null = null
  let resolvingLink: Promise<void> | undefined
  let launchGuestId: number | undefined
  const handleDeepLink = (raw: string): void => {
    // An invalid event cannot displace an earlier valid link that is still being parsed.
    const resolved = resolveNavigationUrl('opdev', raw, client)
    if (!resolved) {
      log.warn('ignored unsupported deep link')
      return
    }
    const revision = ++deepLinkGeneration
    const history = { since: settings.historyRevision }
    resolvingLink = resolved.then((url) => {
      if (revision !== deepLinkGeneration) return
      resolvingLink = undefined
      const guest = guestManager.contents
      if (guest && (guest.id === launchGuestId || guestManager.canNavigate) && getMainWindow()) {
        sendCommand({ type: 'navigate', url, history })
      } else {
        pendingDeepLink = { revision, url, history }
        // Display only. The shell may not exist yet or the notification may arrive late.
        if (getMainWindow()) sendCommand({ type: 'startupLink', link: pendingDeepLink })
      }
    })
  }
  const startupLink = async (id?: number): Promise<StartupLink> => {
    // A manual submission takes a snapshot before asynchronous address validation.
    if (id === undefined)
      return {
        revision: deepLinkGeneration,
        history: resolvingLink ? undefined : pendingDeepLink?.history,
        url: resolvingLink ? null : (pendingDeepLink?.url ?? null)
      }
    // Hand off the latest valid link before Chromium is allowed to start the first request.
    while (resolvingLink) await resolvingLink
    const guest = guestManager.contents
    if (!guest || guest.id !== id || guest.getType() !== 'webview')
      throw new Error('startup guest was replaced')
    launchGuestId = id
    const link = pendingDeepLink
    pendingDeepLink = null
    return link ?? { revision: deepLinkGeneration, url: null }
  }
  const initialLink = process.argv.find((arg) => arg.startsWith(`${URL_SCHEME}://`))
  if (initialLink) handleDeepLink(initialLink)
  app.on('open-url', (event, url) => {
    event.preventDefault()
    handleDeepLink(url)
  })

  const account = new AccountService(
    () => settings.get().env,
    getLang,
    () => settings.get().proxy,
    settings.isolated ? temporaryAccountStorage : new AccountStorage(dataDir, executablePath),
    client
  )
  // Neither public login URLs nor saved device profiles depend on Electron
  // readiness. Queue them with the other presets, before the native window.
  const loginRoutes = account.prepareLoginRoutes(client)
  const customDevices = loadCustomProfiles(settings.get().customDevices, client)
  const updater = new UpdaterService(settings, undefined, waitForGuestNetwork)
  const mcp = new McpService({
    settings,
    account,
    sendCommand,
    sidecarPath: executablePath,
    planClient: client
  })
  let proxySource = ''
  const proxies = new ProxyPolicy(async (proxy, plan) => {
    const source = await applyProxy(proxy, guestManager.partition, client, plan)
    await account.applyProxy(proxy)
    proxySource = source
    log.info('proxy plan: ' + source)
  })
  setHttpProxyPolicy(proxies)
  const diagnostics = (): string => {
    const info = getAppInfo({
      setting: settings.get().remoteDebugging,
      active: remoteDebuggingActive,
      port: REMOTE_DEBUGGING_PORT
    })
    const s = settings.get()
    return [
      `${APP_NAME} ${info.version} (${info.arch}${info.rosetta ? ', Rosetta' : ''}, packaged=${info.isPackaged})`,
      `Electron ${info.electron} / Chrome ${info.chrome} / Node ${info.node}`,
      `OS ${info.platform} ${process.getSystemVersion()}`,
      `device=${s.deviceId} zoom=${settings.displayZoom} autoFit=${s.autoFit} theme=${s.theme} lang=${getLang()} env=${s.env}`,
      `mcp=${JSON.stringify(mcp.status())}`,
      `guest=${JSON.stringify(guestManager.state)}`
    ].join('\n')
  }

  const rebuildMenu = () =>
    buildMenu({
      settings,
      updater,
      getLang,
      sendCommand,
      diagnostics,
      deviceProfiles: guestManager.deviceProfiles
    })

  settings.on('conflict', () => sendToRenderer('settings:conflict', undefined))
  settings.on('change', (next, keys, reason) => {
    if (keys.includes('customDevices'))
      sendToRenderer('devices:changed', guestManager.deviceProfiles)
    // Cancel subscriptions before the same patch can publish a new identity's position.
    if (keys.includes('env') || keys.includes('guestDebugIdentity')) {
      guestManager.identityChanged()
    }
    if (keys.includes('language')) guestManager.setLanguage(languages[next.language])
    if (keys.includes('syncBrowserLocation') || keys.includes('mockLocation'))
      guestManager.setLocation(next)
    if (keys.includes('mcp')) {
      const requested = { ...next.mcp }
      // Publish the settings event only after the requested socket transition settles. The
      // settings dialog can then read the correct listener state. Superseded edits do
      // not emit a stale snapshot—the newest queued restart will publish its own result.
      void mcp.start().then(() => {
        const current = settings.get()
        if (current.mcp.enabled === requested.enabled && current.mcp.port === requested.port) {
          sendToRenderer('settings:changed', current)
        }
      })
    } else {
      sendToRenderer('settings:changed', next)
    }
    if (keys.includes('theme')) applyThemeMode(next.theme)
    if (keys.includes('env')) {
      account.logout()
    }
    // Zooming in must not leave the frame cut off (device switches go through guest:setDevice).
    if (
      (keys.includes('zoom') || keys.includes('autoFit')) &&
      !keys.includes('deviceId') &&
      reason !== 'fit' &&
      getMainWindow()
    )
      fitWindow()
    if (
      keys.some((k) =>
        (
          [
            'theme',
            'language',
            'deviceId',
            'customDevices',
            'zoom',
            'autoFit'
          ] as (keyof Settings)[]
        ).includes(k)
      )
    )
      rebuildMenu()
  })
  updater.on('state', (state) => sendToRenderer('update:state', state))
  onThemeUpdated(() => {
    const theme = resolveTheme()
    // Keep the native background in step, otherwise resizing flashes the old colour.
    getMainWindow()?.setBackgroundColor(windowBackgroundColor(theme.dark))
    devToolsDock.refreshTheme()
    sendToRenderer('theme:changed', theme)
  })
  guestManager.on('title', (title) => sendToRenderer('guest:titleChanged', { title }))
  guestManager.on('display', (display) => {
    settings.invalidateFit()
    sendToRenderer('guest:display', display)
  })
  guestManager.on('socketRecording', (active) => sendToRenderer('sockets:recording', active))
  guestManager.on('networkCleared', () => sendToRenderer('network:cleared', undefined))
  guestManager.on('consoleChanged', (status) => sendToRenderer('console:changed', status))
  guestManager.on('networkPreparation', (change) => sendToRenderer('network:preparation', change))
  guestManager.on('networkChanged', (change) => sendToRenderer('network:changed', change))
  devToolsDock.placementClient = client
  devToolsDock.afterOpen = (guest) => guestManager.restoreAfterDock(guest)
  devToolsDock.hasNetworkOverride = (guest) => guestManager.hasNetworkOverride(guest)
  devToolsDock.on(
    'networkDisrupted',
    (guest, disconnected) => void guestManager.reassertNetwork(guest, disconnected)
  )
  guestManager.holdInspector = (guest, signal) => {
    const win = getMainWindow()
    return win ? devToolsDock.holdNetwork(win, guest, signal) : Promise.resolve(false)
  }
  guestManager.releaseInspector = (guest) => devToolsDock.releaseNetwork(guest)
  devToolsDock.on('inspect-mode', (on) => {
    void guestManager
      .setInspecting(on)
      .catch((err) => log.warn('could not update inspect-mode emulation', err))
  })

  let windowsReady = false
  app.on('second-instance', (_event, commandLine) => {
    // The deep link arrives in the *second* process's command line, delivered here.
    const link = commandLine.find((a) => a.startsWith(`${URL_SCHEME}://`))
    if (link) handleDeepLink(link)
    const win = getMainWindow()
    if (win) {
      if (win.isMinimized()) win.restore()
      if (!win.isVisible()) win.show()
      win.focus()
    } else if (windowsReady) {
      openWindow()
    }
  })
  app.on('activate', () => {
    if (windowsReady && BrowserWindow.getAllWindows().length === 0) openWindow()
  })
  app.on('window-all-closed', () => app.quit())
  let stoppingMcp: Promise<void> | undefined
  app.once('before-quit', () => {
    account.cancelLogin()
    void rustSidecar.close()
    stoppingMcp = mcp.shutdown()
  })
  // Window close handlers may still save bounds and log after before-quit.
  if (executablePath)
    app.once('will-quit', (event) => {
      event.preventDefault()
      // When logging has already fallen back, draining may finish inside this event.
      // Electron ignores a reentrant quit until it has processed preventDefault().
      void Promise.all([stoppingMcp, shutdownLogger()]).finally(() =>
        setImmediate(() => app.quit())
      )
    })

  await app.whenReady()
  const deviceLanguages = await loadLanguages(app.getLocale(), client)
  languages = deviceLanguages.profiles
  guestManager.setLanguage(languages[settings.get().language])
  devToolsDock.language = () => languages[settings.get().language].devTools
  log.info(`device languages: ${deviceLanguages.source}`)
  const [
    { profiles, source: profileSource },
    deviceSearch,
    windowSizes,
    shortcuts,
    jsapi,
    locationUpdates,
    compass,
    accelerometer,
    backlight,
    feedback,
    mockPlan,
    imageFormats,
    systems,
    orientations,
    connectivity,
    limitPresets,
    networkProfiles,
    permissionPolicy,
    locationPolicy
  ] = await presetsReady
  const hostPlatform = shortcutPlatform(process.platform)
  shortcuts.apply(settings.get().shortcutOverrides[hostPlatform])
  settings.on('change', (next, keys) => {
    if (keys.includes('shortcutOverrides')) shortcuts.apply(next.shortcutOverrides[hostPlatform])
  })
  guestManager.permissions = new GuestPermissionPolicy(permissionPolicy, () =>
    sendToRenderer('permissions:changed', undefined)
  )
  guestManager.permissionLanguage = getLang
  guestManager.location = new BrowserLocation(locationPolicy, () =>
    sendToRenderer('location:changed', guestManager.location.status)
  )
  guestManager.setLocation(settings.get())
  log.info(`location policy: ${locationPolicy.source}`)
  guestManager.siteDataClient = client
  log.info(`site permissions: ${permissionPolicy.source}`)
  log.info(`network connectivity: ${connectivity.source}`)
  log.info(`network limit presets: ${limitPresets.source}`)
  guestManager.networkProfiles = networkProfiles.profiles
  log.info(`network profiles: ${networkProfiles.source}`)
  log.info(`device system info: ${systems.source}`)
  log.info(`JSAPI image formats: ${imageFormats.source}`)
  log.info('workbench shortcuts: ' + shortcuts.source)
  log.info('device search: ' + deviceSearch.source)
  log.info(`device profiles: ${profileSource} (${profiles.length})`)
  log.info(
    `device orientations: ${orientations.source} (${Object.keys(orientations.entries).length})`
  )
  log.info(`window sizes: ${windowSizes.source}`)
  log.info(`JSAPI location updates: ${locationUpdates.source}`)
  log.info(`compass simulation: ${compass.source}`)
  log.info(`accelerometer simulation: ${accelerometer.source}`)
  log.info(`backlight simulation: ${backlight.source}`)
  log.info(`JSAPI routes: ${jsapi.source}`)
  log.info(`JSAPI feedback: ${feedback.source}`)
  log.info(`JSAPI mock plan: ${mockPlan.source}`)
  const [loginSource, custom] = await Promise.all([loginRoutes, customDevices])
  log.info('passport login routes: ' + loginSource)
  if (custom.profiles.length) {
    guestManager.replaceCustomProfiles(custom.profiles)
    log.info('custom devices: ' + custom.source)
  }
  // Drain any launch-time sidecar work before the blocking native constructor.
  while (resolvingLink) await resolvingLink
  // Creating a native window can block the main event loop longer than
  // an RPC timeout on Rosetta. Start planning after the constructor returns,
  // in parallel with the first paint and credential-store availability.
  const firstShow = new Promise<void>((resolve) => openWindow(resolve))
  const startupProxy = prepareStartupProxy(settings.get().proxy, client)
  // The 28 KiB fit table is independent of the native window size and
  // session. Keep it out of the first RPC batch and behind the proxy plan.
  const fitSteps = loadFitSteps(client).then((fit) => {
    log.info('auto fit: ' + fit.source)
    return fit
  })
  // Paint the shell before the OS can ask the user to unlock its credential store.
  const sessionReady = firstShow.then(async () => {
    await guestManager
      .configureSession(
        !settings.isolated && hasSecureAccountStorage(),
        () => settings.get().env,
        settings.isolated
      )
      .catch((err) => {
        // The active guest is already isolated in memory. Retry the legacy cleanup on next launch.
        log.error('could not clear legacy guest cookies', summarizeErrorForLog(err))
        const zh = getLang() === 'zh-CN'
        showErrorDialog(
          zh ? '旧会话清理失败' : 'Previous session cleanup failed',
          zh
            ? '当前会话使用内存存储。重启后将重新尝试清理旧的登录 Cookie。'
            : 'This session uses memory storage. Restart to retry clearing previous login cookies.'
        )
      })
    guestManager.setAccountCookieProvider(() => account.getCookie())
    guestManager.setAdoptProvider(() => account.getAdoptCookies())
    guestManager.on('restoringCookies', (sync) => account.observeCookieRestore(sync))
    guestManager.setDebugIdentityOptions({
      preferGuestSession: () => settings.get().guestDebugIdentity
    })
    // Chrome-parity jar: whenever the account changes, mirror its login cookies into the guest
    // partition (login/switch adopt, logout/expired clear).
    guestManager.installGlobalHooks()
    account.restore()
    let previousSession = account.getSession()
    // Metadata can be refreshed in place so a pending cookie sync still
    // reports its result. Retain the preceding profile for identity checks.
    let previousAccount = { ...account.getState() }
    account.on('change', (state, reason) => {
      // A site wipe already ran its own mirror operation. Publishing the
      // result must not start another write or reset the guest identity.
      if (reason === 'cookies') {
        sendToRenderer('account:changed', state)
        return
      }
      const next = account.getSession()
      const transition = accountTransition(
        previousAccount,
        state,
        next !== previousSession,
        reason === 'prompt'
      )
      if (transition === 'identity') guestManager.identityChanged()
      const completingLogin = previousAccount.status === 'signingIn' && state.status === 'signedIn'
      previousAccount = { ...state }
      previousSession = next
      if (transition === 'prompt' && state.status === 'signingIn') {
        // Waiting for an earlier cleanup here would hide the cancel action.
        sendToRenderer('account:changed', state)
        return
      }
      // After commit cancellation is no longer possible. Keep the account
      // controls unavailable until the guest has the new mirror or an error.
      if (completingLogin)
        sendToRenderer('account:changed', { status: 'signingIn', stage: 'syncing' })
      // A prompt, profile lookup or local save must not reset the guest
      // jar or replace a pending cookie sync.
      const synced =
        transition === 'prompt' || reason === 'storage' || reason === 'profile'
          ? guestManager.waitForCookieSync()
          : guestManager.adoptAccountCookies()
      void synced
        .catch((err) => {
          account.cookieSyncFailed(state)
          log.error('guest cookie sync failed', summarizeErrorForLog(err))
        })
        .then(() => {
          if (account.getState() === state) sendToRenderer('account:changed', state)
        })
    })
    const restoring = account.getState()
    await guestManager.adoptAccountCookies().catch((err) => {
      account.cookieSyncFailed(restoring)
      log.error('could not restore guest cookies', summarizeErrorForLog(err))
    })
  })
  const networkReady = sessionReady.then(async () => {
    const refresh = account.restoredProfileRefresh()
    await applyStartupProxy()
    if (refresh)
      void proxies
        .afterRecovery()
        .then(refresh)
        .catch((err) => log.warn('restored account refresh failed', summarizeErrorForLog(err)))
  })
  const mcpReady = networkReady.then(() => mcp.start())
  async function waitForGuestNetwork() {
    await networkReady
    await proxies.wait()
  }
  registerIpc({
    shortcuts: shortcuts.bindings,
    settings,
    deviceSearch: deviceSearch.index,
    fitSteps: fitSteps.then((fit) => fit.steps),
    jsapiRoutes: jsapi.routes,
    locationUpdates: locationUpdates.policy,
    compass: compass.profile,
    connectivity: connectivity.table,
    limitPresets: limitPresets.presets,
    accelerometer: accelerometer.profile,
    backlight: backlight.profile,
    feedback: feedback.policy,
    systems,
    imageFormats,
    mockPlan: mockPlan.plan,
    fitWindow,
    account,
    updater,
    mcp,
    getLang,
    remoteDebuggingActive,
    // The shell no longer waits on the optional MCP listener. Keep account
    // actions and first paint behind session restoration and the startup proxy.
    sessionReady,
    startupReady: networkReady,
    mcpReady,
    startupLink,
    waitForGuestNetwork,
    proxies,
    rustSidecar: client
  })
  windowsReady = true
  rebuildMenu()
  await networkReady
  if (app.isPackaged) {
    setTimeout(() => {
      // Re-check the live preference and state: the user may disable auto-check or complete a
      // manual check during the five-second startup delay.
      if (settings.get().autoCheckUpdates && updater.getState().status === 'idle') {
        void updater.check({ manual: false })
      }
    }, 5000)
  }

  async function applyStartupProxy(): Promise<void> {
    const saved = settings.get().proxy
    const [primary, backup] = await startupProxy(saved)
    try {
      await proxies.change(saved, () => undefined, primary)
      if (settings.discardedProxy)
        showErrorDialog(
          getLang() === 'zh-CN' ? '代理配置无效' : 'Invalid proxy configuration',
          getLang() === 'zh-CN'
            ? '已恢复为系统代理。请在「设置 → 网络」中检查地址、端口和绕过规则。'
            : 'Using the system proxy. Check the address, port and bypass list in Settings → Network.'
        )
      return
    } catch {
      log.error('could not apply saved proxy settings at startup')
    }
    const fallback = DEFAULT_SETTINGS.proxy
    if (backup) {
      try {
        await proxies.change(fallback, () => settings.patch({ proxy: fallback }), backup)
      } catch {
        log.error('could not apply system proxy fallback')
      }
    }
    // If both attempts failed the simulator offers recovery directly.
    if (!proxies.ready) return
    showErrorDialog(
      getLang() === 'zh-CN' ? '网络代理设置失败' : 'Proxy Settings Failed',
      getLang() === 'zh-CN'
        ? '无法应用已保存的代理，请在网络设置中检查配置。'
        : 'Could not apply the saved proxy. Check the network settings.'
    )
  }

  function fitWindow(): void {
    const { zoom, autoFit } = settings.get()
    fitWindowToDevice(guestManager.currentDevice, zoom, windowSizes.sizeFor, autoFit)
  }

  function openWindow(onShown?: () => void): BrowserWindow {
    guestManager.presetDevice(
      settings.get().deviceId,
      [...profiles, ...guestManager.deviceProfiles.filter((p) => p.device.baseId)],
      orientations.entries
    )
    const win = createMainWindow(settings, onShown, windowSizes.sizeFor)
    win.once('closed', () => account.cancelLogin())
    // Only the shell and page share these shortcuts. DevTools keeps its own.
    const workbenchShortcut = (event: Electron.Event, input: Electron.Input) => {
      const command = shortcuts.resolve(input)
      if (!command) return
      event.preventDefault()
      sendCommand(command)
    }
    win.webContents.on('before-input-event', (event, input) => {
      if (!yieldShortcut(win.webContents, input)) workbenchShortcut(event, input)
    })
    const resetShortcuts = () => setShortcutContext(win.webContents, 'normal')
    win.webContents.on('did-start-loading', resetShortcuts)
    win.webContents.on('render-process-gone', resetShortcuts)
    // Restored bounds may predate a taller preset or zoom (or this rule); grow to fit once.
    fitWindow()
    win.webContents.on('will-attach-webview', (_event, webPreferences, params) => {
      guestManager.hardenWebPreferences(webPreferences, params)
    })
    // Attach from main the moment the guest exists: this runs before the <webview> element
    // issues its `src` navigation, so emulation and console capture cover the first page load.
    // The renderer's own `guest:attach` (did-attach / dom-ready) is then a no-op.
    win.webContents.on('did-attach-webview', (_event, guest) => {
      guest.on('before-input-event', workbenchShortcut)
      void guestManager
        .attach(guest.id)
        .catch((err) => log.warn('initial guest emulation failed; renderer will retry', err))
    })
    runSmokeTestIfRequested(win)
    return win
  }

  /**
   * `--smoke-test=<file.png>`: headless-ish self check used by CI and agents. Waits for the
   * shell to render and the guest to attach, captures the window to <file.png>, then quits.
   */
  function runSmokeTestIfRequested(win: BrowserWindow): void {
    const arg = process.argv.find((a) => a.startsWith('--smoke-test='))
    if (!arg) return
    const file = arg.slice('--smoke-test='.length)
    let finished = false
    let deadline = setTimeout(() => finish(false, 'timeout waiting for guest'), 30_000)
    const finish = (ok: boolean, reason: string, image?: Electron.NativeImage) => {
      if (finished) return
      finished = true
      clearTimeout(deadline)
      let exitCode = ok ? 0 : 1
      // Print before capturing: a stalled compositor may never return a PNG.
      // No inspector URL, page data, file path or account information.
      const timings = JSON.stringify(devToolsDock.startupTimings)
      const summary = `[smoke] ${process.platform}/${process.arch} DevTools(ms) ${timings}`
      if (ok) console.info(summary)
      else log.error(`${summary} FAILED ${reason}`)
      void (image ? Promise.resolve(image) : win.webContents.capturePage())
        .then((img) => writeFile(file, img.toPNG()))
        .then(() =>
          log.info(`smoke test ${ok ? 'passed' : 'FAILED'}: ${reason}; screenshot=${file}`)
        )
        .catch((err) => {
          exitCode = 1
          log.error('smoke test capture failed', err)
        })
        // This is an isolated CI-only process. Even app.exit() can wait on Electron/native helper
        // teardown after the screenshot is complete (notably under Rosetta), so exit deterministically.
        .finally(async () => {
          await mcp.shutdown()
          await shutdownLogger()
          process.exit(exitCode)
        })
    }
    guestManager.once('loadFailed', ({ code }) => finish(false, 'guest load failed: ' + code))
    guestManager.once('attached', async (contents) => {
      try {
        let expected = process.env.LARTO_SMOKE_URL
        // A standalone smoke with no saved target still verifies a real guest
        // document. Never substitute for an explicit target or a failed load.
        const { lastUrl, reopenLastUrl } = settings.get()
        if (!expected && !(reopenLastUrl && lastUrl) && contents.getURL() === 'about:blank') {
          expected = 'data:text/html,%3Ctitle%3ELarto%20Smoke%3C%2Ftitle%3E'
          await contents.loadURL(expected)
        }
        const document = (await contents.executeJavaScript(
          '({ready: document.readyState, uri: document.documentURI, title: document.title})'
        )) as { ready: string; uri: string; title: string }
        const valid =
          document.ready === 'complete' &&
          document.uri !== 'chrome-error://chromewebdata/' &&
          document.uri !== 'about:blank' &&
          (!expected || (document.uri === expected && document.title === 'Larto Smoke'))
        if (!valid) return finish(false, 'unexpected guest document')
      } catch {
        return finish(false, 'could not verify guest document')
      }
      if (finished) return
      // A cold launch can consume most of the navigation budget. After the actual
      // document has been verified, time the IPC and listener probes separately.
      clearTimeout(deadline)
      deadline = setTimeout(
        () => finish(false, 'timeout checking app services'),
        strictSmoke ? 45_000 : 30_000
      )
      // Exercise the shell preload and QR renderer without depending on the runner's network.
      try {
        const bindings = await win.webContents.executeJavaScript(
          "window.larto.invoke('app:getInfo').then(info=>info.shortcuts)"
        )
        if (!isDeepStrictEqual(bindings, shortcuts.bindings))
          return finish(false, 'unexpected workbench shortcuts')
        log.info('Workbench shortcuts IPC passed')
        const routes = await win.webContents.executeJavaScript(
          "window.larto.invoke('jsapi:routes')"
        )
        if (!isJsapiRoutes(routes)) return finish(false, 'unexpected JSAPI routes')
        log.info('JSAPI route IPC passed')
        const policy = await win.webContents.executeJavaScript(
          "window.larto.invoke('jsapi:feedback')"
        )
        if (!isFeedbackPolicy(policy)) return finish(false, 'unexpected JSAPI feedback rules')
        log.info('JSAPI feedback IPC passed')
        const updates = await win.webContents.executeJavaScript(
          "window.larto.invoke('jsapi:locationUpdates')"
        )
        if (!isUpdatePolicy(updates)) return finish(false, 'unexpected JSAPI location updates')
        log.info('JSAPI location updates IPC passed')
        const movement = await win.webContents.executeJavaScript(
          "window.larto.invoke('devices:compass')"
        )
        if (!isCompassProfile(movement)) return finish(false, 'unexpected compass profile')
        log.info('Compass IPC passed')
        const acceleration = await win.webContents.executeJavaScript(
          "window.larto.invoke('devices:accelerometer')"
        )
        if (!isAccelerometerProfile(acceleration))
          return finish(false, 'unexpected accelerometer profile')
        log.info('Accelerometer IPC passed')
        const light = await win.webContents.executeJavaScript(
          "window.larto.invoke('devices:backlight')"
        )
        if (!isBacklightProfile(light)) return finish(false, 'unexpected backlight profile')
        log.info('Backlight IPC passed')
        const plan = await win.webContents.executeJavaScript(
          "window.larto.invoke('jsapi:mockPlan')"
        )
        if (!isDeepStrictEqual(plan, planMockRoutes(settings.get().mockRules)))
          return finish(false, 'unexpected JSAPI mock plan')
        const targets = await win.webContents.executeJavaScript(
          "window.larto.invoke('jsapi:mockTargets')"
        )
        const ruleNumbers = planMockRoutes(settings.get().mockRules).flatMap((route, i) =>
          route.kind === 'candidate' ? [i + 1] : []
        )
        if (!isDeepStrictEqual(targets, { revision: 0, ruleNumbers }))
          return finish(false, 'unexpected JSAPI mock targets')
        log.info('JSAPI mock plan IPC passed')
        const catalog = await win.webContents.executeJavaScript(
          "window.larto.invoke('jsapi:catalog')"
        )
        if (!isMethodCatalog(catalog) || (localFixture && catalog.source !== 'Rust'))
          return finish(false, 'unexpected JSAPI catalog')
        log.info(catalog.source + ' JSAPI catalog IPC passed')
        if (localFixture) {
          const edit = {
            index: null,
            draft: { apiName: 'getNetworkType', enable: true, filtered: true }
          }
          const proposal = await win.webContents.executeJavaScript(
            `window.larto.invoke('jsapi:mockEditPlan',${JSON.stringify(edit)})`
          )
          if (
            !isDeepStrictEqual(proposal, {
              ...planMockEdit(settings.get().mockRules, edit),
              source: 'Rust'
            })
          )
            return finish(false, 'unexpected JSAPI mock edit plan')
          log.info('Rust JSAPI mock edit IPC passed')
        }
      } catch {
        return finish(false, 'could not verify JSAPI route IPC')
      }
      try {
        const url = 'http://localhost:5173/demo?x=1+2#tab'
        const qr = (await win.webContents.executeJavaScript(
          `window.larto.invoke('preview:mobileQr', ${JSON.stringify({ url, useLanIp: false })})`
        )) as PreviewQrResult
        const { width, height } = nativeImage.createFromDataURL(qr.dataUrl).getSize()
        if (
          qr.schema !== buildMobilePreviewSchema(url) ||
          qr.warnings.length !== 1 ||
          width !== 240 ||
          height !== 240
        )
          return finish(false, 'unexpected mobile preview QR')
        log.info('mobile preview QR passed')
        if (localFixture && rustSmoke) {
          if (qr.qrSource !== 'Rust')
            return finish(false, 'short QR did not use the packaged sidecar')
          const target = 'https://example.org/report?q=' + 'a'.repeat(1430) + '#today'
          const dense = (await win.webContents.executeJavaScript(
            `window.larto.invoke('preview:mobileQr', ${JSON.stringify({ url: target })})`
          )) as PreviewQrResult
          const pixels = nativeImage.createFromDataURL(dense.dataUrl).getSize()
          if (
            dense.qrSource !== 'Rust' ||
            dense.schema !== buildMobilePreviewSchema(target) ||
            !dense.modules ||
            pixels.width !== (dense.modules + 8) * 6 ||
            pixels.height !== pixels.width
          )
            return finish(false, 'unexpected high resolution mobile QR')
          log.info('Rust mobile QR IPC passed')
        }
      } catch {
        return finish(false, 'could not verify mobile preview QR')
      }
      if (rustSmoke) {
        await mcpReady
        try {
          if (!(await mcp.verifyRustListener(contents.getURL())))
            return finish(false, 'Rust MCP state or device list mismatch')
        } catch (error) {
          return finish(
            false,
            error instanceof Error && error.name === 'TimeoutError'
              ? 'Rust MCP state and device probe timed out'
              : 'Rust MCP state and device probe failed'
          )
        }
        log.info('Rust MCP get_state passed, list_devices matched')
      }
      if (strictSmoke) {
        // A working TS fallback can hide a missing or non-executable release resource.
        if (proxySource !== 'Rust') return finish(false, 'packaged proxy plan fell back')
        if (profileSource !== 'Rust') return finish(false, 'packaged device profiles fell back')
        const devices = await win.webContents.executeJavaScript(
          "window.larto.invoke('devices:searchIndex')"
        )
        if (deviceSearch.source !== 'Rust' || !isDeviceSearchIndex(devices))
          return finish(false, 'invalid packaged device search')
        log.info('Rust device search IPC passed')
        const steps = await win.webContents.executeJavaScript(
          "window.larto.invoke('devices:fitSteps')"
        )
        if ((await fitSteps).source !== 'Rust' || !isFitSteps(steps))
          return finish(false, 'invalid packaged auto fit steps')
        log.info('Rust auto fit IPC passed')
        const toolbar = await win.webContents.executeJavaScript(
          "window.larto.invoke('toolbar:plan')"
        )
        if (toolbar?.source !== 'Rust') return finish(false, 'packaged toolbar layout fell back')
        log.info('Rust toolbar IPC passed')
        if (orientations.source !== 'Rust')
          return finish(false, 'packaged orientation profiles fell back')
        if (systems.source !== 'Rust') return finish(false, 'packaged system info fell back')
        const sys = await win.webContents.executeJavaScript(
          "window.larto.invoke('devices:systemInfo')"
        )
        const viewport = guestManager.currentViewport
        if (
          sys?.windowWidth !== viewport.width ||
          sys?.windowHeight !== viewport.height ||
          sys?.pixelRatio !== guestManager.currentDevice.dpr
        )
          return finish(false, 'packaged system info mismatch')
        log.info('Rust device system info IPC passed')
        const zoom = await rustSidecar.tryRequest<number>('devices.fit_zoom', {
          deviceId: 'ipad-pro',
          width: 410,
          height: 530
        })
        if (zoom !== 38) return finish(false, 'packaged tablet zoom mismatch')
        log.info('Rust tablet fit passed')
        if (shortcuts.source !== 'Rust')
          return finish(false, 'packaged workbench shortcuts fell back')
        if (windowSizes.source !== 'Rust') return finish(false, 'packaged window sizes fell back')
        if (loginSource !== 'Rust') return finish(false, 'packaged login routes fell back')
        if (jsapi.source !== 'Rust') return finish(false, 'packaged JSAPI routes fell back')
        if (deviceLanguages.source !== 'Rust')
          return finish(false, 'packaged device languages fell back')
        if (compass.source !== 'Rust') return finish(false, 'packaged compass fell back')
        if (accelerometer.source !== 'Rust')
          return finish(false, 'packaged accelerometer fell back')
        if (backlight.source !== 'Rust') return finish(false, 'packaged backlight fell back')
        if (locationUpdates.source !== 'Rust')
          return finish(false, 'packaged JSAPI location updates fell back')
        if (feedback.source !== 'Rust') return finish(false, 'packaged JSAPI feedback fell back')
        if (mockPlan.source !== 'Rust') return finish(false, 'packaged JSAPI mock plan fell back')
        const trace = await win.webContents.executeJavaScript(
          `window.larto.invoke('jsapi:analyze',[
            {route:'location',state:'failed',errorCode:1001,current:true},
            {route:'page',state:'ok',errorCode:null,current:true,visibility:'hidden'},
            {route:'page',state:'ok',errorCode:null,current:true,visibility:'visible'},
            {route:'auth',authFlow:'code',state:'failed',errorCode:10236,current:true},
            {route:'config',state:'failed',errorCode:333441,current:false,signClock:'seconds',signChange:'query'},
            {route:'fixed',state:'ok',errorCode:null,current:true,accessMock:true},
            {route:'auth',authFlow:'access',state:'failed',errorCode:20047,current:true,authStop:'superseded',appKeyIssue:'conflict'},
            {route:'config',state:'failed',errorCode:1014,current:true,authNetwork:429},
            {route:'auth',authFlow:'code',state:'failed',errorCode:1014,current:true,authNetwork:'proxy'},
            {route:'auth',authFlow:'access',state:'failed',errorCode:20,current:true,authNetwork:'timeout'}
          ])`
        )
        if (
          trace?.source !== 'Rust' ||
          trace?.hints?.[0] !== 'location' ||
          trace.hints[3] !== 'redirectMismatch' ||
          trace.hints[4] !== 'signature' ||
          trace.authNotes?.[0]?.join(',') !== '4,clockSeconds' ||
          trace.authNotes?.[1]?.join(',') !== '4,routeQuery' ||
          trace.hints[6] !== 'accessReplaced' ||
          trace.authNotes?.[2]?.join(',') !== '6,accessAppConflict' ||
          trace.hints[7] !== 'authRateLimit' ||
          trace.hints[8] !== 'authProxy' ||
          trace.hints[9] !== 'authTimeout' ||
          trace.byCode?.[1014]?.join(',') !== '7,8' ||
          trace.byHttp?.[429]?.join(',') !== '7' ||
          trace.byFilter?.auth.join(',') !== '3,4,6,7,8,9' ||
          trace.accessReview?.join(',') !== '3,4,5,6,7,8,9' ||
          trace.byFilter?.pages.join(',') !== '1,2' ||
          trace.resumes?.[0]?.[0] !== 1 ||
          trace.resumes?.[0]?.[1] !== 2
        )
          return finish(false, 'packaged JSAPI diagnostics fell back')
        log.info('Rust JSAPI diagnostics IPC passed')
        if (permissionPolicy.source !== 'Rust')
          return finish(false, 'packaged permission policy fell back')
        if (
          connectivity.source !== 'Rust' ||
          !isConnectivity(
            await win.webContents.executeJavaScript("window.larto.invoke('network:connectivity')")
          )
        )
          return finish(false, 'packaged network connectivity fell back')
        if (
          limitPresets.source !== 'Rust' ||
          !isLimitPresets(
            await win.webContents.executeJavaScript("window.larto.invoke('network:limitPresets')")
          )
        )
          return finish(false, 'packaged network limit presets fell back')
        log.info('Rust network limit presets IPC passed')
        if (networkProfiles.source !== 'Rust')
          return finish(false, 'packaged network profiles fell back')
        // Exercise Electron's private visibility notification only on the
        // local CI fixture. Never change the visibility of a live site.
        if (localFixture) {
          await contents.executeJavaScript(
            'for (let i = 0; i < 2; i++) console.info("Larto smoke console")'
          )
          for (const hidden of [true, false]) {
            const confirmed = await win.webContents.executeJavaScript(`(async () => {
              const button = document.querySelector('.toggleBackground')
              if (!button || button.disabled) return false
              button.click()
              for (let i = 0; i < 80; i++) {
                await new Promise(resolve => setTimeout(resolve, 40))
                if (button.getAttribute('aria-pressed') === '${hidden}' &&
                    !!document.querySelector('.guestBackground') === ${hidden}) return true
              }
              return false
            })()`)
            if (!confirmed || (await contents.executeJavaScript('document.hidden')) !== hidden)
              return finish(false, 'packaged simulator visibility mismatch')
          }
          log.info('Simulator visibility IPC passed')
          if (finished) return
          // A docked inspector can still be booting after the guest is usable.
          // Await its real network defaults, independently of earlier QR/MCP
          // checks. This observer never acquires a network hold.
          clearTimeout(deadline)
          const startup = devToolsDock.networkInitialization(contents)
          if (!startup) return finish(false, 'missing inspector at network startup')
          deadline = setTimeout(() => finish(false, 'timeout starting DevTools network'), 90_000)
          if (!(await startup)) return finish(false, 'inspector closed during network startup')
          if (finished) return
          clearTimeout(deadline)
          deadline = setTimeout(() => finish(false, 'timeout checking packaged services'), 55_000)
          for (const profile of ['offline', 'normal']) {
            log.info(`Checking packaged network profile: ${profile}`)
            const applied = await win.webContents.executeJavaScript(
              `window.larto.invoke('network:setProfile', ${contents.id}, '${profile}')`
            )
            const expected = profile === 'normal'
            if (!applied) return finish(false, `packaged network profile rejected: ${profile}`)
            if (
              !(await contents.executeJavaScript(`(async () => {
              for (let i = 0; i < 50; i++) {
                if (navigator.onLine === ${expected}) return true
                await new Promise(resolve => setTimeout(resolve, 40))
              }
              return false
            })()`))
            )
              return finish(false, `packaged navigator.onLine mismatch: ${profile}`)
            const queries = await contents.executeJavaScript(`Promise.all(
              ['getNetworkType', 'device.connection.getNetworkType'].map(name =>
                new Promise(resolve => WebViewJavascriptBridge.callHandler(name, {}, result =>
                  resolve(result.errMsg === name + ':ok' && result.networkAvailable === ${expected} &&
                    result.networkType === '${expected ? 'wifi' : 'none'}')))))`)
            const wifi = await contents.executeJavaScript(`Promise.all(
              ['getWifiStatus','getConnectedWifi','device.connection.getConnectedWifi'].map(name=>
                new Promise(resolve=>WebViewJavascriptBridge.callHandler(name,{},result=>
                  resolve(name==='getWifiStatus'?result.status==='${expected ? 'on' : 'off'}':
                    ${expected} ? (result.SSID || result.ssid)==='Feishu H5 MOCK':
                    result.errMsg===name+':fail' && result.errno===1506001)))))`)
            if (!wifi.every(Boolean))
              return finish(false, `packaged Wi-Fi JSAPI mismatch: ${profile}`)
            if (!queries.every(Boolean))
              return finish(false, `packaged network JSAPI mismatch: ${profile}`)
          }
          log.info('Wi-Fi JSAPI passed')
          log.info('Network JSAPI aliases passed')
          log.info('Rust network profiles IPC passed')
          const report: ConsoleReport | null = await win.webContents.executeJavaScript(
            "window.larto.invoke('console:read')"
          )
          if (
            report?.source !== 'Rust' ||
            !report.groups.some(
              ({ first, last, members }) =>
                members?.length === 2 &&
                members[0] === first &&
                members[1] === last &&
                members.every((i) => report.rows[i]?.message === 'Larto smoke console')
            )
          )
            return finish(false, 'packaged console grouping mismatch')
          log.info('Rust console analysis IPC passed')
          // Only the local data: fixture is captured. Never export or copy it.
          const captured = await win.webContents.executeJavaScript(`(async()=>{
            const button=document.querySelector('.capturePage')
            if(!button || button.disabled) return false
            button.click()
            for(let i=0;i<720;i++){
              await new Promise(resolve=>setTimeout(resolve,50))
              if(document.querySelector('.captureCanvas[aria-busy=false] span')) return false
              const image=document.querySelector('.captureCanvas img')
              if(document.querySelector('.captureInfo [data-engine=Rust]') && image?.naturalWidth && image.naturalHeight) {
                if (!image.src.startsWith('data:image/png;base64,')) return false
                document.querySelector('.pageCapture .modal-head button').click()
                // The native inspector can reappear before the compositor
                // presents the shell without the modal and its backdrop.
                const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve))
                for (let j = 0; j < 60; j++) {
                  await nextFrame()
                  if (!document.querySelector('.pageCapture')) {
                    await nextFrame()
                    return !document.querySelector('.pageCapture')
                  }
                }
                return false
              }
            }
            return false
          })()`)
          if (!captured) return finish(false, 'packaged screenshot unavailable')
          log.info('Rust page capture IPC passed')
        }
        const exit = await win.webContents.executeJavaScript(
          "window.larto.invoke('jsapi:exitPlan',{platform:'android',trigger:'swipe',canGoBack:true,tag:false,page:true,view:null,confirmBack:true,confirmClose:false})"
        )
        if (exit?.source !== 'Rust' || exit.action !== 'back' || !exit.confirm)
          return finish(false, 'packaged page exit planner fell back')
        log.info('Rust page exit IPC passed')
        if (imageFormats.source !== 'Rust') return finish(false, 'packaged image formats fell back')
        const image = await win.webContents.executeJavaScript(
          "window.larto.invoke('image:load',{id:'smoke',input:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',save:false})"
        )
        if (image?.source !== 'Rust' || !image.src?.startsWith('data:image/png;'))
          return finish(false, 'packaged image preview failed')
        await win.webContents.executeJavaScript("window.larto.invoke('image:clear','smoke')")
        log.info('Rust image preview IPC passed')
        const read = await planFile(
          {
            operation: 'read',
            platform: 'pc',
            size: 8,
            position: 2,
            length: 7,
            encoding: 'utf-8',
            active: 0
          },
          client
        )
        if (read.source !== 'Rust' || read.plan.bytes !== 6 || read.plan.encoding !== 'utf8')
          return finish(false, 'packaged file planner fell back')
        log.info('Rust file plan passed')
        const media = await planFile(
          {
            operation: 'media',
            platform: 'ios',
            legacy: false,
            images: true,
            videos: true,
            album: true,
            limit: null,
            duration: null,
            original: true,
            compressed: true
          },
          client
        )
        if (media.source !== 'Rust' || media.plan.max !== 9 || !media.plan.compressVideo)
          return finish(false, 'packaged media planner fell back')
        log.info('Rust media plan passed')
        const report = await win.webContents.executeJavaScript(
          "window.larto.invoke('network:read')"
        )
        if (report?.source !== 'Rust') return finish(false, 'packaged network analysis fell back')
        if (
          !Number.isSafeInteger(report.timeline?.peak) ||
          !(report.timeline.spanMs >= report.timeline.busyMs && report.timeline.busyMs >= 0)
        )
          return finish(false, 'invalid network timeline')
        log.info('Rust network analysis IPC passed')
        const invalid = await win.webContents.executeJavaScript(
          "window.larto.invoke('url:inspect', 'localhost:65536')"
        )
        if (invalid?.error !== 'invalidPort') return finish(false, 'address inspection IPC failed')
        const result = await rustSidecar.tryRequest<{ url: string }>('url.normalize', {
          input: 'localhost:17331'
        })
        if (result?.url !== 'http://localhost:17331')
          return finish(false, 'packaged sidecar RPC failed')
        log.info('packaged sidecar RPC passed')
        if (localFixture && rustSmoke) {
          // The page screenshot modal hides the native inspector. Wait for it
          // to reappear, then save the exact composite whose pixels we tested.
          for (let i = 0; i < 40 && !finished; i++) {
            if (devToolsDock.workspacePanel(win)) {
              const frame = await captureWorkspace(win, client).catch(() => null)
              if (frame?.dock?.source === 'Rust' && inspectorPainted(frame)) {
                log.info('Rust workspace capture passed')
                return finish(true, 'guest document loaded', frame.image)
              }
            }
            await new Promise((resolve) => setTimeout(resolve, 125))
          }
          return finish(false, 'missing workspace inspector or Rust placement')
        }
      }
      finish(true, 'guest document loaded')
    })
  }
}

function migrateLegacyUserData(): void {
  const next = app.getPath('userData')
  if (existsSync(join(next, 'settings.json')) || existsSync(join(next, 'account.json'))) return
  // Previous product directory; copy once so a rename does not drop settings or login.
  const legacy = join(dirname(next), 'FeishuDevTools')
  if (!existsSync(legacy)) return
  try {
    cpSync(legacy, next, { recursive: true, force: false })
  } catch {
    // A fresh profile is preferable to blocking launch.
  }
}
