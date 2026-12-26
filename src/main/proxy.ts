import { session, type Session } from 'electron'
import { isDeepStrictEqual } from 'node:util'
import { GUEST_PARTITION, IMAGE_PARTITION } from '@shared/constants'
import type { ProxySettings } from '@shared/settings'
import {
  parseProxy,
  proxySessions,
  validProxyRoute,
  type ProxyComparison,
  type ProxyInspection
} from '@shared/proxy'
import type { RustSidecarClient } from './rust-sidecar'

/** electron-updater 6.x creates this isolated session for update metadata and downloads. */
const UPDATER_PARTITION = 'electron-updater'

export function resolveProxyConfig(proxy: ProxySettings): Electron.ProxyConfig {
  const parsed = parseProxy(proxy)
  if ('error' in parsed)
    throw new Error(
      parsed.error === 'urlRequired' ? 'manual proxy address is required' : 'invalid proxy rules'
    )
  if (proxy.mode === 'none') return { mode: 'direct' }
  if (proxy.mode === 'manual') {
    return {
      mode: 'fixed_servers',
      proxyRules: parsed.value.url,
      proxyBypassRules: parsed.value.bypass
    }
  }
  return { mode: 'system' }
}

type Client = Pick<RustSidecarClient, 'tryRequest'>

/** Ask Chromium for the route to the current origin. Never send path, query,
 * user info or a test request, and only surface known PAC result formats. */
export async function resolvePageProxy(target: Pick<Session, 'resolveProxy'>, raw: string) {
  const url = URL.parse(raw)
  if (!url || !['http:', 'https:'].includes(url.protocol)) return null
  const plan = await target.resolveProxy(url.origin + '/')
  const routes = plan
    .split(';')
    .map((item) => item.trim())
    .filter(Boolean)
  if (!routes.length || !routes.every(validProxyRoute)) return null
  return { origin: url.origin, routes }
}

// Use the same four session factories for installation and comparison.
// Opening a partition can itself fail synchronously.
function partitions(partition: string) {
  return {
    guest: () => session.fromPartition(partition),
    default: () => session.defaultSession,
    images: () => session.fromPartition(IMAGE_PARTITION, { cache: false }),
    updater: () => session.fromPartition(UPDATER_PARTITION, { cache: false })
  }
}

export async function compareRoutes(routes: (string[] | null)[], client?: Client) {
  if (routes.length !== proxySessions.length) throw new Error('invalid session count')
  // Each distinct ordered route list gets its first position as a label.
  const labels = routes.map((r) => r && routes.findIndex((other) => isDeepStrictEqual(r, other)))
  const byRoute = new Map<number, number[]>()
  const missing: number[] = []
  labels.forEach((first, i) => {
    if (first === null) missing.push(i)
    else if (first === i) byRoute.set(first, [i])
    else byRoute.get(first)!.push(i)
  })
  const groups = [...byRoute.values()]
  const expected: ProxyComparison = {
    groups,
    missing,
    status:
      groups.length > 1
        ? 'different'
        : !groups.length
          ? 'unknown'
          : missing.length
            ? 'partial'
            : 'same'
  }
  const result = await client?.tryRequest<ProxyComparison>('proxy.compare', { routes: labels })
  if (result && isDeepStrictEqual(result, expected)) return { ...result, source: 'Rust' as const }
  return { ...expected, source: 'TypeScript' as const }
}

async function queryRoute(getSession: () => Session, origin: string) {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const result = await Promise.race([
      resolvePageProxy(getSession(), origin),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), 5000)
      })
    ])
    return result?.routes ?? null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/** An explicit comparison queries Chromium for one origin only. No request is
 * made to that origin and the temporary login partition is not consulted. */
export async function inspectProxy(
  ready: boolean,
  raw: string,
  partition: string,
  compare: boolean,
  client?: Client
): Promise<ProxyInspection> {
  const url = URL.parse(raw)
  if (!url || !['https:', 'http:'].includes(url.protocol))
    return { ready, origin: null, routes: [] }
  const { origin } = url
  if (!ready && !compare) return { ready, origin, routes: [] }
  const factories = partitions(partition)
  const targets = compare ? proxySessions : proxySessions.slice(0, 1)
  const routes = await Promise.all(targets.map((key) => queryRoute(factories[key], origin)))
  return {
    ready,
    origin,
    routes,
    ...(compare ? { comparison: await compareRoutes(routes, client) } : {})
  }
}

function proxyRequest(proxy: ProxySettings) {
  return proxy.mode === 'manual'
    ? { mode: proxy.mode, url: proxy.url, bypass: proxy.bypass }
    : { mode: proxy.mode, url: '', bypass: '' }
}

export interface ProxyPlan {
  config: Electron.ProxyConfig
  source: 'Rust' | 'TypeScript'
}

/** Compute both attempts while the shell paints. The short deadline only
 * bounds planning, never Chromium activation or a connection-pool flush. */
