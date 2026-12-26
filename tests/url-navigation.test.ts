import { expect, it, vi } from 'vitest'
import { inspectNavigationAddress, resolveNavigationUrl } from '../src/main/navigation'
import { RustSidecarClient } from '../src/main/rust-sidecar'
import {
  completeAddressPath,
  inspectAddress,
  normalizeUrl,
  parseOpdevDeepLink
} from '../src/shared/url'

it('keeps unsupported schemes and stale sidecar targets out of deep links', async () => {
  for (const reply of [null, {}, { url: 'file:///tmp/no' }, { url: 'https://wrong.example.org' }]) {
    const tryRequest = vi.fn().mockResolvedValue(reply)
    expect(
      await resolveNavigationUrl('opdev', 'opdev://open?url=file:///tmp/no', { tryRequest })
    ).toBeNull()
    expect(await resolveNavigationUrl('opdev', 'opdev://example.org/%', { tryRequest })).toBeNull()
    expect(await resolveNavigationUrl('address', 'localhost:5173', { tryRequest })).toBe(
      'http://localhost:5173'
    )
    expect(tryRequest).toHaveBeenLastCalledWith('url.normalize', { input: 'localhost:5173' })
  }
  expect(await resolveNavigationUrl('address', 'localhost:5173')).toBe('http://localhost:5173')
  expect(normalizeUrl('localhost/' + '🍎'.repeat(1100))).toBe(
    'http://localhost/' + '🍎'.repeat(1015)
  )
})

it('rejects invalid system links before taking a turn or passing credentials to the sidecar', async () => {
  const tryRequest = vi.fn().mockResolvedValue({ url: 'http://localhost/' })
  for (const link of [
    'opdev://user@open?url=http://localhost/',
    'opdev://:pass@open?url=http://localhost/'
  ]) {
    expect(parseOpdevDeepLink(link)).toBeNull()
    expect(await resolveNavigationUrl('opdev', link, { tryRequest })).toBeNull()
  }
  expect(
    resolveNavigationUrl('opdev', 'opdev://open?url=http://user@localhost/', { tryRequest })
  ).toBeNull()
  expect(
    resolveNavigationUrl('opdev', 'opdev://open?url=http://localhost/' + 'x'.repeat(2048), {
      tryRequest
    })
  ).toBeNull()
  expect(tryRequest).not.toHaveBeenCalled()
  expect(
    await resolveNavigationUrl('opdev', 'opdev://open?url=http://localhost/new', { tryRequest })
  ).toBe('http://localhost/new')
})

it('navigates login links verbatim without sending them through URL planning', async () => {
  const url = 'https://example.test/callback?code=private&state=s&x=a+b#tab'
  const wrapped = 'opdev://open?url=' + encodeURIComponent(url)
  const client = { tryRequest: vi.fn().mockResolvedValue(null) }
  expect(await inspectNavigationAddress(url, client)).toEqual({ url })
  expect(await inspectNavigationAddress(wrapped, client)).toEqual({ url })
  expect(await resolveNavigationUrl('opdev', wrapped, client)).toBe(url)
  expect(await resolveNavigationUrl('address', url, client)).toBe(url)
  expect(client.tryRequest).not.toHaveBeenCalled()
})

const exact = 'localhost/' + '🍎'.repeat(1015) + '?'
const submissions = [
  ['', { error: 'empty' }],
  [' \uFEFF ', { error: 'empty' }],
  ['http://', { error: 'invalidUrl' }],
  ['/127.0.0.1:5173/orders', { error: 'relativePath' }],
  ['./orders', { error: 'relativePath' }],
  ['../orders', { error: 'relativePath' }],
  ['\\localhost:5173\\orders', { error: 'invalidUrl' }],
  ['https/localhost:5173', { error: 'invalidUrl' }],
  ['http:///localhost:5173', { error: 'invalidUrl' }],
  ['https://\\localhost:5173', { error: 'invalidUrl' }],
  ['opdev://open?url=https:/localhost:5173', { error: 'invalidUrl' }],
  ['opdev://open?url=https:///localhost:5173', { error: 'invalidUrl' }],
  ['//localhost:5173/orders', { url: 'http://localhost:5173/orders' }],
  ['//[::1]:5173/a', { url: 'http://[::1]:5173/a' }],
  ['localhost:3000//orders', { url: 'http://localhost:3000//orders' }],
  ['opdev:///https%3A%2F%2Fexample.org%2Ffoo', { url: 'https://example.org/foo' }],
  ['https:/localhost:5173/demo', { error: 'invalidUrl' }],
  ['HTTP//localhost:5173', { error: 'invalidUrl' }],
  ['https:localhost', { error: 'invalidUrl' }],
  [
    'opdev://open?url=http%3A%2F%2Flocalhost%3A5173%2Ffoo%3Fx%3Da%2Bb%23id',
    { url: 'http://localhost:5173/foo?x=a+b#id' }
  ],
  ['opdev://example.org/demo?tab=2#ok', { url: 'https://example.org/demo?tab=2#ok' }],
  ['opdev://open?url=file:///tmp/test', { error: 'invalidUrl' }],
  ['opdev://open?url=https://u:p@example.org/', { error: 'invalidUrl' }],
  ['opdev://u@open?url=http://localhost/', { error: 'invalidUrl' }],
  ['opdev://open?url=https://example.org/' + '书'.repeat(300), { error: 'tooLong' }],
  ['https://bad host/x:abc', { error: 'invalidUrl' }],
  ['localhost:99x0/path?tab=orders', { error: 'invalidPort' }],
  ['https://[::1]:65536/', { error: 'invalidPort' }],
  ['http://user:x@localhost:9x', { error: 'invalidPort' }],
  [' [::1]:65535/x?y=a+b#书 ', { url: 'http://[::1]:65535/x?y=a+b#书' }],
  ['file:///tmp/example.html', { url: 'file:///tmp/example.html' }],
  [exact, { url: 'http://' + exact }],
  [exact + 'a', { error: 'tooLong' }],
  ['http://' + exact + '🍎', { error: 'tooLong' }]
] as const

