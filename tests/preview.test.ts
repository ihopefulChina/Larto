import QRCode from 'qrcode'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setHttpSidecar } from '../src/main/http'
import {
  buildMobilePreviewQr,
  prepareMobilePreview,
  pushPcPreviewAndOpen
} from '../src/main/preview'
import { RustSidecarClient } from '../src/main/rust-sidecar'
import { buildMobilePreviewSchema } from '../src/shared/constants'

const { networkInterfaces, fetch, openExternal } = vi.hoisted(() => ({
  networkInterfaces: vi.fn(),
  fetch: vi.fn(),
  openExternal: vi.fn()
}))
vi.mock('node:os', async (original) => ({
  ...(await original<typeof import('node:os')>()),
  networkInterfaces
}))
vi.mock('electron', () => ({
  app: { getVersion: () => 'test' },
  session: { defaultSession: { fetch } },
  shell: { openExternal }
}))
vi.mock('../src/main/consent', () => ({ consentBroker: {} }))
vi.mock('../src/main/logger', () => ({ createLogger: () => ({ warn: vi.fn() }) }))

const lanIp = '192.0.2.10'
const disabled = 'localhost is not reachable from a phone; enable "Replace localhost with LAN IP"'
const missing = 'no LAN IPv4 address found; phone cannot reach localhost'
const local = { url: 'http://[::1]:5173/demo?x=1+2#tab', useLanIp: true, appId: 'cli_preview' }
const schema =
  'lark://client/web?isDev=1&url=http%3A%2F%2F192.0.2.10%3A5173%2Fdemo%3Fx%3D1%2B2%23tab&app_id=cli_preview'

beforeEach(() => {
  vi.clearAllMocks()
  networkInterfaces.mockReturnValue({
    lo: [{ family: 'IPv4', internal: true, address: '127.0.0.1' }],
    lan: [
      { family: 'IPv6', internal: false, address: '2001:db8::1' },
      { family: 'IPv4', internal: false, address: lanIp },
      { family: 'IPv4', internal: false, address: '192.0.2.11' }
    ]
  })
  // Stop at the transport boundary. Never contact Feishu or simulate a successful response.
  fetch.mockRejectedValue(new Error('transport stopped'))
})
afterEach(() => setHttpSidecar())

describe('mobile preview', () => {
  it('uses the first external IPv4 once and sends only preview fields to Rust', async () => {
    const reply = { schema, warnings: [] }
    const request = vi.fn().mockResolvedValue(reply)
    const req = { ...local, cookie: 'private', lanIp: '192.0.2.99' }
    expect(await prepareMobilePreview(req, { request })).toBe(reply)
    expect(request.mock.calls).toEqual([['preview.mobile', { ...local, lanIp }]])
    expect(networkInterfaces).toHaveBeenCalledOnce()
    expect(fetch).not.toHaveBeenCalled()
    expect(openExternal).not.toHaveBeenCalled()
  })

  it('keeps malformed nested IPC fields out of the preview RPC', async () => {
    const request = vi.fn()
    await prepareMobilePreview({ ...local, appId: { extra: 'private' } as never }, { request })
    expect(request).not.toHaveBeenCalled()
  })

  it.each(['SUB.LOCALHOST.', '127.1', '127.0.0.2', '0.0.0.0', '[::]', '[::1]'])(
    'replaces only the host for %s and encodes the whole URL exactly once',
    async (host) => {
      const url = 'HTTPS://' + host + ':443/a b?q=中+~%2F#尾'
      const preview = await prepareMobilePreview({ url, useLanIp: true, appId: 'a +&' })
      expect(preview).toEqual({
        schema:
          'lark://client/web?isDev=1&url=https%3A%2F%2F192.0.2.10%2Fa%2520b%3Fq%3D%25E4%25B8%25AD%2B%7E%252F%23%25E5%25B0%25BE&app_id=a+%2B%26',
        warnings: []
      })
    }
  )

  it.each([
    'HTTPS://Example.org:443?x=localhost#here',
    'http://localhost..',
    'http://localhost.example',
    'file://localhost/a',
    'not a url'
  ])('preserves %s and skips network enumeration', async (url) => {
    const request = vi.fn().mockRejectedValue(new Error('unknown method'))
    expect(await prepareMobilePreview({ url, useLanIp: true, appId: '' }, { request })).toEqual({
      schema: buildMobilePreviewSchema(url),
      warnings: []
    })
    expect(request.mock.calls).toEqual([['preview.mobile', { url, useLanIp: true }]])
    expect(networkInterfaces).not.toHaveBeenCalled()
  })

  it('keeps the original URL with distinct warnings for disabled and unavailable LAN', async () => {
    const url = 'HTTP://LOCALHOST:80'
    const request = vi
      .fn()
      .mockResolvedValue({ schema: buildMobilePreviewSchema(url), warnings: [] })
    expect(await prepareMobilePreview({ url }, { request })).toEqual({
      schema: buildMobilePreviewSchema(url),
      warnings: [disabled]
    })
    expect(networkInterfaces).not.toHaveBeenCalled()
    networkInterfaces.mockReturnValueOnce({})
    expect(await prepareMobilePreview({ url, useLanIp: true }, { request })).toEqual({
      schema: buildMobilePreviewSchema(url),
      warnings: [missing]
    })
    expect(request.mock.calls).toEqual([
      ['preview.mobile', { url, useLanIp: false }],
      ['preview.mobile', { url, useLanIp: true }]
    ])
    expect(networkInterfaces).toHaveBeenCalledOnce()
  })

  it('falls back atomically on a timeout, stale link, wrong warnings or malformed result', async () => {
    const request = vi
      .fn()
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce({
        schema: buildMobilePreviewSchema('https://example.org'),
        warnings: []
      })
      .mockResolvedValueOnce({ schema, warnings: [disabled] })
      .mockResolvedValueOnce({ schema, warnings: [], dataUrl: 'untrusted' })
      .mockResolvedValueOnce(null)
    for (let i = 1; i <= 5; i++) {
      expect(await prepareMobilePreview(local, { request })).toEqual({ schema, warnings: [] })
      expect(networkInterfaces).toHaveBeenCalledTimes(i)
      expect(request).toHaveBeenCalledTimes(i)
    }
  })

  it('renders the same 240px PNG for the exact link after a sidecar failure', async () => {
    const dataUrl = await QRCode.toDataURL(schema, {
      width: 240,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: { dark: '#000000ff', light: '#ffffffff' }
    })
    const request = vi.fn().mockRejectedValue(new Error('sidecar closed'))
    const qr = await buildMobilePreviewQr(local, { request })
    expect(qr).toEqual({ schema, dataUrl, warnings: [] })
    expect(qr).toEqual(await buildMobilePreviewQr(local))
    expect(request).toHaveBeenCalledOnce()
  })

  if (process.env.LARTO_TEST_SIDECAR)
    it('accepts native links and warnings without silently falling back and produces identical QR pixels', async () => {
      const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR })
      const request = vi.spyOn(client, 'request')
      try {
        for (const req of [
          local,
          { url: 'http://localhost' },
          { url: 'HTTP://SUB.LOCALHOST.:80/a b?q=中+~%2F#尾', useLanIp: true, appId: 'a +&' },
          { url: 'https://127.1:4040/#a', useLanIp: true },
          { url: 'http://[::]', useLanIp: true },
          { url: 'http://0.0.0.0', useLanIp: true },
          { url: 'http://localhost..', useLanIp: true },
          { url: 'HTTPS://Example.org:443?x=localhost', appId: '' },
          { url: 'file://localhost/a', useLanIp: true },
          { url: 'bad url' },
          { url: 'http://localhost:3000', useLanIp: true }
        ]) {
          if (req.url === 'http://localhost:3000') networkInterfaces.mockReturnValue({})
          const expected = await prepareMobilePreview(req)
          const actual = await prepareMobilePreview(req, client)
          expect(actual).toEqual(expected)
          expect(actual).toBe(await request.mock.results.at(-1)!.value)
        }
        networkInterfaces.mockReturnValue({
          lan: [{ family: 'IPv4', internal: false, address: lanIp }]
        })
        expect(await buildMobilePreviewQr(local, client)).toEqual(await buildMobilePreviewQr(local))
      } finally {
        await client.close()
      }
    })
})

