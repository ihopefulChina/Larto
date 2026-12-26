import { isDeepStrictEqual } from 'node:util'
import type { RustSidecarClient } from './rust-sidecar'
import { EventEmitter } from 'node:events'
import { app, BrowserWindow, session, type Session } from 'electron'
import type {
  AccountInfo,
  TenantListIssue,
  AccountState,
  AccountUser,
  SaveRetryResult,
  RestoreResult
} from '@shared/account'
import {
  ENV_ENDPOINTS,
  LOGIN_PARTITION_PREFIX,
  OPEN_PLATFORM_APP_ID,
  buildLoginUrl
} from '@shared/constants'
import type { FeishuEnv, ProxySettings, ResolvedLanguage } from '@shared/settings'
import { AccountStorage, type AccountPersistence } from './account-storage'
import { HttpError, requestJson } from './http'
import { createLogger } from './logger'
import { summarizeErrorForLog } from './log-summary'
import { applyProxyToSession } from './proxy'
import { eligibleContextCookies, passportCookiePair } from './guest-passport'
import {
  canCommitAccountWork,
  canStartAccountRefresh,
  deferredProfileRefresh,
  TenantSwitchGate
} from './account-work'
import { mergeTenants, switchFields, tenantFromUser } from './tenant-plan'
import {
  consistentIdentity,
  alignTenant,
  matchesSwitchTarget,
  checkSwitchCode,
  parseSessionCookies,
  SessionExpiredError,
  toUserEntries,
  unwrapPassport,
  type Envelope,
  type PassportUser,
  type PassportUserEntry
} from './passport'

export { hasSecureAccountStorage } from './account-storage'

const log = createLogger('account')

const LOGIN_TIMEOUT_MS = 180_000

export class LoginCancelledError extends Error {}

function localLoginRoutes() {
  const routes = (env: FeishuEnv) => ({
    'zh-CN': buildLoginUrl(env, 'zh-CN'),
    'en-US': buildLoginUrl(env, 'en-US')
  })
  return { feishu: routes('feishu'), lark: routes('lark') }
}

/**
 * A captured login cookie in the shape `session.cookies.set` accepts, so the guest partition
 * can adopt the whole login context (device-binding cookies included) like a browser jar.
 */
export interface AdoptCookieSpec {
  name: string
  value: string
  domain: string
  path: string
  secure: boolean
  httpOnly: boolean
  sameSite?: Electron.Cookie['sameSite']
  expirationDate?: number
}

export interface Secrets {
  session: string
  sessionList: string[]
  /** Device-binding / context cookies captured next to the session (Chrome-parity adoption). */
  extra: AdoptCookieSpec[]
}

interface AccountProfile {
  account: AccountInfo
  tenantIssue?: TenantListIssue
}

export interface AccountEvents {
  change: [state: AccountState, reason?: 'prompt' | 'storage' | 'profile' | 'cookies']
}

export function cookieHeader(secrets: Secrets): string {
  return `session=${secrets.session}; session_list=${secrets.sessionList.join('_')}`
}

/** Passport sign-in does not need browser permissions; its throw-away partition denies all. */
export function denyAllSessionPermissions(
  target: Pick<Session, 'setPermissionCheckHandler' | 'setPermissionRequestHandler'>
): void {
  target.setPermissionCheckHandler(() => false)
  target.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
}

export class AccountService extends EventEmitter<AccountEvents> {
  private secrets: Secrets | null = null
  private state: AccountState = { status: 'signedOut' }
  // The cookie write outlives the temporary sign-in prompt and any
  // snapshots restored on cancellation. Only a new write supersedes it.
  private cookieOwner = this.state
  private accountGeneration = 0
  private readonly switchGate = new TenantSwitchGate()
  private refreshSequence = 0
  private loginRoutes = localLoginRoutes()
  private loginWindow: BrowserWindow | null = null
  private pendingLogin?: { previous: AccountState }
  private updateLoginProxy?: (proxy: ProxySettings) => Promise<void>

  constructor(
    private readonly getEnv: () => FeishuEnv,
    private readonly getLang: () => ResolvedLanguage,
    private readonly getProxy: () => ProxySettings,
    private readonly store: AccountPersistence = new AccountStorage(app.getPath('userData'), null),
    private readonly client?: Pick<RustSidecarClient, 'request'>
  ) {
    super()
  }

