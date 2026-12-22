import { app, clipboard, ipcMain, session, shell, type IpcMainInvokeEvent } from 'electron'
import { GUEST_PARTITION, REMOTE_DEBUGGING_PORT } from '@shared/constants'
import { guestHashMode } from '@shared/url'
import type { AppInfo, IpcArgs, IpcRequestChannel, IpcResult } from '@shared/ipc'
import type { ResolvedLanguage, Settings } from '@shared/settings'
import type { AccountService } from './account'
import { devToolsDock } from './devtools-dock'
import { guestManager } from './guest'
import { findPassportCookies } from './guest-passport'
import { handleJsapiBackend } from './jsapi-backend'
import { getLogDir } from './logger'
import type { McpService } from './mcp'
import { buildMobilePreviewQr, pushPcPreviewAndOpen } from './preview'
import type { SettingsStore } from './store'
import { resolveTheme } from './theme'
import type { UpdaterService } from './updater'
import { consentBroker } from './consent'
import { IdeSplitController } from './ide-split-drag'
import { fitWindowToDevice, getMainWindow, isCurrentShellUrl } from './window'
import type { RustSidecarClient } from './rust-sidecar'

export interface IpcDeps {
  settings: SettingsStore
  account: AccountService
  updater: UpdaterService
  mcp: McpService
  getLang: () => ResolvedLanguage
  /** Whether the CDP remote-debugging switch took effect for this run (needs restart). */
  remoteDebuggingActive: boolean
  sessionReady: Promise<void>
  mcpReady: Promise<void>
  waitForGuestNetwork: () => Promise<void>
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

export function getAppInfo(remoteDebugging: AppInfo['remoteDebugging']): AppInfo {
  return {
    name: app.name,
    version: app.getVersion(),
    electron: process.versions.electron ?? '',
    chrome: process.versions.chrome ?? '',
    node: process.versions.node ?? '',
    platform: process.platform,
    arch: process.arch,
    isPackaged: app.isPackaged,
    userDataPath: app.getPath('userData'),
    logPath: getLogDir(),
    guestPartition: guestManager.partition,
    accountStorage: guestManager.partition === GUEST_PARTITION ? 'protected' : 'memoryOnly',
    remoteDebugging
  }
}

export function registerIpc(deps: IpcDeps): void {
  const ideSplit = new IdeSplitController(deps.settings)
  guestManager.on('attached', () => ideSplit.refreshHooks())
  devToolsDock.on('ready', () => ideSplit.refreshHooks())
  handle('app:getInfo', async () => {
    await deps.sessionReady
    return getAppInfo({
      setting: deps.settings.get().remoteDebugging,
      active: deps.remoteDebuggingActive,
      port: REMOTE_DEBUGGING_PORT
    })
  })
  handle('app:openExternal', (_e, url) => {
    if (/^(https?|mailto|lark):/i.test(url)) return shell.openExternal(url)
    throw new Error('blocked url scheme')
  })
  handle('app:openLogFolder', () => shell.openPath(getLogDir()).then(() => undefined))
  handle('app:relaunch', () => {
    app.relaunch()
    app.quit()
  })
  handle('app:copyText', (_e, text) => clipboard.writeText(text))

  handle('settings:get', () => deps.settings.get())
  handle('settings:set', async (_e, patch) => {
    const before = deps.settings.get()
    const normalized = await deps.rustSidecar?.tryRequest<Settings>('settings.normalize', {
      settings: { ...before, ...patch }
    })
    // Do not replay a full pre-RPC snapshot over a concurrent menu or MCP update.
    const current = deps.settings.get()
    const saved = deps.settings.patchWritable(
      normalized && current === before
        ? Object.fromEntries(
            Object.entries(normalized).filter(([key]) => Object.hasOwn(patch, key))
          )
        : patch
    )
    if (saved.env !== current.env) await guestManager.waitForCookieSync()
    return saved
  })
  handle('settings:pushHistory', async (_e, url) => {
    const before = deps.settings.get()
    const normalized = await deps.rustSidecar?.tryRequest<Settings>('settings.push_history', {
      settings: before,
      url
    })
    return normalized && deps.settings.get() === before
      ? deps.settings.patch({ urlHistory: normalized.urlHistory, lastUrl: normalized.lastUrl })
          .urlHistory
      : deps.settings.pushHistory(url)
  })
  handle('settings:clearHistory', async () => {
    const normalized = await deps.rustSidecar?.tryRequest<Settings>('settings.clear_history', {
      settings: deps.settings.get()
    })
    return normalized
      ? deps.settings.patch({ urlHistory: normalized.urlHistory }).urlHistory
      : deps.settings.clearHistory()
  })

  handle('theme:resolve', () => resolveTheme())
  handle('devices:list', () => guestManager.deviceProfiles.map((p) => p.device))
  handle('devices:profiles', () => guestManager.deviceProfiles)

  handle('guest:attach', async (_e, id) => {
    await deps.waitForGuestNetwork()
    return guestManager.attach(id)
  })
  handle('guest:ready', (_e, id) => guestManager.markRendererReady(id))
  handle('guest:setDevice', async (_e, req) => {
    await guestManager.setDevice(req.webContentsId, req.deviceId, req.viewport, {
      reload: req.reload,
      background: req.background,
      requestId: req.requestId
    })
    // ResizeObserver / drag previews can fire every frame. They only change an existing PC
    // viewport and must not repeatedly query displays or animate the outer application window.
    if (!req.background) fitWindowToDevice(guestManager.currentDevice, deps.settings.get().zoom)
  })
  handle('guest:deviceCommandFailed', (_e, req) => guestManager.failDeviceRequest(req))
  handle('guest:clearCache', (_e, id) => guestManager.clearCache(id))
  handle('jsapi:consentDecision', (_e, req) => consentBroker.decide(req.id, req.accept))
  handle('jsapi:cancelPending', () => consentBroker.cancelAll())
  handle('guest:openDevTools', (_e, req) => {
    const win = getMainWindow()
    if (!win) throw new Error('no main window')
    devToolsDock.open(win, req.guestWebContentsId, req.bounds)
    ideSplit.refreshHooks()
    setTimeout(() => ideSplit.refreshHooks(), 400)
  })
  handle('split:setLayout', (_e, layout) => ideSplit.setLayout(layout))
  handle('split:pointer', (_e, req) => ideSplit.handleRendererPointer(req.type))
  handle('guest:setDevToolsBounds', (_e, req) => {
    devToolsDock.setBounds(req.bounds, req.visible)
    ideSplit.refreshHooks()
  })
  handle('guest:closeDevTools', () => devToolsDock.close())
  handle('guest:snapshotDevTools', async () => {
    try {
      const img = await devToolsDock.capture()
      return img && !img.isEmpty() ? img.toDataURL() : null
    } catch {
      return null
    }
  })

  handle('account:getState', async () => {
    await deps.sessionReady
    return deps.account.getState()
  })
  handle('account:login', () => deps.account.login())
  handle('account:logout', async () => {
    const state = deps.account.logout()
    await guestManager.waitForCookieSync()
    return state
  })
  handle('account:switchTenant', (_e, userId) => deps.account.switchTenant(userId))
  handle('account:adoptGuestSession', async () => {
    const guest = guestManager.contents
    const revision = consentBroker.revision
    const isCurrent = () =>
      !!guest &&
      guest === guestManager.contents &&
      !guest.isDestroyed() &&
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
    if (guestHashMode(guestManager.contents?.getURL() ?? '') !== 'debug')
      throw new Error('page no longer requests debug identity')
    return deps.settings.patchWritable({ guestDebugIdentity: true })
  })

  handle('preview:mobileQr', (_e, req) => buildMobilePreviewQr(req, deps.rustSidecar))
  handle('preview:pushPc', (_e, req) => pushPcPreviewAndOpen(deps, req))

  handle('jsapi:backend', (_e, req) =>
    handleJsapiBackend(
      {
        account: deps.account,
        settings: deps.settings,
        getLang: deps.getLang,
        requestGuestPermission: (permission) => guestManager.requestPagePermission(permission)
      },
      req
    )
  )
  handle('jsapi:log', (_e, entry) => deps.mcp.recordJsapi(entry))

  handle('update:check', () => deps.updater.check())
  handle('update:download', () => deps.updater.download())
  handle('update:install', () => deps.updater.install())
  handle('update:skip', () => deps.updater.skip())
  handle('update:getState', () => deps.updater.getState())

  handle('mcp:getStatus', async () => {
    await deps.mcpReady
    return deps.mcp.status()
  })
}
