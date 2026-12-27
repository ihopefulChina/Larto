import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
vi.mock('../src/main/window', () => ({ getMainWindow: () => null }))

const { IdeSplitController } = await import('../src/main/ide-split-drag')
const { JsonStore, SettingsStore } = await import('../src/main/store')
const { RustSettingsFile } = await import('../src/main/rust-sidecar')
const { SettingsSchema } = await import('../src/main/settings-schema')
const { DEFAULT_SETTINGS } = await import('../src/shared/settings')

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'larto-store-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('JsonStore', () => {
  for (const source of ['local', ...(process.env.LARTO_TEST_SIDECAR ? ['native'] : [])]) {
    const open = (path: string) =>
      new SettingsStore(
        path,
        source === 'native' ? new RustSettingsFile(dir, process.env.LARTO_TEST_SIDECAR!) : undefined
      )

    it('fits a new profile but preserves fixed zoom across reloads via ' + source, () => {
      const path = join(dir, 'settings.json')
      expect(open(path).get()).toMatchObject({ zoom: 100, autoFit: true })
      writeFileSync(path, '{"theme":"light"}')
      const first = open(path)
      first.reportAutoFit(first.get().deviceId, 62)
      expect(first.displayZoom).toBe(62)
      first.patch({ zoom: 100 })
      expect(open(path).get()).toMatchObject({ zoom: 100, autoFit: false })
      for (const zoom of [90, 100, 125]) {
        writeFileSync(path, JSON.stringify({ zoom }))
        expect(open(path).get()).toMatchObject({ zoom, autoFit: false })
      }
      writeFileSync(path, '{"autoFit":false}')
      expect(open(path).get()).toMatchObject({ zoom: 100, autoFit: false })
    })

    it(
      'starts isolated for an unsupported document and only accepts the checked revision via ' +
        source,
      () => {
        const path = join(dir, 'settings.json')
        const newer = '{"version":2,"theme":"dark","newSetting":true}'
        writeFileSync(path, newer)
        const store = open(path)
        expect(store.issue).toBe('version')
        expect(store.isolated).toBe(true)
        expect(store.get()).toMatchObject({ mcp: { enabled: false }, autoCheckUpdates: false })
        store.patch({ zoom: 75 })
        expect(readFileSync(path, 'utf8')).toBe(newer)
        expect(store.checkFile()).toBe('version')
        rmSync(path)
        expect(store.checkFile()).toBe('missing')
        writeFileSync(path, '{"theme":3}')
        expect(store.checkFile()).toBe('invalid')
        writeFileSync(path, '{"notSettings":true}')
        expect(store.checkFile()).toBe('incompatible')
        writeFileSync(
          path,
          '{"mockRules":[{"apiName":"scanCode","paramRules":[{"name":"x","regex":"a"}]}]}'
        )
        expect(store.checkFile()).toBe('incompatible')
        for (const data of [
          { bookmarks: { name: 'A', url: 'https://example.org' } },
          { shortcutOverrides: { darwin: { unknown: 'F2' } } },
          { mockRules: [{ apiName: 'scanCode', response: { data: [{ json: 'not JSON' }] } }] }
        ]) {
          writeFileSync(path, JSON.stringify(data))
          expect(store.checkFile()).toBe('incompatible')
        }
        writeFileSync(
          path,
          JSON.stringify({
            ...DEFAULT_SETTINGS,
            mockRules: [{ siteRule: { apiName: 'scanCode', origin: 'https://example.org' } }]
          })
        )
        expect(store.checkFile()).toBe('ready')
        writeFileSync(path, '\uFEFF{"theme":"dark"}')
        expect(store.canRestart()).toBe(false)
        expect(store.checkFile()).toBe('ready')
        expect(store.canRestart()).toBe(true)
        writeFileSync(path, '{"theme":"dark"}')
        expect(store.canRestart()).toBe(false)
        expect(store.checkFile()).toBe('ready')
        store.patch({ zoom: 100 })
        expect(readFileSync(path, 'utf8')).toBe('{"theme":"dark"}')
        expect(store.memoryOnly).toBe(true)
        expect(open(path).memoryOnly).toBe(false)
      }
    )
    it.skipIf(process.platform === 'win32')(
      'isolates dangling and readable symlinks via ' + source,
      () => {
        const path = join(dir, 'settings.json')
        const target = join(dir, 'elsewhere')
        symlinkSync(target, path)
        const store = open(path)
        expect(store.isolated).toBe(true)
        expect(store.issue).toBe('unavailable')
        writeFileSync(target, '{}')
        expect(store.checkFile()).toBe('unavailable')
        const linked = open(path)
        expect(linked.isolated).toBe(true)
        linked.patch({ zoom: 75 })
        expect(readFileSync(target, 'utf8')).toBe('{}')
      }
    )
    it.each(['modified', 'created', 'deleted'])(
      'protects a %s file once per session via ' + source,
      (event) => {
        const path = join(dir, 'settings.json')
        if (event !== 'created') writeFileSync(path, '{"zoom":70}')
        const store = open(path)
        const conflict = vi.fn()
        store.on('conflict', conflict)
        expect(store.isolated).toBe(false)
        expect(store.get()).toMatchObject({ mcp: { enabled: true }, autoCheckUpdates: true })
        if (event === 'deleted') rmSync(path)
        else writeFileSync(path, '{"zoom":80}')
        store.patch({ zoom: 90 })
        store.patch({ zoom: 100 })
        expect(store.get().zoom).toBe(100)
        expect(store.issue).toBe('changed')
        expect(store.isolated).toBe(false)
        expect(conflict).toHaveBeenCalledTimes(1)
        expect(readdirSync(dir)).toEqual(event === 'deleted' ? [] : ['settings.json'])
        if (event !== 'deleted') expect(readFileSync(path, 'utf8')).toBe('{"zoom":80}')
        expect(store.checkFile()).toBe(event === 'deleted' ? 'missing' : 'ready')
      }
    )

    it('preserves a BOM-prefixed settings file on the first window write via ' + source, () => {
      const file = join(dir, 'settings.json')
      const data = { theme: 'dark', mockRules: [{ apiName: 'scanCode', ruleName: 'First page' }] }
      writeFileSync(file, '\uFEFF' + JSON.stringify(data))
      const native =
        source === 'native' ? new RustSettingsFile(dir, process.env.LARTO_TEST_SIDECAR!) : undefined
      const settings = new SettingsStore(file, native)
      expect(settings.get()).toMatchObject(data)
      expect(settings.memoryOnly).toBe(false)
      settings.patch({ zoom: 50 })
      expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject(data)
    })
    it('protects unreadable documents even if repaired during the session via ' + source, () => {
      const file = join(dir, 'settings.json')
      for (const text of [
        '{"mockRules":[',
        'null',
        '[]',
        '',
        Buffer.from([123, 34, 0xff, 34, 58, 49, 125])
      ]) {
        writeFileSync(file, text)
        const native =
          source === 'native'
            ? new RustSettingsFile(dir, process.env.LARTO_TEST_SIDECAR!)
            : undefined
        const settings = new SettingsStore(file, native)
        expect(settings.memoryOnly).toBe(true)
        settings.patch({ theme: 'light' })
        expect(settings.get().theme).toBe('light')
        expect(readFileSync(file)).toEqual(Buffer.from(text))
        const restored = '{"theme":"dark","mockRules":[{"apiName":"scanCode"}]}'
        writeFileSync(file, restored)
        settings.pushHistory('https://example.org/')
        expect(readFileSync(file, 'utf8')).toBe(restored)
        const restart = new SettingsStore(file, native)
        expect(restart.memoryOnly).toBe(false)
        expect(restart.get().mockRules[0]?.apiName).toBe('scanCode')
      }
    })
  }
  it('distinguishes a genuine missing file from transient read failure', () => {
    const file = join(dir, 'settings.json')
    const save = vi.fn().mockReturnValue(false)
    const store = new SettingsStore(file, {
      load: () => {
        throw Object.assign(new Error('busy'), { code: 'EBUSY' })
      },
      save
    })
    store.patch({ zoom: 50 })
    expect(store.memoryOnly).toBe(true)
    expect(save).not.toHaveBeenCalled()
    expect(readdirSync(dir)).toEqual([])
    const empty = new SettingsStore(file)
    expect(empty.memoryOnly).toBe(false)
    empty.patch({ zoom: 50 })
    expect(JSON.parse(readFileSync(file, 'utf8')).zoom).toBe(50)
  })
  it('keeps site rules through restart and makes older desktop readers skip them', () => {
    const file = join(dir, 'settings.json')
    const apiName = 'getNetworkType'
    const scoped = { apiName, origin: 'https://debug.example' }
    const valid = SettingsSchema.parse({ mockRules: [scoped, { apiName }] })
    const store = new SettingsStore(file)
    store.patch({ mockRules: valid.mockRules })
    const disk = JSON.parse(readFileSync(file, 'utf8'))
    expect(disk.mockRules).toEqual([{ siteRule: valid.mockRules[0] }, valid.mockRules[1]])
    expect(new SettingsStore(file).get().mockRules).toEqual(valid.mockRules)
    disk.mockRules.unshift({ siteRule: { apiName } }, { siteRule: { apiName, origin: '' } })
    writeFileSync(file, JSON.stringify(disk))
    expect(new SettingsStore(file).get().mockRules).toEqual(valid.mockRules)
  })

  it('applies defaults when the file is missing', () => {
    const store = new JsonStore(join(dir, 'settings.json'), SettingsSchema)
    expect(store.get()).toEqual(DEFAULT_SETTINGS)
    expect(store.get().deviceId).toBe('iphone-17-pro')
  })

  it('defaults to DevTools and keeps a chosen diagnostics panel across a restart without expanding the dock', () => {
    const file = join(dir, 'settings.json')
    writeFileSync(
      file,
      JSON.stringify({ theme: 'light', showDevTools: false, startupPanel: 'broken' })
    )
    const store = new SettingsStore(file)
    expect(store.get()).toMatchObject({
      theme: 'light',
      showDevTools: false,
      startupPanel: 'devtools'
    })
    for (const startupPanel of ['network', 'jsapi', 'console', 'devtools'] as const) {
      store.patchWritable({ startupPanel })
      store.pushHistory('https://example.org/')
      expect(new SettingsStore(file).get()).toMatchObject({ showDevTools: false, startupPanel })
    }
  })

  it('keeps manual startup independent of history writes, clears and legacy files', async () => {
    const file = join(dir, 'settings.json')
    writeFileSync(file, JSON.stringify({ lastUrl: 'http://localhost:5173/' }))
    const store = new SettingsStore(file)
    expect(store.get().reopenLastUrl).toBe(true)
    store.patchWritable({ reopenLastUrl: false })
    await store.updateHistory('http://localhost:5173/orders')
    expect(new SettingsStore(file).get()).toMatchObject({
      reopenLastUrl: false,
      lastUrl: 'http://localhost:5173/orders',
      urlHistory: ['http://localhost:5173/orders']
    })
    await store.updateHistory(null)
    expect(new SettingsStore(file).get()).toMatchObject({
      reopenLastUrl: false,
      lastUrl: '',
      urlHistory: []
    })
  })

  it('preserves an existing device choice and window bounds', () => {
    const file = join(dir, 'settings.json')
    const windowBounds = { x: 20, y: 30, width: 1180, height: 845 }
    writeFileSync(file, JSON.stringify({ version: 1, deviceId: 'iphone-13', windowBounds }))
    const store = new JsonStore(file, SettingsSchema)
    expect(store.get().deviceId).toBe('iphone-13')
    expect(store.get().windowBounds).toEqual(windowBounds)
  })

  it('preserves unrelated preferences when old location coordinates are out of range', () => {
    const file = join(dir, 'settings.json')
    writeFileSync(
      file,
      JSON.stringify({
        theme: 'dark',
        syncBrowserLocation: true,
        mockLocation: { latitude: 95, longitude: 200 }
      })
    )
    const store = new SettingsStore(file)
    expect(store.get()).toMatchObject({
      theme: 'dark',
      mockLocation: null,
      syncBrowserLocation: true
    })
    expect(() => store.patchWritable({ mockLocation: { latitude: 0, longitude: -181 } })).toThrow()
    expect(
      store.patchWritable({ mockLocation: { latitude: -90, longitude: 180 } }).mockLocation
    ).toEqual({ latitude: -90, longitude: 180 })
  })

  it('keeps valid keys when one field is invalid', () => {
    const file = join(dir, 'settings.json')
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        theme: 'dark',
        deviceId: 'nexus-5',
        zoom: 'huge', // invalid
        mcp: { enabled: true, port: 80 } // port below 1024 → invalid
      })
    )
    const store = new JsonStore(join(dir, 'settings.json'), SettingsSchema)
    const s = store.get()
    expect(s.theme).toBe('dark')
    expect(s.deviceId).toBe('nexus-5')
    expect(s.zoom).toBe(DEFAULT_SETTINGS.zoom)
    expect(s.mcp).toEqual(DEFAULT_SETTINGS.mcp)
  })

  it('does not restore a persisted manual proxy without an address', () => {
    const file = join(dir, 'settings.json')
    writeFileSync(
      file,
      JSON.stringify({ version: 1, proxy: { mode: 'manual', url: ' ', bypass: '<local>' } })
    )
    const store = new JsonStore(file, SettingsSchema)
    expect(store.get().proxy).toEqual(DEFAULT_SETTINGS.proxy)
    expect(new SettingsStore(file).discardedProxy).toBe(true)
  })

  it('preserves a direct policy when discarding an invalid legacy manual draft', () => {
    const file = join(dir, 'settings.json')
    writeFileSync(
      file,
      JSON.stringify({
        theme: 'dark',
        proxy: { mode: 'none', url: 'user:private@server', bypass: '<local>' }
      })
    )
    const settings = new SettingsStore(file)
    expect(settings.get().proxy).toEqual({ ...DEFAULT_SETTINGS.proxy, mode: 'none' })
    expect(settings.get().theme).toBe('dark')
    expect(settings.discardedProxy).toBe(false)
    settings.patch({ theme: 'light' })
    expect(readFileSync(file, 'utf8')).not.toContain('private')
  })

  it('falls back to defaults for non-object content', () => {
    const file = join(dir, 'settings.json')
    writeFileSync(file, '[1,2,3]')
    const store = new JsonStore(file, SettingsSchema)
    expect(store.get()).toEqual(DEFAULT_SETTINGS)
  })

  it('writes atomically and re-validates', () => {
    const file = join(dir, 'settings.json')
    const store = new JsonStore(file, SettingsSchema)
    store.set({ ...store.get(), theme: 'light' })
    expect(JSON.parse(readFileSync(file, 'utf8')).theme).toBe('light')
  })

  it('persists a simulator column wider than the old 4000 cap', () => {
    const file = join(dir, 'settings.json')
    const store = new JsonStore(file, SettingsSchema)
    store.set({ ...store.get(), simulatorColumnWidth: 5000 })
    expect(store.get().simulatorColumnWidth).toBe(5000)
  })

  it('keeps the last committed value when the atomic rename fails', () => {
    const file = join(dir, 'settings.json')
    writeFileSync(file, JSON.stringify({ version: 1, theme: 'dark' }))
    const store = new JsonStore(file, SettingsSchema)
    const committed = store.get()
    rmSync(file)
    mkdirSync(file)

    expect(() => store.set({ ...committed, theme: 'light' })).toThrow()
    expect(store.get()).toEqual(committed)
    expect(readdirSync(dir)).toEqual(['settings.json'])
  })
})

