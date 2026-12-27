import { isDeepStrictEqual } from 'node:util'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { isIP } from 'node:net'
import { app, dialog, session, webContents, type WebContents, type WebPreferences } from 'electron'
import {
  findDeviceProfile,
  guestViewport,
  LOCAL_DEVICE_PROFILES,
  SIM_HOME_INDICATOR_HEIGHT,
  type DeviceProfile,
  type DeviceSpec
} from '@shared/devices'
import type { FeishuEnv } from '@shared/settings'
import { isPreviewableUrl } from '@shared/url'
import { GUEST_PARTITION, ENV_ENDPOINTS } from '@shared/constants'
import { createLatestWinsQueue } from './cdp-queue'
import { InitialNavigation } from './initial-navigation'
import { BrowserLocation } from './browser-location'
import type { LocationPreferences } from '@shared/location'
import type { LanguageProfile } from './languages'
import type { AdoptCookieSpec } from './account'
import { consentBroker } from './consent'
import {
  isPassportApiUrl,
  mergeCookieHeader,
  passportApiOrigins,
  findPassportCookies,
  passportCookieChange
} from './guest-passport'
import { clearNativeResources, installNativeResourceProtocol } from './native-resources'
import { createLogger } from './logger'
import type { SitePermission } from '@shared/permissions'
import type { ResolvedLanguage } from '@shared/settings'
import { translate } from '@shared/i18n'
import { GuestPermissionPolicy, permissionOrigin } from './permissions'
import type { CacheSelection } from '@shared/site-data'
import { ClearFailure, clearOriginData, readClearPlan } from './site-data'
import { SocketMonitor } from './socket-monitor'
import { NetworkLog, isPrivateDiagnosticHost } from './network-log'
import { PageConsole } from './page-console'
import type { ConsoleEntry, ConsoleStatus } from '@shared/page-console'
export type { ConsoleEntry } from '@shared/page-console'
import {
  localNetworkProfiles,
  planCustomNetwork,
  writeNetworkProfile,
  type NetworkPlan
} from './network-emulation'
import {
  isCustomNetwork,
  networkProfiles,
  type CustomNetwork,
  type NetworkProfile,
  type NetworkPreparation,
  type NetworkProfileChange
} from '@shared/network'
import type { WaitingNavigation } from '@shared/ipc'
import { getMainWindow } from './window'
import { ScreenPolicy, type Orientations } from './orientation'
import { readOrientation, type Display, type OrientationCommand } from '@shared/orientation'

/** MCP/UI waiters must cover stop-current (5s) + fresh reload (15s) + CDP + renderer IPC. */
export const DEVICE_APPLY_TIMEOUT_MS = 30_000

const log = createLogger('guest')

export interface GuestEvents {
  navigationWaiting: [event: WaitingNavigation]
  display: [display: Display]
  navigated: [url: string]
  title: [title: string]
  consoleChanged: [status: ConsoleStatus]
  loadFailed: [info: { url: string; code: number; description: string }]
  attached: [contents: WebContents]
  deviceApplied: [
    info: {
      deviceId: string
      viewport: { width: number; height: number }
      requestId?: string
    }
  ]
  deviceFailed: [info: { deviceId: string; error: string; requestId?: string }]
  detached: []
  documentEnded: [committed: boolean]
  identityChanged: []
  clearingSite: []
  restoringCookies: [sync: Promise<void>]
  networkCleared: []
  socketRecording: [boolean]
  networkPreparation: [change: NetworkPreparation]
  networkChanged: [change: NetworkProfileChange]
}

const GUEST_PRELOAD = join(import.meta.dirname, '../preload/guest.cjs')

class CookieSyncError extends Error {
  constructor(readonly credentialsFailed: boolean) {
    super('account cookie synchronization incomplete')
  }
}

/**
 * Tracks the single H5 <webview> (the "guest") hosted by the shell renderer and
 * applies host policy to it: preload enforcement, popups, device emulation,
 * DevTools docking, cache clearing and diagnostics for MCP.
 */
class GuestManager extends EventEmitter<GuestEvents> {
  private guest: WebContents | null = null
  clearFiles?: () => Promise<void>
  siteDataClient?: Parameters<typeof readClearPlan>[1]
  private clearing = false
  get clearingSiteData() {
    return this.clearing
  }
  networkProfiles = localNetworkProfiles
  holdInspector?: (guest: WebContents, signal: AbortSignal) => Promise<boolean>
  releaseInspector?: (guest: WebContents) => void
  private networkProfile: NetworkProfile = 'normal'
  private networkPlan: NetworkPlan | undefined
  private networkRequest = 0
  private networkEpoch = 0
  private networkPreparation?: { request: number; controller: AbortController }
  // Traffic can already be unlimited while Chromium still reports offline.
  private networkApplying = false
  private networkNeedsReset = false

  private get networkReleased() {
    return this.networkProfile === 'normal' && !this.networkPlan && !this.networkNeedsReset
  }

  readonly sockets = new SocketMonitor((recording) => this.emit('socketRecording', recording))

  startSockets(host: WebContents, id: number, documentId: string, text: boolean) {
    const guest = this.contents
    const current = () => this.isCurrentDocument(host, id, documentId) && !this.pageClosed
    if (!guest || typeof text !== 'boolean' || !current()) return false
    return this.sockets.start(guest.debugger, guest.getURL(), text, current, (targetId, valid) =>
      this.cdpQueue.ordered(async () => {
        if (!valid()) return
        await this.renewInsetSession(guest, targetId)
        if (this.contents === guest) await this.applyInsets(guest, this.device, this.display)
      })
    )
  }

  readonly network = new NetworkLog(
    () => this.guest?.id,
    () => this.emit('networkCleared'),
    () => this.networkProfile,
    () => this.networkPlan?.custom
  )

  identityChanged(): void {
    // A debug identity can change within one document and without a new tool session.
    consentBroker.cancelAll()
    this.revokeGuestData()
  }

  private revokeGuestData(): void {
    // Revoke paths and in-flight snapshots even if the deferred cookie read fails.
    this.sockets.clear()
    this.network.clear()
    this.previewRevision++
    this.emit('identityChanged')
  }

  /** Shared by main's did-attach hook and the renderer's attach barrier for this guest. */
  private attachPromise: Promise<void> | null = null
  /** MCP health waits for the initial page or the configured local start screen. */
  private rendererReady = false
  private rendererLost = false
  private startingPage = false
  private firstRequest: string | null = null
  private readonly initialNavigation = new InitialNavigation()

  private onStartPage(guest: WebContents) {
    // The shell can accept input before the initial about:blank has committed.
    if (this.rendererLost || this.firstRequest !== null) return false
    const url = guest.getURL()
    return url === '' || url === 'about:blank'
  }

  deviceSwitch(id: number, key: string, phase: 'begin' | 'applied' | 'failed') {
    const guest = this.contents
    if (!guest || guest.id !== id) return
    if (phase === 'begin') {
      if (this.onStartPage(guest)) this.initialNavigation.begin(key, DEVICE_APPLY_TIMEOUT_MS)
    } else {
      this.initialNavigation.end(key, phase === 'applied')
    }
  }

  cancelNavigation(host: WebContents, id: number, order: number) {
    const guest = this.contents
    if (guest?.id === id && guest.hostWebContents === host && Number.isSafeInteger(order))
      this.initialNavigation.stop(order)
  }

  navigate(guest: WebContents, url: string, record?: () => Promise<unknown>) {
    const id = guest.id
    return this.initialNavigation.run(
      async () => {
        if (this.contents !== guest || guest.isDestroyed())
          throw new Error('simulator was replaced')
        // Never wait for a history write before dispatching the matching navigation.
        const closed = this.closedPage
        const load = guest.loadURL(url).then(async () => {
          // A URL differing only in its fragment resolves without a new document.
          // Force a fresh load for that explicit request, never for a page timer.
          if (!closed || this.closedPage !== closed) return
          const check = () => {
            if (
              this.closedPage !== closed ||
              this.contents !== guest ||
              guest.isLoadingMainFrame() ||
              guest.getURL() !== new URL(url).href
            )
              throw Object.assign(new Error('navigation superseded'), { code: 'ERR_ABORTED' })
          }
          await this.reloadAndWait(guest, this.emulationGeneration, true, check)
        })
        await Promise.all([load, record?.()])
      },
      (order, active) => {
        this.emit('navigationWaiting', {
          id,
          order,
          url: active ? (isPreviewableUrl(url) ? url : '') : null
        })
      }
    )
  }

  // Startup normally finishes only after the first navigation. Once the
  // configured guest has requested its page, a new address may supersede it.
  get canNavigate() {
    return !!this.contents && (this.rendererReady || this.startingPage)
  }

  get pageLost() {
    return this.rendererLost
  }
  private attachError: string | null = null
  private profiles = LOCAL_DEVICE_PROFILES
  private device = findDeviceProfile(this.profiles, undefined).device
  private screen = new ScreenPolicy()
  private display = this.screen.display(this.device)
  private documentId?: string
  /** The old document still runs behind the simulator cover. Only a new
   * document commit may make its successor active, never an in-page event. */
  private closedPage?: { url: string; title: string }

  get pageClosed(): boolean {
    return !!this.closedPage
  }
  private replayDisplay = false
  private viewport = findDeviceProfile(this.profiles, undefined).viewport
  /** Desired preset for in-flight switches; `device` stays on the last successful apply. */
  private intendedDevice: DeviceSpec = this.device
  private emulationGeneration = 0
  private readonly cdpQueue = createLatestWinsQueue()
  private insetSession?: string
  private language?: LanguageProfile
  languageReady = Promise.resolve()
  location = new BrowserLocation()
  locationReady = Promise.resolve()

