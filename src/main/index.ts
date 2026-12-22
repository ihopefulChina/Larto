import { cpSync, existsSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { app, BrowserWindow, dialog, nativeImage, protocol } from 'electron'
import {
  APP_ID,
  APP_NAME,
  REMOTE_DEBUGGING_PORT,
  URL_SCHEME,
  buildMobilePreviewSchema
} from '@shared/constants'
import { resolveLanguage } from '@shared/i18n'
import type { PreviewQrResult, ShellCommand } from '@shared/ipc'
import {
  MAX_URL_LENGTH,
  DEFAULT_SETTINGS,
  type ProxySettings,
  type ResolvedLanguage,
  type Settings
} from '@shared/settings'
import { parseOpdevDeepLink } from '@shared/url'
import { consentBroker } from './consent'
import { AccountService } from './account'
import { AccountStorage, hasSecureAccountStorage } from './account-storage'
import { loadDeviceProfiles } from './device-profiles'
import { devToolsDock } from './devtools-dock'
import { guestManager } from './guest'
import { setHttpSidecar } from './http'
import { getAppInfo, registerIpc } from './ipc'
import { createLogger, initLogger, shutdownLogger } from './logger'
import { summarizeErrorForLog } from './log-summary'
import { McpService } from './mcp'
import { buildMenu, showErrorDialog } from './menu'
import { applyProxy } from './proxy'
import { hasSandboxOptOut } from './security'
import { SettingsStore } from './store'
import { resolveRustSidecarPath, RustSettingsFile, RustSidecarClient } from './rust-sidecar'
import { applyThemeMode, onThemeUpdated, resolveTheme, windowBackgroundColor } from './theme'
import { UpdaterService } from './updater'
import { createMainWindow, fitWindowToDevice, getMainWindow, sendToRenderer } from './window'
import { loadWindowSizes } from './window-sizes'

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
  const rustSidecar = new RustSidecarClient({ logger: log })
  if (executablePath) setHttpSidecar(rustSidecar)
  const client = executablePath ? rustSidecar : undefined
  const presetsReady = Promise.all([loadDeviceProfiles(client), loadWindowSizes(client)])

  const smoke = process.argv.some((a) => a.startsWith('--smoke-test='))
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
  if (smoke) setTimeout(() => process.exit(1), 60_000)

  const settings = new SettingsStore(
    join(dataDir, 'settings.json'),
    new RustSettingsFile(dataDir, executablePath)
  )
  const getLang = (): ResolvedLanguage => resolveLanguage(settings.get().language, app.getLocale())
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
  let deepLinkGeneration = 0
  const handleDeepLink = async (raw: string): Promise<void> => {
    const generation = ++deepLinkGeneration
    const sidecar = await rustSidecar.tryRequest<{ url: string | null }>('url.parse_opdev', {
      url: raw
    })
    if (generation !== deepLinkGeneration) return
    const target = sidecar?.url ?? parseOpdevDeepLink(raw)
    if (!target || target.length > MAX_URL_LENGTH) {
      log.warn('ignored unsupported deep link')
      return
    }
    if (guestManager.state.attached && getMainWindow())
      sendCommand({ type: 'navigate', url: target })
    else pendingDeepLink = target // cold start: delivered once the shell is up
  }
  /** Deep link received before the shell window existed (macOS cold launch). */
  let pendingDeepLink: string | null = null
  const initialLink = process.argv.find((arg) => arg.startsWith(`${URL_SCHEME}://`))
  let initialDeepLinkReady = initialLink ? handleDeepLink(initialLink) : undefined
  const flushPendingDeepLink = (): void => {
    if (!pendingDeepLink) return
    const target = pendingDeepLink
    pendingDeepLink = null
    sendCommand({ type: 'navigate', url: target })
  }
  app.on('open-url', (event, url) => {
    event.preventDefault()
    initialDeepLinkReady = handleDeepLink(url)
  })

  const account = new AccountService(
    () => settings.get().env,
    getLang,
    () => settings.get().proxy,
    new AccountStorage(dataDir, executablePath)
  )
  const updater = new UpdaterService(settings)
  const sendCommand = (cmd: ShellCommand) => sendToRenderer('shell:command', cmd)
  const mcp = new McpService({ settings, account, sendCommand, sidecarPath: executablePath })
  let appliedProxy = settings.get().proxy
  let proxyApplied = false
  let proxyReady = false
  let proxyQueue = Promise.resolve()
  let startupProxyError: string | null = null

  const sameProxy = (a: ProxySettings, b: ProxySettings) =>
    a.mode === b.mode && a.url === b.url && a.bypass === b.bypass
  const applyProxyEverywhere = async (proxy: ProxySettings) => {
    proxyApplied = false
    await applyProxy(proxy, guestManager.partition)
    await account.applyProxy(proxy)
    proxyApplied = true
  }
  const showProxyFailure = (message: string) =>
    showErrorDialog(
      getLang() === 'zh-CN' ? '网络代理设置失败' : 'Proxy Settings Failed',
      getLang() === 'zh-CN'
        ? `无法应用新的网络代理设置：${message}`
        : `Could not apply the new network proxy settings: ${message}`
    )
  const queueProxyChange = (requested: ProxySettings) => {
    proxyQueue = proxyQueue.then(async () => {
      // Coalesce edits that were superseded before their turn reached Chromium.
      if (!sameProxy(settings.get().proxy, requested)) return
      try {
        await applyProxyEverywhere(requested)
        appliedProxy = requested
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        log.error('could not apply proxy settings', err)
        // Promise.all may have changed only some sessions. Put every path back on the last policy
        // known to have applied before restoring the persisted/UI setting.
        try {
          await applyProxyEverywhere(appliedProxy)
        } catch (rollbackError) {
          log.error('could not restore previous proxy settings', rollbackError)
        }
        if (sameProxy(settings.get().proxy, requested)) {
          try {
            settings.patch({ proxy: appliedProxy })
          } catch (writeError) {
            log.error('could not restore persisted proxy setting', writeError)
          }
          showProxyFailure(message)
        }
      }
    })
  }

  const diagnostics = (): string => {
    const info = getAppInfo({
      setting: settings.get().remoteDebugging,
      active: remoteDebuggingActive,
      port: REMOTE_DEBUGGING_PORT
    })
    const s = settings.get()
    return [
      `${APP_NAME} ${info.version} (${info.arch}, packaged=${info.isPackaged})`,
      `Electron ${info.electron} / Chrome ${info.chrome} / Node ${info.node}`,
      `OS ${info.platform} ${process.getSystemVersion()}`,
      `device=${s.deviceId} zoom=${s.zoom} theme=${s.theme} lang=${getLang()} env=${s.env}`,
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

  settings.on('change', (next, keys) => {
    if (keys.includes('mcp')) {
      const requested = { ...next.mcp }
      // Publish the settings event only after the requested socket transition settles. The
      // renderer asks for MCP status when it receives this event; sending it before listen()
      // completed left the Settings screen stuck on the previous/off state. Superseded edits do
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
    if (keys.includes('proxy') && proxyReady) queueProxyChange(next.proxy)
    if (keys.includes('env')) {
      account.logout()
    }
    // Zooming in must not leave the frame cut off (device switches go through guest:setDevice).
    if (keys.includes('zoom') && getMainWindow()) fitWindow()
    if (
      keys.some((k) =>
        (['theme', 'language', 'deviceId', 'zoom'] as (keyof Settings)[]).includes(k)
      )
    )
      rebuildMenu()
  })
  updater.on('state', (state) => sendToRenderer('update:state', state))
  onThemeUpdated(() => {
    const theme = resolveTheme()
    // Keep the native background in step, otherwise resizing flashes the old colour.
    getMainWindow()?.setBackgroundColor(windowBackgroundColor(theme.dark))
    sendToRenderer('theme:changed', theme)
  })
  guestManager.on('title', (title) => sendToRenderer('guest:titleChanged', { title }))
  devToolsDock.on('inspect-mode', (on) => {
    void guestManager
      .setInspecting(on)
      .catch((err) => log.warn('could not update inspect-mode emulation', err))
  })

  let windowsReady = false
  app.on('second-instance', (_event, commandLine) => {
    // The deep link arrives in the *second* process's command line, delivered here.
    const link = commandLine.find((a) => a.startsWith(`${URL_SCHEME}://`))
    if (link) initialDeepLinkReady = handleDeepLink(link)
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
  const [{ profiles, source: profileSource }, windowSizes] = await presetsReady
  log.info(`device profiles: ${profileSource} (${profiles.length})`)
  log.info(`window sizes: ${windowSizes.source}`)
  // macOS may also deliver open-url while the first CLI link is still being resolved.
  while (initialDeepLinkReady) {
    const pending = initialDeepLinkReady
    initialDeepLinkReady = undefined
    await pending
  }
  // Paint the shell before the OS can ask the user to unlock its credential store.
  const sessionReady = new Promise<void>((resolve) => openWindow(resolve)).then(async () => {
    await guestManager
      .configureSession(hasSecureAccountStorage(), () => settings.get().env)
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
    guestManager.setDebugIdentityOptions({
      preferGuestSession: () => settings.get().guestDebugIdentity
    })
    // Chrome-parity jar: whenever the account changes, mirror its login cookies into the guest
    // partition (login/switch adopt, logout/expired clear).
    guestManager.installGlobalHooks()
    account.restore()
    let consentSession = account.getSession()
    account.on('change', (state) => {
      const next = account.getSession()
      if (next !== consentSession) consentBroker.cancelAll()
      consentSession = next
      void guestManager
        .adoptAccountCookies()
        .catch((err) => log.error('guest cookie sync failed', summarizeErrorForLog(err)))
        .then(() => {
          if (account.getState() === state) sendToRenderer('account:changed', state)
        })
    })
    await guestManager
      .adoptAccountCookies()
      .catch((err) => log.error('could not restore guest cookies', summarizeErrorForLog(err)))
  })
  const networkReady = sessionReady.then(async () => {
    const restoredState = account.getState()
    await applyStartupProxy()
    if (startupProxyError) showProxyFailure(startupProxyError)
    if (!sameProxy(settings.get().proxy, appliedProxy)) queueProxyChange(settings.get().proxy)
    await proxyQueue
    if (proxyApplied && restoredState.status === 'signedIn' && account.getState() === restoredState)
      void account
        .refresh()
        .catch((err) => log.warn('restored account refresh failed', summarizeErrorForLog(err)))
  })
  const mcpReady = networkReady.then(() => mcp.start())
  const waitForGuestNetwork = async () => {
    await networkReady
    await proxyQueue
    if (!proxyApplied) throw new Error('could not configure the guest network proxy')
  }
  registerIpc({
    settings,
    fitWindow,
    account,
    updater,
    mcp,
    getLang,
    remoteDebuggingActive,
    sessionReady,
    mcpReady,
    waitForGuestNetwork,
    rustSidecar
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
    const saved = appliedProxy
    try {
      await applyProxyEverywhere(saved)
    } catch (err) {
      startupProxyError = err instanceof Error ? err.message : String(err)
      log.error('could not apply saved proxy settings at startup', err)
      const fallback = DEFAULT_SETTINGS.proxy
      if (!sameProxy(appliedProxy, fallback)) {
        try {
          await applyProxyEverywhere(fallback)
          appliedProxy = fallback
          if (sameProxy(settings.get().proxy, saved)) settings.patch({ proxy: fallback })
        } catch (fallbackError) {
          log.error('could not apply system proxy fallback', fallbackError)
        }
      }
    }
    proxyReady = true
  }

  function fitWindow(): void {
    fitWindowToDevice(guestManager.currentDevice, settings.get().zoom, windowSizes.sizeFor)
  }

  function openWindow(onShown?: () => void): BrowserWindow {
    // Prefer a cold-launch link over a possibly unreachable saved page on the first load.
    if (pendingDeepLink && !getMainWindow()) {
      settings.pushHistory(pendingDeepLink)
      pendingDeepLink = null
    }
    guestManager.presetDevice(settings.get().deviceId, profiles)
    const win = createMainWindow(settings, onShown, windowSizes.sizeFor)
    // Restored bounds may predate a taller preset or zoom (or this rule); grow to fit once.
    fitWindow()
    win.webContents.on('will-attach-webview', (_event, webPreferences, params) => {
      guestManager.hardenWebPreferences(webPreferences, params)
    })
    // Attach from main the moment the guest exists: this runs before the <webview> element
    // issues its `src` navigation, so emulation and console capture cover the first page load.
    // The renderer's own `guest:attach` (did-attach / dom-ready) is then a no-op.
    win.webContents.on('did-attach-webview', (_event, guest) => {
      void guestManager
        .attach(guest.id)
        .catch((err) => log.warn('initial guest emulation failed; renderer will retry', err))
    })
    guestManager.once('attached', flushPendingDeepLink)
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
    const deadline = setTimeout(() => finish(false, 'timeout waiting for guest'), 30_000)
    const finish = (ok: boolean, reason: string) => {
      if (finished) return
      finished = true
      clearTimeout(deadline)
      let exitCode = ok ? 0 : 1
      void win.webContents
        .capturePage()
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
        const expected = process.env.LARTO_SMOKE_URL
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
      // Exercise the shell preload and QR renderer without depending on the runner's network.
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
      } catch {
        return finish(false, 'could not verify mobile preview QR')
      }
      if (process.env.LARTO_SMOKE_RUST_MCP === '1') {
        await mcpReady
        if (!(await mcp.verifyRustListener(contents.getURL()).catch(() => false)))
          return finish(false, 'Rust MCP get_state failed')
        log.info('Rust MCP get_state passed')
      }
      if (app.isPackaged) {
        // A working TS fallback can hide a missing or non-executable release resource.
        if (profileSource !== 'Rust') return finish(false, 'packaged device profiles fell back')
        if (windowSizes.source !== 'Rust') return finish(false, 'packaged window sizes fell back')
        const result = await rustSidecar.tryRequest<{ url: string }>('url.normalize', {
          input: 'localhost:17331'
        })
        if (result?.url !== 'http://localhost:17331')
          return finish(false, 'packaged sidecar RPC failed')
        log.info('packaged sidecar RPC passed')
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
