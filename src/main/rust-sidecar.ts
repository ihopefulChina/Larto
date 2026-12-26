import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface, type Interface } from 'node:readline'
import type { Logger } from './logger'
import { summarizeErrorForLog } from './log-summary'

type RpcId = number | string

interface RpcResponse {
  jsonrpc?: unknown
  id?: unknown
  result?: unknown
  error?: { code?: unknown; message?: unknown }
}

interface PendingRequest {
  method: string
  timer: NodeJS.Timeout
  resolve: (value: unknown) => void
  reject: (error: Error) => void
}

export interface RustSidecarClientOptions {
  /** Explicit binary path, mainly for tests and local development. */
  executablePath?: string
  /** Only file operations get the profile selected by the main process. */
  dataDir?: string
  /** Isolated capabilities. Never share these processes with regular RPC. */
  mode?: '--saved-files' | '--preview-check'
  timeoutMs?: number
  /** Shared planning process only. File transports have their own commit semantics. */
  recoverOnTimeout?: boolean
  logger?: Pick<Logger, 'debug' | 'warn'>
}

const DEFAULT_TIMEOUT_MS = 1500
const moduleDir = dirname(fileURLToPath(import.meta.url))

function sidecarEnv(dataDir?: string): NodeJS.ProcessEnv {
  return { ...process.env, LARTO_SIDECAR_DATA_DIR: dataDir }
}

/** Installed apps must never launch a development binary from their current working directory. */
export function resolveRustSidecarPath(
  env: NodeJS.ProcessEnv = process.env,
  cwd = process.cwd(),
  resourcesPath = process.defaultApp ? undefined : process.resourcesPath
): string | null {
  if (env['LARTO_DISABLE_RUST_SIDECAR'] === '1') return null
  const executable = process.platform === 'win32' ? 'larto-sidecar.exe' : 'larto-sidecar'
  if (resourcesPath) {
    const packaged = join(resourcesPath, 'sidecar', process.arch, executable)
    return existsSync(packaged) ? packaged : null
  }
  const explicit = env['LARTO_RUST_SIDECAR']
  const candidates = [
    explicit,
    resolve(cwd, 'rust', 'target', 'debug', executable),
    resolve(cwd, 'rust', 'target', 'release', executable),
    resolve(moduleDir, '..', '..', 'rust', 'target', 'debug', executable),
    resolve(moduleDir, '..', '..', 'rust', 'target', 'release', executable)
  ].filter((path): path is string => Boolean(path))
  return candidates.find((path) => existsSync(path)) ?? (explicit || null)
}

/**
 * Account and settings writes must commit before notifying subscribers.
 * Use one bounded, synchronous RPC per disk operation (never per get()).
 * spawnSync waits for termination even on timeout, so a late rename cannot undo fallback.
 */
export abstract class RustProfileFile {
  protected abstract readonly kind: 'settings' | 'account'
  protected available = true

  constructor(
    private readonly dataDir: string,
    private readonly executable = resolveRustSidecarPath(),
    private readonly timeoutMs = DEFAULT_TIMEOUT_MS
  ) {}

  /** null means absent, undefined asks the caller to use its local file reader. */
  protected loadNative(): string | null | undefined {
    if (!this.executable || !this.available) return undefined
    // A fresh profile has no settings or account to decode. Avoid spawning
    // two blocking processes. Keep all other file checks in the native reader.
    try {
      if (!lstatSync(this.file, { throwIfNoEntry: false })) return null
    } catch {
      // Permission and other I/O errors are not evidence of a missing record.
    }
    const result = this.call(`${this.kind}.load`, {})
    if (result && Object.keys(result).length === 1) {
      if (typeof result.contents === 'string') return result.contents
      if (result.contents === null && !existsSync(this.file)) return null
    }
    this.available = false
    return undefined
  }

  protected get file(): string {
    return join(this.dataDir, `${this.kind}.json`)
  }

  protected commit(contents: string, clear = false, expected?: string | null): boolean {
    if (!this.executable || !this.available) return false
    const result = clear
      ? this.call('account.clear', {})
      : expected === undefined
        ? this.call(`${this.kind}.save`, { contents })
        : this.call('settings.save_checked', { contents, expected })
    if (result?.ok === true && Object.keys(result).length === 1) return true
    if (expected !== undefined && result?.changed === true) throw new SettingsFileChanged()
    this.available = false
    // The rename may have succeeded just before the reply was lost. Do not replace
    // an already committed file again or incorrectly report that commit as failed.
    try {
      return lstatSync(this.file).isFile() && readFileSync(this.file, 'utf8') === contents
    } catch {
      return false
    }
  }

  private call(
    method: string,
    params: Record<string, unknown>
  ): Record<string, unknown> | undefined {
    if (!this.executable || !this.available) return
    try {
      const child = spawnSync(this.executable, this.kind === 'account' ? ['--account'] : [], {
        input: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) + '\n',
        encoding: 'utf8',
        env: sidecarEnv(this.dataDir),
        windowsHide: true,
        timeout: this.timeoutMs,
        killSignal: 'SIGKILL',
        maxBuffer: 16 * 1024 * 1024
      })
      if (child.error || child.status !== 0) return
      const response = JSON.parse(child.stdout) as RpcResponse
      if (
        response?.jsonrpc !== '2.0' ||
        response.id !== 1 ||
        'error' in response ||
        Object.keys(response).length !== 3
      )
        return
      return response.result as Record<string, unknown>
    } catch {
      // Never log file payloads, RPC responses or process errors containing stdin.
      return undefined
    }
  }
}

export class SettingsFileChanged extends Error {}

export class RustSettingsFile extends RustProfileFile {
  protected readonly kind = 'settings'