  getState(): AccountState {
    return this.state
  }

  /** Reconfigure an already-open login window as part of a live proxy policy change. */
  async applyProxy(proxy: ProxySettings): Promise<void> {
    await this.updateLoginProxy?.(proxy)
  }

  /** Cookie header for open platform / passport calls, or null when signed out. */
  getCookie(): string | null {
    return this.secrets && this.state.status === 'signedIn' ? cookieHeader(this.secrets) : null
  }

  /**
   * The full login cookie set (session pair + device-binding context cookies) to adopt into the
   * guest partition, or null when signed out. This is what makes the simulator's jar behave like
   * the user's browser jar: the session travels on every request and the server sees a known
   * device instead of a fresh anonymous one.
   */
  getAdoptCookies(): AdoptCookieSpec[] | null {
    const secrets = this.secrets
    if (!secrets || this.state.status !== 'signedIn') return null
    const env = this.getEnv()
    if (this.state.account.env !== env) return null
    const domain = `.${ENV_ENDPOINTS[env].domain}`
    return [
      {
        name: 'session',
        value: secrets.session,
        domain,
        path: '/',
        secure: true,
        httpOnly: true
      },
      {
        name: 'session_list',
        value: secrets.sessionList.join('_'),
        domain,
        path: '/',
        secure: true,
        httpOnly: true
      },
      ...eligibleContextCookies(secrets.extra, env).map((c) => {
        if (c.name === 'session') return { ...c, value: secrets.session }
        if (c.name === 'session_list') return { ...c, value: secrets.sessionList.join('_') }
        return c
      })
    ]
  }

  getSession(): string | null {
    return this.state.status === 'signedIn' ? (this.secrets?.session ?? null) : null
  }

  private setState(state: AccountState): void {
    this.cookieOwner = state
    this.state = state
    this.emit('change', state)
  }

  private showLoginState(state: AccountState) {
    this.state = state
    this.emit('change', state, 'prompt')
  }

  /** A sign-in can be waiting on the first paint or the profile request.
   * Closing it must not clear the existing account file. */
  cancelLogin(): void {
    const pending = this.pendingLogin
    if (!pending || this.state.status !== 'signingIn') return
    this.pendingLogin = undefined
    this.accountGeneration++
    this.loginWindow?.close()
    this.showLoginState({ ...pending.previous })
  }

  /**
   * Decrypt the persisted session. Must run after `app.whenReady()` because every platform's
   * secure-storage backend is selected during application startup.
   */
  restore(): void {
    this.state = this.readStoredState()
    this.cookieOwner = this.state
  }

  private readStoredState(): AccountState {
    const absent: AccountState = { status: 'signedOut' }
    const restored = this.store.restore(this.getEnv(), (issue) => {
      if (issue === 'cleanup') absent.cleanup = 'storage'
      else absent.restoreIssue = issue
    })
    if (!restored) return absent
    this.secrets = restored.secrets
    // File v1 contains the last known rows, not evidence that Passport
    // confirmed a sign-out. Wait for live lists before asking for a login.
    return { status: 'signedIn', account: restored.account, tenantIssue: 'cached' }
  }

  /** Explicit retries only. Never revive a session after logout, an environment
   * change, a new login attempt or a failed credential cleanup. */
  retryRestore(): RestoreResult {
    const state = this.state
    if (
      state.status !== 'signedOut' ||
      state.cleanup ||
      (state.restoreIssue !== 'unreadable' && state.restoreIssue !== 'locked')
    )
      return 'ignored'
    const next = this.readStoredState()
    if (next.status === 'signedIn') {
      this.accountGeneration++
      this.setState(next)
      return 'restored'
    }
    // An unsuccessful retry only updates the message. Do not reset the
    // page's own cookie mirror or interrupt another in-flight identity change.
    this.showLoginState(next)
    return next.status === 'signedOut' && !next.cleanup && !next.restoreIssue ? 'empty' : 'failed'
  }

  restoredProfileRefresh() {
    return deferredProfileRefresh(
      () =>
        this.state.status === 'signedIn' && this.state.account.env === this.getEnv()
          ? this.state
          : undefined,
      () => this.refreshProfile()
    )
  }

  async refresh(): Promise<AccountState> {
    await this.refreshProfile()
    return this.state
  }

  refreshTenants() {
    return this.refreshProfile()
  }

