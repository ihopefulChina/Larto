import { describe, expect, it, vi } from 'vitest'
import { tenantChoiceStatus } from '../src/shared/account'
import { mergeTenants, switchFields } from '../src/main/tenant-plan'
import { TenantSwitchGate } from '../src/main/account-work'
import { RustSidecarClient } from '../src/main/rust-sidecar'
import type { PassportUserEntry } from '../src/main/passport'

// Metadata only. No Electron account, credential store, or Passport call.
function item(
  user: string,
  tenant: string,
  key = '',
  active?: boolean | null,
  brand = 'feishu'
): PassportUserEntry {
  return {
    user: {
      id: 'private-user-' + user,
      name: 'private-name',
      login_credential_id: key && 'private-key-' + key,
      tenant: { id: tenant && 'private-scope-' + tenant, name: '', tenant_brand: brand }
    },
    is_login: active
  }
}
const web = [
  item('a', 'A', '1'),
  item('b', 'B'),
  item('c', 'C', '3', false),
  item('d', 'D', '4', null)
]
const bound = [item('b', 'B', '2'), item('c', 'C', 'other', true), item('f', 'F', '6', true)]

it('distinguishes unavailable login information from confirmed inactive tenants without enabling either', async () => {
  const [tenant] = await mergeTenants('feishu', [], bound)
  expect(tenantChoiceStatus(tenant!, 'different', 'sessions')).toBe('unknown')
  expect(tenantChoiceStatus(tenant!, 'different', 'cached')).toBe('unknown')
  expect(tenantChoiceStatus(tenant!, 'different', 'bindings')).toBe('inactive')
  expect(tenantChoiceStatus(tenant!, 'different')).toBe('inactive')
  expect(tenantChoiceStatus(tenant!, tenant!.userId, 'sessions')).toBe('current')
  expect(() => switchFields(tenant, 'feishu')).toThrow('unavailable')
  const [active, missing] = await mergeTenants('feishu', web, [])
  expect(tenantChoiceStatus(active!, 'different', 'bindings')).toBe('available')
  expect(tenantChoiceStatus(missing!, 'different', 'bindings')).toBe('incomplete')
})

it('fills only a unique matching credential and keeps the first login flag', async () => {
  const rows = await mergeTenants('feishu', web, bound)
  expect(rows.map((t) => t.isLogin)).toEqual([true, true, false, false, false])
  expect(switchFields(rows[1], 'feishu')).toEqual({
    user_id: 'private-user-b',
    credential_id: 'private-key-2'
  })
  expect(rows[2]?.credentialId).toBe('private-key-3')
  for (const row of rows.slice(2)) expect(() => switchFields(row, 'feishu')).toThrow('unavailable')
  expect(() => switchFields(rows[1], 'lark')).toThrow('unavailable')
})

it.each([
  [item('b', 'B'), [item('a', 'B', 'other')]],
  [item('b', 'B'), [item('b', 'C', 'other')]],
  [item('b', 'B'), [item('b', 'B', 'other', true, 'feishu-pre')]],
  [item('b', 'B'), [item('b', 'B', 'other', true, 'lark')]],
  [item('b', ''), [item('b', '', 'other')]],
  [item('b', 'B'), [item('b', 'B', '1'), item('b', 'B', '2'), item('b', 'B', '1')]]
] as const)(
  'never borrows another user, ambiguous or out-of-scope key %#',
  async (entry, other) => {
    const [row] = await mergeTenants('feishu', [entry], other)
    expect(row?.credentialId).toBe('')
    expect(() => switchFields(row, 'feishu')).toThrow('unavailable')
  }
)

it('keeps Lark-only order, exact first credentials and repeated matching supplements', async () => {
  const rows = await mergeTenants(
    'lark',
    [item('a', 'A', '1'), item('b', 'B', '', undefined, 'lark'), item('a', 'A', '3', true, 'lark')],
    [
      item('b', 'B', '2', false, 'lark'),
      item('a', 'A', '5', true, 'lark'),
      item('b', 'B', '2', true, 'lark')
    ]
  )
  expect(rows.map((t) => switchFields(t, 'lark').credential_id)).toEqual([
    'private-key-2',
    'private-key-3'
  ])
})

it('uses request-local slots and rejects swapped credentials, extra fields and missing methods', async () => {
  const expected = await mergeTenants('feishu', web, bound)
  const request = vi
    .fn()
    .mockResolvedValueOnce([
      { row: 0, credential: 0 },
      { row: 1, credential: 0 },
      { row: 2, credential: 2 },
      { row: 3, credential: 3 },
      { row: 6, credential: 6 }
    ])
    .mockResolvedValueOnce([{ row: 0, credential: 0, extra: true }])
    .mockRejectedValueOnce(new Error('older binary'))
  for (let i = 0; i < 3; i++)
    expect(await mergeTenants('feishu', web, bound, { request })).toEqual(expected)
  expect(request).toHaveBeenCalledTimes(3)
  expect(request).toHaveBeenCalledWith('passport.tenant_plan', {
    rows: [
      [1, 1, 1],
      [2, 2, 0],
      [3, 3, 2],
      [4, 4, 3],
      [2, 2, 4],
      [3, 3, 5],
      [5, 5, 6]
    ]
  })
  expect(JSON.stringify(request.mock.calls)).not.toMatch(/private|feishu|lark|login|true|false/)
})

it('serializes mutations per original identity and consumes refresh requests only once', () => {
  const gate = new TenantSwitchGate(),
    first = {},
    second = {}
  expect(gate.deferRefresh(first)).toBe(false)
  const finish = gate.begin(first)
  expect(() => gate.begin(first)).toThrow('already in progress')
  expect(gate.deferRefresh(second)).toBe(false)
  expect(gate.deferRefresh(first)).toBe(true)
  expect(gate.deferRefresh(first)).toBe(true)
  expect(finish()).toBe(true)
  expect(finish()).toBe(false)
  const outdated = gate.begin(first)
  const fresh = gate.begin(second)
  expect(outdated()).toBe(false)
  expect(() => gate.begin(second)).toThrow()
  expect(fresh()).toBe(false)
})

describe.runIf(!!process.env.LARTO_TEST_SIDECAR)('native tenant planning', () => {
  it('agrees before fallback on all row positions and conflicts', async () => {
    const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR! })
    try {
      for (let offset = 0; offset < 18; offset++) {
        const input = Array.from({ length: 80 }, (_, i) =>
          item(
            String(i % 9),
            i % 7 === 1 ? '' : String(i % 3),
            i < 9 || i % 4 === 0 ? '' : String((i + offset) % 7),
            !!(i % 2)
          )
        )
        const request = vi.fn(client.request.bind(client))
        const actual = await mergeTenants('feishu', input.slice(0, offset), input.slice(offset), {
          request
        })
        expect(request).toHaveBeenCalledOnce()
        const plan = await request.mock.results[0]!.value
        expect(plan).toHaveLength(actual.length)
        expect(
          plan.map(({ row, credential }: { row: number; credential: number | null }) => [
            input[row]!.user.id,
            credential == null ? '' : input[credential]!.user.login_credential_id
          ])
        ).toEqual(actual.map((t) => [t.userId, t.credentialId]))
        expect(actual).toEqual(
          await mergeTenants('feishu', input.slice(0, offset), input.slice(offset))
        )
      }
    } finally {
      await client.close()
    }
  })
})
