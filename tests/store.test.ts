import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))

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
  it('applies defaults when the file is missing', () => {
    const store = new JsonStore(join(dir, 'settings.json'), SettingsSchema)
    expect(store.get()).toEqual(DEFAULT_SETTINGS)
    expect(store.get().deviceId).toBe('iphone-17-pro')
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
      JSON.stringify({ theme: 'dark', mockLocation: { latitude: 95, longitude: 200 } })
    )
    const store = new SettingsStore(file)
    expect(store.get()).toMatchObject({ theme: 'dark', mockLocation: null })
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
    expect(save).toHaveBeenCalledExactlyOnceWith(JSON.stringify(result, null, 2))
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
    expect(changes).toEqual([['theme']])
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
