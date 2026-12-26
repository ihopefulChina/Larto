import QRCode from 'qrcode'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HttpError, ProxyNotReadyError, setHttpSidecar, setHttpProxyPolicy } from '../src/main/http'
import { PreviewRejected } from '../src/main/openapi'
import { ProxyPolicy } from '../src/main/proxy'
import {
  buildMobilePreviewQr,
  launchPreviewClient,
  matchesPcTarget,
  prepareMobilePreview,
  previewFailureFeedback,
  pushPcPreviewAndOpen
} from '../src/main/preview'
import { previewLan } from '../src/main/preview-lan'
import { getLanIp } from '../src/main/jsapi-backend'
import { previewSymbol } from '../src/main/preview-qr'
import { finderRisk } from '../src/main/preview-qr-mask'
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
const adapters = [
  { name: 'lan', kind: 'other' },
  { name: 'lan', kind: 'other' }
]
const lanRequest = [
  'preview.lan_plan',
  {
    rows: [
      [49152, false],
      [49152, false]
    ]
  }
]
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
afterEach(() => {
  setHttpSidecar()
  setHttpProxyPolicy()
})

describe('LAN selection', () => {
  const ipv4 = (address: string) => ({ address, family: 'IPv4', internal: false })
  const interfaces = {
    utun4: [ipv4('10.50.0.1')],
    docker0: [ipv4('172.17.0.1')],
    'USB Ethernet': [ipv4('169.254.10.20')],
    'Private adapter name': [ipv4('192.0.2.2')],
    'Wi-Fi': [ipv4('192.168.3.20'), ipv4('172.17.0.1')],
    bad: [
      ipv4('127.8.1.2'),
      ipv4('0.0.0.0'),
      ipv4('239.0.0.1'),
      ipv4('255.255.255.255'),
      ipv4('not an IP')
    ]
  }
  const addresses = ['192.168.3.20', '172.17.0.1', '192.0.2.2', '10.50.0.1', '169.254.10.20']
  it('orders stable private adapters first and leaves the JSAPI getIp path intact', async () => {
    networkInterfaces.mockReturnValue(interfaces)
    expect(getLanIp()).toBe('10.50.0.1')
    const request = vi.fn().mockResolvedValue([[0, 'private']])
    expect(await previewLan({ request })).toEqual({
      addresses,
      adapters: [
        { kind: 'private', name: 'Wi-Fi' },
        { kind: 'private', name: 'Wi-Fi' },
        { kind: 'other', name: 'Private adapter name' },
        { kind: 'virtual', name: 'utun4' },
        { kind: 'linkLocal', name: 'USB Ethernet' }
      ]
    })
    expect(request).toHaveBeenCalledExactlyOnceWith('preview.lan_plan', {
      rows: [
        [2610, true],
        [44049, true],
        [43518, false],
        [49152, false],
        [49320, false],
        [44049, false],
        [32520, false],
        [0, false],
        [61184, false],
        [65535, false]
      ]
    })
  })
  it('supports manual tunnel selection, retries after removal and never generates an unusable symbol', async () => {
    networkInterfaces.mockReturnValue(interfaces)
    const req = { ...local, preferredLanIp: '10.50.0.1' }
    const selected = await buildMobilePreviewQr(req)
    expect(selected.schema).toBe(schema.replace(lanIp, '10.50.0.1'))
    expect(selected.addresses).toEqual(addresses)
    networkInterfaces.mockReturnValueOnce({ ...interfaces, utun4: [] })
    expect(await buildMobilePreviewQr(req)).toMatchObject({ dataUrl: '', warnings: [missing] })
    networkInterfaces.mockImplementationOnce(() => {
      throw Error('adapter unavailable')
    })
    expect(await buildMobilePreviewQr(local)).toMatchObject({
      dataUrl: '',
      addresses: [],
      adapters: [],
      warnings: [missing]
    })
    expect((await buildMobilePreviewQr(local)).schema).toBe(schema.replace(lanIp, addresses[0]!))
  })
  it('handles old, malformed or unavailable plans locally without changing the selected link', async () => {
    networkInterfaces.mockReturnValue(interfaces)
    for (const plan of [
      null,
      {},
      [[-1, 'other']],
      [[1, 'private']],
      [
        [0, 'virtual'],
        [0, 'virtual']
      ]
    ]) {
      expect((await previewLan({ request: vi.fn().mockResolvedValue(plan) })).addresses).toEqual(
        addresses
      )
    }
    const request = vi.fn().mockRejectedValue(Error('old'))
    expect((await previewLan({ request })).addresses).toEqual(addresses)
    request.mockClear()
    networkInterfaces.mockReturnValue({
      eth0: Array.from({ length: 257 }, (_, i) =>
        ipv4('10.1.' + Math.floor(i / 255) + '.' + (i % 255))
      )
    })
    expect((await previewLan({ request })).addresses).toHaveLength(257)
    expect(request).not.toHaveBeenCalled()
  })
  if (process.env.LARTO_TEST_SIDECAR)
    it('agrees with the real sidecar at subnet boundaries', async () => {
      const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR })
      try {
        const rows = [
          0x0900, 0x0a00, 0x0aff, 0x0b00, 0x7f00, 0xac0f, 0xac10, 0xac1f, 0xac20, 0xa9fe, 0xc0a8,
          0xdfff, 0xe000
        ]
        networkInterfaces.mockReturnValue({
          en0: rows.map((a) => ipv4((a >> 8) + '.' + (a & 255) + '.2.3'))
        })
        const rpc = vi.spyOn(client, 'request')
        const actual = await previewLan(client)
        expect(actual).toEqual(await previewLan())
        expect(await rpc.mock.results[0]!.value).toEqual([
          [1, 'private'],
          [2, 'private'],
          [6, 'private'],
          [7, 'private'],
          [10, 'private'],
          [0, 'other'],
          [3, 'other'],
          [5, 'other'],
          [8, 'other'],
          [11, 'other'],
          [9, 'linkLocal']
        ])
      } finally {
        await client.close()
      }
    })
})