it('completes only same-site paths from a live web address without carrying over the old query', () => {
  const current = 'https://dev.test:8443/admin/list?private=1#detail'
  expect(completeAddressPath('/orders?tab=2#summary', current)?.href).toBe(
    'https://dev.test:8443/orders?tab=2#summary'
  )
  expect(completeAddressPath('./orders', current)?.pathname).toBe('/admin/orders')
  expect(completeAddressPath('../orders', current)?.pathname).toBe('/orders')
  for (const path of [
    '//other.test',
    '/\\other.test',
    '///other.test',
    '/x\ty',
    '/' + 'a'.repeat(2040)
  ])
    expect(completeAddressPath(path, current)).toBeNull()
  for (const base of ['about:blank', 'file:///tmp/dir', 'http://user:pass@dev.test'])
    expect(completeAddressPath('/orders', base)).toBeNull()
})

it('validates the entire typed address, including the implicit scheme and UTF-16 boundary', async () => {
  for (const [raw, expected] of submissions) {
    expect(inspectAddress(raw)).toEqual(expected)
    expect(await inspectNavigationAddress(raw)).toEqual(expected)
  }
  expect(inspectAddress('localhost/\ud800')).toEqual({ error: 'invalidUrl' })
})

it('ignores stale, missing, or malformed inspections and bounds sidecar input', async () => {
  const tryRequest = vi.fn()
  for (const result of [
    null,
    {},
    { url: 'file:///bad' },
    { error: 'unexpected' },
    { error: 'empty', url: 'wrong' }
  ]) {
    tryRequest.mockResolvedValue(result)
    expect(await inspectNavigationAddress('localhost:65536', { tryRequest })).toEqual({
      error: 'invalidPort'
    })
    expect(await inspectNavigationAddress('localhost:80', { tryRequest })).toEqual({
      url: 'http://localhost:80'
    })
  }
  expect(tryRequest).toHaveBeenLastCalledWith('url.inspect', { input: 'localhost:80' })
  tryRequest.mockClear()
  expect(await inspectNavigationAddress('localhost/\ud800', { tryRequest })).toEqual({
    error: 'invalidUrl'
  })
  expect(await inspectNavigationAddress('a'.repeat(2049), { tryRequest })).toEqual({
    error: 'tooLong'
  })
  expect(tryRequest).not.toHaveBeenCalled()
})

if (process.env.LARTO_TEST_SIDECAR) {
  it('compares the native URL results before fallback and never logs invalid settings values', async () => {
    const logger = { debug: vi.fn(), warn: vi.fn() }
    const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR, logger })
    try {
      for (const [input, expected] of submissions) {
        expect(await client.request('url.inspect', { input })).toEqual(expected)
      }
      await expect(client.request('url.inspect', { input: null })).rejects.toThrow('-32602')
      expect(JSON.stringify(logger.debug.mock.calls)).not.toContain('tab=orders')
      for (const input of [
        '\uFEFFlocalhost:5173\uFEFF',
        'localhost/' + '🍎'.repeat(1100),
        'EXAMPLE.com/书',
        'data:text/plain,hi',
        'file:///tmp/test',
        'bad host',
        '127.0.0.1:5173#tab'
      ]) {
        expect(await client.request('url.normalize', { input })).toEqual({
          url: normalizeUrl(input)
        })
      }
      for (const url of [
        'opdev://user@open?url=http://localhost/',
        'opdev://:pass@open?url=http://localhost/',
        'opdev:///https%3A%2F%2Fexample.org%2Fa+b',
        'opdev://example.org/%',
        'opdev://example.org/%ff',
        'opdev://localhost:5173/demo?x=a+b#tab',
        'opdev://open?url=file:///tmp/test'
      ]) {
        expect(await client.request('url.parse_opdev', { url })).toEqual({
          url: parseOpdevDeepLink(url)
        })
      }
      await expect(
        client.request('settings.push_history', { settings: {}, url: '🍎'.repeat(1025) })
      ).rejects.toThrow('-32602')
      const settings = { urlHistory: ['b', 'a'], lastUrl: 'b' }
      expect(await client.request('settings.push_history', { settings, url: 'a' })).toMatchObject({
        urlHistory: ['a', 'b'],
        lastUrl: 'a'
      })
      expect(await client.request('settings.clear_history', { settings })).toMatchObject({
        urlHistory: [],
        lastUrl: 'b'
      })
      expect(
        await client.tryRequest('settings.normalize', { settings: { theme: '__private_theme__' } })
      ).toBeNull()
      expect(JSON.stringify(logger.debug.mock.calls)).not.toContain('__private_theme__')
      expect(logger.debug).toHaveBeenLastCalledWith(
        'rust sidecar fallback for settings.normalize',
        { kind: 'Error', code: -32602 }
      )
    } finally {
      await client.close()
    }
  })
}
