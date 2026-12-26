import { isDeepStrictEqual } from 'node:util'
import { app, session } from 'electron'
import { isAuthStringList } from '@shared/jsapi'
import { APP_NAME, OPEN_PLATFORM_APP_ID } from '@shared/constants'
import type { FeishuEnv, ResolvedLanguage } from '@shared/settings'
import { createLogger } from './logger'
import { summarizeErrorForLog } from './log-summary'
import type { ProxyPolicy } from './proxy'
import type { RustSidecarClient } from './rust-sidecar'

const log = createLogger('http')
const DEFAULT_TIMEOUT_MS = 15_000
type Planner = Pick<RustSidecarClient, 'request'>
let planner: Planner | undefined

export function setHttpSidecar(client?: Planner): void {
  planner = client
}

// Shared by passport, OpenAPI and PC preview, even without a Rust process.
let httpProxyPolicy: Pick<ProxyPolicy, 'settled' | 'preparePcPreview'> | undefined
export function setHttpProxyPolicy(policy?: typeof httpProxyPolicy) {
  httpProxyPolicy = policy
}

export class ProxyNotReadyError extends Error {
  readonly code = 'ERR_PROXY_CONNECTION_FAILED'
  constructor() {
    super('Network proxy settings are not ready')
  }
}

type OpenApiAction =
  | { operation: 'config'; appId: string; timestamp: string | number; jsApiList: string[] }
  | { operation: 'requestAuthCode'; appId: unknown }
  | { operation: 'requestAccess' | 'confirmAccess'; appId: unknown; scopeList: string[] }
  | { operation: 'pushPcPreview'; appId?: string }

// Guest-supplied JSAPI values are not guaranteed to match their TypeScript types.
// Never forward nested, unrecognised data to a child process.
function canPlan(action: OpenApiAction): boolean {
  if (action.operation === 'pushPcPreview' && action.appId === undefined) return true
  if (typeof action.appId !== 'string') return false
  switch (action.operation) {
    case 'config':
      return (
        (typeof action.timestamp === 'string' || Number.isFinite(action.timestamp)) &&
        isAuthStringList(action.jsApiList)
      )
    case 'requestAccess':
    case 'confirmAccess':
      return isAuthStringList(action.scopeList)
    default:
      return true
  }
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT'
  headers?: Record<string, string>
  body?: unknown
  /** Cookie header value, e.g. "session=…; session_list=…" */
  cookie?: string
  timeoutMs?: number
  passport?: {
    env: FeishuEnv
    locale: ResolvedLanguage
    operation: 'user' | 'switch' | 'web_list' | 'user_center'
  }
  /** Never forward the whole options object. Only action contains public RPC inputs. */
  openApi?: { env: FeishuEnv; action: OpenApiAction }
  isCurrent?: () => boolean
}

interface RequestPlan {
  method: NonNullable<RequestOptions['method']>
  headers: Record<string, string>
  timeoutMs: number
  url?: string
  body?: Record<string, unknown>
}

async function prepare(url: string, opts: RequestOptions): Promise<RequestPlan> {
  const version = app.getVersion()
  const method = opts.method ?? 'GET'
  const hasBody = opts.body !== undefined
  const lang = opts.passport?.locale
  const list = opts.passport?.operation === 'web_list' || opts.passport?.operation === 'user_center'
  const local: RequestPlan = {
    method,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    headers: {
      Accept: 'application/json',
      'User-Agent': `opdev-ide/${version} ${APP_NAME}`,
      'X-Device-Info': 'platform=websdk',
      ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
      ...(lang
        ? {
            'X-Api-Version': '1.0.0',
            'X-App-Id': OPEN_PLATFORM_APP_ID,
            'X-Locale': lang,
            'X-Terminal-Type': '2',
            'Accept-Language': lang
          }
        : {})
    },
    ...(opts.passport || opts.openApi ? { url } : {})
  }
  if (!planner || (opts.openApi && !canPlan(opts.openApi.action))) return local
  // Only these fields can be supplied by a plan. Private fields never leave the host.
  if ((opts.openApi || list) && opts.body && typeof opts.body === 'object') {
    const fields = ['appid', 'app_id', 'js_api_list', 'timestamp', 'scope', 'open_app_type']
    local.body = Object.fromEntries(
      Object.entries(opts.body).filter(([key]) => fields.includes(key))
    )
  }
  try {
    const remote = opts.openApi
      ? await planner.request<RequestPlan>('openapi.prepare', {
          version,
          env: opts.openApi.env,
          action: opts.openApi.action
        })
      : await planner.request<RequestPlan>('http.prepare', {
          version,
          method,
          hasBody,
          ...(opts.passport ? { passport: opts.passport } : {})
        })
    // The fallback also pins the precise origin, operation, headers and authorised scopes.
    // Never bind a session to a different request even if a mismatched binary replies.
    if (isDeepStrictEqual(remote, local)) return remote
    log.warn('unexpected request plan, using local HTTP preparation')
  } catch {
    // Only preparation is replayable. Never log RPC errors or retry an HTTP exchange.
  }
  return local
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly url: string,
    readonly bodyText: string
  ) {
    super(`HTTP ${status} for ${url}`)
  }
}