export function prepareStartupProxy(saved: ProxySettings, client?: Client) {
  const first = resolveProxyConfig(saved)
  const planned = client
    ?.tryRequest<Electron.ProxyConfig[]>('proxy.startup', proxyRequest(saved))
    .catch(() => null)
  return async (active: ProxySettings): Promise<ProxyPlan[]> => {
    const config = resolveProxyConfig(active)
    const local: Electron.ProxyConfig[] =
      config.mode === 'system' ? [config] : [config, { mode: 'system' }]
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const candidates =
        planned &&
        isDeepStrictEqual(config, first) &&
        (await Promise.race([
          planned,
          new Promise<null>((resolve) => {
            timer = setTimeout(() => resolve(null), 200)
          })
        ]))
      if (candidates && isDeepStrictEqual(candidates, local))
        return candidates.map((config) => ({ config, source: 'Rust' }))
      return local.map((config) => ({ config, source: 'TypeScript' }))
    } finally {
      clearTimeout(timer)
    }
  }
}

export async function planProxy(proxy: ProxySettings, client?: Client): Promise<ProxyPlan> {
  const config = resolveProxyConfig(proxy)
  const request = proxyRequest(proxy)
  const plan = await client?.tryRequest<Electron.ProxyConfig>('proxy.plan', request)
  if (plan && isDeepStrictEqual(plan, config)) return { config: plan, source: 'Rust' }
  return { config, source: 'TypeScript' }
}

export async function applyProxyToSession(target: Session, proxy: ProxySettings): Promise<void> {
  return installConfig(target, resolveProxyConfig(proxy))
}

async function installConfig(target: Session, config: Electron.ProxyConfig) {
  await target.setProxy(config)
  // Electron can keep using pooled sockets created under the previous proxy configuration.
  // Closing them makes the newly selected policy effective for the very next request.
  await target.closeAllConnections()
}

/** Keep every Chromium-backed network path on the same effective proxy policy. */
export async function applyProxy(
  proxy: ProxySettings,
  partition = GUEST_PARTITION,
  client?: Client,
  prepared?: ProxyPlan
) {
  const { config, source } =
    prepared && isDeepStrictEqual(prepared.config, resolveProxyConfig(proxy))
      ? prepared
      : await planProxy(proxy, client)
  const factories = partitions(partition)
  const results = await Promise.allSettled(
    proxySessions.map(async (key) => installConfig(factories[key](), config))
  )
  const failures = results
    .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
    .map((result) => result.reason)
  // Wait for every Session before rejecting so a caller's rollback cannot race a late success
  // from this policy application and leave one network path on the wrong proxy.
  if (failures.length) throw new AggregateError(failures, 'one or more proxy sessions failed')
  return source
}

/** One transaction per policy. Do not publish a settings snapshot or report
 * success until all sessions have switched and persistence has succeeded. */
export class ProxyPolicy {
  private queue = Promise.resolve()
  private previewQueue = Promise.resolve()
  private current?: ProxySettings
  private readonly pendingRestore = new Set<() => void>()
  constructor(private readonly apply: (proxy: ProxySettings, plan?: ProxyPlan) => Promise<void>) {}

  get ready() {
    return !!this.current
  }

  async settled() {
    let queued
    do {
      queued = this.queue
      await queued
    } while (queued !== this.queue)
    return { ready: this.ready, current: () => queued === this.queue }
  }

  /** A reused HTTP/1.1 connection can make Chromium replay a PUT on 408.
   * Rotate only the single-flight preview pool. A timed-out caller cannot
   * cancel setProxy/closeAllConnections, so serialize their actual completion. */
  preparePcPreview(signal: AbortSignal) {
    const task = this.previewQueue.then(async () => {
      signal.throwIfAborted()
      if (!this.current) throw new Error('proxy unavailable')
      const target = session.fromPartition('larto-pc-preview', { cache: false })
      await applyProxyToSession(target, this.current)
      return target
    })
    this.previewQueue = task.then(
      () => undefined,
      () => undefined
    )
    return task
  }

  /** A restored session can wait for a manual repair. Explicit sign-in
   * and navigation attempts still fail fast if the policy is unavailable. */
  async afterRecovery(): Promise<void> {
    for (;;) {
      const state = await this.settled()
      if (!state.current()) continue
      if (state.ready) return
      await new Promise<void>((resolve) => this.pendingRestore.add(resolve))
    }
  }

  async wait() {
    let snapshot
    do {
      snapshot = await this.settled()
    } while (!snapshot.current())
    if (!snapshot.ready) throw new Error('could not configure the network proxy')
  }

  change<T>(next: ProxySettings, save: () => T, plan?: ProxyPlan): Promise<T> {
    const operation = this.queue.then(async () => {
      const previous = this.current
      if (isDeepStrictEqual(previous, next)) return save()
      try {
        await this.apply(next, plan)
        const result = save()
        this.current = next
        return result
      } catch {
        this.current = undefined
        if (previous) {
          try {
            await this.apply(previous)
            this.current = previous
          } catch {
            throw new Error('could not restore previous proxy settings')
          }
        }
        throw new Error('could not apply proxy settings')
      }
    })
    this.queue = operation.then(
      () => undefined,
      () => undefined
    )
    for (const resume of this.pendingRestore) resume()
    this.pendingRestore.clear()
    return operation
  }
}