  private async refreshProfile(): Promise<'ignored' | 'updated' | 'partial'> {
    const secrets = this.secrets
    if (
      !canStartAccountRefresh({ status: this.state.status, hasSecrets: !!secrets }) ||
      !secrets ||
      this.switchGate.deferRefresh(secrets)
    )
      return 'ignored'
    const generation = this.accountGeneration
    const env = this.getEnv()
    const sequence = ++this.refreshSequence
    const current = () =>
      sequence === this.refreshSequence &&
      env === this.getEnv() &&
      this.canCommit(generation, secrets)
    try {
      const { account, tenantIssue } = await this.loadAccount(env, secrets, true, current)
      if (!current() || this.state.status !== 'signedIn') return 'ignored'
      if (!alignTenant(account, this.state.account.tenant))
        throw new Error('passport: unexpected refresh identity')
      // Both refresh paths use the same secrets. Preserve the page's cookies,
      // authorization and pending sync errors, including during startup.
      const issue = this.store.save(account, secrets)
      this.state.account = account
      if (tenantIssue) this.state.tenantIssue = tenantIssue
      else delete this.state.tenantIssue
      if (issue) this.state.saveIssue = issue
      else delete this.state.saveIssue
      this.emit('change', this.state, 'profile')
      return tenantIssue ? 'partial' : 'updated'
    } catch (err) {
      if (!current()) return 'ignored'
      if (!isSessionExpired(err)) throw err
      this.markExpired(err)
      return 'ignored'
    }
  }

  /** Pin all four public URLs before showing any sign-in window. Never send
   * redirects, browser cookies or the user's current environment to the sidecar. */
  async prepareLoginRoutes(client?: Pick<RustSidecarClient, 'request'>) {
    const expected = localLoginRoutes()
    try {
      const routes = await client?.request<typeof expected>('passport.login_routes', {})
      if (routes && isDeepStrictEqual(routes, expected)) {
        this.loginRoutes = routes
        return 'Rust'
      }
    } catch {
      // Login must also work without a sidecar or with an older binary.
    }
    this.loginRoutes = expected
    return 'TypeScript'
  }

  async login(waitForNetwork?: () => Promise<void>): Promise<AccountState> {
    if (this.state.status === 'signingIn') {
      if (this.state.stage === 'waiting' && this.loginWindow && !this.loginWindow.isDestroyed())
        this.loginWindow.focus()
      return this.state
    }
    const env = this.getEnv()
    const lang = this.getLang()
    const previous = this.state
    const generation = ++this.accountGeneration
    const pending = { previous }
    this.pendingLogin = pending
    this.showLoginState({ status: 'signingIn', stage: 'preparing' })
    try {
      // Claim and expose this attempt before waiting for a proxy transition.
      // A second click can only focus it, and a cancellation supersedes the wait.
      if (waitForNetwork) {
        try {
          await waitForNetwork()
        } catch {
          throw Object.assign(new Error('proxy unavailable'), {
            code: 'ERR_PROXY_CONNECTION_FAILED'
          })
        }
        if (generation !== this.accountGeneration || this.pendingLogin !== pending)
          return this.state
      }
      const secrets = await this.openLoginWindow(env, lang)
      if (generation !== this.accountGeneration) return this.state
      this.showLoginState({ status: 'signingIn', stage: 'confirming' })
      const profile = await this.loadAccount(env, secrets, false)
      if (generation !== this.accountGeneration) return this.state
      this.commitAccount(profile, secrets)
      log.info(`signed in (${profile.account.tenantList.length} tenant(s), env=${env})`)
    } catch (err) {
      if (generation !== this.accountGeneration) return this.state
      if (!(err instanceof LoginCancelledError)) log.warn('login failed', summarizeErrorForLog(err))
      // A cancelled re-login must not throw away a still valid session, nor the expired
      // account the menu was showing.
      this.showLoginState(
        previous.status === 'signedIn' && !this.secrets ? { status: 'signedOut' } : { ...previous }
      )
      throw err
    } finally {
      if (this.pendingLogin === pending) this.pendingLogin = undefined
    }
    return this.state
  }

  logout(): AccountState {
    this.pendingLogin = undefined
    this.accountGeneration++
    this.loginWindow?.close()
    return this.revoke({ status: 'signedOut' })
  }

