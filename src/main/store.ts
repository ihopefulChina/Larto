import { createHash, randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import {
  addressKey,
  canRemember,
  normalizeHistory,
  planAddressEdit,
  type AddressEdit,
  type AddressResult
} from '@shared/addresses'
import { app } from 'electron'
import type { z } from 'zod'
import { customProfile } from '@shared/custom-devices'
import { fitDeviceZoom, ZOOM_LEVELS, type FitCanvas } from '@shared/devices'
import {
  MAX_URL_HISTORY,
  MAX_URL_LENGTH,
  WritableSettingKeys,
  type Settings,
  type WritableSettingKey
} from '@shared/settings'
import { SettingsSchema } from './settings-schema'
import { createLogger } from './logger'
import type { RustSettingsFile, RustSidecarClient } from './rust-sidecar'

const log = createLogger('store')
type SettingsFile = Pick<RustSettingsFile, 'load' | 'save'>

/**
 * Minimal JSON file store with atomic writes and schema validation.
 * Intentionally dependency-free (electron-store v11 is ESM-only and heavy).
 */
export class JsonStore<T> {
  private value: T
  readonly discardedKeys = new Set<string>()

  constructor(
    private readonly file: string,
    private readonly schema: z.ZodType<T>,
    private readonly settingsFile?: SettingsFile,
    private readonly forDisk: (value: T) => unknown = (value) => value
  ) {
    this.value = this.read()
  }

  private read(): T {
    let raw: unknown = {}
    try {
      const contents = this.settingsFile?.load()
      if (contents !== null) raw = JSON.parse(contents ?? readFileSync(this.file, 'utf8'))
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT')
        log.warn(`unreadable ${this.file}`, (err as NodeJS.ErrnoException).code ?? 'invalid JSON')
    }
    let result = this.schema.safeParse(raw)
    if (result.success) return result.data
    log.warn(
      `invalid ${this.file}, dropping invalid fields`,
      result.error.issues.map((issue) => issue.code)
    )
    // Drop only the offending top-level keys (they get their defaults) instead of resetting
    // every setting because of one bad field.
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const salvaged: Record<string, unknown> = { ...(raw as Record<string, unknown>) }
      while (!result.success) {
        const keys = result.error.issues
          .map((issue) => issue.path[0])
          .filter((k): k is string => typeof k === 'string' && k in salvaged)
        if (keys.length === 0) break
        for (const k of keys) {
          this.discardedKeys.add(k)
          delete salvaged[k]
        }
        result = this.schema.safeParse(salvaged)
      }
      if (result.success) return result.data
    }
    return this.schema.parse({})
  }

  get(): T {
    return this.value
  }

  set(next: T): void {
    const validated = this.schema.parse(next)
    const contents = JSON.stringify(this.forDisk(validated), null, 2)
    if (!this.settingsFile?.save(contents)) writeProfileJson(this.file, contents)
    this.value = validated
  }
}