describe('PC preview', () => {
  // Inert transport inputs only. No account service or real session is started.
  function inputs(cookie: string | null = 'private-cookie') {
    const state = { cookie, env: 'feishu' }
    const deps = {
      account: { getCookie: () => state.cookie, getSession: () => 'private-session' },
      settings: { get: () => ({ env: state.env }) }
    } as Parameters<typeof pushPcPreviewAndOpen>[0]
    return { state, deps }
  }

  it('does not dispatch or launch the client when signed out', async () => {
    const { deps } = inputs(null)
    expect(await pushPcPreviewAndOpen(deps, local)).toEqual({ ok: false, message: 'not signed in' })
    expect(fetch).not.toHaveBeenCalled()
    expect(openExternal).not.toHaveBeenCalled()
  })

  it('sends the original URL once after mobile preview and never launches on transport failure', async () => {
    const request = vi.fn().mockRejectedValue(new Error('timeout'))
    setHttpSidecar({ request })
    const req = { ...local }
    expect((await prepareMobilePreview(req)).schema).toBe(schema)
    expect(await pushPcPreviewAndOpen(inputs().deps, req)).toEqual({
      ok: false,
      message: 'transport stopped'
    })
    expect(request.mock.calls).toEqual([
      [
        'openapi.prepare',
        {
          version: 'test',
          env: 'feishu',
          action: { operation: 'pushPcPreview', appId: local.appId }
        }
      ]
    ])
    expect(fetch).toHaveBeenCalledOnce()
    const [url, init] = fetch.mock.calls[0]!
    expect(url).toBe('https://open.feishu.cn/miniprogram/api/v4/h5/push_preview')
    expect(init.method).toBe('PUT')
    expect(JSON.parse(init.body)).toEqual({ preview_url: local.url, app_id: local.appId })
    expect(networkInterfaces).toHaveBeenCalledOnce()
    expect(openExternal).not.toHaveBeenCalled()
  })

  it.each(['account', 'environment'])(
    'cancels before dispatch on a change of %s',
    async (change) => {
      const { deps, state } = inputs()
      const request = vi.fn().mockResolvedValue(null)
      setHttpSidecar({ request })
      const pending = pushPcPreviewAndOpen(deps, local)
      expect(request).toHaveBeenCalledOnce()
      if (change === 'account') state.cookie = 'changed'
      else state.env = 'lark'
      expect(await pending).toEqual({ ok: false, message: 'request superseded' })
      expect(fetch).not.toHaveBeenCalled()
      expect(openExternal).not.toHaveBeenCalled()
    }
  )
})
