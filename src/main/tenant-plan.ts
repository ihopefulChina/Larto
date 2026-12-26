import { isDeepStrictEqual } from 'node:util'
import type { AccountTenant } from '@shared/account'
import type { FeishuEnv } from '@shared/settings'
import type { RustSidecarClient } from './rust-sidecar'
import { brandMatchesEnv, type PassportUser, type PassportUserEntry } from './passport'

type Slots = [user: number, scope: number, key: number]
interface Selection {
  row: number
  credential: number | null
}

function ordinal() {
  const map = new Map<string, number>()
  return (value: string) => {
    if (!value) return 0
    if (!map.has(value)) map.set(value, map.size + 1)
    return map.get(value)!
  }
}

// Slots are local to a single list. The sidecar receives no brand, identity,
// login state, credential material, names or avatars.
function slotsFor(tenants: AccountTenant[]): Slots[] {
  const user = ordinal()
  const scope = ordinal()
  const key = ordinal()
  return tenants.map((item) => [
    user(item.userId),
    item.id ? scope(JSON.stringify([item.brand, item.id])) : 0,
    key(item.credentialId)
  ])
}

function localPlan(rows: Slots[]): Selection[] {
  const first = new Map<number, number>()
  const keys = new Map<number, Map<number, number>>()
  rows.forEach(([user, scope, key], index) => {
    if (!first.has(user)) first.set(user, index)
    if (scope && key && rows[first.get(user)!]![1] === scope) {
      const candidates = keys.get(user) ?? new Map<number, number>()
      if (!candidates.has(key)) candidates.set(key, index)
      keys.set(user, candidates)
    }
  })
  return [...first].map(([user, row]) => {
    const candidates = keys.get(user)
    const only = candidates?.size === 1 ? candidates.values().next().value : null
    return { row, credential: rows[row]![2] ? row : (only ?? null) }
  })
}

export function tenantFromUser(user: PassportUser, active: boolean, env: FeishuEnv): AccountTenant {
  return {
    id: user.tenant?.id ?? '',
    name: user.tenant?.name ?? '',
    avatar: user.tenant?.icon_url ?? '',
    brand: user.tenant?.tenant_brand || env,
    isLogin: active,
    userId: user.id,
    credentialId: user.login_credential_id?.trim() ? user.login_credential_id : ''
  }
}

export async function mergeTenants(
  env: FeishuEnv,
  web: readonly PassportUserEntry[],
  bound: readonly PassportUserEntry[],
  client?: Pick<RustSidecarClient, 'request'>
): Promise<AccountTenant[]> {
  const tenants: AccountTenant[] = []
  const add = (entry: PassportUserEntry, active: boolean) => {
    if (brandMatchesEnv(entry.user.tenant?.tenant_brand, env))
      tenants.push(tenantFromUser(entry.user, active, env))
  }
  // A missing web_list flag historically means active. An explicit null
  // or a row seen only in user_center must never enable a switch.
  for (const row of web) add(row, row.is_login === undefined || row.is_login === true)
  for (const row of bound) add(row, false)
  if (tenants.length < 2) return tenants
  const rows = slotsFor(tenants)
  let plan = localPlan(rows)
  if (client && rows.length <= 4096) {
    try {
      const remote = await client.request<Selection[]>('passport.tenant_plan', { rows })
      if (isDeepStrictEqual(remote, plan)) plan = remote
    } catch {
      // Older sidecar or timeout. Never replay a Passport request.
    }
  }
  return plan.map(({ row, credential }) => {
    const item = tenants[row]!
    if (credential === null || credential === row) return item
    const source = tenants[credential]!
    return {
      ...item,
      credentialId: source.credentialId,
      name: item.name || source.name,
      avatar: item.avatar || source.avatar
    }
  })
}

/** Never send a different user's credential when the target is incomplete. */
export function switchFields(target: AccountTenant | undefined, env: FeishuEnv) {
  if (
    !target?.isLogin ||
    !target.userId.trim() ||
    !target.credentialId.trim() ||
    !brandMatchesEnv(target.brand, env)
  )
    throw new Error('tenant is unavailable')
  return { user_id: target.userId, credential_id: target.credentialId }
}
