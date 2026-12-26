import { expect, it, vi } from 'vitest'
import { listAddresses } from '../src/renderer/src/lib/address-list'
import {
  normalizeBookmarks,
  normalizeHistory,
  planAddressEdit,
  MAX_BOOKMARKS,
  type AddressEdit
} from '../src/shared/addresses'
import { DEFAULT_SETTINGS } from '../src/shared/settings'
import { RustSidecarClient } from '../src/main/rust-sidecar'

const url = 'https://dev.test/orders?q=a+b#tab'
const first = { name: '联调', url }
const next = { name: '开发', url: 'http://localhost:5173' }
const settings = {
  ...DEFAULT_SETTINGS,
  bookmarks: [first, next],
  lastUrl: url,
  urlHistory: [url, next.url + '/']
}

it('validates each bookmark, retaining the first spelling, names and limit', () => {
  const input = [
    null,
    11,
    { name: '', url },
    { ...first, url: 'file:///private' },
    { ...first, url: 'https:missing-slashes.test' },
    { ...first, url: 'https://user:private@dev.test' },
    { ...first, name: '🍎'.repeat(25) },
    { ...first, secret: 'ignored' },
    next,
    { name: 'duplicate', url: next.url + '/' }
  ]
  expect(normalizeBookmarks(input)).toEqual([first, next])
  expect(
    normalizeBookmarks(Array.from({ length: 18 }, (_, i) => ({ url: url + i, name: 'test' })))
  ).toHaveLength(MAX_BOOKMARKS)
  expect(normalizeBookmarks({})).toEqual([])
})

it('deduplicates before applying the history limit without collapsing distinct routes', () => {
  const recent = [
    'https://DEV.test:443',
    'http://dev.test',
    'https://dev.test?',
    'https://dev.test#',
    url,
    url + '2',
    'https://dev.test/?q=a%20b',
    'https://dev.test/?q=a+b',
    'a',
    'b'
  ]
  expect(
    normalizeHistory([
      null,
      recent[0],
      'https://dev.test/',
      'https://private@dev.test',
      '',
      '🍎'.repeat(1025),
      ...recent,
      'gone'
    ])
  ).toEqual(recent)
  expect(normalizeHistory({})).toEqual([])
})

it('searches names and decoded paths without disclosing user info, data payloads or query values in row labels', () => {
  const history = [
    next.url + '/',
    url,
    'https://dev.test/%E5%95%86%E5%93%81#/list?private=1',
    'https://private@dev.test',
    'data:text/plain,private'
  ]
  const results = listAddresses([first, next], history, ' ')
  expect(results).toHaveLength(4)
  expect(results.map((row) => row.host + row.path).join(' ')).not.toMatch(/private|q=a|#tab/)
  expect(listAddresses([first, next], history, '联调')[0]?.url).toBe(url)
  expect(listAddresses([], history, '商品')[0]?.path).toBe('/商品#/list?…')
  expect(listAddresses([], history, 'ORDERS')[0]?.url).toBe(url)
})

it('labels masked variants consistently across searches and never reveals nested fragments', () => {
  const base = 'https://dev.test/orders'
  const current = base + '?tab=recent'
  const older = base + '?tab=private-older'
  const history = [
    current,
    base.replace('https:', 'http:') + '?tab=other',
    older,
    base + '#/detail#access_token=private',
    base + '#/detail%23private',
    base + '#/detail%3Fprivate',
    base + '?private#private',
    base + '#',
    base + '?',
    base
  ]
  const rows = listAddresses([], history, '')
  expect(rows.slice(0, 3).map(({ protocol, variant }) => [protocol, variant])).toEqual([
    ['https://', '1 / 3'],
    ['http://', undefined],
    ['https://', '2 / 3']
  ])
  expect(listAddresses([], history, 'private-older')).toEqual([rows[2]])
  expect(rows.map(({ host, path }) => host + path).join(' ')).not.toMatch(/private|access_token/)
  expect(rows.slice(-3).map(({ path }) => path)).toEqual(['/orders#…', '/orders?…', '/orders'])
  const saved = listAddresses(
    [
      { name: 'test', url: current },
      { name: 'test', url: older }
    ],
    [current, older],
    'test'
  )
  expect(saved.map((row) => row.variant)).toEqual(['1 / 2', '2 / 2'])
})

it('rejects stale or conflicting edits and permits edits at capacity', () => {
  const full = {
    ...settings,
    bookmarks: Array.from({ length: MAX_BOOKMARKS }, (_, i) => ({ url: url + i, name: 'test' }))
  }
  const save = { ...first, action: 'save' } as const
  expect(planAddressEdit(full, save)).toEqual({ error: 'full' })
  expect(planAddressEdit(full, { ...save, previous: url + '0' })).toHaveProperty('patch')
  expect(planAddressEdit(settings, { ...save, previous: next.url })).toEqual({ error: 'duplicate' })
  expect(planAddressEdit(settings, { ...save, previous: 'gone' })).toEqual({ error: 'missing' })
  expect(planAddressEdit(settings, { ...save, url: next.url + '/' })).toEqual({
    error: 'duplicate'
  })
  expect(
    planAddressEdit(settings, { ...save, url: 'https://x.test/' + '🌐'.repeat(1024) })
  ).toEqual({ error: 'invalid' })
})

if (process.env.LARTO_TEST_SIDECAR) {
  it('matches Rust address edits and settings filtering before fallback, with safe errors', async () => {
    const logger = { debug: vi.fn(), warn: vi.fn() }
    const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR, logger })
    try {
      for (const input of [
        { action: 'save', name: ' Store ', url: 'https://other.test/商品?x=a+b#tab' },
        { action: 'save', name: 'rename', url, previous: url },
        { action: 'unpin', url },
        { action: 'remove', url },
        { action: 'remove', url: next.url }
      ] satisfies AddressEdit[]) {
        const plan = planAddressEdit(settings, input)
        if ('error' in plan) throw Error(plan.error)
        expect(await client.request('settings.edit_address', plan.request)).toEqual(plan.patch)
      }
      const latest = 'https://DEV.test:443'
      const saved = [
        'https://dev.test/',
        'https://dev.test',
        ...Array.from({ length: 12 }, (_, i) => url + i)
      ]
      const snapshot = { urlHistory: [null, ...saved], lastUrl: saved[0] }
      expect(await client.request('settings.normalize', { settings: snapshot })).toMatchObject({
        urlHistory: normalizeHistory(saved)
      })
      expect(
        await client.request('settings.push_history', { settings: snapshot, url: latest })
      ).toMatchObject({ urlHistory: normalizeHistory([latest, ...saved]), lastUrl: latest })
      const bad = 'https://private-user@dev.test'
      expect(
        await client.request('settings.normalize', {
          settings: {
            ...settings,
            bookmarks: [null, first, { name: 'drop', url: bad }, next],
            urlHistory: [url, bad],
            lastUrl: bad
          }
        })
      ).toMatchObject({ bookmarks: settings.bookmarks, urlHistory: [url], lastUrl: '' })
      expect(
        await client.tryRequest('settings.edit_address', {
          action: 'save',
          url: bad,
          name: 'Private',
          bookmarks: []
        })
      ).toBeNull()
      expect(JSON.stringify(logger.debug.mock.calls)).not.toContain('private-user')
    } finally {
      await client.close()
    }
  })
}