describe('desktop preview binding', () => {
  const recipient = { env: 'feishu', userId: 'u1', tenantId: 't1' } as const
  const target = { ...recipient, webContentsId: 1, documentId: 'd1' }
  const current = (id: number, doc: string) => id === 1 && doc === 'd1'
  it('requires the displayed recipient and document even if the URL is the same', () => {
    expect(matchesPcTarget(target, recipient, current)).toBe(true)
    expect(matchesPcTarget(undefined, recipient, current)).toBe(false)
    for (const stale of [
      { webContentsId: 2 },
      { documentId: 'd2' },
      { env: 'lark' as const },
      { userId: 'u2' },
      { tenantId: 't2' }
    ])
      expect(matchesPcTarget({ ...target, ...stale }, recipient, current)).toBe(false)
  })
})

describe('mobile preview', () => {
  it('allows a second active interface and never forwards a stale or arbitrary address', async () => {
    const request = vi.fn().mockResolvedValue(null)
    const selected = { ...local, preferredLanIp: '192.0.2.11' }
    expect(await prepareMobilePreview(selected, { request })).toEqual({
      schema: schema.replace(lanIp, selected.preferredLanIp),
      warnings: []
    })
    expect(request).toHaveBeenLastCalledWith('preview.mobile', {
      ...local,
      lanIp: selected.preferredLanIp
    })
    networkInterfaces.mockReturnValueOnce({
      lan: [{ family: 'IPv4', internal: false, address: lanIp }]
    })
    const stale = await prepareMobilePreview(selected, { request })
    expect(stale.warnings).toEqual([missing])
    expect(stale.schema).toEqual(buildMobilePreviewSchema(local.url, local.appId))
    expect(request).toHaveBeenLastCalledWith('preview.mobile', local)
  })

  it('uses the first external IPv4 once and sends only preview fields to Rust', async () => {
    const reply = { schema, warnings: [] }
    const request = vi.fn().mockResolvedValue(reply)
    const req = { ...local, cookie: 'private', lanIp: '192.0.2.99' }
    expect(await prepareMobilePreview(req, { request })).toBe(reply)
    expect(request.mock.calls).toEqual([lanRequest, ['preview.mobile', { ...local, lanIp }]])
    expect(networkInterfaces).toHaveBeenCalledOnce()
    expect(fetch).not.toHaveBeenCalled()
    expect(openExternal).not.toHaveBeenCalled()
  })

  it('keeps malformed nested IPC fields out of the preview RPC', async () => {
    const request = vi.fn()
    await prepareMobilePreview({ ...local, appId: { extra: 'private' } as never }, { request })
    expect(request).not.toHaveBeenCalled()
  })

  it.each([
    'SUB.LOCALHOST.',
    '127.1',
    '127.0.0.2',
    '0.0.0.0',
    '[::]',
    '[::1]',
    '[::ffff:127.0.0.1]',
    '[::FFFF:7ffe:23]',
    '[::ffff:0.0.0.0]'
  ])('replaces only the host for %s and encodes the whole URL exactly once', async (host) => {
    const url = 'HTTPS://' + host + ':443/a b?q=中+~%2F#尾'
    const preview = await prepareMobilePreview({ url, useLanIp: true, appId: 'a +&' })
    expect(preview).toEqual({
      schema:
        'lark://client/web?isDev=1&url=https%3A%2F%2F192.0.2.10%2Fa%2520b%3Fq%3D%25E4%25B8%25AD%2B%7E%252F%23%25E5%25B0%25BE&app_id=a+%2B%26',
      warnings: []
    })
  })

  it.each([
    'HTTPS://Example.org:443?x=localhost#here',
    'http://[::ffff:128.0.0.1]:5173/',
    'http://[::ffff:0:1]/',
    'https://[::ffff:c0a8:1]/',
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
    const mobile = vi
      .fn()
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce({
        schema: buildMobilePreviewSchema('https://example.org'),
        warnings: []
      })
      .mockResolvedValueOnce({ schema, warnings: [disabled] })
      .mockResolvedValueOnce({ schema, warnings: [], dataUrl: 'untrusted' })
      .mockResolvedValueOnce(null)
    const request = vi.fn((name) => (name === 'preview.mobile' ? mobile() : Promise.resolve(null)))
    for (let i = 1; i <= 5; i++) {
      expect(await prepareMobilePreview(local, { request })).toEqual({ schema, warnings: [] })
      expect(networkInterfaces).toHaveBeenCalledTimes(i)
      expect(mobile).toHaveBeenCalledTimes(i)
      expect(request).toHaveBeenCalledTimes(i * 2)
    }
  })

  it('centers whole modules on the 240px canvas after a sidecar failure', async () => {
    const { size, mask } = await previewSymbol(schema)
    expect(size).toBe(QRCode.create(schema, { errorCorrectionLevel: 'M' }).modules.size)
    const scale = Math.floor(240 / (size + 8))
    const dataUrl = await QRCode.toDataURL(schema, {
      width: 240,
      margin: (240 / scale - size) / 2,
      maskPattern: mask,
      errorCorrectionLevel: 'M',
      color: { dark: '#000000ff', light: '#ffffffff' }
    })
    const request = vi.fn().mockRejectedValue(new Error('sidecar closed'))
    const qr = await buildMobilePreviewQr(local, { request })
    expect(qr).toEqual({
      schema,
      dataUrl,
      qrSource: 'TypeScript',
      warnings: [],
      addresses: [lanIp, '192.0.2.11'],
      adapters
    })
    expect(qr).toEqual(await buildMobilePreviewQr(local))
    expect(request.mock.calls).toEqual([
      lanRequest,
      ['preview.mobile', { ...local, lanIp }],
      ['preview.qr', { schema }]
    ])
  })

  if (process.env.LARTO_TEST_SIDECAR)
    it('accepts native links and warnings and validates the short QR grid before drawing', async () => {
      const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR })
      const request = vi.spyOn(client, 'request')
      try {
        for (const req of [
          local,
          { url: 'http://localhost' },
          { ...local, preferredLanIp: '192.0.2.11' },
          { url: 'HTTP://SUB.LOCALHOST.:80/a b?q=中+~%2F#尾', useLanIp: true, appId: 'a +&' },
          { url: 'https://127.1:4040/#a', useLanIp: true },
          { url: 'http://[::]', useLanIp: true },
          { url: 'http://[::ffff:127.0.2.3]:5173/report?x=a+b#card', useLanIp: true },
          { url: 'http://[::ffff:0.0.0.0]/', useLanIp: true },
          { url: 'http://[::ffff:c0a8:1]/', useLanIp: true },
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
        const qr = await buildMobilePreviewQr(local, client)
        const ts = await buildMobilePreviewQr(local)
        expect(qr.qrSource).toBe('Rust')
        expect(ts.qrSource).toBe('TypeScript')
        expect(qr.schema).toBe(ts.schema)
        for (const value of [qr, ts]) {
          const png = Buffer.from(value.dataUrl.split(',')[1]!, 'base64')
          expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([240, 240])
        }
        const grid = (await request.mock.results.at(-1)!.value) as {
          mask: QRCode.QRCodeMaskPattern
          size: number
        }
        const scale = Math.floor(240 / (grid.size + 8))
        expect(qr.dataUrl).toBe(
          await QRCode.toDataURL([{ mode: 'byte', data: Buffer.from(qr.schema) }], {
            width: 240,
            margin: (240 / scale - grid.size) / 2,
            errorCorrectionLevel: 'M',
            maskPattern: grid.mask
          })
        )
      } finally {
        await client.close()
      }
    })
})