/** Same-directory replacement, with no interval in which a partial file can be read. */
export function writeProfileJson(file: string, contents: string): void {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.${randomUUID()}.tmp`
  const fd = openSync(tmp, 'wx', 0o600)
  try {
    try {
      writeFileSync(fd, contents)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    renameSync(tmp, file)
  } catch (err) {
    try {
      rmSync(tmp, { force: true })
    } catch {
      /* preserve the original storage error */
    }
    throw err
  }
}

export interface SettingsStoreEvents {
  change: [settings: Settings, changedKeys: (keyof Settings)[], reason?: 'fit']
}

export class SettingsStore extends EventEmitter<SettingsStoreEvents> {
  private readonly store: JsonStore<Settings>
  private historyQueue = Promise.resolve()
  private revision = 0
  private clearedThrough = 0
  // Retain no deleted URL text. Limit the deletion log to one history window.
  private readonly removals = new Map<string, number>()

  get historyRevision() {
    return this.revision
  }

  private historyKey(url: string) {
    return createHash('sha256').update(addressKey(url)).digest('hex')
  }

  private invalidateHistory(url?: string) {
    const revision = ++this.revision
    if (url === undefined) {
      this.clearedThrough = revision
      this.removals.clear()
      return
    }
    const key = this.historyKey(url)
    this.removals.delete(key)
    this.removals.set(key, revision)
    if (this.removals.size > MAX_URL_HISTORY) {
      // Older in-flight submissions cannot prove that their entry wasn't deleted.
      const [first, removed] = this.removals.entries().next().value!
      this.clearedThrough = removed
      this.removals.delete(first)
    }
  }

  private fitRevision = 0
  /** Effective settings for this tablet only. Never write this snapshot to disk. */
  private fitted?: Settings
  /** Runtime only. The mobile layout owns this measurement, never the settings file. */
  private liveZoom?: number

  constructor(
    file = join(app.getPath('userData'), 'settings.json'),
    settingsFile?: SettingsFile,
    private readonly client?: Pick<RustSidecarClient, 'tryRequest'>
  ) {
    super()
    this.store = new JsonStore(file, SettingsSchema, settingsFile, (value) => ({
      ...value,
      // Older desktop versions drop unknown fields. Hide the API name so
      // downgrading cannot turn a site-specific rule into a global one.
      mockRules: value.mockRules.map((rule) => (rule.origin ? { siteRule: rule } : rule))
    }))
  }

  get(): Settings {
    return this.fitted ?? this.store.get()
  }

  get discardedProxy(): boolean {
    return this.store.discardedKeys.has('proxy')
  }

  get displayZoom(): number {
    return this.liveZoom ?? this.get().zoom
  }

  reportAutoFit(deviceId: string, zoom: number): void {
    const current = this.get()
    if (
      current.autoFit &&
      deviceId === current.deviceId &&
      Number.isInteger(zoom) &&
      zoom >= 1 &&
      zoom <= 100
    )
      this.liveZoom = zoom
  }

  invalidateFit(): void {
    this.fitRevision++
  }

  async fitZoom({ deviceId, width, height }: FitCanvas): Promise<void> {
    if (deviceId !== this.get().deviceId) return
    const canvas = { deviceId, width, height }
    const device = this.get().customDevices.find((row) => row.id === deviceId)
    const local = fitDeviceZoom(canvas, device ? customProfile(device).device : undefined)
    if (local === null) return
    const revision = ++this.fitRevision
    const reply = device
      ? await this.client?.tryRequest<number>('devices.custom_fit', { device, width, height })
      : await this.client?.tryRequest<number>('devices.fit_zoom', canvas)
    const zoom = reply === local ? reply : local
    const saved = this.store.get()
    if (revision !== this.fitRevision || (!saved.autoFit && this.get().zoom === zoom)) return
    const manual = ZOOM_LEVELS.includes(zoom)
    // A single fit exits continuous mode even when the numbers happen to match.
    const next = { ...saved, autoFit: false, zoom: manual ? zoom : saved.zoom }
    if (saved.autoFit || saved.zoom !== next.zoom) this.store.set(next)
    this.liveZoom = undefined
    this.fitted = manual ? undefined : { ...next, zoom }
    this.emit('change', this.get(), saved.autoFit ? ['zoom', 'autoFit'] : ['zoom'], 'fit')
  }

  patch(patch: Partial<Settings>): Settings {
    const saved = this.store.get()
    // Every manual entry point (including MCP) takes control immediately.
    if ('zoom' in patch && saved.autoFit) patch = { ...patch, autoFit: false }
    const next = { ...saved, ...patch }
    const changed = (Object.keys(patch) as (keyof Settings)[]).filter(
      (k) => JSON.stringify(saved[k]) !== JSON.stringify(next[k])
    )
    // Selecting the already saved manual stop also cancels a fit, including one still in flight.
    const reset =
      'zoom' in patch ||
      changed.includes('deviceId') ||
      changed.includes('autoFit') ||
      (changed.includes('customDevices') &&
        JSON.stringify(saved.customDevices.find((d) => d.id === saved.deviceId)) !==
          JSON.stringify(next.customDevices.find((d) => d.id === next.deviceId)))
    if (reset || changed.includes('simulatorColumnWidth') || changed.includes('showDevTools'))
      this.fitRevision++
    if (changed.length) this.store.set(next)
    if (reset) this.liveZoom = undefined
    if (this.fitted && reset) {
      this.fitted = undefined
      if (!changed.includes('zoom')) changed.push('zoom')
    } else if (this.fitted && changed.length) {
      this.fitted = { ...this.store.get(), zoom: this.fitted.zoom }
    }
    if (changed.length) this.emit('change', this.get(), changed)
    return this.get()
  }

  /** Renderer-facing setter restricted to whitelisted keys (enforced, not just typed). */
  patchWritable(patch: Partial<Pick<Settings, WritableSettingKey>>): Settings {
    const allowed: Partial<Settings> = {}
    for (const key of WritableSettingKeys) {
      if (key in patch) (allowed as Record<string, unknown>)[key] = patch[key]
    }
    return this.patch(allowed)
  }

  private nextHistory(url: string): string[] {
    return normalizeHistory([url, ...this.get().urlHistory])
  }

  private enqueueHistory<T>(run: () => Promise<T>): Promise<T> {
    const operation = this.historyQueue.then(run)
    this.historyQueue = operation.then(
      () => undefined,
      () => undefined
    )
    return operation
  }

  editAddress(input: AddressEdit): Promise<AddressResult> {
    if (
      input?.action === 'remove' &&
      typeof input.url === 'string' &&
      input.url.length > 0 &&
      input.url.length <= MAX_URL_LENGTH &&
      canRemember(input.url)
    )
      this.invalidateHistory(input.url)
    return this.enqueueHistory<AddressResult>(async () => {
      const snapshot = this.get()
      const plan = planAddressEdit(snapshot, input)
      if ('error' in plan) return plan.error
      const reply = await this.client?.tryRequest<typeof plan.patch>(
        'settings.edit_address',
        plan.request
      )
      const current = this.get() === snapshot ? plan : planAddressEdit(this.get(), input)
      if ('error' in current) return current.error
      this.patch(reply && isDeepStrictEqual(reply, current.patch) ? reply : current.patch)
      return 'ok'
    })
  }

  /** Serialize clears with toolbar, deep-link and MCP submissions. */
  updateHistory(url: string | null, since = this.revision): Promise<string[]> {
    // Take the decision before enqueueing. A later delete will run after this write.
    if (url === null) this.invalidateHistory()
    else if (
      !Number.isSafeInteger(since) ||
      since > this.revision ||
      since < this.clearedThrough ||
      (since < this.revision &&
        typeof url === 'string' &&
        url.length <= MAX_URL_LENGTH &&
        since < (this.removals.get(this.historyKey(url)) ?? 0))
    )
      return this.historyQueue.then(() => this.get().urlHistory)
    return this.enqueueHistory(async () => {
      if (url !== null && (typeof url !== 'string' || !url || url.length > MAX_URL_LENGTH))
        throw new Error('invalid history URL')
      const { urlHistory, lastUrl } = this.get()
      if (url !== null && !canRemember(url)) return urlHistory
      const settings = { urlHistory, lastUrl }
      const reply =
        url === null
          ? await this.client?.tryRequest<Settings>('settings.clear_history', {
              settings,
              clearLastUrl: true
            })
          : await this.client?.tryRequest<Settings>('settings.push_history', { settings, url })
      const expected = url === null ? [] : this.nextHistory(url)
      const next =
        reply && reply.lastUrl === (url ?? '') && isDeepStrictEqual(reply.urlHistory, expected)
          ? reply.urlHistory
          : expected
      return this.patch({ urlHistory: next, lastUrl: url ?? '' }).urlHistory
    })
  }

  pushHistory(url: string): string[] {
    if (!url || url.length > MAX_URL_LENGTH || !canRemember(url)) return this.get().urlHistory
    return this.patch({ urlHistory: this.nextHistory(url), lastUrl: url }).urlHistory
  }

  clearHistory(): string[] {
    this.invalidateHistory()
    this.patch({ urlHistory: [], lastUrl: '' })
    return []
  }
}
