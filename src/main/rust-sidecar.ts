import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface, type Interface } from 'node:readline'
import type { Logger } from './logger'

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
  timeoutMs?: number
  logger?: Pick<Logger, 'debug' | 'warn'>
}

const DEFAULT_TIMEOUT_MS = 1500
const moduleDir = dirname(fileURLToPath(import.meta.url))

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
 * Small JSON-RPC client for the optional Rust process. Callers should use
 * `tryRequest` so an absent, slow or crashed sidecar immediately falls back to
 * the existing TypeScript implementation.
 */
export class RustSidecarClient {
  private child: ChildProcessWithoutNullStreams | null = null
  private reader: Interface | null = null
  private nextId = 1
  private unavailable = false
  private readonly pending = new Map<RpcId, PendingRequest>()

  constructor(private readonly options: RustSidecarClientOptions = {}) {}

  async tryRequest<T>(method: string, params: Record<string, unknown>): Promise<T | null> {
    try {
      return await this.request<T>(method, params)
    } catch (error) {
      this.options.logger?.debug(`rust sidecar fallback for ${method}`, error)
      return null
    }
  }

  request<T>(method: string, params: Record<string, unknown>): Promise<T> {
    const child = this.ensureStarted()
    const id = this.nextId++
    this.options.logger?.debug(`rust sidecar request: ${method}#${id}`)
    const line = `${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`
    return new Promise<T>((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        rejectPromise(new Error(`rust sidecar timeout for ${method}`))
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

  close(): void {
    this.unavailable = true
    this.reader?.close()
    this.reader = null
    const child = this.child
    this.child = null
    this.rejectPending(new Error('rust sidecar closed'))
    if (child && !child.killed) child.kill()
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
      child = spawn(executable, [], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true
      }) as ChildProcessWithoutNullStreams
    } catch (error) {
      this.unavailable = true
      throw error instanceof Error ? error : new Error(String(error))
    }
    this.options.logger?.debug(`rust sidecar started: ${executable}`)
    this.child = child
    this.reader = createInterface({ input: child.stdout })
    this.reader.on('line', (line) => this.handleLine(line))
    child.stderr.on('data', (chunk: Buffer | string) => {
      this.options.logger?.debug('rust sidecar stderr', String(chunk).trim())
    })
    child.once('error', (error) => this.handleExit(error))
    child.stdin.once('error', (error) => this.handleExit(error))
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
      this.options.logger?.warn('rust sidecar returned invalid JSON', line)
      return
    }
    if (!response || response.jsonrpc !== '2.0') return
    const id = response.id
    if (typeof id !== 'number' && typeof id !== 'string') return
    const pending = this.pending.get(id)
    if (!pending) return
    this.pending.delete(id)
    clearTimeout(pending.timer)
    if (response.error) {
      const code = typeof response.error.code === 'number' ? response.error.code : -32603
      const message =
        typeof response.error.message === 'string' ? response.error.message : 'rust sidecar error'
      pending.reject(new Error(`${message} (${code})`))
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
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.pending.clear()
  }
}