  load(): string | null | undefined {
    return this.loadNative()
  }

  save(contents: string, expected?: string | null): boolean {
    return this.commit(contents, false, expected)
  }
}

/**
 * Small JSON-RPC client for the optional Rust process. Callers should use
 * `tryRequest` so an absent, slow or crashed sidecar immediately falls back to
 * the existing TypeScript implementation.
 */
export class RustSidecarClient {
  private child: ChildProcessWithoutNullStreams | null = null
  private reader: Interface | null = null
  private nextId = 1
  private probeId: number | null = null
  private unavailable = false
  private stopped = Promise.resolve()
  private readonly pending = new Map<RpcId, PendingRequest>()

  constructor(private readonly options: RustSidecarClientOptions = {}) {}

  async tryRequest<T>(method: string, params: Record<string, unknown>): Promise<T | null> {
    try {
      return await this.request<T>(method, params)
    } catch (error) {
      this.options.logger?.debug(`rust sidecar fallback for ${method}`, summarizeErrorForLog(error))
      return null
    }
  }

  request<T>(method: string, params: Record<string, unknown>): Promise<T> {
    if (this.probeId !== null) return Promise.reject(new Error('rust sidecar awaiting recovery'))
    const child = this.ensureStarted()
    const id = this.nextId++
    this.options.logger?.debug(`rust sidecar request: ${method}#${id}`)
    const line = `${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`
    return new Promise<T>((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        rejectPromise(new Error(`rust sidecar timeout for ${method}`))
        if (this.options.recoverOnTimeout && this.probeId === null) this.probe(child)
      }, this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
      this.pending.set(id, {
        method,
        timer,
        resolve: (value) => resolvePromise(value as T),
        reject: rejectPromise
      })
      try {
        child.stdin.write(line)
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(id)
        rejectPromise(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  // The domain sidecar reads and flushes one line at a time. A single probe
  // behind the outstanding batch tells us when its queue has drained. Never
  // replay a request or keep adding probes to a stalled process.
  private probe(child: ChildProcessWithoutNullStreams): void {
    const id = this.nextId++
    this.probeId = id
    this.options.logger?.warn('rust sidecar timeout, using local plans until recovery')
    try {
      child.stdin.write(
        JSON.stringify({ jsonrpc: '2.0', id, method: 'system.ping', params: {} }) + '\n'
      )
    } catch {
      void this.close()
    }
  }

  close(): Promise<void> {
    this.unavailable = true
    this.reader?.close()
    this.reader = null
    const child = this.child
    this.child = null
    this.rejectPending(new Error('rust sidecar closed'))
    if (child && !child.killed) child.kill('SIGKILL')
    return this.stopped
  }

  private ensureStarted(): ChildProcessWithoutNullStreams {
    if (this.child && !this.child.killed) return this.child
    if (this.unavailable) throw new Error('rust sidecar unavailable')
    const executable = this.options.executablePath ?? resolveRustSidecarPath()
    if (!executable) {
      this.unavailable = true
      throw new Error('rust sidecar executable not found')
    }
    let child: ChildProcessWithoutNullStreams
    try {
      child = spawn(executable, this.options.mode ? [this.options.mode] : [], {
        env: sidecarEnv(this.options.dataDir),
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true
      }) as ChildProcessWithoutNullStreams
    } catch (error) {
      this.unavailable = true
      throw error instanceof Error ? error : new Error(String(error))
    }
    this.options.logger?.debug(`rust sidecar started: ${executable}`)
    this.child = child
    if (child.pid) this.stopped = new Promise((resolve) => child.once('exit', () => resolve()))
    this.reader = createInterface({ input: child.stdout })
    this.reader.on('line', (line) => this.handleLine(line))
    child.stderr.on('data', () => {
      this.options.logger?.debug('rust sidecar wrote to stderr')
    })
    child.once('error', (error) => this.handleExit(error))
    child.stdin.once('error', (error) => {
      if (child.pid && !child.killed) child.kill('SIGKILL')
      this.handleExit(error)
    })
    child.once('exit', (code, signal) =>
      this.handleExit(new Error(`rust sidecar exited (${code ?? 'signal ' + signal})`))
    )
    return child
  }

  private handleLine(line: string): void {
    let response: RpcResponse
    try {
      response = JSON.parse(line) as RpcResponse
    } catch {
      this.options.logger?.warn('rust sidecar returned invalid JSON')
      return
    }
    if (!response || response.jsonrpc !== '2.0') return
    const id = response.id
    if (typeof id !== 'number' && typeof id !== 'string') return
    if (id === this.probeId) {
      // A well-formed method-not-found reply is also proof of life for older binaries.
      const live = response.result === 'pong' && !('error' in response)
      const legacy =
        response.error?.code === -32601 &&
        typeof response.error.message === 'string' &&
        !('result' in response)
      if (live || legacy) {
        this.probeId = null
        this.options.logger?.debug('rust sidecar ready after timeout')
      }
      return
    }
    const pending = this.pending.get(id)
    if (!pending) return
    this.pending.delete(id)
    clearTimeout(pending.timer)
    if (response.error) {
      const code = typeof response.error.code === 'number' ? response.error.code : -32603
      const message =
        typeof response.error.message === 'string' ? response.error.message : 'rust sidecar error'
      pending.reject(Object.assign(new Error(`${message} (${code})`), { code }))
    } else {
      pending.resolve(response.result)
    }
  }

  private handleExit(error: Error): void {
    if (!this.child) return
    this.child = null
    this.reader?.close()
    this.reader = null
    this.unavailable = true
    this.rejectPending(error)
  }

  private rejectPending(error: Error): void {
    this.probeId = null
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.pending.clear()
  }
}