  private inspecting = false
  permissions = new GuestPermissionPolicy()
  permissionLanguage: () => ResolvedLanguage = () => 'en-US'
  private reloadQueue: Promise<void> = Promise.resolve()
  /**
   * Current account cookie for guest passport request rewriting (official §3/§4.4). Wired from
   * index.ts so this module stays independent of AccountService; null while signed out.
   */
  private accountCookieProvider: (() => string | null) | null = null
  /** Account login cookies for guest-jar adoption (Chrome parity), wired from index.ts. */
  private adoptProvider: (() => AdoptCookieSpec[] | null) | null = null
  partition = GUEST_PARTITION
  private readonly adoptedCookies = new Map<string, { url: string; name: string }>()
  private cookieSync: Promise<void> = Promise.resolve()
  private currentEnv: () => FeishuEnv = () => 'feishu'
  async configureSession(
    protectedStorage: boolean,
    env: () => FeishuEnv,
    isolated = false
  ): Promise<void> {
    this.currentEnv = env
    if (isolated) {
      // Recovery must not perform legacy cookie cleanup on the regular partition.
      this.partition = 'h5-guest-recovery'
      return
    }
    if (protectedStorage) return
    this.partition = 'h5-guest-memory'
    // Earlier releases copied login and device cookies into the persistent jar even in memory-only mode.
    await session.fromPartition(GUEST_PARTITION).clearData({
      dataTypes: ['cookies'],
      origins: Object.values(ENV_ENDPOINTS).map((ep) => ep.passport),
      originMatchingMode: 'origin-in-all-contexts'
    })
  }
  /**
   * Official `debugAccountInfo` equivalent: when enabled, guest passport requests prefer the
   * guest partition's own page-login session (adopted via the `#mode=debug` hash protocol).
   */
  private preferGuestSession: () => boolean = () => false
  private cookieReadGeneration = 0
  private guestCookieEnv: FeishuEnv | null = null
  private guestCookieHeader: string | null = null
  private guestCookieDomain?: string
  private guestCookieRefreshTimer: NodeJS.Timeout | null = null
  private activeReload: {
    generation: number
    contents: WebContents
    controller: AbortController
  } | null = null

  /**
   * Device to emulate for the next guest, before the renderer has reported anything. Called with
   * the persisted setting at startup so the very first navigation already runs under the right
   * viewport/DPR/touch (see `did-attach-webview` in index.ts).
   */
  presetDevice(
    deviceId: string,
    profiles: readonly DeviceProfile[],
    orientations?: Orientations
  ): void {
    this.profiles = profiles
    const profile = findDeviceProfile(profiles, deviceId)
    this.device = profile.device
    this.screen = new ScreenPolicy(orientations)
    this.display = this.screen.display(this.device)
    this.viewport = profile.viewport
    this.intendedDevice = this.device
  }

  replaceCustomProfiles(profiles: readonly DeviceProfile[]) {
    this.profiles = [...this.profiles.filter((p) => !p.device.baseId), ...profiles]
  }

  get deviceProfiles(): readonly DeviceProfile[] {
    return this.profiles
  }

  /** Wires the account session used by the guest passport header injection. */
  setAccountCookieProvider(provider: () => string | null): void {
    this.accountCookieProvider = provider
  }

  /** Wires the account's full login cookie set for guest-jar adoption (Chrome parity). */
  setAdoptProvider(provider: () => AdoptCookieSpec[] | null): void {
    this.adoptProvider = provider
  }

  /**
   * Copies the account's login cookies (session pair + device-binding context) into the guest
   * partition so every request carries them the way a browser jar would. A null provider result
   * (signed out) removes what was adopted.
   */
  adoptAccountCookies(): Promise<void> {
    this.invalidateGuestPair()
    const specs = this.adoptProvider?.() ?? []
    const sync = this.cookieSync
      .catch(() => undefined)
      .then(async () => {
        const jar = session.fromPartition(this.partition).cookies
        const wanted = new Map(
          specs.map((spec) => [JSON.stringify([spec.domain, spec.path, spec.name]), spec])
        )
        const isCredential = (name: string) => name === 'session' || name === 'session_list'
        let pairFailed = false
        let failed = false
        for (const [key, old] of this.adoptedCookies) {
          if (wanted.has(key)) continue
          try {
            await jar.remove(old.url, old.name)
            this.adoptedCookies.delete(key)
          } catch {
            // Retain this key for a retry, but still revoke the other account cookies.
            if (isCredential(old.name)) pairFailed = true
            failed = true
          }
        }
        for (const [key, spec] of wanted) {
          if (pairFailed && isCredential(spec.name)) continue
          const url = 'https://' + spec.domain.replace(/^\./, '') + (spec.path || '/')
          // AccountService restores the protected credentials on launch. Keep its mirror
          // session-scoped, including device-binding cookies.
          const { domain, name, value, path, secure, httpOnly, sameSite } = spec
          try {
            await jar.set({
              url,
              name,
              value,
              path,
              secure,
              httpOnly,
              sameSite,
              ...(domain.startsWith('.') ? { domain } : {})
            })
            this.adoptedCookies.set(key, { url, name: spec.name })
          } catch {
            if (isCredential(name)) pairFailed = true
            failed = true
          }
        }
        // Never intentionally leave the old session with the new session_list
        // (or the reverse). Only undo tracked, account-managed scopes.
        if (pairFailed) {
          for (const [key, old] of this.adoptedCookies) {
            if (!wanted.has(key) || !isCredential(old.name)) continue
            try {
              await jar.remove(old.url, old.name)
              this.adoptedCookies.delete(key)
            } catch {
              // Keep it tracked for an explicit retry or a subsequent logout.
            }
          }
        }
        if (failed) throw new CookieSyncError(pairFailed)
        if (this.cookieSync === sync) await this.refreshGuestSessionCookie()
      })
    this.cookieSync = sync
    return sync
  }

  /** The owner of adoptAccountCookies reports a failed mirror on the account.
   * Other callers only wait for settlement. Their changes already committed. */
  waitForCookieSync(): Promise<void> {
    return this.cookieSync.catch(() => undefined)
  }

  /** Wires the "use the page-login identity" toggle (official debugAccountInfo). */
  setDebugIdentityOptions(opts: { preferGuestSession: () => boolean }): void {
    this.preferGuestSession = opts.preferGuestSession
  }

  private passportHeader(): string | null {
    if (this.preferGuestSession()) {
      // The page can rotate its credentials before the debounced read.
      // Leave Chromium's own header alone until the active jar is known.
      if (this.guestCookieEnv !== this.currentEnv()) return null
      if (this.guestCookieHeader) return this.guestCookieHeader
    }
    return this.accountCookieProvider?.() ?? null
  }

  private invalidateGuestPair(): void {
    this.guestCookieHeader = null
    this.guestCookieDomain = undefined
    this.guestCookieEnv = null
    this.cookieReadGeneration++
  }

  /** Latest `session`/`session_list` cookies of the guest partition, as a header string. */
  private async refreshGuestSessionCookie(): Promise<void> {
    try {
      const env = this.currentEnv()
      const generation = ++this.cookieReadGeneration
      const cookies = await session.fromPartition(this.partition).cookies.get({})
      const pair = findPassportCookies(cookies, env)
      if (generation !== this.cookieReadGeneration || env !== this.currentEnv()) return
      this.guestCookieEnv = env
      this.guestCookieDomain = pair?.[0].domain
      const next = pair
        ? `session=${pair[0].value}; session_list=${pair[1].value.split('_').filter(Boolean).join('_')}`
        : null
      if (this.preferGuestSession() && next !== this.guestCookieHeader) {
        this.sockets.clear()
        this.network.clear()
        this.clearConsole()
      }
      this.guestCookieHeader = next
    } catch {
      log.warn('could not read guest partition session cookies')
    }
  }

  private passportCookieChanged(domain?: string): void {
    const env = this.currentEnv()
    const change = passportCookieChange(
      env,
      this.guestCookieEnv === env ? this.guestCookieDomain : undefined,
      domain
    )
    if (change === 'unrelated') return
    if (change === 'possible') {
      // The old pair no longer proves which host wins. Reject an older read
      // even if it resolves before the next debounced refresh starts.
      this.invalidateGuestPair()
    }
    if (this.preferGuestSession()) {
      if (change === 'possible') this.identityChanged()
      else this.revokeGuestData()
    }
    this.scheduleGuestCookieRefresh()
  }

  private scheduleGuestCookieRefresh(): void {
    if (this.guestCookieRefreshTimer) return
    this.guestCookieRefreshTimer = setTimeout(() => {
      this.guestCookieRefreshTimer = null
      const sync = this.cookieSync
      const refresh = () => {
        if (this.cookieSync === sync) return this.refreshGuestSessionCookie()
      }
      // An unrelated device cookie failure must not block later page logins.
      // Never read back credentials that failed to rotate or clear.
      void sync
        .then(refresh, (err) => {
          if (err instanceof CookieSyncError && !err.credentialsFailed) return refresh()
        })
        .catch(() => undefined)
    }, 200)
  }
  readonly pageConsole = new PageConsole((status) => this.emit('consoleChanged', status))
  private previewRevision = 0
  private lastUrl = ''
  private lastTitle = ''

