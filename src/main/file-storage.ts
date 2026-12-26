import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, readdir, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { FileFailure, MiB, planFile } from './file-plan'
import type { RustSidecarClient } from './rust-sidecar'
import type { VideoDetails } from './video'

export const TEMP = 'ttfile://temp/'
export const USER = 'ttfile://user/'
export interface FileEntry {
  path: string
  size: number
  lastAccessedTime: number
  lastModifiedTime: number
  modifiedNs?: string
  bytes?: Buffer
  /** Valid only for the immutable selected bytes, never a saved path. */
  video?: VideoDetails
}

export function fileScope(origin: string, environment: string, identity: string[]) {
  return createHash('sha256')
    .update(JSON.stringify([origin, environment, ...identity]))
    .digest('hex')
}

/** Names in the virtual user directory never become host paths. Hex also
 * preserves case distinctions on case-insensitive macOS and Windows volumes. */
export function virtualName(path: unknown, root: string) {
  if (typeof path !== 'string' || !path.startsWith(root))
    throw new FileFailure(213, 'invalid file path')
  const name = path.slice(root.length)
  if (
    !name ||
    name === '.' ||
    name === '..' ||
    /[\\/:?*#%\x00-\x1f\x7f]/.test(name) ||
    Buffer.from(name).toString() !== name
  )
    throw new FileFailure(213, 'invalid file name')
  if (Buffer.byteLength(name) > 120) throw new FileFailure(214, 'file name too long')
  return name
}

function key(path: string) {
  return Buffer.from(virtualName(path, USER)).toString('hex') + '.bin'
}

function missing(err: unknown) {
  return (err as NodeJS.ErrnoException)?.code === 'ENOENT'
}

async function directory(path: string, create: boolean) {
  if (create)
    await mkdir(path, { mode: 0o700 }).catch((err) => {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
    })
  const info = await lstat(path).catch((err) => {
    if (!missing(err)) throw err
  })
  if (!info) return false
  if (!info.isDirectory() || info.isSymbolicLink())
    throw new FileFailure(201, 'unsafe file directory')
  return true
}

export async function readSlice(path: string, offset: number, length: number, expected: number) {
  const file = await open(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
  )
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size !== expected || length > stat.size - offset)
      throw new FileFailure(201, 'file changed')
    const output = Buffer.alloc(length)
    for (let done = 0; done < length;) {
      const { bytesRead } = await file.read(output, done, length - done, offset + done)
      if (!bytesRead) throw new FileFailure(201, 'file changed')
      done += bytesRead
    }
    return output
  } finally {
    await file.close()
  }
}

export async function readSelection(path: string, remaining: number, imageLimit?: number) {
  const stat = await lstat(path)
  if (!stat.isFile() || stat.isSymbolicLink()) throw new FileFailure(207, 'select a regular file')
  if (imageLimit !== undefined && stat.size > imageLimit)
    throw new FileFailure(210, 'image too large', 'image')
  if (stat.size > remaining)
    throw new FileFailure(208, 'temporary storage limit exceeded', 'temporary')
  return readSlice(path, 0, stat.size, stat.size)
}

export function tempEntry(bytes: Buffer, suffix: string): FileEntry {
  const now = Math.floor(Date.now() / 1000)
  const ext = /^\.[a-z0-9]{1,12}$/i.test(suffix) ? suffix.toLowerCase() : ''
  return {
    path: TEMP + randomUUID() + ext,
    bytes,
    size: bytes.length,
    lastAccessedTime: now,
    lastModifiedTime: now
  }
}

export const TEMP_LIMIT = 200 * MiB

type Summary = Pick<FileEntry, 'path' | 'size' | 'lastModifiedTime' | 'modifiedNs'>
export interface Catalog {
  entries: Summary[]
  used: number
  source: 'Rust' | 'TypeScript' | 'memory'
}

function parseCatalog(value: unknown): Catalog | null {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 2) return null
  const data = value as Record<string, unknown>
  if (!Array.isArray(data.entries) || data.entries.length > 8192) return null
  let previous = ''
  let used = 0
  const entries: Summary[] = []
  for (const row of data.entries) {
    if (!row || typeof row !== 'object' || Object.keys(row).length !== 3) return null
    const { key: name, size, modifiedNs } = row
    if (
      typeof name !== 'string' ||
      !/^(?:[0-9a-f]{2}){1,120}\.bin$/.test(name) ||
      name <= previous ||
      !Number.isSafeInteger(size) ||
      size < 0 ||
      typeof modifiedNs !== 'string' ||
      !/^(0|[1-9]\d{0,19})$/.test(modifiedNs)
    )
      return null
    const path = USER + Buffer.from(name.slice(0, -4), 'hex').toString()
    if (key(path) !== name) return null
    previous = name
    used += size
    entries.push({
      path,
      size,
      modifiedNs,
      lastModifiedTime: Number(BigInt(modifiedNs) / 1_000_000_000n)
    })
  }
  if (!Number.isSafeInteger(used) || data.used !== used) return null
  return { entries, used, source: 'Rust' }
}