  private revoke(next: Extract<AccountState, { status: 'signedOut' | 'expired' }>): AccountState {
    this.secrets = null
    try {
      this.store.clear()
    } catch (error) {
      log.warn('could not clear account file', summarizeErrorForLog(error))
      next.cleanup = 'storage'
    }
    this.setState(next)
    return this.state
  }

  private cookieTarget(): AccountState {
    return this.state.status === 'signingIn' && this.pendingLogin
      ? this.pendingLogin.previous
      : this.state
  }

  /** Finalize the public state before notifying the shell. Never attach an
   * older jar failure to a newer sign-in or a completed retry. */
  cookieSyncFailed(owner: AccountState) {
    const state = this.cookieTarget()
    if ((owner !== this.cookieOwner && owner !== state) || state.status === 'signingIn') return
    if (state.status === 'signedIn') {
      state.cookieSyncFailed = true
      return
    }
    state.cleanup = state.cleanup === 'storage' || state.cleanup === 'both' ? 'both' : 'cookies'
  }

  /** A partition wipe can finish after a switch or explicit retry. Capture
   * the owner when the jar is repopulated, not when deletion starts. */
  async observeCookieRestore(sync: Promise<void>): Promise<void> {
    const write = this.cookieOwner
    const failed = await sync.then(
      () => false,
      () => true
    )
    const owner = this.cookieTarget()
    if (write !== this.cookieOwner || owner.status === 'signingIn') return
    const previous =
      owner.status === 'signedIn'
        ? !!owner.cookieSyncFailed
        : owner.cleanup === 'both' || owner.cleanup === 'cookies'
    if (previous === failed) return
    if (failed) this.cookieSyncFailed(owner)
    else if (owner.status === 'signedIn') delete owner.cookieSyncFailed
    else if (owner.cleanup === 'both') owner.cleanup = 'storage'
    else delete owner.cleanup
    if (owner === this.state) this.emit('change', owner, 'cookies')
  }

  private commitAccount(profile: AccountProfile, secrets: Secrets): void {
    const saveIssue = this.store.save(profile.account, secrets)
    this.secrets = secrets
    this.setState({ status: 'signedIn', ...profile, ...(saveIssue && { saveIssue }) })
  }

  /** Only use the current credentials. Never replay a login, switch, or cookie write. */
  retrySave(): SaveRetryResult {
    const current = this.state
    if (
      current.status !== 'signedIn' ||
      !current.saveIssue ||
      !this.secrets ||
      current.account.env !== this.getEnv()
    )
      return 'ignored'
    try {
      const issue = this.store.save(current.account, this.secrets)
      if (issue) current.saveIssue = issue
      else delete current.saveIssue
    } catch (err) {
      log.warn('session save retry failed', summarizeErrorForLog(err))
      return 'failed'
    }
    this.emit('change', current, 'storage')
    return current.saveIssue ? 'failed' : 'saved'
  }

  retrySync(): void {
    const current = this.state
    if (current.status === 'signedIn' && current.cookieSyncFailed) {
      const next = { ...current }
      delete next.cookieSyncFailed
      this.setState(next)
      return
    }
    if ((current.status !== 'signedOut' && current.status !== 'expired') || !current.cleanup) return
    const next =
      current.status === 'expired'
        ? { status: 'expired' as const, account: current.account }
        : {
            status: 'signedOut' as const,
            ...(current.restoreIssue && { restoreIssue: current.restoreIssue })
          }
    if (current.cleanup === 'cookies') this.setState(next)
    else this.revoke(next)
  }

  /**
   * Adopts a session captured from the guest partition — the official `#mode=account`
   * hash protocol (official tool reference §3): a page that completed its own
   * passport login hands the identity over to the tool.
   */
  async adoptSession(
    readSecrets: () => Promise<Secrets>,
    isCurrent = () => true
  ): Promise<AccountState> {
    if (this.state.status === 'signingIn') throw new Error('login is in progress')
    const generation = ++this.accountGeneration
    const env = this.getEnv()
    const secrets = await readSecrets()
    const checkCurrent = () => {
      if (!isCurrent() || generation !== this.accountGeneration || env !== this.getEnv())
        throw new Error('account adoption superseded')
    }
    checkCurrent()
    const profile = await this.loadAccount(env, secrets, true, isCurrent)
    checkCurrent()
    this.commitAccount(profile, secrets)
    return this.state
  }