  installGlobalHooks(): void {
    app.on('web-contents-created', (_event, contents) => {
      if (contents.getType() !== 'webview') return
      // Every webview inherits the same popup policy as the official tool:
      // window.open()/target=_blank navigate the same webview instead of spawning windows.
      contents.setWindowOpenHandler(({ url, referrer, postBody }) => {
        if (contents === this.guest && this.pageClosed) return { action: 'deny' }
        if (/^(https?|about|data|blob):/i.test(url)) {
          const options: Electron.LoadURLOptions = { httpReferrer: referrer }
          // form.submit() bypasses submit listeners. Forward Electron's upload
          // parts in memory, including empty POSTs. Never log the body or paths.
          if (postBody) {
            const { contentType, boundary, data } = postBody
            if (contentType === 'multipart/form-data' && boundary && /^[\w-]+$/.test(boundary)) {
              options.extraHeaders = 'Content-Type: multipart/form-data; boundary=' + boundary
            } else if (
              contentType === 'application/x-www-form-urlencoded' ||
              contentType === 'text/plain'
            ) {
              options.extraHeaders = 'Content-Type: ' + contentType
            } else return { action: 'deny' }
            options.postData = data
          }
          // did-fail-load owns visible errors. A superseded navigation rejects too.
          void contents.loadURL(url, options).catch(() => undefined)
        }
        return { action: 'deny' }
      })
    })

    // Development servers often use self-signed certificates on localhost.
    app.on('certificate-error', (event, contents, url, error, _cert, callback) => {
      const host = safeHost(url)
      const trusted = contents.getType() === 'webview' && isPrivateHost(host)
      if (trusted) {
        log.warn(`ignoring certificate error for ${host}: ${error}`)
        event.preventDefault()
        callback(true)
      } else {
        callback(false)
      }
    })

    const guestSession = session.fromPartition(this.partition)
    this.network.install(guestSession.webRequest)
    installNativeResourceProtocol(guestSession)
    // Track the guest partition's own passport session (page logins) for the debug identity.
    void this.refreshGuestSessionCookie()
    guestSession.cookies.on('changed', (_event, cookie) => {
      if (cookie.name === 'session' || cookie.name === 'session_list')
        this.passportCookieChanged(cookie.domain)
    })
    // Official guest session hardening (official tool reference §4.4): every Set-Cookie
    // without a SameSite attribute gains `SameSite=None; Secure` so third-party SSO redirects
    // inside the H5 page keep their cookies.
    guestSession.webRequest.onHeadersReceived((details, callback) => {
      const headers = details.responseHeaders
      let changed = false
      if (headers) {
        for (const key of Object.keys(headers)) {
          if (key.toLowerCase() !== 'set-cookie') continue
          const list = headers[key]
          if (!list) continue
          headers[key] = list.map((cookie) => {
            if (/samesite=/i.test(cookie)) return cookie
            changed = true
            return `${cookie}; SameSite=None; Secure`
          })
        }
      }
      callback(changed ? { responseHeaders: headers } : {})
    })
    // Match passport routes only for the active brand, including page-login identity mode.
    guestSession.webRequest.onBeforeSendHeaders((details, callback) => {
      const headers = { ...details.requestHeaders }
      if (isPassportApiUrl(details.url, passportApiOrigins(this.currentEnv()))) {
        headers['X-Device-Info'] = 'platform=websdk'
        // Debug identity (official debugAccountInfo): the page-login session wins when enabled.
        const cookie = this.passportHeader()
        if (cookie) {
          const cookieKey =
            Object.keys(headers).find((k) => k.toLowerCase() === 'cookie') ?? 'Cookie'
          headers[cookieKey] = mergeCookieHeader(headers[cookieKey], cookie)
        }
      }
      callback({ requestHeaders: headers })
    })
    guestSession.setPermissionCheckHandler(
      (wc, permission, requestingOrigin, details) =>
        (!wc || wc === this.contents) &&
        (permission !== 'geolocation' || this.location.canRequest) &&
        this.permissions.check(
          permission,
          details.securityOrigin ?? requestingOrigin ?? details.requestingUrl ?? '',
          details.mediaType ? [details.mediaType] : []
        )
    )
    guestSession.setPermissionRequestHandler((contents, permission, callback, details) => {
      const documentId = this.documentId
      if (!contents || contents !== this.contents || !documentId) return callback(false)
      const current = () =>
        contents === this.contents &&
        documentId === this.documentId &&
        (permission !== 'geolocation' || this.location.canRequest)
      const requestingUrl =
        ('securityOrigin' in details ? details.securityOrigin : undefined) ??
        details.requestingUrl ??
        (details.isMainFrame ? contents.getURL() : '')
      const request = () =>
        current() &&
        this.permissions.request(
          permission,
          requestingUrl,
          'mediaTypes' in details ? (details.mediaTypes ?? []) : [],
          (origin, _, scopes, signal) =>
            confirmGuestPermission(origin, scopes, signal, this.permissionLanguage())
        )
      const ready = permission === 'geolocation' ? this.locationReady : Promise.resolve()
      void ready.then(request).then(
        (allowed) => callback(allowed && current()),
        () => callback(false)
      )
    })
  }

  /** Called from the main window's `will-attach-webview`; hardens every webview the renderer creates. */
  hardenWebPreferences(
    prefs: WebPreferences & { preloadURL?: string },
    params: Record<string, string>
  ): void {
    delete prefs.preloadURL
    const wantsGuestPreload = params['preload'] !== undefined || prefs.preload !== undefined
    if (wantsGuestPreload) prefs.preload = GUEST_PRELOAD
    prefs.nodeIntegration = false
    prefs.nodeIntegrationInSubFrames = false
    prefs.contextIsolation = true
    prefs.sandbox = true
    // Let Chromium paint the document's own Canvas. A transparent surface
    // over the shell's white backing makes dark-scheme default text invisible.
    prefs.transparent = false
    prefs.webSecurity = true
    prefs.allowRunningInsecureContent = false
    prefs.experimentalFeatures = false
  }

  get guestPreloadPath(): string {
    return GUEST_PRELOAD
  }

  attach(webContentsId: number): Promise<void> {
    const contents = webContents.fromId(webContentsId)
    if (!contents) throw new Error(`webContents ${webContentsId} not found`)
    if (this.guest === contents) {
      // A failed first CDP round is retriable, but the WebContents listeners below must only be
      // installed once for this guest.
      return this.attachPromise ?? this.applyInitialEmulation(contents)
    }
    this.detach()
    this.guest = contents
    this.screen = new ScreenPolicy(this.screen.entries)
    this.rendererReady = false
    this.attachError = null
    this.pageConsole.navigate('about:blank')

    // The empty webview loads about:blank while CDP and the JSAPI bridge attach.
    // Remove only that initial entry, preserving redirects and the first page's
    // own history (including pushState from an inline script).
    let firstDocument = true
    const discardBootstrap = (url: string) => {
      if (!url || url === 'about:blank') return
      this.firstRequest = null
      if (!firstDocument) return
      firstDocument = false
      const history = contents.navigationHistory
      if (history.getActiveIndex() > 0 && history.getEntryAtIndex(0)?.url === 'about:blank') {
        history.removeEntryAtIndex(0)
      }
    }
    // Ask Chromium for the matching metrics as soon as the real destination
    // is known, including MCP, link clicks and redirects. Only a commit consumes
    // the first URL's view-meta or clears the previous document's tag.
    let pendingScreen = false
    const update = (policy = this.screen) => {
      void this.applyScreen(contents, policy).catch((err) =>
        log.warn('screen orientation failed', err)
      )
    }
    const preview = (e: { isMainFrame: boolean; isSameDocument: boolean; url: string }) => {
      if (
        this.guest !== contents ||
        this.pageClosed ||
        !e.isMainFrame ||
        e.isSameDocument ||
        !e.url
      )
        return
      pendingScreen = true
      update(this.screen.preview(e.url))
    }
    // Page-initiated main-frame loads (including history and reload) can
    // originate in timers. Explicit shell / MCP loads use WebContents APIs.
    contents.on('will-navigate', (event) => {
      if (this.guest === contents && this.pageClosed) event.preventDefault()
    })
    contents.on('did-start-navigation', (e) => {
      if (this.guest !== contents || !e.isMainFrame || e.isSameDocument) return
      if (firstDocument || contents.getURL() === 'about:blank')
        this.firstRequest = isPreviewableUrl(e.url) ? e.url : null
      if (!this.rendererReady && !this.startingPage && /^https?:/i.test(e.url)) {
        this.startingPage = true
      }
    })
    contents.on('did-start-navigation', preview)
    contents.on('did-redirect-navigation', preview)
    contents.on('did-stop-loading', () => {
      if (pendingScreen && this.guest === contents) update()
      pendingScreen = false
    })
    contents.on('did-navigate', (_e, url) => {
      if (this.guest !== contents) return
      pendingScreen = false
      this.screen.navigate(url)
      this.rendererLost = false
      update()
      discardBootstrap(url)
      this.sockets.navigate(url)
      this.pageConsole.navigate(url)
      this.endDocument(true)
      if (this.location.navigate()) this.syncLocation()
      this.setUrl(url)
    })
    contents.on('did-navigate-in-page', (_e, url, main) => {
      if (main && this.guest === contents && !this.pageClosed) {
        this.screen.navigate(url, true)
        update()
        this.setUrl(url)
      }
    })
    contents.on('page-title-updated', (_e, title) => {
      if (this.guest !== contents || this.pageClosed) return
      this.lastTitle = title
      this.emit('title', title)
    })
    contents.on('console-message', (event) => {
      if (this.guest !== contents || contents.isDestroyed()) return
      const frame = event.frame
      if (frame?.detached) return
      const url = frame && URL.parse(frame.url)
      if (url && isPrivateDiagnosticHost(url)) return
      this.pageConsole.append({
        ts: Date.now(),
        level: normaliseLevel(event.level),
        message: event.message,
        source: event.sourceId,
        line: event.lineNumber
      })
    })
    contents.on('did-fail-load', (_e, code, description, url, isMainFrame) => {
      if (!isMainFrame || code === -3 || this.guest !== contents) return
      if (contents.getURL().split('#')[0] === url.split('#')[0]) {
        discardBootstrap(url)
        this.endDocument()
        this.rendererLost = false
      }
      this.emit('loadFailed', { url, code, description })
    })
    contents.on('render-process-gone', (_e, details) => {
      if (this.guest !== contents) return
      this.initialNavigation.cancel()
      this.rendererLost = true
      this.endDocument()
      log.error('guest renderer gone', details)
    })
    contents.on('destroyed', () => {
      if (this.guest === contents) this.detach()
    })

    return this.applyInitialEmulation(contents)
  }