describe('short QR finder patterns', () => {
  const link = buildMobilePreviewSchema('https://a.cn/')
  const input: QRCode.QRCodeSegment[] = [{ mode: 'byte', data: Buffer.from(link) }]
  const old = QRCode.create(input, { errorCorrectionLevel: 'M', maskPattern: 2 })

  it('replaces the ambiguous mask in an otherwise valid older Rust reply', async () => {
    expect(finderRisk(old.modules)).toBeGreaterThanOrEqual(4)
    const request = vi.fn().mockResolvedValue({
      size: old.modules.size,
      mask: 2,
      modules: Buffer.from(old.modules.data).toString('base64')
    })
    const actual = await previewSymbol(link, { request })
    expect(actual.source).toBe('TypeScript')
    expect(actual.size).toBe(old.modules.size)
    const expected = QRCode.create(input, { errorCorrectionLevel: 'M', maskPattern: actual.mask })
    expect(actual.data).toEqual(expected.modules.data)
    expect(finderRisk(expected.modules)).toBe(0)
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('uses the byte encoding when all mixed masks have finder conflicts at a turn', async () => {
    const url =
      'http://192.168.1.1:8080/_Z7sosq9n5p09td5p_qtxwCd-t7h23sfjCcbpAAqu033t1h5vaakevwf_hAim_hm'
    const text = buildMobilePreviewSchema(url)
    const actual = await previewSymbol(text)
    const mixed = QRCode.create(text, { errorCorrectionLevel: 'M' })
    expect(actual.input).toEqual([{ mode: 'byte', data: Buffer.from(text) }])
    expect(Math.floor(240 / (actual.size + 8))).toBe(Math.floor(240 / (mixed.modules.size + 8)))
    const checked = QRCode.create(actual.input, {
      errorCorrectionLevel: 'M',
      maskPattern: actual.mask
    })
    expect(finderRisk(checked.modules)).toBe(0)
  })

  it('keeps the chosen data and 240px canvas through both paths', async () => {
    const executablePath = process.env.LARTO_TEST_SIDECAR
    const client = executablePath ? new RustSidecarClient({ executablePath }) : undefined
    try {
      for (const url of [
        'https://a.cn/',
        'https://a.cn/aaaaaaaa',
        'http://10.64.0.5:3000/' + 'a'.repeat(82),
        'http://192.168.1.136:6467/p?01z-10.0z--1809_z--.-aZ.Z81aa.az-Z-180ZZ10_._z9._a8'
      ]) {
        const text = buildMobilePreviewSchema(url)
        for (const sidecar of client ? [client, undefined] : [undefined]) {
          const symbol = await previewSymbol(text, sidecar)
          expect(symbol.source).toBe(sidecar ? 'Rust' : 'TypeScript')
          const checked = QRCode.create(symbol.input, {
            errorCorrectionLevel: 'M',
            maskPattern: symbol.mask
          })
          expect(finderRisk(checked.modules)).toBeLessThan(4)
          expect(Buffer.from(symbol.data)).toEqual(Buffer.from(checked.modules.data))
          const qr = await buildMobilePreviewQr({ url }, sidecar)
          expect(qr.schema).toBe(text)
          expect(qr.qrSource).toBe(symbol.source)
          const png = Buffer.from(qr.dataUrl.split(',')[1]!, 'base64')
          expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([240, 240])
        }
      }
    } finally {
      await client?.close()
    }
  })
})

describe('dense QR previews', () => {
  const url = 'https://example.org/report?q=' + 'a'.repeat(1430) + '&a=1+2#today'
  const link = buildMobilePreviewSchema(url)

  it('keeps a single address snapshot and preserves both links when encoding is impossible', async () => {
    const tooLong = 'http://localhost:5173/demo?q=' + 'a=b&'.repeat(380) + '#tab'
    expect(tooLong.length).toBeLessThan(2048)
    const result = await buildMobilePreviewQr({
      url: tooLong,
      useLanIp: true,
      preferredLanIp: '192.0.2.11'
    })
    expect(networkInterfaces).toHaveBeenCalledOnce()
    expect(result).toEqual({
      addresses: [lanIp, '192.0.2.11'],
      dataUrl: '',
      adapters,
      error: 'capacity',
      warnings: [],
      schema: buildMobilePreviewSchema(tooLong.replace('localhost', '192.0.2.11'))
    })
    const huge = await buildMobilePreviewQr({ url: 'https://example.org/?x=' + 'a'.repeat(50000) })
    expect(huge.error).toBe('capacity')
    expect(huge.schema.endsWith('a'.repeat(50000))).toBe(true)
  })

  it('still tries mixed-mode compression beyond the byte-mode limit', async () => {
    const request = vi.fn()
    const numeric = buildMobilePreviewSchema('https://example.org/?n=' + '1'.repeat(3400))
    const result = await previewSymbol(numeric, { request })
    expect(result.source).toBe('TypeScript')
    expect(result.size).toBeLessThanOrEqual(177)
    expect(request).not.toHaveBeenCalled()
  })

  it('rebuilds a stale, malformed or unavailable sidecar matrix from the approved link', async () => {
    const other = QRCode.create(
      [{ mode: 'byte', data: Buffer.from(link.replace('today', 'other')) }],
      { errorCorrectionLevel: 'M', maskPattern: 5 }
    )
    const stale = {
      size: other.modules.size,
      mask: 5,
      modules: Buffer.from(other.modules.data).toString('base64')
    }
    const expected = await previewSymbol(link)
    expect(expected.source).toBe('TypeScript')
    for (const candidate of [
      null,
      stale,
      { ...stale, size: 179 },
      { ...stale, mask: -1 },
      { ...stale, modules: 'bad' }
    ]) {
      const request = vi.fn().mockResolvedValue(candidate)
      expect(await previewSymbol(link, { request })).toEqual(expected)
      expect(request).toHaveBeenCalledExactlyOnceWith('preview.qr', { schema: link })
    }
    expect(
      await previewSymbol(link, { request: vi.fn().mockRejectedValue(Error('unknown method')) })
    ).toEqual(expected)
  })
  if (process.env.LARTO_TEST_SIDECAR)
    it('uses the binary for long links and accepts every bit of a version 40-M symbol', async () => {
      const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR })
      try {
        for (const schema of [
          link,
          buildMobilePreviewSchema('https://example.org/?q=' + '中文 +/%'.repeat(32)),
          link.padEnd(2331, 'x')
        ]) {
          const qr = await previewSymbol(schema, client)
          expect(qr.source).toBe('Rust')
          expect(qr.data.length).toBe(qr.size ** 2)
          if (schema.length === 2331) expect(qr.size).toBe(177)
        }
      } finally {
        await client.close()
      }
    })
})