  async switchTenant(tenantUserId: string): Promise<AccountState> {
    const previous = this.secrets
    const env = this.getEnv()
    if (!previous || this.state.status !== 'signedIn' || this.state.account.env !== env)
      throw new Error('not signed in')
    if (tenantUserId === this.state.account.user.id) return this.state
    const target = this.state.account.tenantList.find((t) => t.userId === tenantUserId)
    if (!target) throw new Error('tenant is unavailable')
    const body = switchFields(target, env)
    const finish = this.switchGate.begin(previous)
    const generation = ++this.accountGeneration
    const current = () =>
      this.canCommit(generation, previous) &&
      this.state.status === 'signedIn' &&
      env === this.getEnv()
    let checkingTarget = false
    try {
      const res = await requestJson<Envelope<unknown>>(
        ENV_ENDPOINTS[env].passport + '/accounts/web/switch',
        {
          method: 'POST',
          passport: { env, locale: this.getLang(), operation: 'switch' },
          isCurrent: current,
          cookie: cookieHeader(previous),
          body
        }
      )
      if (!current()) return this.state
      checkSwitchCode(res.data?.code)
      const cookies = parseSessionCookies(res.headers.getSetCookie?.() ?? [])
      if (!cookies.session) throw new Error('passport: missing switch session')
      const next: Secrets = {
        session: cookies.session,
        sessionList: cookies.sessionList ?? previous.sessionList,
        extra: previous.extra
      }
      checkingTarget = true
      const profile = await this.loadAccount(env, next, true, current)
      if (!current()) return this.state
      if (!alignTenant(profile.account, target))
        throw new Error('passport: unexpected switch identity')
      this.commitAccount(profile, next)
    } catch (err) {
      if (!current()) return this.state
      if (isSessionExpired(err)) {
        if (!checkingTarget) return this.markExpired(err)
        // An expired candidate does not prove the previous session expired.
        this.switchGate.deferRefresh(previous)
      }
      throw err
    } finally {
      if (finish() && current()) {
        // Keep a rejected switch separate from an offline recheck. Recheck
        // only the original session, never the newly selected account.
        await this.refreshProfile().catch(() => undefined)
      }
    }
    return this.state
  }

  private canCommit(generation: number, secrets: Secrets): boolean {
    return canCommitAccountWork({
      startedGeneration: generation,
      currentGeneration: this.accountGeneration,
      startedSecrets: secrets,
      currentSecrets: this.secrets,
      status: this.state.status
    })
  }

  private markExpired(err: unknown): AccountState {
    log.warn('passport session expired; signing out', summarizeErrorForLog(err))
    const previous =
      this.state.status === 'signedIn' || this.state.status === 'expired'
        ? this.state.account
        : null
    return this.revoke(
      previous ? { status: 'expired', account: previous } : { status: 'signedOut' }
    )
  }

