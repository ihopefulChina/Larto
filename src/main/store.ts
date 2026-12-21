import { randomUUID } from 'node:crypto'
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
import { app } from 'electron'
import type { z } from 'zod'
import {
  MAX_URL_HISTORY,
  WritableSettingKeys,
  type Settings,
  type WritableSettingKey
} from '@shared/settings'
import { SettingsSchema } from './settings-schema'
import { createLogger } from './logger'
import type { RustSettingsFile } from './rust-sidecar'

const log = createLogger('store')
type SettingsFile = Pick<RustSettingsFile, 'load' | 'save'>

/**
 * Minimal JSON file store with atomic writes and schema validation.
 * Intentionally dependency-free (electron-store v11 is ESM-only and heavy).
 */
export class JsonStore<T> {
  private value: T

  constructor(
    private readonly file: string,
    private readonly schema: z.ZodType<T>,
    private readonly settingsFile?: SettingsFile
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
        for (const k of keys) delete salvaged[k]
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
    const contents = JSON.stringify(validated, null, 2)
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
  change: [settings: Settings, changedKeys: (keyof Settings)[]]
}

export class SettingsStore extends EventEmitter<SettingsStoreEvents> {
  private readonly store: JsonStore<Settings>

  constructor(file = join(app.getPath('userData'), 'settings.json'), settingsFile?: SettingsFile) {
    super()
    this.store = new JsonStore(file, SettingsSchema, settingsFile)
  }

  get(): Settings {
    return this.store.get()
  }

  patch(patch: Partial<Settings>): Settings {
    const prev = this.store.get()
    const next = { ...prev, ...patch }
    const changed = (Object.keys(patch) as (keyof Settings)[]).filter(
      (k) => JSON.stringify(prev[k]) !== JSON.stringify(next[k])
    )
    if (changed.length === 0) return prev
    this.store.set(next)
    this.emit('change', this.store.get(), changed)
    return this.store.get()
  }

  /** Renderer-facing setter restricted to whitelisted keys (enforced, not just typed). */
  patchWritable(patch: Partial<Pick<Settings, WritableSettingKey>>): Settings {
    const allowed: Partial<Settings> = {}
    for (const key of WritableSettingKeys) {
      if (key in patch) (allowed as Record<string, unknown>)[key] = patch[key]
    }
    return this.patch(allowed)
  }

  pushHistory(url: string): string[] {
    const history = [url, ...this.get().urlHistory.filter((u) => u !== url)].slice(
      0,
      MAX_URL_HISTORY
    )
    this.patch({ urlHistory: history, lastUrl: url })
    return history
  }

  clearHistory(): string[] {
    this.patch({ urlHistory: [] })
    return []
  }
}
