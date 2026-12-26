import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { WebContents } from 'electron'
import {
  STORAGE_COMMAND,
  MAX_STORAGE_ROWS,
  changesStorage,
  exceedsStorageLimit,
  type StorageRow,
  type AreaComparison,
  type StorageComparison,
  type StorageChanges,
  type GuestStorageReply,
  type StorageRequest,
  type StorageResponse,
  type StorageCommand,
  type StorageList,
  type StorageUsage
} from '@shared/web-storage'
import type { RustSidecarClient } from './rust-sidecar'

// Only numeric references and equality flags can cross the sidecar boundary.
// Drop a malformed comparison rather than guessing which keys match.
function comparisonFor(
  rows: StorageRow[],
  { previousCount, links, complete }: AreaComparison
): AreaComparison | undefined {
  if (
    !Number.isInteger(previousCount) ||
    previousCount < 0 ||
    previousCount > MAX_STORAGE_ROWS ||
    !Array.isArray(links) ||
    links.length !== rows.length ||
    typeof complete !== 'boolean'
  )
    return
  const seen = new Set<number>()
  const checked: AreaComparison['links'] = []
  for (const link of links) {
    if (link === null) {
      checked.push(null)
      continue
    }
    if (!Array.isArray(link) || link.length !== 2) return
    const [old, changed] = link
    if (
      !Number.isInteger(old) ||
      old < 0 ||
      old >= previousCount ||
      seen.has(old) ||
      typeof changed !== 'boolean'
    )
      return
    seen.add(old)
    checked.push([old, changed])
  }
  return { previousCount, links: checked, complete }
}

function changes({ previousCount, links, complete }: AreaComparison): StorageChanges {
  const current = Array<number | null>(previousCount).fill(null)
  const added: number[] = []
  const modified: number[] = []
  links.forEach((pair, i) => {
    if (pair) {
      current[pair[0]] = i
      if (complete && pair[1]) modified.push(i)
    } else if (complete) added.push(i)
  })
  const removed = complete ? current.flatMap((i, old) => (i === null ? [old] : [])) : []
  return { current, added, modified, removed, complete }
}

function measure(rows: StorageRow[], comparison?: AreaComparison) {
  const sizes = rows.map((row) => 2 * (row.keyUnits + row.valueUnits))
  const largestFirst = sizes.map((_size, i) => i).sort((a, b) => sizes[b]! - sizes[a]!)
  return {
    sizes,
    largestFirst,
    bytes: sizes.reduce((total, n) => total + n, 0),
    ...(comparison && { changes: changes(comparison) })
  }
}

export async function storageInventory(
  rows: StorageList,
  client?: Pick<RustSidecarClient, 'request'>,
  comparison?: StorageComparison
) {
  if (comparison) {
    const local = comparison.local && comparisonFor(rows.local, comparison.local)
    const session = comparison.session && comparisonFor(rows.session, comparison.session)
    comparison = local && session ? { local, session } : undefined
  }
  const local = measure(rows.local, comparison?.local)
  const session = measure(rows.session, comparison?.session)
  const expected = { local, session, bytes: local.bytes + session.bytes }
  if (client) {
    const lengths = ({ keyUnits, valueUnits }: StorageRow) => [keyUnits, valueUnits]
    try {
      const usage = await client.request<StorageUsage>('site_data.inventory', {
        local: rows.local.map(lengths),
        session: rows.session.map(lengths),
        ...(comparison && { comparison })
      })
      if (isDeepStrictEqual(usage, expected)) return { usage, source: 'Rust' as const }
    } catch {
      // Optional and read-only. A fallback never resends a storage command.
    }
  }
  return { usage: expected, source: 'TypeScript' as const }
}

type Target = { guest: WebContents; origin: string; documentId: string; owner: string }
const expired = { kind: 'error', reason: 'expired' } as const

/** Only the trusted shell can begin an inspection. Bind requests and replies
 * to one guest main frame, one document and one open inspector. */