  private applyInitialEmulation(contents: WebContents): Promise<void> {
    this.attachError = null
    const initialDevice = this.device
    const initialViewport = this.viewport
    let shared: Promise<void>
    shared = this.applyEmulation(contents, initialDevice, 'all', initialViewport)
      .then(() => {
        // The webview may have been replaced or destroyed while CDP commands were in flight.
        if (this.guest !== contents || contents.isDestroyed()) return
        log.info(`guest emulation attached: wc#${contents.id}`)
      })
      .catch((err) => {
        // A rejected shared promise must not poison every renderer retry for this same guest.
        if (this.guest === contents && this.attachPromise === shared) {
          this.attachPromise = null
          this.attachError = err instanceof Error ? err.message : String(err)
        }
        throw err
      })
    this.attachPromise = shared
    return shared
  }

  /** Electron logs the entire rejected <webview>.loadURL IPC error, including
   * the requested query. Return only a disposition to the owning shell. */
  async loadPage(
    host: WebContents,
    id: number,
    url: string,
    record?: () => Promise<unknown>
  ): Promise<'loaded' | 'aborted' | 'failed'> {
    const guest = this.contents
    if (
      !guest ||
      guest.id !== id ||
      guest.hostWebContents !== host ||
      guest.getType() !== 'webview'
    )
      return 'aborted'
    if (typeof url !== 'string' || !/^https?:/i.test(url) || !URL.canParse(url)) return 'failed'
    try {
      await this.navigate(guest, url, record)
      return this.contents === guest ? 'loaded' : 'aborted'
    } catch (reason) {
      if (reason && typeof reason === 'object' && 'code' in reason && reason.code === 'ERR_ABORTED')
        return 'aborted'
      return 'failed'
    }
  }

  registerDocument(id: string) {
    if (!this.pageClosed) this.documentId = id
  }

  isCurrentDocument(host: WebContents, id: number, documentId: string): boolean {
    const guest = this.contents
    return (
      !!guest &&
      guest.id === id &&
      guest.getType() === 'webview' &&
      guest.hostWebContents === host &&
      !!this.documentId &&
      this.documentId === documentId
    )
  }

  previewGuard(url: string) {
    const guest = this.contents
    const revision = this.previewRevision
    return () =>
      !!guest &&
      guest === this.contents &&
      revision === this.previewRevision &&
      !this.pageClosed &&
      !guest.isLoadingMainFrame() &&
      guest.getURL() === url
  }

  // A screenshot must neither supersede nor straddle a device/network change.
  queueCapture<T>(work: () => Promise<T>): Promise<T> {
    return this.cdpQueue.ordered(work)
  }

  /** Electron 44's window-setup.ts caches webview visibility independently of
   * Chromium's frame visibility. Use the single-frame notification from
   * guest-view-manager.ts. Never emit a visibility event on the whole window.
   * This private send can silently fail, so only a preload reading confirms it. */
  setPageVisibility(host: WebContents, id: number, documentId: string, hidden: boolean): boolean {
    const guest = this.contents
    if (!guest || !this.isCurrentDocument(host, id, documentId) || typeof hidden !== 'boolean')
      return false
    const target = guest as WebContents & {
      _sendInternal?: (
        channel: 'GUEST_INSTANCE_VISIBILITY_CHANGE',
        state: 'hidden' | 'visible'
      ) => void
    }
    if (typeof target._sendInternal !== 'function') return false
    target._sendInternal('GUEST_INSTANCE_VISIBILITY_CHANGE', hidden ? 'hidden' : 'visible')
    return true
  }

  // The simulator covers a still-running webview on close. Retire its grants
  // immediately, without treating it as a navigation or clearing console history.
  closeDocument(host: WebContents, documentId?: string): void {
    const guest = this.contents
    if (!guest || guest.hostWebContents !== host) return
    if (this.pageClosed || (documentId && documentId !== this.documentId)) return
    this.sockets.clear()
    this.closedPage = { url: guest.getURL(), title: guest.getTitle() }
    this.revokeDocument(false)
    if (guest.isLoadingMainFrame()) guest.stop()
  }

  private endDocument(committed = false): void {
    this.closedPage = undefined
    if (!committed) {
      this.sockets.clear()
      this.pageConsole.navigate('about:blank')
    }
    this.revokeDocument(committed)
  }

  private revokeDocument(committed: boolean): void {
    this.documentId = undefined
    this.permissions.cancelPending()
    consentBroker.cancelAll()
    this.previewRevision++
    this.emit('documentEnded', committed)
  }

  private detach(): void {
    if (!this.guest) return
    this.invalidateNetworkRequest()
    this.releaseInspector?.(this.guest)
    const dbg = this.contents?.debugger
    dbg?.off('detach', this.onDebuggerDetach)
    this.insetSession = undefined
    this.location.detached()
    if (dbg?.isAttached() && !this.networkReleased) dbg.detach()
    this.networkProfile = 'normal'
    this.networkPlan = undefined
    this.networkApplying = false
    this.networkNeedsReset = false
    this.endDocument()
    // Any CDP operation completing for the old guest is stale and must not acknowledge a command
    // that targets the replacement guest.
    this.emulationGeneration++
    this.initialNavigation.cancel()
    this.guest = null
    this.network.clear()
    this.rendererLost = false
    this.startingPage = false
    this.firstRequest = null
    this.attachPromise = null
    this.rendererReady = false
    this.attachError = null
    this.emit('detached')
  }

  async markRendererReady(webContentsId: number): Promise<void> {
    const contents = webContents.fromId(webContentsId)
    if (!contents || contents !== this.guest || contents.isDestroyed()) {
      throw new Error(`webContents ${webContentsId} is not the active guest`)
    }
    // Electron can settle the renderer's loadURL promise on the initial about:blank
    // while the first real main-frame navigation is still provisional.
    if (!this.rendererLost && contents.isLoadingMainFrame()) {
      await new Promise<void>((resolve, reject) => {
        const cleanup = () => {
          contents.off('did-stop-loading', onStop)
          contents.off('render-process-gone', onGone)
          contents.off('destroyed', onDestroyed)
        }
        const onStop = () => {
          if (contents.isLoadingMainFrame()) return
          cleanup()
          resolve()
        }
        const onGone = () => {
          cleanup()
          resolve()
        }
        const onDestroyed = () => {
          cleanup()
          reject(new Error('guest destroyed during startup navigation'))
        }
        contents.on('did-stop-loading', onStop)
        contents.once('render-process-gone', onGone)
        contents.once('destroyed', onDestroyed)
      })
    }
    if (contents !== this.guest || contents.isDestroyed())
      throw new Error('startup guest was replaced')
    if (this.rendererReady) return
    this.rendererReady = true
    this.attachError = null
    this.emit('attached', contents)
    log.info(`guest ready: wc#${contents.id}`)
  }

  /**
   * Authorise a main-process capability requested through the injected JSAPI bridge. The caller's
   * `url` field is intentionally ignored: only the active guest WebContents can establish origin.
   */
  async requestPagePermission(
    host: WebContents,
    documentId: string | undefined,
    permission: 'clipboard-read' | 'clipboard-write'
  ): Promise<(() => boolean) | null> {
    const guest = this.contents
    if (!guest || !documentId || !this.isCurrentDocument(host, guest.id, documentId)) return null
    const origin = permissionOrigin(guest.getURL())
    if (!origin) return null
    const allowed = await this.permissions.request(
      permission,
      origin,
      [],
      (site, _, scopes, signal) =>
        confirmGuestPermission(site, scopes, signal, this.permissionLanguage())
    )
    if (!allowed) return null
    const current = this.permissions.grant(origin, permission)
    return () =>
      current() &&
      this.contents === guest &&
      this.isCurrentDocument(host, guest.id, documentId) &&
      permissionOrigin(guest.getURL()) === origin
  }

  private setUrl(url: string): void {
    // A same-document A → B → A must still retire work started for the first A.
    if (url !== this.lastUrl) this.previewRevision++
    this.lastUrl = url
    this.emit('navigated', url)
  }

  get contents(): WebContents | null {
    return this.guest && !this.guest.isDestroyed() ? this.guest : null
  }

