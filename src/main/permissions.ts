import { isDeepStrictEqual } from 'node:util'
import {
  permissionScopes,
  type SitePermission,
  type PermissionChange,
  type SitePermissions
} from '@shared/permissions'
import type { RustSidecarClient } from './rust-sidecar'

export type GuestPermissionDecision = 'allow' | 'prompt' | 'deny'

const localPolicy = {
  automatic: ['clipboard-sanitized-write'],
  prompt: [
    'clipboard-read',
    'clipboard-write',
    'geolocation',
    'notifications',
    'fullscreen',
    'pointerLock',
    'media'
  ],
  media: ['audio', 'video'],
  // null blocks the request, [] proceeds, indices identify just the undecided capabilities.
  plans: {
    ask: [0],
    allow: [],
    deny: null,
    'ask,ask': [0, 1],
    'ask,allow': [0],
    'allow,ask': [1],
    'allow,allow': [],
    'deny,ask': null,
    'ask,deny': null,
    'deny,allow': null,
    'allow,deny': null,
    'deny,deny': null
  } as Record<string, number[] | null>
}

type PolicySnapshot = { policy: typeof localPolicy; source: SitePermissions['source'] }
export async function loadPermissionPolicy(
  client?: Pick<RustSidecarClient, 'request'>
): Promise<PolicySnapshot> {
  if (client) {
    try {
      const policy = await client.request<typeof localPolicy>('permissions.policy', {})
      if (isDeepStrictEqual(policy, localPolicy)) return { policy, source: 'Rust' }
    } catch {
      // Older sidecars may not provide this startup table.
    }
  }
  return { policy: localPolicy, source: 'TypeScript' }
}

export function permissionOrigin(url: string): string | null {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.origin : null
  } catch {
    return null
  }
}

export function defaultPermissionDecision(
  permission: string,
  policy = localPolicy
): GuestPermissionDecision {
  if (policy.automatic.includes(permission)) return 'allow'
  if (policy.prompt.includes(permission)) return 'prompt'
  return 'deny'
}

interface Slot {
  choice?: 'allow' | 'deny'
  pending?: { controller: AbortController; done: Promise<boolean>; dependencies: Slot[] }
}

type Confirm = (
  origin: string,
  permission: string,
  scopes: SitePermission[],
  signal: AbortSignal
) => Promise<boolean>

/** In-memory choices only. A slot's identity also binds delayed operations to a particular grant. */
export class GuestPermissionPolicy {
  private readonly sites = new Map<string, Map<SitePermission, Slot>>()
  constructor(
    private readonly snapshotPolicy: PolicySnapshot = { policy: localPolicy, source: 'TypeScript' },
    private readonly changed = () => {}
  ) {}

  snapshot(url: string): SitePermissions | null {
    const origin = permissionOrigin(url)
    if (!origin) return null
    const site = this.sites.get(origin)
    return {
      origin,
      source: this.snapshotPolicy.source,
      rows: permissionScopes.map((scope) => {
        const slot = site?.get(scope)
        return { scope, state: slot?.pending ? 'pending' : (slot?.choice ?? 'ask') }
      })
    }
  }

  edit(url: string, change: PermissionChange): SitePermissions | null {
    const origin = permissionOrigin(url)
    if (
      !origin ||
      !change ||
      Object.keys(change).length !== 2 ||
      !Object.hasOwn(change, 'state') ||
      !Object.hasOwn(change, 'scope') ||
      (change.state !== 'ask' && change.state !== 'deny') ||
      (change.scope === 'all' ? change.state !== 'ask' : !permissionScopes.includes(change.scope))
    )
      return null
    const site = this.sites.get(origin) ?? new Map<SitePermission, Slot>()
    if (change.scope === 'all') {
      for (const slot of site.values()) slot.pending?.controller.abort()
      this.sites.delete(origin)
    } else {
      const old = site.get(change.scope)
      if (old) {
        for (const slot of site.values()) {
          if (slot.pending?.dependencies.includes(old)) slot.pending.controller.abort()
        }
      }
      if (change.state === 'deny') site.set(change.scope, { choice: 'deny' })
      else site.delete(change.scope)
      if (site.size) this.sites.set(origin, site)
      else this.sites.delete(origin)
    }
    this.changed()
    return this.snapshot(origin)
  }