export class StorageAccess {
  private active?: Target
  private shield?: string
  private pending?: {
    id: string
    authorize?: () => boolean
    finish: (result: GuestStorageReply) => void
  }
  private generation = 0
  private lastClose = -Infinity

  async captureWindow<T>(capture: () => Promise<T>): Promise<T | null> {
    // Never return a compositor frame containing the inspector. Also discard
    // captures that were in progress while it opened or closed.
    const generation = this.generation
    if (this.shield || performance.now() - this.lastClose < 300) return null
    const image = await capture()
    return generation === this.generation ? image : null
  }

  forget(owner?: string) {
    const target = this.active
    if (!target || (owner !== undefined && target.owner !== owner)) return
    this.active = undefined
    this.generation++
    this.pending?.finish(expired)
    const { guest, ...context } = target
    try {
      guest.mainFrame.send(STORAGE_COMMAND, {
        ...context,
        id: randomUUID(),
        command: { op: 'forget' }
      } satisfies StorageRequest)
    } catch {
      // Navigation may have already destroyed the isolated world.
    }
  }

  // Invalidating data does not mean the shell has painted over the inspector.
  // Only its owner may release the shield, or the host after shell navigation.
  release(owner = this.shield) {
    if (!owner || this.shield !== owner) return
    this.forget(owner)
    this.shield = undefined
    this.generation++
    this.lastClose = performance.now()
  }

  authorize(guest: WebContents, id: string) {
    if (this.active?.guest !== guest || this.pending?.id !== id) return false
    const approve = this.pending.authorize
    delete this.pending.authorize
    return approve?.() ?? false
  }

  receive(guest: WebContents, id: string, reply: GuestStorageReply) {
    if (this.active?.guest === guest && this.pending?.id === id) this.pending.finish(reply)
  }

  private matches(target: Target) {
    const active = this.active
    return (
      active?.guest === target.guest &&
      active.owner === target.owner &&
      active.documentId === target.documentId &&
      active.origin === target.origin
    )
  }

  async request(
    target: Target,
    command: StorageCommand,
    current: () => boolean,
    client?: RustSidecarClient
  ): Promise<StorageResponse> {
    const { guest, ...context } = target
    if (!current() || !context.owner) return expired
    if (command.op === 'list') {
      // Compare only successive snapshots of this exact inspector. Other
      // list requests still revoke any pending operation and drop its cache.
      if (command.previous !== undefined) {
        if (!this.matches(target) || this.pending) return expired
      } else this.forget()
      this.active = { ...target }
      this.shield = target.owner
      this.generation++
    }
    const active = this.active
    if (!this.matches(target) || this.pending) return expired
    if (
      (command.op === 'add' || command.op === 'update') &&
      exceedsStorageLimit(command.op === 'add' ? command.key : '', command.value)
    )
      return { kind: 'error', reason: 'large' }
    const id = randomUUID()
    const reply = await new Promise<GuestStorageReply>((resolve) => {
      const finish = (result: GuestStorageReply) => {
        if (this.pending?.id !== id) return
        clearTimeout(timer)
        this.pending = undefined
        resolve(result)
      }
      const timer = setTimeout(() => finish({ kind: 'error', reason: 'unknown' }), 5000)
      this.pending = { id, finish }
      const deadline = Date.now() + 4800
      if (changesStorage(command)) this.pending.authorize = () => Date.now() < deadline && current()
      try {
        guest.mainFrame.send(STORAGE_COMMAND, {
          ...context,
          id,
          command,
          deadline
        } satisfies StorageRequest)
      } catch {
        finish(expired)
      }
    })
    if (this.active !== active || !current()) return expired
    if (reply.kind !== 'rows') return reply
    const stats = await storageInventory(reply.rows, client, reply.comparison)
    return this.active === active && current()
      ? {
          kind: 'rows',
          rows: reply.rows,
          counts: reply.counts,
          ...stats,
          snapshot: id,
          origin: target.origin
        }
      : expired
  }
}
export const storageAccess = new StorageAccess()
