import { isIPv4 } from 'node:net'
import { networkInterfaces } from 'node:os'
import { isDeepStrictEqual } from 'node:util'
import type { LanKind } from '@shared/ipc'
import type { RustSidecarClient } from './rust-sidecar'

type LanInput = [prefix: number, virtual: boolean]
type Choice = [index: number, kind: LanKind]
type Candidate = { address: string; name: string }

// A hint for ordering only. Keep tunnel and bridge addresses available for manual selection.
const virtualName =
  /^(?:(?:utun|tun|tap|wg|tailscale|zerotier|bridge|veth|docker|virbr|vboxnet|vmnet|vethernet|vpn|ppp|ipsec)(?:\d|[\s._-]|$)|br-[0-9a-f]+$|vmware |virtualbox |wireguard )/i

function localPlan(rows: LanInput[]): Choice[] {
  const order: Record<LanKind, number> = { private: 0, other: 1, virtual: 2, linkLocal: 3 }
  const result: Choice[] = []
  rows.forEach(([prefix, virtual], i) => {
    const a = prefix >>> 8
    const b = prefix & 255
    if (a === 0 || a === 127 || a >= 224) return
    const local = a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
    result.push([
      i,
      a === 169 && b === 254 ? 'linkLocal' : virtual ? 'virtual' : local ? 'private' : 'other'
    ])
  })
  return result.sort((a, b) => order[a[1]] - order[b[1]])
}

async function plan(
  rows: LanInput[],
  client?: Pick<RustSidecarClient, 'request'>
): Promise<Choice[]> {
  const expected = localPlan(rows)
  if (client && rows.length && rows.length <= 256) {
    try {
      const order = await client.request<Choice[]>('preview.lan_plan', { rows })
      if (isDeepStrictEqual(order, expected)) return order
    } catch {
      // Older sidecars can still prepare the selected link and encode the QR.
    }
  }
  return expected
}

/** A single OS snapshot for the picker, the destination and the QR. */
export async function previewLan(client?: Pick<RustSidecarClient, 'request'>) {
  const candidates: Candidate[] = []
  const rows: LanInput[] = []
  let snapshot
  try {
    snapshot = networkInterfaces()
  } catch {
    return { addresses: [], adapters: [] }
  }
  for (const [name, entries] of Object.entries(snapshot)) {
    for (const { internal, family, address } of entries ?? []) {
      if (internal || family !== 'IPv4' || !isIPv4(address)) continue
      const octets = address.split('.')
      rows.push([Number(octets[0]) * 256 + Number(octets[1]), virtualName.test(name)])
      candidates.push({ address, name })
    }
  }
  const choices = await plan(rows, client)
  const unique = new Map<string, { name: string; kind: LanKind }>()
  for (const [index, kind] of choices) {
    const { address, name } = candidates[index]!
    if (!unique.has(address)) unique.set(address, { name, kind })
  }
  return { addresses: [...unique.keys()], adapters: [...unique.values()] }
}
