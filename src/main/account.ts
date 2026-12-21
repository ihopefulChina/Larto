import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { app, BrowserWindow, safeStorage, session, type Session } from 'electron'
import { z } from 'zod'
import type { AccountInfo, AccountState, AccountTenant, AccountUser } from '@shared/account'
import {
  ENV_ENDPOINTS,
  LOGIN_PARTITION_PREFIX,
  OPEN_PLATFORM_APP_ID,
  buildLoginUrl
} from '@shared/constants'
import type { FeishuEnv, ProxySettings, ResolvedLanguage } from '@shared/settings'
import { JsonStore } from './store'
import { HttpError, requestJson } from './http'
import { createLogger } from './logger'
import { summarizeErrorForLog } from './log-summary'
import { applyProxyToSession } from './proxy'
import { passportCookiePair } from './guest-passport'
import { canCommitAccountWork, canStartAccountRefresh } from './account-work'
import {
  brandMatchesEnv,
  NOT_LOGIN_CODE,
  parseSessionCookies,
  SESSION_EXPIRED_CODES,
  SessionExpiredError,
  toUserEntries,
  unwrapPassport,
  type Envelope,
  type PassportUser,
  type PassportUserEntry
} from './passport'

const log = createLogger('account')

const LOGIN_TIMEOUT_MS = 180_000

/** Encrypted-at-rest persisted form. Secrets are `safeStorage` ciphertext (base64). */
const TenantSchema = z.object({
  id: z.string(),
  name: z.string(),
  avatar: z.string().default(''),
  brand: z.string().default(''),
  isLogin: z.boolean().default(false),
  userId: z.string(),
  credentialId: z.string().default('')
})
const AccountSchema = z.object({
  env: z.enum(['feishu', 'lark']),
  user: z.object({
    id: z.string(),
    name: z.string(),
    displayName: z.string().default(''),
    avatar: z.string().default(''),
    loginCredentialId: z.string().default('')
  }),
  tenant: TenantSchema,
  tenantList: z.array(TenantSchema).default([])
})
const PersistedSchema = z.object({
  version: z.literal(1).default(1),
  env: z.enum(['feishu', 'lark']).nullable().default(null),
  sessionEnc: z.string().nullable().default(null),
  sessionListEnc: z.string().nullable().default(null),
  extraEnc: z.string().nullable().default(null),
  account: AccountSchema.nullable().default(null)
})
type Persisted = z.infer<typeof PersistedSchema>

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

interface Secrets {
  session: string
  sessionList: string[]
  /** Device-binding / context cookies captured next to the session (Chrome-parity adoption). */
  extra: AdoptCookieSpec[]
}

export interface AccountEvents {
  change: [state: AccountState]
}

export function cookieHeader(secrets: Secrets): string {
  return `session=${secrets.session}; session_list=${secrets.sessionList.join('_')}`
}

/**
 * Electron's Linux `basic_text` backend reports encryption as available even though it only
 * obfuscates the value. Never persist a Feishu session unless the selected OS backend actually
 * protects it; an unsupported Linux desktop can still stay signed in for the current process.
 */
export function hasSecureAccountStorage(platform: NodeJS.Platform = process.platform): boolean {
  try {
    if (!safeStorage.isEncryptionAvailable()) return false
    if (platform !== 'linux') return true
    const backend = safeStorage.getSelectedStorageBackend()
    return backend !== 'basic_text' && backend !== 'unknown'
  } catch {
    return false
  }
}

/** Passport sign-in does not need browser permissions; its throw-away partition denies all. */
export function denyAllSessionPermissions(
  target: Pick<Session, 'setPermissionCheckHandler' | 'setPermissionRequestHandler'>
): void {
  target.setPermissionCheckHandler(() => false)
  target.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
}

export class AccountService extends EventEmitter<AccountEvents> {
  private readonly store: JsonStore<Persisted>
  private secrets: Secrets | null = null
  private state: AccountState = { status: 'signedOut' }
  private accountGeneration = 0
  private refreshSequence = 0
  private loginWindow: BrowserWindow | null = null
  private warnedMemoryOnly = false

  constructor(
    private readonly getEnv: () => FeishuEnv,
    private readonly getLang: () => ResolvedLanguage,
    private readonly getProxy: () => ProxySettings
  ) {
    super()
    this.store = new JsonStore(join(app.getPath('userData'), 'account.json'), PersistedSchema)
  }