  private readonly onDebuggerDetach = (_event: unknown, reason: string) => {
    this.sockets.stop(true)
    log.warn(`guest debugger detached: ${reason}`)
    this.invalidateNetworkRequest()
    this.insetSession = undefined
    if (this.location.ownsOverride) this.permissions.resetLocationGrants()
    this.location.detached()
    if (this.contents) {
      this.commitNetwork(this.contents, 'normal')
      this.releaseInspector?.(this.contents)
    }
  }

  private commitNetwork(
    guest: WebContents,
    profile: NetworkProfile,
    needsReset = false,
    applying = false,
    plan?: NetworkPlan
  ) {
    if (
      this.contents !== guest ||
      (this.networkProfile === profile &&
        this.networkPlan === plan &&
        this.networkNeedsReset === needsReset &&
        this.networkApplying === applying)
    )
      return
    this.networkProfile = profile
    this.networkPlan = plan
    this.networkApplying = applying
    this.networkNeedsReset = needsReset
    this.emit('networkChanged', {
      id: guest.id,
      profile,
      ...(plan && { custom: plan.custom }),
      ...(applying && { applying: true }),
      ...(needsReset && { needsReset })
    })
  }

  setNetworkProfile(
    host: WebContents,
    id: number,
    input: NetworkProfile | CustomNetwork,
    client?: Parameters<typeof planCustomNetwork>[1]
  ): Promise<boolean> {
    const guest = this.contents
    if (
      !guest ||
      guest.id !== id ||
      guest.getType() !== 'webview' ||
      guest.hostWebContents !== host
    )
      return Promise.resolve(false)
    if (isCustomNetwork(input))
      return this.applyNetwork(guest, input.profile, planCustomNetwork(input, client))
    if (typeof input !== 'string' || !networkProfiles.includes(input)) return Promise.resolve(false)
    return this.applyNetwork(guest, input)
  }

  get offlineSimulation(): boolean {
    return !this.networkNeedsReset && this.networkProfiles[this.networkProfile].offline
  }

  hasNetworkOverride(guest: WebContents): boolean {
    return this.contents === guest && !this.networkReleased
  }

  // Chromium can clear navigator.onLine while our separate CDP session
  // continues to block fetch. Reapply the current rule without ever releasing
  // traffic, publishing another profile or reviving a previous identity.
  reassertNetwork(guest: WebContents, disconnected = false) {
    // A prepared command belongs to the old inspector. Once a write starts,
    // the queue will finish it first and we replay the actual committed rule.
    if (disconnected && this.contents === guest) this.networkPreparation?.controller.abort()
    const epoch = this.networkEpoch
    const current = () => this.networkEpoch === epoch && this.hasNetworkOverride(guest)
    return this.cdpQueue.ordered(async () => {
      if (!current() || this.networkNeedsReset || !guest.debugger.isAttached()) return
      try {
        await writeNetworkProfile(
          guest.debugger,
          this.networkProfiles,
          this.networkProfile,
          undefined,
          this.networkPlan,
          current
        )
      } catch {
        if (!current()) return
        this.commitNetwork(guest, this.networkProfile, true, false, this.networkPlan)
        log.warn('could not restore network after inspector disconnect')
      }
    })
  }

  resetNetwork(): void {
    const guest = this.contents
    if (!guest) return
    this.networkEpoch++
    void this.applyNetwork(guest, 'normal').catch(() => log.warn('network reset failed'))
  }

  private invalidateNetworkRequest(sessionEnded = true) {
    // A normal user switch must drain a queued offline replay first so
    // Chromium still generates its genuine return-to-online notification.
    // Only a reset of identity or session may discard the previous rule.
    if (sessionEnded) this.networkEpoch++
    this.networkRequest++
    this.networkPreparation?.controller.abort()
    this.networkPreparation = undefined
  }

  cancelNetworkChange(host: WebContents, id: number, request: number): boolean {
    const guest = this.contents
    const pending = this.networkPreparation
    if (
      !guest ||
      guest.id !== id ||
      guest.hostWebContents !== host ||
      !pending ||
      pending.request !== request ||
      pending.controller.signal.aborted
    )
      return false
    pending.controller.abort()
    return true
  }

  private async applyNetwork(
    guest: WebContents,
    profile: NetworkProfile,
    planning?: Promise<NetworkPlan>
  ): Promise<boolean> {
    const reset = profile === 'normal' && !planning
    this.invalidateNetworkRequest(false)
    const request = this.networkRequest
    const current = () => this.contents === guest && request === this.networkRequest
    const release = () => {
      if (current() && this.networkReleased) this.releaseInspector?.(guest)
    }
    const write = async (plan?: NetworkPlan) => {
      // A queued reset must still release the previous identity's overrides
      // before any subsequent simulation starts.
      if (this.contents !== guest || (!reset && !current())) return false
      const dbg = guest.debugger
      if (reset && this.networkReleased) {
        release()
        return true
      }
      if (!dbg.isAttached()) {
        if (current()) this.releaseInspector?.(guest)
        return false
      }
      const apply = (next: NetworkProfile, active?: NetworkPlan) =>
        writeNetworkProfile(
          dbg,
          this.networkProfiles,
          next,
          () => {
            if (dbg.isAttached())
              this.commitNetwork(guest, next, this.networkNeedsReset, true, active)
          },
          active,
          next === 'normal' && !active ? undefined : current
        )
      try {
        await apply(profile, plan)
        if (!reset && !current()) throw new Error('Network change superseded')
        if (this.contents !== guest || !dbg.isAttached()) return false
        this.commitNetwork(guest, profile, false, false, plan)
        if (plan) log.info('custom traffic limits: ' + plan.source)
        return true
      } catch {
        if (this.contents !== guest) return false
        // A partial write can leave fetch and navigator.onLine inconsistent.
        // Release both overrides, even when the requested change was a reset.
        try {
          await apply('normal')
        } catch {
          if (this.contents !== guest) return false
          // A network recovery must not switch a live location watcher
          // to the system provider. Keep the session for an explicit retry.
          if (dbg.isAttached() && this.location.ownsOverride) {
            this.commitNetwork(guest, this.networkProfile, true, false, this.networkPlan)
            log.warn('network reset failed during browser location simulation')
            return false
          }
          if (dbg.isAttached()) dbg.detach()
          await this.sendEmulation(guest, this.device, 'all', this.viewport)
        }
        this.commitNetwork(guest, 'normal')
        if (current()) log.warn('could not apply simulator network conditions')
        return false
      } finally {
        release()
      }
    }
    if (reset) return this.cdpQueue.ordered(write)

    // Readiness and planning run outside the device queue. A pending capture
    // can still delay the first write, so keep cancellation live until then.
    const controller = new AbortController()
    const { signal } = controller
    this.networkPreparation = { request, controller }
    const notify = (stage: NetworkPreparation['stage']) =>
      this.emit('networkPreparation', { id: guest.id, request, stage })
    let visible = false
    let started = false
    const timer = setTimeout(() => {
      visible = true
      notify('waiting')
    }, 350)
    const finish = () => {
      clearTimeout(timer)
      if (this.networkPreparation?.request === request) this.networkPreparation = undefined
      if (signal.aborted) notify('cancelled')
      else if (visible) notify('done')
    }
    const cancelled = new Promise<null>((resolve) => {
      signal.addEventListener('abort', () => resolve(null), { once: true })
    })
    try {
      const ready = this.holdInspector?.(guest, signal) ?? true
      const prepared = await Promise.race([Promise.all([ready, planning]), cancelled])
      if (!prepared?.[0] || !current() || signal.aborted) return false
      const queued = this.cdpQueue.ordered(async () => {
        if (signal.aborted || !current()) return false
        started = true
        finish()
        return write(prepared[1])
      })
      return (await Promise.race([queued, cancelled])) ?? false
    } catch {
      return false
    } finally {
      if (!started) {
        finish()
        // A previous identity's queued reset may still own the inspector.
        // Recheck ownership after that reset without delaying the cancel reply.
        if (current()) void this.cdpQueue.ordered(async () => release())
      }
    }
  }

  setLocation(settings: LocationPreferences) {
    const owned = this.location.ownsOverride
    if (!this.location.configure(settings)) return
    if (!owned || !settings.syncBrowserLocation) this.permissions.resetLocationGrants()
    this.syncLocation()
  }

  private syncLocation() {
    const guest = this.contents
    if (!guest) return
    this.locationReady = this.cdpQueue.ordered(async () => {
      if (this.contents !== guest) return
      if (process.env['LARTO_NO_EMULATION']) return this.location.apply()
      if (!guest.debugger.isAttached()) {
        try {
          await this.sendEmulation(guest, this.device, 'all', this.viewport)
        } catch {
          if (guest === this.contents && !guest.debugger.isAttached()) this.location.detached()
        }
      } else await this.location.apply(guest.debugger)
    })
  }

  setLanguage(profile: LanguageProfile): void {
    const previous = this.language
    this.language = profile
    const contents = this.contents
    if (!contents || process.env['LARTO_NO_EMULATION'] || previous?.locale === profile.locale)
      return
    this.languageReady = this.cdpQueue.ordered(async () => {
      if (contents !== this.contents || !contents.debugger.isAttached()) return
      await this.applyLanguage(contents, profile)
    })
  }