describe('SettingsStore', () => {
  it('retains only valid platform shortcuts across disk reload and unrelated edits', () => {
    const file = join(dir, 'settings.json')
    const valid = { darwin: { find: 'Meta+Shift+KeyF', back: null }, win32: { findNextAlt: null } }
    writeFileSync(
      file,
      JSON.stringify({ theme: 'light', shortcutOverrides: { ...valid, linux: { find: 'F3' } } })
    )
    const store = new SettingsStore(file)
    expect(store.get()).toMatchObject({ theme: 'light', shortcutOverrides: valid })
    store.patchWritable({ zoom: 85 })
    expect(new SettingsStore(file).get().shortcutOverrides).toEqual(valid)
    store.patchWritable({ shortcutOverrides: {} })
    expect(new SettingsStore(file).get().shortcutOverrides).toEqual({})
  })

  const canvas = { deviceId: 'ipad-pro', width: 410, height: 530 }
  it('remembers the mode but never persists live zoom or carries it over to a different device', async () => {
    const file = join(dir, 'settings.json')
    const store = new SettingsStore(file)
    store.patch({ deviceId: 'ipad-pro', zoom: 75 })
    await store.fitZoom(canvas)
    store.patchWritable({ autoFit: true })
    store.reportAutoFit('ipad-pro', 38)
    store.reportAutoFit('iphone-13', 95)
    store.reportAutoFit('ipad-pro', 190)
    store.patch({ theme: 'light' })
    expect(store.displayZoom).toBe(38)
    expect(store.get()).toMatchObject({ zoom: 75, autoFit: true })
    expect(new SettingsStore(file).get()).toMatchObject({ zoom: 75, autoFit: true, theme: 'light' })
    store.patch({ deviceId: 'pc-mac' })
    store.reportAutoFit('ipad-pro', 30)
    expect(store.displayZoom).toBe(75)
    store.patch({ deviceId: 'ipad-pro' })
    store.reportAutoFit('ipad-pro', 75)
    const change = vi.fn()
    store.on('change', change)
    store.patch({ zoom: 75 })
    expect(change).toHaveBeenCalledExactlyOnceWith(store.get(), ['autoFit'])
    store.reportAutoFit('ipad-pro', 38)
    expect(store.displayZoom).toBe(75)
    expect(new SettingsStore(file).get().autoFit).toBe(false)
  })
  it('refreshes the zoom read by MCP when a custom device edit keeps the same layout', () => {
    const store = new SettingsStore(join(dir, 'settings.json'))
    const device = {
      id: 'custom-' + 'a'.repeat(32),
      name: 'Phone',
      baseId: 'nexus-5x',
      width: 402,
      height: 874,
      dpr: 3
    }
    store.patch({ deviceId: device.id, customDevices: [device] })
    const split = new IdeSplitController(store, () => '')
    const layout = {
      enabled: true,
      covered: true,
      panelLeft: 0,
      panelTop: 52,
      panelBottom: 655,
      panelWidth: 1008,
      columnWidth: 410,
      fit: { deviceId: device.id, zoom: 62 }
    }
    split.setLayout(layout)
    expect(store.displayZoom).toBe(62)
    store.patch({ customDevices: [{ ...device, name: 'Kitchen' }] })
    split.setLayout({ ...layout })
    expect(store.displayZoom).toBe(62)
    store.patch({ zoom: 75 })
    split.setLayout({ ...layout })
    expect(store.displayZoom).toBe(75)
  })

  it('handles an equal single fit and cancels an in-flight one when enabling automatic zoom', async () => {
    const file = join(dir, 'settings.json')
    const store = new SettingsStore(file)
    store.patch({ deviceId: 'ipad-pro', zoom: 50 })
    const old = store.fitZoom(canvas)
    store.patch({ autoFit: true })
    await old
    expect(store.get()).toMatchObject({ zoom: 50, autoFit: true })
    store.reportAutoFit('ipad-pro', 50)
    await store.fitZoom({ ...canvas, width: 512, height: 683 })
    expect(store.get()).toMatchObject({ autoFit: false, zoom: 50 })
    store.patch({ autoFit: true })
    await store.fitZoom(canvas)
    expect(store.get()).toMatchObject({ autoFit: false, zoom: 38 })
    expect(new SettingsStore(file).get()).toMatchObject({ autoFit: false, zoom: 50 })
  })
  it('keeps the effective tablet zoom through unrelated writes and restores the saved zoom', async () => {
    const file = join(dir, 'settings.json')
    writeFileSync(file, JSON.stringify({ deviceId: 'ipad-pro', zoom: 90 }))
    const store = new SettingsStore(file)
    const change = vi.fn()
    store.on('change', change)
    await store.fitZoom(canvas)
    expect(store.get().zoom).toBe(38)
    expect(change).toHaveBeenLastCalledWith(store.get(), ['zoom'], 'fit')
    const result = store.patchWritable({ theme: 'dark' })
    expect(result).toBe(store.get())
    expect(result).toMatchObject({ zoom: 38, theme: 'dark' })
    expect(new SettingsStore(file).get()).toMatchObject({ zoom: 90, theme: 'dark' })
    expect(store.patch({ deviceId: 'pc-mac' }).zoom).toBe(90)
    expect(change).toHaveBeenLastCalledWith(store.get(), ['deviceId', 'zoom'])
    await store.fitZoom(canvas)
    expect(store.get().zoom).toBe(90)
  })
  it('cancels temporary fit on the same manual stop and persists a normal fit', async () => {
    const file = join(dir, 'settings.json')
    const store = new SettingsStore(file)
    store.patch({ deviceId: 'ipad-pro', zoom: 75 })
    await store.fitZoom(canvas)
    expect(store.patch({ zoom: 75 }).zoom).toBe(75)
    await store.fitZoom(canvas)
    await store.fitZoom({ ...canvas, width: 512, height: 683 })
    expect(store.get().zoom).toBe(50)
    expect(new SettingsStore(file).get().zoom).toBe(50)
  })
  it.each([null, 38, 75, 0, 38.1, '38'])(
    'checks fit replies against the local dimensions (%j)',
    async (reply) => {
      const tryRequest = vi.fn().mockResolvedValue(reply)
      const store = new SettingsStore(join(dir, 'settings.json'), undefined, { tryRequest })
      store.patch({ deviceId: 'ipad-pro' })
      await store.fitZoom({ ...canvas, width: NaN })
      await store.fitZoom({ ...canvas, deviceId: 'iphone-13' })
      await store.fitZoom({ ...canvas, extra: 'ignored' } as typeof canvas)
      expect(tryRequest).toHaveBeenCalledExactlyOnceWith('devices.fit_zoom', canvas)
      expect(store.get().zoom).toBe(38)
    }
  )
  it('never applies an old fit over another fit, a manual zoom, a device or layout change', async () => {
    const tryRequest = vi.fn()
    const store = new SettingsStore(join(dir, 'settings.json'), undefined, { tryRequest })
    store.patch({ deviceId: 'ipad-pro', zoom: 75 })
    for (const change of [{ zoom: 75 }, { simulatorColumnWidth: 700 }, { deviceId: 'iphone-13' }]) {
      const old = store.fitZoom(canvas)
      store.patch(change)
      await old
      expect(store.get().zoom).toBe(75)
    }
    store.patch({ deviceId: 'ipad-pro' })
    let finish!: (value: number) => void
    tryRequest.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      })
    )
    const old = store.fitZoom(canvas)
    await store.fitZoom({ ...canvas, height: 800 })
    finish(38)
    await old
    expect(store.get().zoom).toBe(40)
  })
  it.each([0, 38, 999])(
    'drops out-of-range saved zoom %i without losing other settings',
    (zoom) => {
      const file = join(dir, 'settings.json')
      writeFileSync(file, JSON.stringify({ deviceId: 'ipad-pro', zoom }))
      expect(new SettingsStore(file).get()).toMatchObject({ deviceId: 'ipad-pro', zoom: 100 })
    }
  )
  const executable = process.env.LARTO_TEST_SIDECAR
  if (executable)
    it('round-trips through the native settings and log transports without fallback', async () => {
      const { RustSidecarClient } = await import('../src/main/rust-sidecar')
      const { LogFile } = await import('../src/main/logger')
      const path = join(dir, 'settings.json')
      const disk = new RustSettingsFile(dir, executable)
      const load = vi.spyOn(disk, 'load')
      const save = vi.spyOn(disk, 'save')
      const store = new SettingsStore(path, disk)
      expect(load).toHaveReturnedWith(null)
      store.pushHistory('https://example.org/书')
      store.patch({ simulatorColumnWidth: 5000 })
      expect(save.mock.results.map((result) => result.value)).toEqual([true, true])
      const contents = JSON.stringify(store.get(), null, 2)
      expect(new RustSettingsFile(dir, executable).load()).toBe(contents)
      expect(readFileSync(path, 'utf8')).toBe(contents)

      const transport = new RustSidecarClient({ executablePath: executable, dataDir: dir })
      const request = vi.spyOn(transport, 'request')
      const log = new LogFile(join(dir, 'logs'), transport)
      log.append('第一\n')
      log.append('last\n')
      await log.close()
      expect(request).toHaveResolvedWith({ size: 7 })
      expect(request).toHaveResolvedWith({ size: 12 })
      expect(readFileSync(join(dir, 'logs', 'main.log'), 'utf8')).toBe('第一\nlast\n')
    })

  it('repairs sidecar input and commits only validated, changed settings before publication', () => {
    const load = vi.fn(() => '{"theme":"light","zoom":"huge","simulatorColumnWidth":5000}')
    const save = vi.fn((_contents: string) => {
      expect(store.get().theme).toBe('light')
      return true
    })
    const store = new SettingsStore(join(dir, 'settings.json'), { load, save })
    const change = vi.fn()
    store.on('change', change)
    expect(store.get()).toMatchObject({
      theme: 'light',
      zoom: DEFAULT_SETTINGS.zoom,
      simulatorColumnWidth: 5000
    })
    store.patch({ theme: 'light' })
    expect(() => store.patch({ simulatorColumnWidth: 16001 })).toThrow()
    expect(save).not.toHaveBeenCalled()
    const result = store.patchWritable({ theme: 'dark', urlHistory: ['forbidden'] } as never)
    expect(result.urlHistory).toEqual([])
    expect(load).toHaveBeenCalledTimes(1)
    expect(save).toHaveBeenCalledExactlyOnceWith(
      JSON.stringify(result, null, 2),
      load.mock.results[0]!.value
    )
    expect(change).toHaveBeenCalledExactlyOnceWith(result, ['theme'])
    expect(save).toHaveBeenCalledBefore(change)
    expect(readdirSync(dir)).toEqual([])
  })

  it('can load and save an existing profile locally when the sidecar is missing', () => {
    const path = join(dir, 'settings.json')
    writeFileSync(path, '{"theme":"light"}')
    const store = new SettingsStore(path, new RustSettingsFile(dir, join(dir, 'missing')))
    expect(store.get().theme).toBe('light')
    store.pushHistory('https://example.org/书')
    expect(new SettingsStore(path).get()).toEqual(store.get())
    expect(readdirSync(dir)).toEqual(['settings.json'])
  })

  it('uses local atomic commits after a failed RPC, preserving state if both writes fail', () => {
    const path = join(dir, 'settings.json')
    const save = vi.fn(() => false)
    const store = new SettingsStore(path, { load: () => null, save })
    const change = vi.fn()
    store.on('change', change)
    const committed = store.patch({ theme: 'light' })
    expect(new SettingsStore(path).get()).toEqual(committed)
    rmSync(path)
    mkdirSync(path)
    expect(() => store.patch({ theme: 'dark' })).toThrow()
    expect(save).toHaveBeenCalledTimes(2)
    expect(change).toHaveBeenCalledTimes(1)
    expect(store.get()).toEqual(committed)
    expect(readdirSync(dir)).toEqual(['settings.json'])
  })

  it('orders history writes and clears without sending unrelated settings or replaying stale replies', async () => {
    const first = 'https://example.org/first'
    const second = 'https://example.org/second'
    const tryRequest = vi
      .fn()
      .mockResolvedValueOnce({ urlHistory: [first], lastUrl: first, theme: 'light' })
      .mockResolvedValueOnce({ urlHistory: [first], lastUrl: first })
      .mockResolvedValueOnce(null)
    const store = new SettingsStore(join(dir, 'settings.json'), undefined, { tryRequest })
    const a = store.updateHistory(first)
    const clear = store.updateHistory(null)
    const b = store.updateHistory(second)
    store.patch({ theme: 'dark' })
    expect(await Promise.all([a, clear, b])).toEqual([[first], [], [second]])
    expect(tryRequest.mock.calls).toEqual([
      ['settings.push_history', { settings: { urlHistory: [], lastUrl: '' }, url: first }],
      [
        'settings.clear_history',
        { settings: { urlHistory: [first], lastUrl: first }, clearLastUrl: true }
      ],
      ['settings.push_history', { settings: { urlHistory: [], lastUrl: '' }, url: second }]
    ])
    expect(store.get()).toMatchObject({ theme: 'dark', lastUrl: second, urlHistory: [second] })
    await expect(store.updateHistory('a'.repeat(2049))).rejects.toThrow()
    await expect(store.updateHistory(first)).resolves.toEqual([first, second])
  })

  it('keeps bookmarks on restart, never restores cleared history and ignores unexpected replies', async () => {
    const file = join(dir, 'settings.json')
    const target = 'https://example.test/?x=a+b#tab'
    const bookmark = { url: target, name: 'Store' }
    const tryRequest = vi
      .fn()
      .mockResolvedValue({ bookmarks: [], lastUrl: 'https://stale.test', theme: 'light' })
    const store = new SettingsStore(file, undefined, { tryRequest })
    const save = store.editAddress({ action: 'save', ...bookmark })
    const push = store.updateHistory(target)
    const remove = store.editAddress({ action: 'remove', url: target })
    store.patch({ theme: 'dark' })
    expect(await Promise.all([save, push, remove])).toEqual(['ok', [target], 'ok'])
    expect(tryRequest.mock.calls[0]).toEqual([
      'settings.edit_address',
      { action: 'save', ...bookmark, bookmarks: [] }
    ])
    expect(tryRequest.mock.calls[2]).toEqual([
      'settings.edit_address',
      { action: 'remove', url: target, lastUrl: target, urlHistory: [target] }
    ])
    const restored = new SettingsStore(file)
    const expected = { bookmarks: [bookmark], theme: 'dark', urlHistory: [], lastUrl: '' }
    expect(restored.get()).toMatchObject(expected)
    restored.patchWritable({ bookmarks: [] } as never)
    await restored.updateHistory(target)
    await restored.updateHistory(null)
    expect(new SettingsStore(file).get()).toMatchObject(expected)
    await restored.editAddress({ action: 'unpin', url: target })
    expect(new SettingsStore(file).get().bookmarks).toEqual([])
  })

  it('repairs legacy MCP history without launching ambiguous or wrapped targets on restart', () => {
    const file = join(dir, 'settings.json')
    const wrapped = 'opdev://open?url=' + encodeURIComponent('http://localhost:5173/home?x=1#tab')
    const safe = 'http://localhost:5173/home?x=1#tab'
    const broken = [
      'http:///localhost:5173/orders',
      '/api/orders',
      'opdev://open?url=http://user:pass@localhost/'
    ]
    for (const lastUrl of [wrapped, 'localhost:3001', ...broken]) {
      writeFileSync(
        file,
        JSON.stringify({ lastUrl, urlHistory: [...broken, wrapped, safe, 'localhost:3001'] })
      )
      expect(new SettingsStore(file).get()).toMatchObject({
        lastUrl: '',
        urlHistory: [safe, 'http://localhost:3001']
      })
    }
  })

  it('filters credentials before history RPC or persistence and salvages valid settings on read', async () => {
    const file = join(dir, 'settings.json')
    const url = 'https://demo:private-value@example.test/'
    const safe = 'https://example.test/'
    writeFileSync(
      file,
      JSON.stringify({
        lastUrl: url,
        urlHistory: [url, safe],
        bookmarks: [{ url, name: 'Bad' }, null, { url: safe, name: 'Safe' }]
      })
    )
    const tryRequest = vi.fn()
    const store = new SettingsStore(file, undefined, { tryRequest })
    expect(store.get()).toMatchObject({
      lastUrl: '',
      urlHistory: [safe],
      bookmarks: [{ url: safe, name: 'Safe' }]
    })
    expect(await store.editAddress({ action: 'save', url, name: 'Do not save' })).toBe('invalid')
    expect(await store.updateHistory(url)).toEqual([safe])
    store.pushHistory(url)
    expect(tryRequest).not.toHaveBeenCalled()
    store.patch({ theme: 'light' })
    expect(readFileSync(file, 'utf8')).not.toContain('private-value')
  })

  it('does not persist pasted sign-in fields or replay one-shot identity links on restart', async () => {
    const file = join(dir, 'settings.json')
    const safe = 'http://localhost:8080/orders?code=sku#tab'
    const secret = 'http://localhost:8080/?code=one-shot&state=private'
    const wrapped = 'opdev://open?url=' + encodeURIComponent(secret)
    const bookmark = { name: 'Saved manually', url: 'https://dev.test/?token=legacy' }
    writeFileSync(
      file,
      JSON.stringify({
        urlHistory: [secret, wrapped, safe],
        lastUrl: secret,
        bookmarks: [bookmark]
      })
    )
    const tryRequest = vi.fn().mockResolvedValue(null)
    const store = new SettingsStore(file, undefined, { tryRequest })
    expect(store.get()).toMatchObject({ urlHistory: [safe], lastUrl: '', bookmarks: [bookmark] })
    for (const value of [
      secret,
      wrapped,
      safe + '#access_token=one-shot',
      safe + '?session_id=one-shot'
    ]) {
      expect(await store.updateHistory(value)).toEqual([safe])
      expect(store.pushHistory(value)).toEqual([safe])
    }
    expect(tryRequest).not.toHaveBeenCalled()
    for (const mode of ['account', 'debug', 'debug&source=test']) {
      const link = 'http://localhost:8080/#mode=' + mode
      tryRequest.mockResolvedValueOnce({
        urlHistory: [link, ...store.get().urlHistory],
        lastUrl: link
      })
      await store.updateHistory(link)
      expect(store.get().urlHistory[0]).toBe(link)
      expect(store.get().lastUrl).toBe('')
      expect(new SettingsStore(file).get().lastUrl).toBe('')
    }
    expect(readFileSync(file, 'utf8')).not.toContain('one-shot')
    expect(await store.editAddress({ action: 'unpin', url: bookmark.url })).toBe('ok')
    expect(new SettingsStore(file).get().bookmarks).toEqual([])
  })

  it('recovers the queue after a failed write and preserves synchronous changes during a slow edit', async () => {
    let resolve!: (reply: unknown) => void
    const slow = new Promise((res) => {
      resolve = res
    })
    const tryRequest = vi.fn().mockResolvedValueOnce(null).mockReturnValueOnce(slow)
    const save = vi
      .fn()
      .mockImplementationOnce(() => {
        throw Error('disk')
      })
      .mockReturnValue(true)
    const store = new SettingsStore(
      join(dir, 'settings.json'),
      { load: () => null, save },
      { tryRequest }
    )
    const url = 'https://one.test/'
    await expect(store.editAddress({ action: 'save', url, name: 'test' })).rejects.toThrow('disk')
    store.pushHistory(url)
    const edit = store.editAddress({ action: 'remove', url })
    await Promise.resolve()
    store.pushHistory('https://next.test/')
    resolve({ urlHistory: [], lastUrl: '' })
    expect(await edit).toBe('ok')
    expect(store.get()).toMatchObject({
      bookmarks: [],
      lastUrl: 'https://next.test/',
      urlHistory: ['https://next.test/']
    })
  })

  it('recovers usable legacy addresses and does not lose the tenth when a spelling changes', async () => {
    const path = join(dir, 'settings.json')
    const old = 'https://DEV.test:443'
    const latest = 'https://dev.test/'
    const others = Array.from({ length: 9 }, (_, i) => latest + 'items?batch=' + i)
    const urlHistory = [
      null,
      old,
      '🍎'.repeat(1025),
      42,
      latest,
      'https://user:private@dev.test/',
      ...others,
      latest + 'hidden'
    ]
    writeFileSync(path, JSON.stringify({ theme: 'dark', urlHistory }))
    const store = new SettingsStore(path)
    expect(store.get()).toMatchObject({ theme: 'dark', urlHistory: [old, ...others] })
    expect(store.pushHistory(latest)).toEqual([latest, ...others])
    const tryRequest = vi
      .fn()
      .mockResolvedValue({ urlHistory: [old, latest, ...others.slice(0, 8)], lastUrl: old })
    const resumed = new SettingsStore(path, undefined, { tryRequest })
    expect(await resumed.updateHistory(old)).toEqual([old, ...others])
    expect(tryRequest).toHaveBeenCalledWith('settings.push_history', {
      settings: { urlHistory: [latest, ...others], lastUrl: latest },
      url: old
    })
    expect(new SettingsStore(path).get()).toMatchObject({
      lastUrl: old,
      theme: 'dark',
      urlHistory: [old, ...others]
    })
    expect(readFileSync(path, 'utf8')).not.toContain('private')
  })

  it('honors deletion during deferred navigation without suppressing another address or a later submission', async () => {
    const store = new SettingsStore(join(dir, 'settings.json'))
    const a = 'https://example.com/'
    const b = 'https://example.com/b'
    store.pushHistory(a)
    const since = store.historyRevision
    const deleting = store.editAddress({ action: 'remove', url: 'https://EXAMPLE.com:443' })
    expect(await store.updateHistory(a, since)).toEqual([])
    await deleting
    expect(store.get()).toMatchObject({ urlHistory: [], lastUrl: '' })
    await store.updateHistory(b, since)
    expect(store.get()).toMatchObject({ urlHistory: [b], lastUrl: b })
    const clearing = store.updateHistory(null)
    expect(await store.updateHistory(b, since)).toEqual([])
    await clearing
    expect(store.get()).toMatchObject({ urlHistory: [], lastUrl: '' })
    await store.updateHistory(a, store.historyRevision)
    expect(store.get()).toMatchObject({ urlHistory: [a], lastUrl: a })
  })

  it('drops old writes even after a full window of removals', async () => {
    const store = new SettingsStore(join(dir, 'settings.json'))
    const since = store.historyRevision
    for (let i = 0; i < 12; i++)
      await store.editAddress({ action: 'remove', url: 'https://example.com/' + i })
    await store.updateHistory('https://example.com/0', since)
    expect(store.get().urlHistory).toEqual([])
    await store.updateHistory('https://example.com/0')
    expect(store.get().urlHistory).toEqual(['https://example.com/0'])
  })

  it('pushHistory dedupes, caps and updates lastUrl', () => {
    const store = new SettingsStore(join(dir, 'settings.json'))
    for (let i = 0; i < 12; i++) store.pushHistory(`https://example.com/${i}`)
    store.pushHistory('https://example.com/11')
    const s = store.get()
    expect(s.urlHistory).toHaveLength(10)
    expect(s.urlHistory[0]).toBe('https://example.com/11')
    expect(new Set(s.urlHistory).size).toBe(10)
    expect(s.lastUrl).toBe('https://example.com/11')
  })

  it('patchWritable drops keys outside the renderer whitelist', () => {
    const store = new SettingsStore(join(dir, 'settings.json'))
    store.pushHistory('https://example.com/kept')
    const next = store.patchWritable({
      theme: 'dark',
      urlHistory: [],
      windowBounds: { x: 0, y: 0, width: 1, height: 1 }
    } as never)
    expect(next.theme).toBe('dark')
    expect(next.urlHistory).toEqual(['https://example.com/kept'])
    expect(next.windowBounds).toEqual(DEFAULT_SETTINGS.windowBounds)
  })

  it('emits change only for keys whose value differs', () => {
    const store = new SettingsStore(join(dir, 'settings.json'))
    const changes: string[][] = []
    store.on('change', (_s, keys) => changes.push(keys))
    store.patch({ theme: DEFAULT_SETTINGS.theme })
    store.patch({
      theme: DEFAULT_SETTINGS.theme === 'dark' ? 'light' : 'dark',
      zoom: DEFAULT_SETTINGS.zoom
    })
    // Explicitly selecting 100% exits auto fit once, even on a large screen.
    store.patch({ zoom: DEFAULT_SETTINGS.zoom })
    expect(changes).toEqual([['theme', 'autoFit']])
  })

  it('does not publish or retain a patch that fails to reach disk', () => {
    const file = join(dir, 'settings.json')
    writeFileSync(file, JSON.stringify({ version: 1, theme: 'dark' }))
    const store = new SettingsStore(file)
    const committed = store.get()
    const onChange = vi.fn()
    store.on('change', onChange)
    rmSync(file)
    mkdirSync(file)

    expect(() => store.patch({ theme: 'light' })).toThrow()
    expect(store.get()).toEqual(committed)
    expect(onChange).not.toHaveBeenCalled()
  })
})