  /**
   * Profile + tenant list, following the official `loginV2`: `GET /accounts/web/user` (current
   * identity), `POST /accounts/security/user/web_list` (identities that already have a
   * session) and `POST /accounts/security/user/user_center` (every bound identity; the ones not
   * in `web_list` are listed as `isLogin: false`). Only the first call is fatal.
   */
  private async loadAccount(
    env: FeishuEnv,
    secrets: Secrets,
    signedIn: boolean,
    active?: () => boolean
  ): Promise<AccountProfile> {
    const ep = ENV_ENDPOINTS[env]
    const generation = this.accountGeneration
    const locale = this.getLang()
    const auth = {
      cookie: cookieHeader(secrets),
      isCurrent: () =>
        generation === this.accountGeneration && env === this.getEnv() && (active?.() ?? true)
    }
    const appId = Number(OPEN_PLATFORM_APP_ID)
    const me = unwrapPassport(
      (
        await requestJson<Envelope<{ user?: PassportUser }>>(
          `${ep.passport}/accounts/web/user?app_id=${OPEN_PLATFORM_APP_ID}`,
          { ...auth, passport: { env, locale, operation: 'user' } }
        )
      ).data,
      signedIn
    )
    const u = me.user
    if (!u || typeof u.id !== 'string' || !u.id.trim())
      throw new Error('passport: /accounts/web/user has no user')

    let tenantIssue: TenantListIssue | undefined
    const optional = async (label: 'web_list' | 'user_center'): Promise<PassportUserEntry[]> => {
      const markPartial = () => {
        // A missing session list takes precedence if both lists are incomplete.
        if (label === 'web_list') tenantIssue = 'sessions'
        else tenantIssue ??= 'bindings'
      }
      try {
        const res = await requestJson<Envelope<unknown>>(
          `${ep.passport}/accounts/security/user/${label}`,
          {
            method: 'POST',
            ...auth,
            passport: { env, locale, operation: label },
            body: { app_id: appId }
          }
        )
        // Optional tenant lists: treat code 4 as a missing list, not a dead session. 34/4401
        // and HTTP 401 still expire via `requestJson` / `unwrapPassport`.
        return toUserEntries(unwrapPassport(res.data, false), markPartial)
      } catch (err) {
        if (isSessionExpired(err)) throw err
        markPartial()
        log.warn(`${label} failed; continuing without it`, summarizeErrorForLog(err))
        return []
      }
    }
    const loggedIn = await optional('web_list')
    const bound = await optional('user_center')

    const user: AccountUser = {
      id: u.id,
      name: u.name,
      displayName: u.display_name ?? u.name,
      avatar: u.avatar_url ?? '',
      loginCredentialId: u.login_credential_id ?? ''
    }
    if (!auth.isCurrent()) throw new Error('profile superseded')
    const tenantList = await mergeTenants(env, loggedIn, bound, this.client)
    if (!auth.isCurrent()) throw new Error('profile superseded')
    const current = tenantFromUser(u, true, env)
    const fromList = tenantList.find((t) => t.userId === u.id)
    const primary = { env, user, tenant: current, tenantList }
    if (!consistentIdentity(primary) || (fromList && !matchesSwitchTarget(primary, fromList)))
      throw new Error('passport: primary account conflicts with tenant list')
    if (!fromList) tenantList.unshift(current)
    const tenant = fromList ?? current
    if (!tenant.id) tenant.id = current.id
    if (!tenant.name) tenant.name = current.name
    if (!tenant.avatar) tenant.avatar = current.avatar
    // The current identity is by definition logged in even if web_list omitted it.
    tenant.isLogin = true
    const profile = { env, user, tenant, tenantList }
    if (!consistentIdentity(profile)) throw new Error('passport: inconsistent account')
    return { account: profile, ...(tenantIssue && { tenantIssue }) }
  }