  private scopes(permission: string, mediaTypes: readonly string[]): SitePermission[] {
    if (permission !== 'media') return [permission as SitePermission]
    const { media } = this.snapshotPolicy.policy
    // Missing or ambiguous checks never inherit a narrower approval.
    const types =
      mediaTypes.length && mediaTypes.every((type) => media.includes(type))
        ? media.filter((type) => mediaTypes.includes(type))
        : media
    return types.map((type) => ('media:' + type) as SitePermission)
  }

  check(permission: string, url: string, mediaTypes: readonly string[] = []): boolean {
    const origin = permissionOrigin(url)
    if (!origin) return false
    const decision = defaultPermissionDecision(permission, this.snapshotPolicy.policy)
    if (decision !== 'prompt') return decision === 'allow'
    const site = this.sites.get(origin)
    return this.scopes(permission, mediaTypes).every(
      (scope) => site?.get(scope)?.choice === 'allow'
    )
  }

  grant(url: string, scope: SitePermission): () => boolean {
    const origin = permissionOrigin(url)
    const slot = origin && this.sites.get(origin)?.get(scope)
    return () =>
      !!origin && !!slot && slot.choice === 'allow' && this.sites.get(origin)?.get(scope) === slot
  }

  async request(
    permission: string,
    url: string,
    mediaTypes: readonly string[],
    confirm: Confirm
  ): Promise<boolean> {
    const origin = permissionOrigin(url)
    if (!origin) return false
    const { policy } = this.snapshotPolicy
    const decision = defaultPermissionDecision(permission, policy)
    if (decision !== 'prompt') return decision === 'allow'
    const scopes = this.scopes(permission, mediaTypes)
    const site = this.sites.get(origin) ?? new Map<SitePermission, Slot>()
    this.sites.set(origin, site)
    const slots = scopes.map((scope) => {
      const slot = site.get(scope) ?? {}
      site.set(scope, slot)
      return slot
    })
    const current = () =>
      this.sites.get(origin) === site && scopes.every((scope, i) => site.get(scope) === slots[i])
    while (current()) {
      const plan = policy.plans[slots.map((slot) => slot.choice ?? 'ask').join(',')]
      if (!plan) return false
      if (!plan.length) return true
      const missing = slots.filter((_, i) => plan.includes(i))
      const pending = missing.find((slot) => slot.pending)?.pending
      if (pending) {
        if (!(await pending.done)) return false
        continue
      }
      const controller = new AbortController()
      const { signal } = controller
      let finish!: (value: boolean) => void
      const done = new Promise<boolean>((resolve) => {
        finish = resolve
      })
      const operation = { controller, done, dependencies: slots }
      for (const slot of missing) slot.pending = operation
      let allowed = false
      try {
        const cancelled = new Promise<boolean>((resolve) =>
          signal.addEventListener('abort', () => resolve(false), { once: true })
        )
        this.changed()
        const answer = await Promise.race([
          cancelled,
          confirm(
            origin,
            permission,
            scopes.filter((_, i) => plan.includes(i)),
            signal
          )
        ])
        if (signal.aborted || !current()) return false
        allowed = answer === true
        for (const slot of missing) slot.choice = allowed ? 'allow' : 'deny'
        return allowed
      } catch {
        return false
      } finally {
        for (const slot of missing) delete slot.pending
        finish(allowed)
        this.changed()
      }
    }
    return false
  }

  cancelPending(): void {
    for (const site of this.sites.values()) {
      for (const slot of site.values()) slot.pending?.controller.abort()
    }
  }

  /** A grant given while simulating must never grant the system location.
   * Keep denials and all unrelated choices, including other pending prompts. */
  resetLocationGrants(): void {
    let changed = false
    for (const [origin, site] of this.sites) {
      const slot = site.get('geolocation')
      if (!slot || slot.choice === 'deny') continue
      slot.pending?.controller.abort()
      site.delete('geolocation')
      if (!site.size) this.sites.delete(origin)
      changed = true
    }
    if (changed) this.changed()
  }

  clear(): void {
    this.cancelPending()
    this.sites.clear()
    this.changed()
  }
}