  private async applyLanguage(contents: WebContents, profile: LanguageProfile): Promise<void> {
    const { acceptLanguage, locale } = profile
    const dbg = contents.debugger
    // An empty UA keeps the simulator's per-device Lark UA. Empty language
    // values restore Chromium's native preferences, including other locales.
    const results = await Promise.allSettled([
      dbg.sendCommand('Emulation.setUserAgentOverride', { userAgent: '', acceptLanguage }),
      dbg.sendCommand('Emulation.setLocaleOverride', { locale })
    ])
    // A separate debugger (e.g. Sensors) can own the locale override.
    if (results.some((r) => r.status === 'rejected'))
      log.warn('simulator language override unavailable')
  }

  // A later observer session would otherwise restore zero insets on the next
  // navigation. Keep the independent inset session last, even after recording stops.
  private async renewInsetSession(contents: WebContents, targetId: string) {
    const dbg = contents.debugger
    const previous = this.insetSession
    const { sessionId } = await dbg.sendCommand('Target.attachToTarget', {
      targetId,
      flatten: true
    })
    if (!sessionId) throw Error('Missing inset session')
    if (contents !== this.contents) {
      await dbg.sendCommand('Target.detachFromTarget', { sessionId }).catch(() => {})
      return
    }
    this.insetSession = sessionId
    if (previous) await dbg.sendCommand('Target.detachFromTarget', { sessionId: previous })
  }
  private applyInsets(contents: WebContents, device: DeviceSpec, display: Display) {
    const bottom = device.homeIndicator ? SIM_HOME_INDICATOR_HEIGHT : 0
    const side = display.sideInset
    // The simulated navigation/status bars are outside the webview.
    // Send explicit zeroes too, so changing to PC clears the iPhone inset.
    return contents.debugger
      .sendCommand(
        'Emulation.setSafeAreaInsetsOverride',
        {
          insets: {
            left: side,
            top: 0,
            right: side,
            bottom,
            bottomMax: bottom,
            ...(side ? { leftMax: side, rightMax: side } : {})
          }
        },
        ...(this.insetSession ? [this.insetSession] : [])
      )
      .catch((error: unknown) => {
        if (!/wasn't found|method not found|not supported/i.test(String(error))) throw error
        log.warn('CSS safe-area emulation unavailable')
      })
  }

  /** Blink reapplies CDP sessions in attachment order on every document commit.
   * Attach our own emulation session last, including when the dock is reopened.
   * Only Larto's debugger is reconnected. The inspector stays on its target. */
  async restoreAfterDock(contents: WebContents): Promise<void> {
    if (process.env['LARTO_NO_EMULATION']) return
    await this.cdpQueue.ordered(async () => {
      if (this.contents !== contents) return
      const dbg = contents.debugger
      // Dropping the network session would briefly allow real traffic and
      // dispatch a spurious online event as the user opens the inspector.
      // Detaching would also release an active geolocation override to
      // watchPosition listeners on the current page.
      const preserveSession = this.location.ownsOverride || this.sockets.recording
      if (dbg.isAttached() && this.networkReleased && !preserveSession) {
        this.sockets.stop(true)
        dbg.off('detach', this.onDebuggerDetach)
        dbg.detach()
        this.insetSession = undefined
      } else if (dbg.isAttached() && preserveSession) {
        // Blink restores the last session's CSS safe area on every new page.
        // Reconnect only the inset session, preserving location and socket watches.
        const { targetInfo } = await dbg.sendCommand('Target.getTargetInfo')
        await this.renewInsetSession(contents, targetInfo.targetId)
        if (contents !== this.contents) return
      }
      await this.sendEmulation(contents, this.device, 'all', this.viewport)
      if (this.networkProfile !== 'normal' || this.networkPlan)
        await writeNetworkProfile(
          dbg,
          this.networkProfiles,
          this.networkProfile,
          undefined,
          this.networkPlan
        )
      log.debug(`guest emulation restored after dock: wc#${contents.id}`)
    })
  }

  get currentDevice(): DeviceSpec {
    return this.device
  }

  get currentDisplay(): Display {
    return this.display
  }

  async setOrientation(webContentsId: number, command: OrientationCommand): Promise<Display> {
    const contents = this.contents
    if (!contents || contents.id !== webContentsId) throw new Error('simulator is not attached')
    if (command.kind === 'reset') {
      const manual = this.screen.manual
      this.screen = new ScreenPolicy(this.screen.entries)
      this.screen.manual = manual
    }
    await this.applyScreen(contents, this.screen, command)
    return this.display
  }

  /** Serialize with dock restoration and device switches, without superseding
   * a reload. Compare inside the queue so a quick rotate back cannot be lost. */
  private applyScreen(contents: WebContents, policy: ScreenPolicy, command?: OrientationCommand) {
    return this.cdpQueue.ordered(async () => {
      if (this.contents !== contents || (command && this.screen !== policy)) return
      const device = this.device
      const { tag, manual, sdk } = policy
      if (command?.kind === 'rotate') {
        if (
          command.deviceId !== device.id ||
          this.intendedDevice.id !== device.id ||
          device.platform === 'pc' ||
          policy.display(device).locked
        )
          return
        policy.manual = !manual
      } else if (command?.kind === 'sdk') {
        const angles = policy.entry(device)?.sdk
        if (
          !command.documentId ||
          command.documentId !== this.documentId ||
          command.deviceId !== device.id ||
          this.intendedDevice.id !== device.id ||
          !angles ||
          (command.value !== null && !Object.hasOwn(angles, command.value))
        )
          return
        policy.sdk = command.value === null ? null : { deviceId: device.id, value: command.value }
      } else if (command?.kind === 'tag') {
        // A SPA can replace its URL on the same turn as updateMeta. A reload
        // can keep that very URL but creates a different document.
        if (!command.documentId || this.documentId !== command.documentId) return
        policy.tag = readOrientation(command.value)
      }
      const display = policy.display(device)
      if (device.platform === 'pc') {
        this.commitDisplay(display, this.viewport)
        return
      }
      const viewport = display.landscape
        ? policy.entry(device)!.viewport
        : device.baseId
          ? guestViewport(device)
          : findDeviceProfile(this.profiles, device.id).viewport
      if (
        (this.replayDisplay || display.angle !== this.display.angle) &&
        !process.env['LARTO_NO_EMULATION']
      ) {
        try {
          await this.sendEmulation(contents, device, 'all', viewport, display)
        } catch (error) {
          if (command?.kind === 'rotate') policy.manual = manual
          if (command?.kind === 'tag' && command.documentId === this.documentId) policy.tag = tag
          if (command?.kind === 'sdk' && command.documentId === this.documentId) policy.sdk = sdk
          // A failed safe-area/touch command can leave metrics already applied.
          // Restore the last complete snapshot. Retry even an equal size if that fails.
          if (this.contents === contents) {
            this.replayDisplay = true
            await this.sendEmulation(contents, device, 'all', this.viewport, this.display)
            this.replayDisplay = false
          }
          throw error
        }
      }
      if (this.contents !== contents) return
      // A document can commit while CDP is installing the new metrics.
      if (
        command &&
        (policy !== this.screen ||
          ('documentId' in command && command.documentId !== this.documentId))
      ) {
        this.replayDisplay = true
        return
      }
      this.commitDisplay(display, viewport)
    })
  }

  private commitDisplay(display: Display, viewport: DeviceProfile['viewport']) {
    this.replayDisplay = false
    const old = this.display
    this.viewport = viewport
    this.display = display
    // A custom device may change size, safe area or rotation policy under the same id.
    if (!isDeepStrictEqual(old, display)) this.emit('display', display)
  }

  /** Only published together with currentDevice after the CDP queue commits. */
  get currentViewport() {
    return { ...this.viewport }
  }

  get state() {
    return {
      attached: !!this.contents && this.rendererReady && !this.rendererLost,
      attaching: !!this.contents && !this.rendererReady && !this.rendererLost,
      error: this.rendererLost ? 'RENDERER_GONE' : this.attachError,
      url: this.closedPage?.url ?? this.contents?.getURL() ?? this.lastUrl,
      title: this.closedPage?.title ?? this.contents?.getTitle() ?? this.lastTitle,
      loading: this.contents?.isLoading() ?? false,
      canGoBack: this.contents?.navigationHistory.canGoBack() ?? false,
      deviceId: this.intendedDevice.id
    }
  }

  async setDevice(
    webContentsId: number,
    deviceId: string,
    viewport?: { width: number; height: number },
    options: { reload?: boolean; background?: boolean; requestId?: string } = {}
  ): Promise<void> {
    const profile = findDeviceProfile(this.profiles, deviceId)
    if (profile.device.id !== deviceId) throw new Error('unknown simulator device')
    const device = profile.device
    // A ResizeObserver callback can pass its renderer-side guard just before the user switches
    // away from PC. Recheck the in-flight target so a late IPC cannot restore stale PC metrics.
    if (options.background && device.id !== this.intendedDevice.id) return
    const nextViewport = viewport ?? profile.viewport
    if (
      options.background &&
      device.id === this.device.id &&
      this.viewport.width === nextViewport.width &&
      this.viewport.height === nextViewport.height
    ) {
      return
    }
    const generation = options.background ? this.emulationGeneration : ++this.emulationGeneration
    if (options.reload) this.interruptActiveReload()
    if (!options.background) this.intendedDevice = device
    const contents = webContents.fromId(webContentsId)
    log.debug(
      `set device start generation=${generation} device=${device.id} request=${options.requestId ?? '-'} reload=${!!options.reload} background=${!!options.background}`
    )
    try {
      if (!contents || contents.isDestroyed()) {
        throw new Error(`webContents ${webContentsId} not found`)
      }
      // The local start screen is shell UI over the bootstrap document.
      // Reloading it would race with an address submitted during emulation.
      const reload = options.reload && !this.onStartPage(contents)
      const applied = await this.applyEmulation(contents, device, 'all', nextViewport, generation)
      if (generation !== this.emulationGeneration) {
        log.debug(
          `set device superseded generation=${generation} current=${this.emulationGeneration} request=${options.requestId ?? '-'}`
        )
        if (options.requestId) {
          this.emit('deviceFailed', {
            deviceId: device.id,
            error: 'device request was superseded',
            requestId: options.requestId
          })
        }
        return
      }
      if (!applied) {
        if (options.requestId) {
          this.emit('deviceFailed', {
            deviceId: device.id,
            error: 'device request was superseded',
            requestId: options.requestId
          })
        }
        return
      }
      if (reload && !this.pageClosed) await this.reloadAndWait(contents, generation)
      if (generation !== this.emulationGeneration) {
        if (options.requestId) {
          this.emit('deviceFailed', {
            deviceId: device.id,
            error: 'device request was superseded during reload',
            requestId: options.requestId
          })
        }
        return
      }
      log.debug(
        `set device applied generation=${generation} device=${device.id} request=${options.requestId ?? '-'}`
      )
      this.emit('deviceApplied', {
        deviceId: device.id,
        viewport: this.currentViewport,
        requestId: options.requestId
      })
    } catch (err) {
      if (generation === this.emulationGeneration) {
        this.intendedDevice = this.device
        if (!this.rendererReady) this.attachError = err instanceof Error ? err.message : String(err)
        this.emit('deviceFailed', {
          deviceId: device.id,
          error: err instanceof Error ? err.message : String(err),
          requestId: options.requestId
        })
      } else if (options.requestId) {
        this.emit('deviceFailed', {
          deviceId: device.id,
          error: 'device request was superseded',
          requestId: options.requestId
        })
      }
      throw err
    }
  }

  /** Lets command surfaces acknowledge the completed CDP operation instead of guessing a delay. */
  waitForDeviceApplied(
    deviceId: string,
    requestId?: string,
    timeoutMs = DEVICE_APPLY_TIMEOUT_MS
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const matches = (info: { deviceId: string; requestId?: string }) =>
        info.deviceId === deviceId && info.requestId === requestId
      const onApplied = (info: { deviceId: string; requestId?: string }) => {
        if (!matches(info)) return
        cleanup()
        resolve()
      }
      const onFailed = (info: { deviceId: string; error: string; requestId?: string }) => {
        if (!matches(info)) return
        cleanup()
        reject(new Error(info.error))
      }
      const cleanup = () => {
        clearTimeout(timer)
        this.off('deviceApplied', onApplied)
        this.off('deviceFailed', onFailed)
      }
      const timer = setTimeout(() => {
        cleanup()
        reject(new Error(`timed out waiting for device ${deviceId}`))
      }, timeoutMs)
      this.on('deviceApplied', onApplied)
      this.on('deviceFailed', onFailed)
    })
  }

  failDeviceRequest(info: { deviceId: string; requestId: string; message: string }): void {
    this.emulationGeneration++
    this.interruptActiveReload()
    this.emit('deviceFailed', {
      deviceId: info.deviceId,
      requestId: info.requestId,
      error: info.message
    })
  }

  /**
   * Device changes are latest-wins, but Chromium only has one loading state per WebContents. A
   * second reload issued while the first is still loading can either share its `did-stop-loading`
   * event (false success) or emit no new `did-start-loading` event (timeout). Keep reloads on one
   * queue: a newer generation aborts the old waiter, stops its navigation, then starts and waits
   * for one fresh load cycle of its own.
   */
  private reloadAndWait(
    contents: WebContents,
    generation: number,
    requireLoaded = false,
    checkTarget?: () => void
  ): Promise<void> {
    const task = this.reloadQueue
      .catch(() => undefined)
      .then(() => this.runReload(contents, generation, requireLoaded, checkTarget))
    this.reloadQueue = task.then(
      () => undefined,
      () => undefined
    )
    return task
  }

  private interruptActiveReload(): void {
    const active = this.activeReload
    if (!active) return
    if (!active.contents.isDestroyed() && active.contents.isLoading()) {
      // Let the active waiter consume this navigation's real stop event. Its generation check
      // will reject it, and the queue will not start the newer reload before that event drains.
      active.contents.stop()
    } else {
      active.controller.abort()
    }
  }

  private async runReload(
    contents: WebContents,
    generation: number,
    requireLoaded: boolean,
    checkTarget?: () => void
  ): Promise<void> {
    if (contents !== this.contents) throw new Error('guest was replaced before reload')
    if (generation !== this.emulationGeneration) throw new Error('device reload was superseded')
    const controller = new AbortController()
    const active = { generation, contents, controller }
    this.activeReload = active
    try {
      checkTarget?.()
      // Stopping the very first request leaves no page to refresh. Device
      // changes and cache cleanup must not silently reopen a stopped page.
      if (this.firstRequest && (checkTarget || (!requireLoaded && !contents.isLoading()))) return
      await this.stopCurrentLoad(contents, controller.signal)
      // Keep a late stop notification from the cancelled navigation out of the fresh waiter's
      // event window; Electron dispatches these WebContents events on the next main-loop turn.
      await new Promise<void>((resolve) => setImmediate(resolve))
      if (controller.signal.aborted || generation !== this.emulationGeneration) {
        throw new Error('device reload was superseded')
      }
      checkTarget?.()
      await this.waitForFreshReload(contents, controller.signal, generation, requireLoaded)
    } finally {
      if (this.activeReload === active) this.activeReload = null
    }
  }

  private stopCurrentLoad(contents: WebContents, signal: AbortSignal): Promise<void> {
    if (!contents.isLoading()) return Promise.resolve()
    return new Promise((resolve, reject) => {
      let settled = false
      const cleanup = () => {
        clearTimeout(timer)
        contents.off('did-stop-loading', onStop)
        contents.off('destroyed', onDestroyed)
        signal.removeEventListener('abort', onAbort)
      }
      const settle = (error?: Error) => {
        if (settled) return
        settled = true
        cleanup()
        if (error) reject(error)
        else resolve()
      }
      const onStop = () => settle()
      const onDestroyed = () => settle(new Error('guest was destroyed while stopping a reload'))
      const onAbort = () => settle(new Error('device reload was superseded'))
      const timer = setTimeout(() => {
        settle(new Error('timed out stopping the previous device reload'))
      }, 5_000)
      contents.on('did-stop-loading', onStop)
      contents.once('destroyed', onDestroyed)
      signal.addEventListener('abort', onAbort, { once: true })
      if (signal.aborted) return onAbort()
      contents.stop()
    })
  }

  private waitForFreshReload(
    contents: WebContents,
    signal: AbortSignal,
    generation: number,
    requireLoaded: boolean
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      let settled = false
      let started = false
      const cleanup = () => {
        clearTimeout(timer)
        contents.off('did-start-navigation', onStart)
        contents.off('did-finish-load', onFinish)
        contents.off('did-fail-load', onFail)
        contents.off('render-process-gone', onGone)
        contents.off('destroyed', onDestroyed)
        signal.removeEventListener('abort', onAbort)
      }
      const settle = (error?: Error) => {
        if (settled) return
        settled = true
        cleanup()
        if (error) reject(error)
        else resolve()
      }
      const onStart = (
        details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>
      ) => {
        if (details.isMainFrame && !details.isSameDocument) {
          if (started && requireLoaded) return settle(new Error('page reload was superseded'))
          started = true
          log.debug(`device reload main navigation started generation=${generation}`)
        }
      }
      const onFinish = () => {
        log.debug(`device reload did-finish-load generation=${generation} started=${started}`)
        if (started) settle()
      }
      const onFail = (
        _event: Electron.Event,
        errorCode: number,
        errorDescription: string,
        _validatedURL: string,
        isMainFrame: boolean
      ) => {
        log.debug(
          `device reload did-fail-load generation=${generation} started=${started} main=${isMainFrame}`
        )
        // The emulation is already applied. A main-frame network error still completes this
        // reload attempt and the normal guest failure UI reports the page error.
        if (started && isMainFrame)
          settle(
            requireLoaded
              ? new Error(`page reload failed: ${errorDescription} (${errorCode})`)
              : undefined
          )
      }
      const onGone = () => settle(new Error('page renderer exited while reloading'))
      const onDestroyed = () => settle(new Error('guest was destroyed while reloading'))
      const onAbort = () => settle(new Error('device reload was superseded'))
      const timer = setTimeout(() => {
        log.warn(`device reload timed out generation=${generation} started=${started}`)
        settle(new Error('timed out waiting for the device reload'))
      }, 15_000)
      contents.on('did-start-navigation', onStart)
      contents.on('did-finish-load', onFinish)
      contents.on('did-fail-load', onFail)
      contents.once('render-process-gone', onGone)
      contents.once('destroyed', onDestroyed)
      signal.addEventListener('abort', onAbort, { once: true })
      if (signal.aborted) return onAbort()
      try {
        // A user-requested MCP reload must not report a successful refresh
        // of about:blank. Retain the exact request, including its fragment.
        if (this.firstRequest) {
          void contents
            .loadURL(this.firstRequest)
            .catch(() => settle(new Error('first page did not load')))
        } else contents.reload()
      } catch (err) {
        settle(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  /**
   * DevTools "select an element" needs real mouse events: with touch emulation on, the browser
   * turns hovers and clicks into touch gestures and the inspect overlay never highlights or picks
   * (stock DevTools device mode disables touch for the same reason). Suspend touch emulation
   * while inspect mode is active and restore the preset afterwards.
   */
  async setInspecting(on: boolean): Promise<void> {
    if (this.inspecting === on) return
    const previous = this.inspecting
    this.inspecting = on
    const contents = this.contents
    try {
      if (contents)
        await this.applyEmulation(
          contents,
          this.device,
          'touch',
          this.viewport,
          this.emulationGeneration
        )
    } catch (err) {
      this.inspecting = previous
      throw err
    }
  }

  /**
   * Device emulation through CDP. `webContents.enableDeviceEmulation` has no effect on
   * <webview> guests (verified on Electron 44), so we drive Emulation.* directly. Use explicit
   * CSS dimensions for both presets and the measured PC viewport. Zero would rely on native
   * widget updates, which can stop while occluded even as screen.width and getSystemInfo change.
   */
  private async applyEmulation(
    contents: WebContents,
    device: DeviceSpec,
    scope: 'all' | 'touch' = 'all',
    viewport = this.viewport,
    generation = this.emulationGeneration
  ): Promise<boolean> {
    const applied = await this.cdpQueue.enqueue(async (isLatest) => {
      if (!isLatest() || generation !== this.emulationGeneration) return false
      const display = this.screen.display(device)
      const size = display.landscape ? this.screen.entry(device)!.viewport : viewport
      if (!process.env['LARTO_NO_EMULATION'])
        await this.sendEmulation(contents, device, scope, size, display)
      else if (this.location.ownsOverride) await this.location.apply()
      if (generation !== this.emulationGeneration || contents !== this.contents) return false
      // Commit in the queue so a dock opened during the write replays the new size.
      if (scope === 'all') {
        if (device.id !== this.device.id || !display.supportsLock) this.screen.sdk = null
        this.device = device
        this.commitDisplay(display, size)
      }
      return true
    })
    return applied === true
  }

  private async sendEmulation(
    contents: WebContents,
    device: DeviceSpec,
    scope: 'all' | 'touch',
    viewport: DeviceProfile['viewport'],
    display = this.display
  ): Promise<void> {
    try {
      const dbg = contents.debugger
      const fresh = !dbg.isAttached()
      if (fresh) {
        dbg.attach('1.3')
        dbg.once('detach', this.onDebuggerDetach)
      }
      const mobile = device.platform !== 'pc'
      const touch = mobile && !this.inspecting
      // Fire the commands back-to-back (the session processes them in order): on attach this
      // races the first navigation, so every round trip saved is emulation the page sees earlier.
      const commands: Promise<unknown>[] = []
      if (fresh && this.location.ownsOverride) commands.push(this.location.apply(dbg))
      if (fresh && this.language?.locale) commands.push(this.applyLanguage(contents, this.language))
      if (scope === 'all') {
        commands.push(
          dbg.sendCommand('Emulation.setDeviceMetricsOverride', {
            width: viewport.width,
            height: viewport.height,
            deviceScaleFactor: device.dpr,
            mobile,
            screenWidth: device.platform === 'pc' ? viewport.width || device.width : display.width,
            screenHeight:
              device.platform === 'pc' ? viewport.height || device.height : display.height,
            ...(mobile
              ? {
                  screenOrientation: display.landscape
                    ? {
                        type: display.angle === 270 ? 'landscapeSecondary' : 'landscapePrimary',
                        angle: display.angle
                      }
                    : { type: 'portraitPrimary', angle: 0 }
                }
              : {}),
            positionX: 0,
            positionY: 0
          }),
          this.applyInsets(contents, device, display)
        )
      }
      commands.push(
        dbg.sendCommand('Emulation.setTouchEmulationEnabled', {
          enabled: touch,
          maxTouchPoints: 5
        }),
        dbg.sendCommand('Emulation.setEmitTouchEventsForMouse', {
          enabled: touch,
          configuration: mobile ? 'mobile' : 'desktop'
        })
      )
      const results = await Promise.allSettled(commands)
      const failures = results
        .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
        .map((result) => result.reason)
      if (failures.length) throw new AggregateError(failures, 'one or more CDP commands failed')
    } catch (err) {
      log.warn('device emulation failed', err)
      throw err
    }
  }

  reloadPage(contents: WebContents): Promise<void> {
    if (this.contents !== contents || !this.rendererReady)
      throw new Error('guest is not ready to reload')
    return this.reloadAddress(contents)
  }

  private reloadAddress(contents: WebContents, checkTarget?: () => void): Promise<void> {
    const closed = this.closedPage
    if (!closed) return this.reloadAndWait(contents, this.emulationGeneration, true, checkTarget)
    // A covered page can still use the History API. Reload the address the user
    // closed, and check it again when the serialized reload actually starts.
    checkTarget?.()
    if (contents.getURL() !== closed.url) return this.navigate(contents, closed.url)
    return this.reloadAndWait(contents, this.emulationGeneration, true, () => {
      checkTarget?.()
      if (
        this.closedPage !== closed ||
        contents !== this.contents ||
        contents.getURL() !== closed.url
      )
        throw new Error('closed page changed before reload')
    })
  }

  async clearCache(
    webContentsId: number,
    selection: CacheSelection,
    documentId?: string | null
  ): Promise<void> {
    const contents = this.contents
    if (!contents || contents.id !== webContentsId || !this.rendererReady || this.clearing)
      throw new Error('guest is not ready to clear site data')
    const target = this.documentId
    const origin = permissionOrigin(contents.getURL())
    if (
      (documentId !== undefined && (documentId ?? undefined) !== target) ||
      (typeof selection === 'object' && (!documentId || !origin))
    )
      throw new ClearFailure('changed')
    let started = false
    const check = () => {
      if (
        this.contents !== contents ||
        this.documentId !== target ||
        contents.isLoadingMainFrame() ||
        permissionOrigin(contents.getURL()) !== origin
      )
        throw new ClearFailure(started ? 'interrupted' : 'changed')
    }
    check()
    this.clearing = true
    try {
      this.emit('clearingSite')
      const ses = contents.session
      const plan = await readClearPlan(selection, this.siteDataClient)
      check()
      started = true
      if (plan.caches) {
        await ses.clearCache()
        check()
        await ses.clearCodeCaches({})
      } else if (origin) {
        await clearOriginData(ses, origin, plan, check)
      }
      if (plan.partition) {
        check()
        this.clearConsole()
        await this.clearFiles?.()
        check()
        this.sockets.clear()
        this.network.clear()
        this.permissions.clear()
        try {
          await ses.clearStorageData()
        } finally {
          this.permissions.clear()
          clearNativeResources()
          this.clearConsole()
          // The partition wipe can fail after deleting cookies. Always restore
          // the current account mirror before returning, even after navigation.
          const sync = this.adoptAccountCookies()
          this.emit('restoringCookies', sync)
          await sync
        }
      }
      log.info(`guest data cleared using ${plan.source} plan`)
      try {
        await this.reloadAddress(contents, check)
      } catch (error) {
        throw new ClearFailure('reloadFailed', error)
      }
    } finally {
      this.clearing = false
    }
  }

  consoleEntries(limit = 100, level?: ConsoleEntry['level']): ConsoleEntry[] {
    return this.pageConsole.recent(limit, level)
  }

  clearConsole(): void {
    this.pageConsole.clear()
  }
}

async function confirmGuestPermission(
  origin: string,
  scopes: SitePermission[],
  signal: AbortSignal,
  lang: ResolvedLanguage
): Promise<boolean> {
  const win = getMainWindow()
  if (!win || win.isDestroyed() || signal.aborted) return false
  const zh = lang === 'zh-CN'
  const label = scopes
    .map((scope) => translate(lang, `permissions.${scope}`))
    .join(zh ? '和' : ' and ')
  const result = await dialog.showMessageBox(win, {
    type: 'question',
    signal,
    title: zh ? '网页权限请求' : 'Page Permission Request',
    message: zh ? `${origin} 请求「${label}」权限` : `${origin} requests permission for ${label}`,
    detail: zh
      ? '本次运行期间记住你的选择。可随时在地址栏的“网站权限”中重置。'
      : 'Your choice is remembered for this session. Reset it in Site permissions in the address bar.',
    buttons: zh ? ['允许本次运行', '拒绝'] : ['Allow for This Run', 'Deny'],
    defaultId: 1,
    cancelId: 1,
    noLink: true
  })
  return !signal.aborted && result.response === 0
}

function normaliseLevel(level: number | string): ConsoleEntry['level'] {
  switch (level) {
    case 0:
    case 'debug':
      return 'verbose'
    case 2:
    case 'warning':
      return 'warning'
    case 3:
    case 'error':
      return 'error'
    default:
      return 'info'
  }
}

function safeHost(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return ''
  }
}

export function isPrivateHost(host: string): boolean {
  if (!host) return false
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true
  const address = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host
  const family = isIP(address)
  if (family === 6) return address === '::1'
  if (family !== 4) return false

  const [first = -1, second = -1] = address.split('.').map(Number)
  return (
    first === 127 ||
    first === 10 ||
    (first === 192 && second === 168) ||
    (first === 172 && second >= 16 && second <= 31) ||
    address === '0.0.0.0'
  )
}

export const guestManager = new GuestManager()
