import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js'

type Startup = 'ready' | 'occupied' | 'unavailable'

interface Host {
  current(): boolean
  guest(): unknown
  tools(): McpServer
  exited(): void
}

// Keep the same Zod validators, tool handlers, image payloads and SDK error mapping as
// the HTTP fallback. Neither the renderer nor a second TCP listener is involved here.
async function callTool(
  server: McpServer,
  id: number,
  params: Record<string, unknown>,
  lifetime: AbortSignal
): Promise<JSONRPCMessage> {
  const [client, transport] = InMemoryTransport.createLinkedPair()
  const signal = AbortSignal.any([lifetime, AbortSignal.timeout(60_000)])
  try {
    await server.connect(transport)
    signal.throwIfAborted()
    return await new Promise<JSONRPCMessage>((resolve, reject) => {
      signal.onabort = () => reject(signal.reason)
      client.onmessage = (reply) => {
        if ('id' in reply && reply.id === id && !('method' in reply)) resolve(reply)
      }
      void client.send({ jsonrpc: '2.0', id, method: 'tools/call', params }).catch(reject)
    })
  } finally {
    // This signal belongs to this call. Release its arguments as soon as it settles.
    signal.onabort = null
    await server.close()
  }
}

export interface McpSidecar {
  readonly pid: number | undefined
  ready: Promise<Startup>
  close(): Promise<void>
}

/** A separate process owns the public port. Its only host callbacks are guest state and tools/call. */
export function startMcpSidecar(
  executable: string,
  port: number,
  version: string,
  host: Host
): McpSidecar {
  const child = spawn(executable, ['--mcp', String(port), version], {
    env: { ...process.env, LARTO_SIDECAR_DATA_DIR: undefined },
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true
  })
  const lifetime = new AbortController()
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
  let started = false
  let stopping = false
  let lastId = 0
  let settle!: (status: Startup) => void
  const ready = new Promise<Startup>((resolve) => {
    settle = resolve
  })
  const terminate = () => {
    if (lifetime.signal.aborted) return
    lifetime.abort()
    // A development wrapper can leave descendants holding the inherited pipes.
    // Close our ends so their lifetime cannot delay the port handoff or app quit.
    child.stdin.destroy()
    child.stdout.destroy()
    if (child.pid && child.exitCode === null && child.signalCode === null && !child.killed)
      child.kill('SIGKILL')
  }
  // Wait for close before reusing the port, even for a stalled or outdated binary.
  const timer = setTimeout(terminate, 3000)
  const closed = new Promise<void>((resolve) => {
    child.once('close', (code) => {
      clearTimeout(timer)
      lifetime.abort()
      lines.close()
      settle(code === 98 ? 'occupied' : 'unavailable')
      if (started && !stopping) host.exited()
      resolve()
    })
  })
  child.once('error', terminate)
  child.once('exit', terminate)
  child.stdin.on('error', terminate)
  child.stdout.once('error', terminate)
  lines.on('error', terminate)
  lines.on('close', terminate)

  const write = (reply: JSONRPCMessage) => {
    if (!lifetime.signal.aborted && child.stdin.writable) {
      child.stdin.write(JSON.stringify(reply) + '\n')
    }
  }
  lines.on('line', (line) => {
    if (lifetime.signal.aborted) return
    try {
      const message = JSON.parse(line)
      if (message?.jsonrpc !== '2.0') return terminate()
      const { method, id, params } = message
      if (!started) {
        if (method !== 'mcp.ready' || params?.port !== port || id !== undefined) return terminate()
        clearTimeout(timer)
        started = true
        settle('ready')
        return
      }
      // IDs on this private pipe are strictly increasing. A duplicate must never repeat a click.
      if (!Number.isSafeInteger(id) || id <= lastId || !host.current()) return terminate()
      lastId = id
      if (method === 'mcp.guest') {
        write({ jsonrpc: '2.0', id, result: host.guest() as Record<string, unknown> })
      } else if (method === 'mcp.tool') {
        void callTool(host.tools(), id, params ?? {}, lifetime.signal)
          .then(write)
          .catch(() => {
            write({ jsonrpc: '2.0', id, error: { code: -32603, message: 'Tool host unavailable' } })
          })
      } else {
        terminate()
      }
    } catch {
      // Never log protocol frames: tool arguments and results can include page or account data.
      terminate()
    }
  })
  return {
    pid: child.pid,
    ready,
    close: () => {
      stopping = true
      terminate()
      return closed
    }
  }
}