  getState(): AccountState {
    return this.state
  }

  /** Reconfigure an already-open login window as part of a live proxy policy change. */
  async applyProxy(proxy: ProxySettings): Promise<void> {
    const win = this.loginWindow
    if (!win || win.isDestroyed()) return
    await applyProxyToSession(win.webContents.session, proxy)
    if (this.loginWindow === win && !win.isDestroyed()) win.webContents.reload()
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
      ...secrets.extra.map((c) => {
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
    this.state = state
    this.emit('change', state)
  }

  /**
   * Decrypt the persisted session. Must run after `app.whenReady()` because every platform's
   * secure-storage backend is selected during application startup.
   */
  restore(): void {
    const persisted = this.store.get()
    if (!persisted.sessionEnc || !persisted.sessionListEnc || !persisted.account || !persisted.env)
      return
    if (persisted.env !== this.getEnv() || persisted.account.env !== persisted.env) return
    if (!hasSecureAccountStorage()) {
      // A session written while a real keyring was available must not be handed to Linux's
      // `basic_text` fallback (nor should old basic-text data remain on disk).
      log.warn('secure credential storage unavailable; discarding persisted session')
      this.clearPersistedSessionBestEffort()
      return
    }
    try {
      this.secrets = {
        session: decrypt(persisted.sessionEnc),
        sessionList: decrypt(persisted.sessionListEnc).split('_').filter(Boolean),
        extra: parseExtra(persisted.extraEnc)
      }
      this.state = { status: 'signedIn', account: persisted.account }
    } catch (err) {
      // Keychain access can be denied transiently (unsigned builds re-prompt on every launch).
      // Stay signed out for this run but keep the file; a later launch or a fresh login fixes it.
      log.warn(
        'could not decrypt stored session; signed out for this session',
        summarizeErrorForLog(err)
      )
      this.secrets = null
    }
  }

  private persist(account: AccountInfo | null, secrets: Secrets | null = this.secrets): void {
    if (!account || !secrets) {
      this.clearPersistedSession()
      return
    }
    if (!hasSecureAccountStorage()) {
      if (!this.warnedMemoryOnly) {
        this.warnedMemoryOnly = true
        log.warn('secure credential storage unavailable; keeping session in memory only')
      }
      this.clearPersistedSessionBestEffort()
      return
    }
    let sessionEnc: string
    let sessionListEnc: string
    let extraEnc: string | null = null
    try {
      sessionEnc = encrypt(secrets.session)
      sessionListEnc = encrypt(secrets.sessionList.join('_'))
      extraEnc = secrets.extra.length ? encrypt(JSON.stringify(secrets.extra)) : null
    } catch (err) {
      // Losing persistence must not turn a successful network login into a failed login. Keep
      // the authenticated process alive, but never fall back to plaintext storage.
      log.warn(
        'could not encrypt account session; keeping session in memory only',
        summarizeErrorForLog(err)
      )
      this.clearPersistedSessionBestEffort()
      return
    }
    this.store.set({
      version: 1,
      env: account.env,
      sessionEnc,
      sessionListEnc,
      extraEnc,
      account
    })
  }

  private clearPersistedSession(): void {
    this.store.set(PersistedSchema.parse({}))
  }

  private clearPersistedSessionBestEffort(): void {
    try {
      this.clearPersistedSession()
    } catch (err) {
      // The in-memory session is still safe and usable. Report the exact storage failure without
      // leaking any credential material into logs.
      log.warn('could not clear persisted account session', summarizeErrorForLog(err))
    }
  }

  /**
   * Re-fetches the profile; an expired session (HTTP 401 or passport code 34/4401/4) marks the
   * account expired like the official `sessionExpired` hook. Other errors (offline…) keep state.
   */
  async refresh(): Promise<AccountState> {
    const secrets = this.secrets
    if (
      !canStartAccountRefresh({
        status: this.state.status,
        hasSecrets: !!secrets
      }) ||
      !secrets
    ) {
      return this.state
    }
    // A background validity check cannot supersede an explicit identity change.
    const generation = this.accountGeneration
    const sequence = ++this.refreshSequence
    const current = () => sequence === this.refreshSequence && this.canCommit(generation, secrets)
    try {
      const account = await this.loadAccount(this.getEnv(), secrets, true, current)
      if (!current()) return this.state
      this.persist(account, secrets)
      this.setState({ status: 'signedIn', account })
    } catch (err) {
      if (!current()) return this.state
      if (isSessionExpired(err)) return this.markExpired(err)
      throw err
    }
    return this.state
  }

  async login(): Promise<AccountState> {
    if (this.state.status === 'signingIn') {
      this.loginWindow?.focus()
      return this.state
    }
    const env = this.getEnv()
    const lang = this.getLang()
    const previous = this.state
    const generation = ++this.accountGeneration
    this.setState({ status: 'signingIn' })
    try {
      const secrets = await this.openLoginWindow(env, lang)
      if (generation !== this.accountGeneration) return this.state
      const account = await this.loadAccount(env, secrets, false)
      if (generation !== this.accountGeneration) return this.state
      this.persist(account, secrets)
      this.secrets = secrets
      this.setState({ status: 'signedIn', account })
      log.info(`signed in (${account.tenantList.length} tenant(s), env=${env})`)
    } catch (err) {
      log.warn('login failed', summarizeErrorForLog(err))
      if (generation !== this.accountGeneration) return this.state
      // A cancelled re-login must not throw away a still valid session, nor the expired
      // account the menu was showing.
      const keep = (previous.status === 'signedIn' && this.secrets) || previous.status === 'expired'
      this.setState(keep ? previous : { status: 'signedOut' })
      throw err
    }
    return this.state
  }

  logout(): AccountState {
    this.accountGeneration++
    this.loginWindow?.close()
    this.secrets = null
    try {
      this.persist(null)
    } finally {
      this.setState({ status: 'signedOut' })
    }
    return this.state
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
    const account = await this.loadAccount(env, secrets, true, isCurrent)
    checkCurrent()
    this.persist(account, secrets)
    this.secrets = secrets
    this.setState({ status: 'signedIn', account })
    return this.state
  }

  async switchTenant(tenantUserId: string): Promise<AccountState> {
    if (!this.secrets || this.state.status !== 'signedIn') throw new Error('not signed in')
    const previous = this.secrets
    const env = this.getEnv()
    const target = this.state.account.tenantList.find((t) => t.userId === tenantUserId)
    if (!target) throw new Error('unknown tenant')
    const generation = ++this.accountGeneration
    const ep = ENV_ENDPOINTS[env]
    // Official `switchTenant`: POST { user_id, credential_id } of the *target* identity and read
    // the new `session` / `session_list` cookies from the response headers.
    let res: { status: number; headers: Headers; data: Envelope<unknown> }
    try {
      res = await requestJson<Envelope<unknown>>(`${ep.passport}/accounts/web/switch`, {
        method: 'POST',
        passport: { env, locale: this.getLang(), operation: 'switch' },
        isCurrent: () =>
          generation === this.accountGeneration &&
          env === this.getEnv() &&
          previous === this.secrets,
        cookie: cookieHeader(this.secrets),
        body: {
          user_id: target.userId,
          credential_id: target.credentialId || this.state.account.user.loginCredentialId
        }
      })
    } catch (err) {
      if (generation !== this.accountGeneration) return this.state
      if (isSessionExpired(err)) return this.markExpired(err)
      throw err
    }
    if (generation !== this.accountGeneration) return this.state
    const cookies = parseSessionCookies(res.headers.getSetCookie?.() ?? [])
    if (!cookies.session) {
      const code = res.data?.code ?? 0
      if (SESSION_EXPIRED_CODES.has(code) || code === NOT_LOGIN_CODE) {
        return this.markExpired(new SessionExpiredError(code))
      }
      throw new Error(
        `switch tenant failed: ${res.data?.message ?? res.data?.msg ?? `code ${code}, no session cookie`}`
      )
    }
    // Swap cookies and state together: if the new identity cannot be loaded (network…), the
    // old session and the old tenant stay in place instead of drifting apart.
    const next: Secrets = {
      session: cookies.session,
      sessionList: cookies.sessionList ?? previous.sessionList,
      // The device context survives a tenant switch — the same jar issued the new session.
      extra: previous.extra
    }
    try {
      const account = await this.loadAccount(env, next, true)
      if (generation !== this.accountGeneration) return this.state
      this.persist(account, next)
      this.secrets = next
      this.setState({ status: 'signedIn', account })
    } catch (err) {
      if (generation !== this.accountGeneration) return this.state
      if (!isSessionExpired(err)) throw err
      // Passport may have rotated the old credentials. Revalidate the displayed identity
      // without installing the rejected tenant's session, even if the recheck goes offline.
      const state = await this.refresh()
      if (generation !== this.accountGeneration || state.status !== 'signedIn') return state
      throw err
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
    this.secrets = null
    try {
      this.persist(null)
    } finally {
      this.setState(previous ? { status: 'expired', account: previous } : { status: 'signedOut' })
    }
    return this.state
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
  ): Promise<AccountInfo> {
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
    if (!u || typeof u.id !== 'string') throw new Error('passport: /accounts/web/user has no user')

    const optional = async (label: 'web_list' | 'user_center'): Promise<PassportUserEntry[]> => {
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
        return toUserEntries(unwrapPassport(res.data, false))
      } catch (err) {
        if (isSessionExpired(err)) throw err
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
    const toTenant = (pu: PassportUser, isLogin: boolean): AccountTenant => ({
      id: pu.tenant?.id ?? '',
      name: pu.tenant?.name ?? '',
      avatar: pu.tenant?.icon_url ?? '',
      brand: pu.tenant?.tenant_brand ?? env,
      isLogin,
      userId: pu.id,
      credentialId: pu.login_credential_id ?? ''
    })
    const seen = new Set<string>()
    const tenantList: AccountTenant[] = []
    const add = (pu: PassportUser, isLogin: boolean) => {
      if (seen.has(pu.id) || !brandMatchesEnv(pu.tenant?.tenant_brand, env)) return
      seen.add(pu.id)
      tenantList.push(toTenant(pu, isLogin))
    }
    for (const e of loggedIn) add(e.user, e.is_login ?? true)
    for (const e of bound) add(e.user, false)
    if (!seen.has(u.id)) tenantList.unshift(toTenant(u, true))
    const tenant = tenantList.find((t) => t.userId === u.id) ?? toTenant(u, true)
    // The current identity is by definition logged in even if web_list omitted it.
    tenant.isLogin = true
    return { env, user, tenant, tenantList }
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
      const win = new BrowserWindow({
        width: 600,
        height: 720,
        resizable: false,
        minimizable: false,
        ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' as const } : {}),
        title: lang === 'zh-CN' ? '登录飞书' : 'Sign in to Feishu',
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
      const timer = setTimeout(
        () => finish(() => reject(new Error('login timeout'))),
        LOGIN_TIMEOUT_MS
      )

      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      win.webContents.on('did-finish-load', () => {
        void win.webContents.insertCSS(
          '.passport-layout-web-login.web-v3-layout-box{padding:20px 5px;height:calc(100% - 40px);width:auto}'
        )
      })
      win.webContents.on('did-navigate', (_e, url) => {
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
      win.once('ready-to-show', () => win.show())
      win.on('closed', () => {
        this.loginWindow = null
        finish(() => reject(new Error('login cancelled')))
      })
      // This throw-away partition is not one of the long-lived sessions configured at startup.
      // Apply the current policy before its first request so QR/password login never bypasses the
      // proxy selected in Settings. Proxy and navigation failures reject the existing login flow.
      void Promise.resolve()
        .then(() => applyProxyToSession(ses, this.getProxy()))
        .then(() => {
          if (!settled && !win.isDestroyed()) return win.loadURL(buildLoginUrl(env, lang))
          return undefined
        })
        .catch((err) => finish(() => reject(err)))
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
      ...(c.expirationDate ? { expirationDate: c.expirationDate } : {})
    }))
}

/** Tolerant decode of the persisted extra-cookie blob (old accounts have none). */
function parseExtra(enc: string | null): AdoptCookieSpec[] {
  if (!enc) return []
  try {
    const parsed: unknown = JSON.parse(decrypt(enc))
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (c): c is AdoptCookieSpec =>
        !!c &&
        typeof c === 'object' &&
        typeof (c as AdoptCookieSpec).name === 'string' &&
        typeof (c as AdoptCookieSpec).value === 'string' &&
        typeof (c as AdoptCookieSpec).domain === 'string'
    )
  } catch {
    return []
  }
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

function encrypt(plain: string): string {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('safeStorage unavailable')
  return safeStorage.encryptString(plain).toString('base64')
}

function decrypt(b64: string): string {
  return safeStorage.decryptString(Buffer.from(b64, 'base64'))
}