/** Each instance belongs to one trusted origin/account scope. Only explicit
 * saveFile calls persist a copy. The desktop selection is never renamed. */
export class SavedFiles {
  private base: string
  private dir: string
  constructor(
    profile: string,
    private readonly scope: string,
    private readonly client?: Pick<RustSidecarClient, 'request'>,
    private readonly memory?: Map<string, FileEntry>,
    private readonly reader?: Pick<RustSidecarClient, 'request'>
  ) {
    if (!/^[0-9a-f]{64}$/.test(scope)) throw new FileFailure(201, 'invalid file scope')
    this.base = join(profile, 'h5-files')
    this.dir = join(this.base, scope)
  }

  private async ready(create = false) {
    return (await directory(this.base, create)) && (await directory(this.dir, create))
  }

  async stat(path: string): Promise<FileEntry> {
    const name = key(path)
    if (this.memory) {
      const entry = this.memory.get(path)
      if (!entry) throw new FileFailure(203, 'file not found')
      return entry
    }
    if (!(await this.ready())) throw new FileFailure(203, 'file not found')
    const info = await lstat(join(this.dir, name), { bigint: true }).catch((err) => {
      if (missing(err)) throw new FileFailure(203, 'file not found')
      throw err
    })
    if (!info.isFile() || info.nlink !== 1n) throw new FileFailure(201, 'invalid file')
    return {
      path,
      size: Number(info.size),
      modifiedNs: info.mtimeNs.toString(),
      lastAccessedTime: Math.floor(Number(info.atimeMs) / 1000),
      lastModifiedTime: Math.floor(Number(info.mtimeMs) / 1000)
    }
  }

  async catalog(): Promise<Catalog> {
    if (!this.memory && this.reader) {
      try {
        const result = parseCatalog(
          await this.reader.request('files.catalog', { scope: this.scope })
        )
        if (result) {
          // Stable Rust doesn't expose a Windows link count on directory entries.
          if (process.platform === 'win32') {
            for (const row of result.entries) {
              const local = await this.stat(row.path)
              if (local.modifiedNs !== row.modifiedNs || local.size !== row.size)
                throw new FileFailure(201, 'catalog changed')
            }
          }
          return result
        }
      } catch {
        // Only a read is retried. Never use a catalog response to authorize a write.
      }
    }
    const entries = await this.list()
    return {
      entries,
      used: entries.reduce((n, f) => n + f.size, 0),
      source: this.memory ? 'memory' : 'TypeScript'
    }
  }

  private async list() {
    if (this.memory) return [...this.memory.values()]
    if (!(await this.ready())) return []
    const entries: FileEntry[] = []
    for (const name of await readdir(this.dir)) {
      if (!/^(?:[0-9a-f]{2}){1,120}\.bin$/.test(name)) continue
      const path = USER + Buffer.from(name.slice(0, -4), 'hex').toString()
      try {
        if (key(path) !== name) continue
      } catch {
        continue
      }
      entries.push(await this.stat(path))
    }
    return entries
  }

  read(entry: FileEntry, offset: number, length: number) {
    return readSlice(join(this.dir, key(entry.path)), offset, length, entry.size)
  }

  async save(path: string, bytes: Buffer, check: () => void) {
    const name = key(path)
    const files = await this.list()
    if (files.some((file) => file.path === path)) throw new FileFailure(204, 'file already exists')
    await planFile(
      { operation: 'store', used: files.reduce((n, f) => n + f.size, 0), size: bytes.length },
      this.client
    )
    check()
    if (this.memory) {
      this.memory.set(path, { ...tempEntry(bytes, ''), path })
      return
    }
    await this.ready(true)
    const temp = join(this.dir, randomUUID() + '.tmp')
    try {
      await writeFile(temp, bytes, { flag: 'wx', mode: 0o600 })
      check()
      await rename(temp, join(this.dir, name))
    } catch (err) {
      await unlink(temp).catch(() => {})
      throw err
    }
  }

  async remove(path: string, check: () => void, expected?: Summary) {
    const current = await this.stat(path)
    check()
    if (expected && (expected.size !== current.size || expected.modifiedNs !== current.modifiedNs))
      throw new FileFailure(109, 'file changed')
    if (this.memory) {
      this.memory.delete(path)
      return
    }
    await unlink(join(this.dir, key(path)))
  }

  static async clear(profile: string) {
    const base = join(profile, 'h5-files')
    if (!(await directory(base, false))) return
    for (const scope of await readdir(base)) {
      if (/^[0-9a-f]{64}$/.test(scope))
        await rm(join(base, scope), { recursive: true, force: true })
    }
  }
}