describe('PC preview failure advice', () => {
  const cases = [
    [new ProxyNotReadyError(), 'proxySetup', 'rejected', 'proxySetup'],
    [new PreviewRejected('private-message'), 'rejected', 'rejected', undefined],
    [Object.assign(Error('private-message'), { code: 401 }), 'unknown', 'unconfirmed', undefined],
    [Error('net::ERR_PROXY_CONNECTION_FAILED private-message'), 'proxy', 'unconfirmed', 'proxy'],
    [Error('net::ERR_INTERNET_DISCONNECTED'), 'offline', 'unconfirmed', 'offline'],
    [Error('net::ERR_NAME_NOT_RESOLVED'), 'dns', 'unconfirmed', 'dns'],
    [Error('net::ERR_CONNECTION_RESET'), 'connection', 'unconfirmed', 'connection'],
    [Error('net::ERR_SSL_PROTOCOL_ERROR'), 'certificate', 'unconfirmed', 'certificate'],
    [Error('net::ERR_BLOCKED_BY_CLIENT'), 'blocked', 'unconfirmed', 'blocked'],
    [new DOMException('private-message', 'AbortError'), 'timeout', 'unconfirmed', 'timeout'],
    [400, 400, 'rejected', undefined],
    [401, 401, 'rejected', 'account'],
    [403, 403, 'rejected', 'forbidden'],
    [407, 407, 'rejected', 'proxy'],
    [408, 408, 'unconfirmed', 'timeout'],
    [429, 429, 'rejected', 'rateLimit'],
    [503, 503, 'unconfirmed', 'server']
  ] as const

  it('retains only the delivery outcome and coarse cause, even with an old or malformed planner', async () => {
    for (const [input, issue, reason, hint] of cases) {
      const error =
        typeof input === 'number' ? new HttpError(input, 'private-url', 'private-body') : input
      const expected = {
        reason,
        ...(hint && { hint }),
        ...(typeof input === 'number' && { httpStatus: input })
      }
      expect(await previewFailureFeedback(error)).toEqual(expected)
      for (const request of [
        vi.fn().mockRejectedValue(Error('method missing')),
        vi.fn().mockResolvedValue({ ...expected, url: 'private-reply' }),
        vi.fn().mockResolvedValue({ reason: 'sent' }),
        vi.fn().mockResolvedValue({ ok: true })
      ]) {
        expect(await previewFailureFeedback(error, { request })).toEqual(expected)
        expect(request).toHaveBeenCalledExactlyOnceWith('preview.pc_failure', { issue })
      }
    }
    expect(fetch).not.toHaveBeenCalled()
    expect(openExternal).not.toHaveBeenCalled()
  })

  if (process.env.LARTO_TEST_SIDECAR)
    it('uses the native planner for every accepted cause with the same delivery semantics', async () => {
      const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR })
      const request = vi.spyOn(client, 'request')
      try {
        for (const [input, issue] of cases) {
          const error =
            typeof input === 'number' ? new HttpError(input, 'private-url', 'private-body') : input
          const advice = await previewFailureFeedback(error, client)
          expect(request).toHaveBeenLastCalledWith('preview.pc_failure', { issue })
          expect(advice).toEqual(await previewFailureFeedback(error))
          expect(advice).toBe(await request.mock.results.at(-1)!.value)
        }
      } finally {
        await client.close()
      }
    })
})