  /**
   * Opens the Feishu passport login page (QR code + password) in a child window using a
   * throw-away session partition, and resolves with the `session`/`session_list` cookies
   * once passport redirects to the IDE success page (official tool reference §4).
   */
  private openLoginWindow(env: FeishuEnv, lang: ResolvedLanguage): Promise<Secrets> {
    return new Promise<Secrets>((resolve, reject) => {
      const partition = `${LOGIN_PARTITION_PREFIX}${Date.now()}`
      const ses = session.fromPartition(partition)
      denyAllSessionPermissions(ses)
      const parent = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.isVisible())
      const brand = env === 'lark' ? 'Lark' : lang === 'zh-CN' ? '飞书' : 'Feishu'
      const win = new BrowserWindow({
        width: 600,
        height: 720,
        resizable: false,
        minimizable: false,
        ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' as const } : {}),
        title: lang === 'zh-CN' ? '登录' + brand : 'Sign in to ' + brand,
        show: false,
        ...(parent ? { parent } : {}),
        webPreferences: { partition, sandbox: true, contextIsolation: true, nodeIntegration: false }
      })
      this.loginWindow = win
      let settled = false
      const finish = (fn: () => void) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        fn()
        if (!win.isDestroyed()) win.close()
        void ses.clearStorageData().catch(() => undefined)
      }
      const fail = (code: string) =>
        finish(() => reject(Object.assign(new Error('login failed'), { code })))
      const timer = setTimeout(() => fail('LOGIN_TIMEOUT'), LOGIN_TIMEOUT_MS)

      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      win.webContents.on('will-prevent-unload', (event) => event.preventDefault())
      win.webContents.on('render-process-gone', () => fail('LOGIN_RENDERER_GONE'))
      win.webContents.on('did-finish-load', () => {
        if (settled || win.isDestroyed()) return
        void win.webContents
          .insertCSS(
            '.passport-layout-web-login.web-v3-layout-box{padding:20px 5px;height:calc(100% - 40px);width:auto}'
          )
          .catch(() => undefined)
      })
      win.webContents.on('did-navigate', (_e, url, status) => {
        if (settled) return
        if (Number.isInteger(status) && status >= 400 && status <= 599) {
          finish(() => reject(new HttpError(status, '', '')))
          return
        }
        if (!isSuccessPage(url, env)) return
        void ses.cookies
          .get({})
          .then((cookies) => {
            const pair = passportCookiePair(cookies, env)
            if (!pair) {
              finish(() => reject(new Error('get session error')))
              return
            }
            const extra = captureExtraCookies(cookies, ENV_ENDPOINTS[env].domain)
            finish(() =>
              resolve({
                ...pair,
                extra
              })
            )
          })
          .catch((err) => finish(() => reject(err)))
      })
      win.once('ready-to-show', () => {
        if (settled || win.isDestroyed() || this.loginWindow !== win) return
        // macOS can omit the show event for an occluded child. Once shown,
        // the window can be raised even if another application covers it.
        win.show()
        if (!settled && this.loginWindow === win && this.state.status === 'signingIn')
          this.showLoginState({ status: 'signingIn', stage: 'waiting' })
      })
      win.on('closed', () => {
        if (this.loginWindow === win) {
          this.loginWindow = null
          this.updateLoginProxy = undefined
        }
        finish(() => reject(new LoginCancelledError('login cancelled')))
      })
      // Serialize policy writes, not the passport navigation itself. A newer
      // policy can abort an in-flight first load without cancelling sign-in.
      let generation = 0
      let loaded = false
      let applyingProxy = false
      // The first navigation is owned by its generation-checked loadURL promise.
      // Later redirects and reloads have no such promise.
      win.webContents.on('did-fail-load', (_event, number, description, _url, mainFrame) => {
        if (
          !loaded ||
          !mainFrame ||
          applyingProxy ||
          number === -3 ||
          description === 'ERR_ABORTED'
        )
          return
        fail(description)
      })
      let queue = Promise.resolve()
      this.updateLoginProxy = (proxy) => {
        const revision = ++generation
        const current = () => !settled && !win.isDestroyed() && generation === revision
        const change = queue.then(async () => {
          if (!current()) return
          applyingProxy = true
          try {
            await applyProxyToSession(ses, proxy)
          } finally {
            applyingProxy = false
          }
          if (!current()) return
          if (loaded) win.webContents.reload()
          else
            void win.loadURL(this.loginRoutes[env][lang]).then(
              () => {
                if (current()) loaded = true
              },
              (err) => {
                if (current()) finish(() => reject(err))
              }
            )
        })
        queue = change.catch(() => undefined)
        return change
      }
      void this.updateLoginProxy(this.getProxy()).catch(() => {
        if (generation === 1) fail('ERR_PROXY_CONNECTION_FAILED')
      })
    })
  }
}

function isSessionExpired(err: unknown): boolean {
  return err instanceof SessionExpiredError || (err instanceof HttpError && err.status === 401)
}

/**
 * Everything the login jar accumulated besides the session pair — device binding, csrf and
 * locale context cookies — captured for the guest partition so the server sees the same trusted
 * context the login created (this is what removes the "new device" re-consent).
 */
export function captureExtraCookies(
  cookies: Array<{
    name: string
    value: string
    domain?: string
    path?: string
    secure?: boolean
    httpOnly?: boolean
    sameSite?: Electron.Cookie['sameSite']
    expirationDate?: number
    session?: boolean
  }>,
  envDomain: string
): AdoptCookieSpec[] {
  const suffix = `.${envDomain}`
  return cookies
    .filter(
      (c) =>
        c.name !== 'session' &&
        c.name !== 'session_list' &&
        !!c.domain &&
        (c.domain === suffix || c.domain === envDomain || c.domain.endsWith(suffix))
    )
    .map((c) => ({
      name: c.name,
      value: c.value,
      domain: c.domain as string,
      path: c.path || '/',
      secure: !!c.secure,
      httpOnly: !!c.httpOnly,
      ...(c.sameSite ? { sameSite: c.sameSite } : {}),
      ...(c.expirationDate !== undefined ? { expirationDate: c.expirationDate } : {})
    }))
}

function isSuccessPage(url: string, env: FeishuEnv): boolean {
  try {
    const page = new URL(url)
    const target = new URL(ENV_ENDPOINTS[env].loginSuccessPage)
    return page.origin === target.origin && page.pathname === target.pathname
  } catch {
    return false
  }
}