/**
 * Thin JSON HTTP client for passport / open platform calls.
 * Passport and JSAPI use the default Electron session. PC preview uses an isolated
 * in-memory pool with the same proxy policy. Credentials are always explicit.
 */
export async function requestJson<T = unknown>(
  url: string,
  opts: RequestOptions = {}
): Promise<{ status: number; headers: Headers; data: T }> {
  const controller = new AbortController()
  const { signal } = controller
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  try {
    // One deadline covers planning, fetch and reading the response. A late plan cannot send.
    const deadline = new Promise<never>((_, reject) =>
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    )
    const plan = await Promise.race([prepare(url, opts), deadline])
    const headers: Record<string, string> = { ...plan.headers, ...opts.headers }
    if (opts.cookie) headers['Cookie'] = opts.cookie
    // Preserve the original key order when binding the credentials to the public fields.
    const payload =
      plan.body && typeof opts.body === 'object' ? { ...opts.body, ...plan.body } : opts.body
    const body = typeof payload === 'string' ? payload : JSON.stringify(payload)
    // Planning can outlive a proxy change. Wait for every partition and any
    // rollback. Do not yield between the final snapshot check and fetch.
    const policy = httpProxyPolicy
    let target = session.defaultSession
    if (policy && (opts.passport || opts.openApi)) {
      let snapshot
      do {
        try {
          snapshot = await Promise.race([policy.settled(), deadline])
          if (
            snapshot.current() &&
            snapshot.ready &&
            opts.openApi?.action.operation === 'pushPcPreview'
          ) {
            target = await Promise.race([policy.preparePcPreview(signal), deadline])
          }
        } catch {
          // This deadline ran out before fetch. The delivery is not ambiguous.
          throw new ProxyNotReadyError()
        }
      } while (!snapshot.current())
      if (!snapshot.ready) throw new ProxyNotReadyError()
    }
    // Recheck immediately before dispatch, including on RPC timeout or malformed reply.
    signal.throwIfAborted()
    if (opts.isCurrent && !opts.isCurrent()) throw new Error('request superseded')
    const res = await target.fetch(plan.url ?? url, {
      method: plan.method,
      headers,
      ...(body !== undefined ? { body } : {}),
      // Chromium otherwise replaces our explicit passport session with unrelated cookies from
      // the default session's jar (for example passport_web_did), which makes a fresh login 401.
      credentials: 'omit',
      signal,
      redirect: 'manual'
    })
    const text = await res.text()
    let data: unknown = null
    try {
      data = text ? JSON.parse(text) : null
    } catch {
      data = text
    }
    if (!res.ok) throw new HttpError(res.status, url, text)
    return { status: res.status, headers: res.headers, data: data as T }
  } catch (err) {
    if (!(err instanceof HttpError)) {
      let host = 'invalid-url'
      try {
        host = new URL(url).host
      } catch {
        /* only the non-sensitive classification is logged */
      }
      log.warn('request failed', {
        method: opts.method ?? 'GET',
        host,
        ...summarizeErrorForLog(err)
      })
    }
    throw err
  } finally {
    clearTimeout(timer)
  }
}