describe('PC preview', () => {
  // Inert transport inputs only. No account service or real session is started.
  function inputs(cookie: string | null = 'private-cookie') {
    const state = { cookie, env: 'feishu', session: 'private-session', current: true }
    const deps = {
      account: { getCookie: () => state.cookie, getSession: () => state.session },
      settings: { get: () => ({ env: state.env }) }
    } as Parameters<typeof pushPcPreviewAndOpen>[0]
    return { state, deps }
  }

  it.each([
    'data:text/html,secret',
    'file:///private/report',
    'blob:https://example.org/1',
    'http://private:password@example.org/',
    'https://private@example.org/',
    'javascript:void(0)'
  ])(
    'rejects a non-shareable destination before any preview RPC or transport (%s)',
    async (url) => {
      const request = vi.fn()
      await expect(buildMobilePreviewQr({ url }, { request })).rejects.toThrow(
        'unsupported preview address'
      )
      expect((await pushPcPreviewAndOpen(inputs().deps, { url }, () => true)).ok).toBe(false)
      expect(request).not.toHaveBeenCalled()
      expect(fetch).not.toHaveBeenCalled()
      expect(openExternal).not.toHaveBeenCalled()
    }
  )

  it('does not dispatch or launch the client when signed out', async () => {
    const { deps } = inputs(null)
    expect(await pushPcPreviewAndOpen(deps, local, () => true)).toEqual({
      ok: false,
      reason: 'signedOut'
    })
    expect(fetch).not.toHaveBeenCalled()
    expect(openExternal).not.toHaveBeenCalled()
  })

  it('sends the original URL once after mobile preview and never launches on transport failure', async () => {
    const request = vi.fn().mockRejectedValue(new Error('timeout'))
    setHttpSidecar({ request })
    const req = { ...local }
    expect((await prepareMobilePreview(req)).schema).toBe(schema)
    expect(await pushPcPreviewAndOpen(inputs().deps, req, () => true)).toEqual({
      ok: false,
      reason: 'unconfirmed'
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

  it.each(['same', 'unavailable', 'changed', 'cleared'])(
    'does not infer logout or retry delivery on a 401 when the target is %s',
    async (outcome) => {
      // Stop at the transport boundary. Only the target guard and refresh timing
      // are exercised, without manufacturing any account or platform response.
      const { deps, state } = inputs()
      const refresh = vi.fn(async () => {
        if (outcome === 'changed') state.current = false
        if (outcome === 'cleared') {
          state.cookie = null
          state.session = ''
        }
        if (outcome === 'unavailable') throw new Error('private profile error')
      })
      Object.assign(deps.account, { refresh })
      fetch.mockRejectedValueOnce(new HttpError(401, 'http://127.0.0.1/', 'private-body'))
      const result = await pushPcPreviewAndOpen(deps, local, () => state.current)
      expect(refresh).toHaveBeenCalledOnce()
      expect(fetch).toHaveBeenCalledOnce()
      expect(openExternal).not.toHaveBeenCalled()
      expect(result).toEqual(
        outcome === 'changed' || outcome === 'cleared'
          ? { ok: false, reason: 'changed' }
          : { ok: false, reason: 'rejected', hint: 'account', httpStatus: 401 }
      )
    }
  )

  it('never pushes while proxy setup is incomplete or opens the client on that failure', async () => {
    setHttpProxyPolicy(new ProxyPolicy(async () => {}))
    const { deps } = inputs()
    expect(await pushPcPreviewAndOpen(deps, local, () => true)).toEqual({
      ok: false,
      reason: 'rejected',
      hint: 'proxySetup'
    })
    expect(fetch).not.toHaveBeenCalled()
    expect(openExternal).not.toHaveBeenCalled()
  })

  it('discards delayed advice when a newer page owns the preview', async () => {
    const { state, deps } = inputs()
    const plan = Promise.withResolvers<unknown>()
    const request = vi.fn().mockReturnValue(plan.promise)
    fetch.mockRejectedValueOnce(Error('net::ERR_CONNECTION_RESET private-message'))
    const pending = pushPcPreviewAndOpen(
      { ...deps, rustSidecar: { request } },
      local,
      () => state.current
    )
    await vi.waitFor(() =>
      expect(request).toHaveBeenCalledExactlyOnceWith('preview.pc_failure', { issue: 'connection' })
    )
    state.current = false
    plan.resolve({ reason: 'unconfirmed', hint: 'connection' })
    expect(await pending).toEqual({ ok: false, reason: 'changed' })
    expect(fetch).toHaveBeenCalledOnce()
    expect(openExternal).not.toHaveBeenCalled()
  })

  it('does not expose OS errors or push a URL when the client cannot be opened', async () => {
    openExternal.mockRejectedValueOnce(new Error('private OS detail'))
    expect(await launchPreviewClient()).toEqual({ ok: false, reason: 'sent' })
    expect(openExternal).toHaveBeenCalledExactlyOnceWith('lark://client/open')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('rejects a stale page before even preparing the request', async () => {
    const request = vi.fn()
    setHttpSidecar({ request })
    expect(await pushPcPreviewAndOpen(inputs().deps, local, () => false)).toEqual({
      ok: false,
      reason: 'changed'
    })
    expect(request).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
    expect(openExternal).not.toHaveBeenCalled()
  })

  it.each(['account', 'environment', 'session', 'page'])(
    'cancels before dispatch on a change of %s',
    async (change) => {
      const { deps, state } = inputs()
      const request = vi.fn().mockResolvedValue(null)
      setHttpSidecar({ request })
      const pending = pushPcPreviewAndOpen(deps, local, () => state.current)
      expect(request).toHaveBeenCalledOnce()
      if (change === 'account') state.cookie = 'changed'
      else if (change === 'session') state.session = 'changed'
      else if (change === 'page') state.current = false
      else state.env = 'lark'
      expect(await pending).toEqual({ ok: false, reason: 'changed' })
      expect(fetch).not.toHaveBeenCalled()
      expect(openExternal).not.toHaveBeenCalled()
    }
  )
})
