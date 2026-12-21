import {
  appendFileSync,
  closeSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  rmSync,
  statSync
} from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import type { RustSidecarClient } from './rust-sidecar'

type Level = 'debug' | 'info' | 'warn' | 'error'

const MAX_BYTES = 5 * 1024 * 1024
const DRAIN_TIMEOUT_MS = 2000
let logDir = ''
let file: LogFile | undefined

type LogTransport = Pick<RustSidecarClient, 'request' | 'close'>

export function initLogger(transport?: LogTransport): string {
  logDir = join(app.getPath('userData'), 'logs')
  file = new LogFile(logDir, transport)
  return logDir
}

export function getLogDir(): string {
  return logDir
}

export function shutdownLogger(): Promise<void> {
  return file?.close() ?? Promise.resolve()
}

/** The transport has no logger of its own: log requests must never generate more log requests. */
export class LogFile {
  private readonly path: string
  private pending = Promise.resolve()
  private size = 0
  private stopping?: Promise<void>

  constructor(
    private readonly directory: string,
    private transport?: LogTransport
  ) {
    this.path = join(directory, 'main.log')
    try {
      mkdirSync(directory, { recursive: true })
      if (transport) this.size = statSync(this.path, { throwIfNoEntry: false })?.size ?? 0
    } catch {
      // Diagnostic output must not prevent the application from starting.
    }
  }

  append(line: string): void {
    if (!this.transport) return this.appendLocal(line)
    const client = this.transport
    // Keep at most one unacknowledged write. Following lines cannot overtake its fallback.
    this.pending = this.pending.then(async () => {
      if (!this.stopping) {
        try {
          const result = await client.request<{ size: number }>('logs.append', { line })
          if (!Number.isSafeInteger(result?.size) || result.size < Buffer.byteLength(line)) {
            throw new Error('invalid log acknowledgement')
          }
          this.size = result.size
          return
        } catch {
          await this.stop(client)
          // The sidecar may have appended successfully just before losing its reply.
          if (this.alreadyWritten(line)) return
        }
      }
      this.appendLocal(line)
    })
  }

  async close(): Promise<void> {
    const client = this.transport
    if (!client) return
    // A slow sidecar must not consume one full request timeout per queued line on exit.
    const timer = setTimeout(() => void this.stop(client), DRAIN_TIMEOUT_MS)
    try {
      let last
      do {
        last = this.pending
        await last
      } while (last !== this.pending)
      this.transport = undefined
      await this.stop(client)
    } finally {
      clearTimeout(timer)
    }
  }

  private stop(client: LogTransport): Promise<void> {
    return (this.stopping ??= Promise.resolve()
      .then(() => client.close())
      .catch(() => {
        // Even a transport failure must not reject the log queue or block shutdown.
      }))
  }

  private alreadyWritten(line: string): boolean {
    try {
      const size = statSync(this.path).size
      const bytes = Buffer.from(line)
      const offset = size - bytes.length
      if (offset < 0) return false
      if (offset !== (this.size > MAX_BYTES ? 0 : this.size)) return false
      const fd = openSync(this.path, 'r')
      try {
        const tail = Buffer.alloc(bytes.length)
        return readSync(fd, tail, 0, tail.length, offset) === tail.length && tail.equals(bytes)
      } finally {
        closeSync(fd)
      }
    } catch {
      return false
    }
  }

  private appendLocal(line: string): void {
    try {
      if (statSync(this.path).size > MAX_BYTES) {
        rmSync(this.path + '.1', { force: true })
        renameSync(this.path, this.path + '.1')
      }
    } catch {
      // Missing file or failed rotation: still try appending.
    }
    try {
      appendFileSync(this.path, line)
    } catch {
      // Never throw from the logger.
    }
  }
}

/**
 * When the parent process that spawned us (a test runner, an agent) exits, stdout/stderr
 * become broken pipes. Writing then raises EPIPE asynchronously; without this guard the
 * uncaughtException handler would log again and spin forever. Swallow stream errors and
 * stop mirroring to the console once a pipe is gone.
 */
let consoleBroken = false
for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', () => {
    consoleBroken = true
  })
}

function write(level: Level, scope: string, args: unknown[]): void {
  const line = `${new Date().toISOString()} [${level.toUpperCase()}] [${scope}] ${args
    .map((a) =>
      a instanceof Error
        ? `${a.message}\n${a.stack ?? ''}`
        : typeof a === 'string'
          ? a
          : safeJson(a)
    )
    .join(' ')}\n`
  if (!consoleBroken) {
    try {
      if (level === 'error') console.error(line.trimEnd())
      else if (!app.isPackaged) console.log(line.trimEnd())
    } catch {
      consoleBroken = true
    }
  }
  file?.append(line)
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

export function createLogger(scope: string) {
  return {
    debug: (...args: unknown[]) => write('debug', scope, args),
    info: (...args: unknown[]) => write('info', scope, args),
    warn: (...args: unknown[]) => write('warn', scope, args),
    error: (...args: unknown[]) => write('error', scope, args)
  }
}

export type Logger = ReturnType<typeof createLogger>
