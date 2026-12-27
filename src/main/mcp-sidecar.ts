import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { isDeepStrictEqual } from 'node:util'
import catalog from '../../packages/larto-mcp/src/tools.json'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { CallToolResult, JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js'

type Startup = 'ready' | 'occupied' | 'unavailable'

interface Host {
  current(): boolean
  guest(): unknown
  state(): CallToolResult
  devices(): CallToolResult
  readLog(params: Record<string, unknown>): Promise<CallToolResult> | undefined
  tools(): Promise<McpServer>
  exited(): void
}

// Rust correlates stateless requests on this private connection,
// assigns unique increasing IDs and drops late replies after its 60s timeout.
// Share the SDK validators and handlers for this listener, never across restarts.
async function connectTools(
  host: Host,
  lifetime: AbortSignal,
  write: (reply: JSONRPCMessage) => void
) {
  const [{ InMemoryTransport }, server] = await Promise.all([
    import('@modelcontextprotocol/sdk/inMemory.js'),
    host.tools()
  ])
  lifetime.throwIfAborted()
  const [client, transport] = InMemoryTransport.createLinkedPair()
  client.onmessage = (reply) => {
    if ('id' in reply && typeof reply.id === 'number' && !('method' in reply)) write(reply)
  }
  const close = () => void server.close().catch(() => {})
  try {
    await server.connect(transport)
    lifetime.throwIfAborted()
    lifetime.addEventListener('abort', close, { once: true })
    return client
  } catch (error) {
    close()
    throw error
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
  let tools: ReturnType<typeof connectTools> | undefined
  const callTool = async (id: number, params: Record<string, unknown>) => {
    // Accept only ordinary reads. Everything else keeps the SDK validator,
    // including metadata and noncanonical requests from older sidecars.
    if (isDeepStrictEqual(params, { name: 'get_state' })) {
      write({ jsonrpc: '2.0', id, result: host.state() })
      return
    }
    if (isDeepStrictEqual(params, { name: 'list_devices' })) {
      write({ jsonrpc: '2.0', id, result: host.devices() })
      return
    }
    const log = host.readLog(params)
    if (log) {
      // Network analysis may complete after a port change. Never forward a
      // snapshot from a retired listener or retry a failed read via the SDK.
      const result = await log
      if (!lifetime.signal.aborted && host.current()) write({ jsonrpc: '2.0', id, result })
      return
    }
    const deadline = performance.now() + 60_000
    tools ??= connectTools(host, lifetime.signal, write).catch((error) => {
      tools = undefined
      throw error
    })
    const client = await tools
    // A cold import may span a port change. Never execute that old action.
    lifetime.signal.throwIfAborted()
    if (!host.current() || performance.now() >= deadline) throw new Error('Expired MCP request')
    await client.send({ jsonrpc: '2.0', id, method: 'tools/call', params })
  }
  lines.on('line', (line) => {
    if (lifetime.signal.aborted) return
    try {
      const message = JSON.parse(line)
      if (message?.jsonrpc !== '2.0') return terminate()
      const { method, id, params } = message
      if (!started) {
        if (method !== 'mcp.ready' || params?.port !== port || id !== undefined) return terminate()
        // The native listener embeds its own allowlist. A stale one would silently
        // omit new tools even with the correct Electron handlers installed.
        if (!isDeepStrictEqual(params.catalog, catalog)) return terminate()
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
        void callTool(id, params ?? {}).catch(() => {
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
