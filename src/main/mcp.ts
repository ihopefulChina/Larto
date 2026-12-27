/**
 * MCP server (Streamable HTTP, loopback only) so AI agents can drive the simulator:
 * navigate, switch devices, take screenshots, evaluate JS, read console/JSAPI logs.
 *
 * Endpoint: http://127.0.0.1:<port>/mcp   (health: /health)
 * Rust owns the HTTP listener when available. Both paths use the same stateless tool handlers.
 */
import {
  createServer,
  request,
  type IncomingMessage,
  type Server,
  type ServerResponse
} from 'node:http'
import { z } from 'zod'
import { app } from 'electron'
import { APP_NAME } from '@shared/constants'
import { MAX_URL_LENGTH } from '@shared/settings'
import { inspectAddress } from '@shared/url'
import { ZOOM_LEVELS } from '@shared/devices'
import type { JsapiLogEntry, ShellCommand } from '@shared/ipc'
import { JSAPI_LOG_BATCH, JSAPI_LOG_LIMIT, jsapiLogEntry } from '@shared/jsapi'
import { filterNetwork, NETWORK_LIMIT, networkFilters, type NetworkFilter } from '@shared/network'
import { CONSOLE_LIMIT, type ConsoleLevel } from '@shared/page-console'
import type { RustSidecarClient } from './rust-sidecar'
import { ThemeModeSchema } from './settings-schema'
import type { AccountService } from './account'
import { withoutCredentialIds } from './account-work'
import { devToolsDock } from './devtools-dock'
import { guestManager } from './guest'
import type { SettingsStore } from './store'
import { createLogger } from './logger'
import { startMcpSidecar, type McpSidecar } from './mcp-sidecar'
import { getMainWindow } from './window'
import { storageAccess } from './web-storage'
import { captureWorkspace } from './workspace-capture'

const log = createLogger('mcp')

const text = (value: unknown) => ({
  content: [
    {
      type: 'text' as const,
      text: typeof value === 'string' ? value : JSON.stringify(value, null, 2)
    }
  ]
})

// Return the same MCP tool error on both transports. A buffer exception may
// contain a private URL or part of a page message.
async function logResult(read: () => unknown) {
  try {
    return text(await read())
  } catch {
    return { ...text('Log unavailable'), isError: true }
  }
}

// Keep the projection live. Saving or reverting a custom screen can change
// both the order and the valid ids without restarting the MCP listener.
function listDevices() {
  return text(
    guestManager.deviceProfiles.map(({ device: d }) => ({
      id: d.id,
      name: d.name,
      width: d.width,
      height: d.height,
      dpr: d.dpr,
      platform: d.platform
    }))
  )
}

// Rust fills defaults only on ordinary log calls. Recheck the exact shape
// locally. The SDK advertises the same fields as optional and handles all
// other input, including a missing arguments object or request metadata.
const consoleQuery = z.strictObject({
  limit: z.number().int().positive().max(CONSOLE_LIMIT),
  level: z.enum(['verbose', 'info', 'warning', 'error']).optional()
})
const jsapiQuery = z.strictObject({ limit: z.number().int().positive().max(JSAPI_LOG_LIMIT) })
const networkQuery = z.strictObject({
  filter: z.enum(networkFilters),
  limit: z.number().int().positive().max(NETWORK_LIMIT)
})

export interface McpDeps {
  planClient?: Pick<RustSidecarClient, 'request'>
  sidecarPath?: string | null
  settings: SettingsStore
  account: AccountService
  sendCommand: (cmd: ShellCommand) => void
}

export class McpService {
  private server: Server | null = null
  private native: McpSidecar | null = null
  private shuttingDown = false
  private url: string | null = null
  private error: string | undefined
  /** Serializes stop/listen transitions; a newer settings change supersedes queued work. */
  private lifecycleQueue: Promise<void> = Promise.resolve()
  private lifecycleGeneration = 0
  private readonly jsapiLog: JsapiLogEntry[] = []
  private deviceRequestSequence = 0
  private pendingDeviceRequest: { deviceId: string; requestId: string } | null = null

  constructor(private readonly deps: McpDeps) {}

  // A port edit can replace the listener while a previous start is still
  // resolving. Only readers of the diagnostics need to wait for this queue.
  async settledStatus() {
    for (;;) {
      const pending = this.lifecycleQueue
      await pending
      if (pending === this.lifecycleQueue) return this.status()
    }
  }

  status() {
    return {
      running: !!(this.native || this.server),
      url: this.url,
      ...(this.error ? { error: this.error } : {})
    }
  }

  /** Smoke runs must prove the app's own Rust listener reached its live Electron guest. */
  async verifyRustListener(expectedUrl: string): Promise<boolean> {
    const child = this.native
    if (!child || !this.url) return false
    const stateId = 'smoke-get-state'
    const devicesId = 'smoke-list-devices'
    // The first fetch can spend over a second initializing under Rosetta.
    // Use the existing HTTP module for this loopback-only, no-redirect probe.
    const url = this.url
    const signal = AbortSignal.timeout(5000)
    const body = await new Promise<string>((resolve, reject) => {
      const fail = (error: Error) => reject(signal.aborted ? signal.reason : error)
      const req = request(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream'
        },
        agent: false,
        signal
      })
      req.once('error', fail)
      req.once('response', (res) => {
        if (res.statusCode !== 200 || !res.headers['content-type']?.includes('text/event-stream')) {
          res.destroy()
          return resolve('')
        }
        let text = ''
        res.setEncoding('utf8')
        res.on('data', (part) => {
          text += part
        })
        res.once('error', fail)
        res.once('end', () => resolve(text))
      })
      req.end(
        JSON.stringify([
          { jsonrpc: '2.0', id: stateId, method: 'tools/call', params: { name: 'get_state' } },
          {
            jsonrpc: '2.0',
            id: devicesId,
            method: 'tools/call',
            params: { name: 'list_devices', arguments: {} }
          }
        ])
      )
    })
    // Rust may finish the two independent reads in either order.
    const replies = body
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => JSON.parse(line.slice(5)))
    if (
      this.native !== child ||
      replies.length !== 2 ||
      replies.some(
        (reply) => reply.jsonrpc !== '2.0' || !reply.result || reply.result.isError || reply.error
      )
    )
      return false
    const devices = replies.find((reply) => reply.id === devicesId)?.result
    if (devices?.content?.[0]?.text !== listDevices().content[0]!.text) return false
    const snapshot = replies.find((reply) => reply.id === stateId)?.result?.content?.[0]?.text
    if (typeof snapshot !== 'string') return false
    const state = JSON.parse(snapshot)
    return (
      state.guest.attached === true && state.guest.url === expectedUrl && state.mcp.url === this.url
    )
  }

  private logRevision = 0

  get jsapiLogRevision() {
    return this.logRevision
  }

  clearJsapiLog(): number {
    this.jsapiLog.length = 0
    return ++this.logRevision
  }

  recordJsapi(entry: JsapiLogEntry | JsapiLogEntry[], revision: number): void {
    if (revision !== this.logRevision) return
    const rows = Array.isArray(entry) ? entry : [entry]
    if (rows.length > JSAPI_LOG_BATCH) return
    this.jsapiLog.push(...rows.map(jsapiLogEntry))
    const extra = this.jsapiLog.length - JSAPI_LOG_LIMIT
    if (extra > 0) this.jsapiLog.splice(0, extra)
  }

  start(): Promise<void> {
    return this.restart(true)
  }

  private async restart(preferRust: boolean): Promise<void> {
    if (this.shuttingDown) return
    const generation = ++this.lifecycleGeneration
    return this.enqueueLifecycle(generation, async () => {
      // Coalesce settings edits that were superseded before their turn reached the socket.
      if (generation !== this.lifecycleGeneration) return
      await this.stopCurrentServer()
      if (generation !== this.lifecycleGeneration) return

      this.error = undefined
      const { enabled, port } = this.deps.settings.get().mcp
      if (!enabled) return
      const url = `http://127.0.0.1:${port}/mcp`
      if (preferRust && this.deps.sidecarPath) {
        const current = () => generation === this.lifecycleGeneration && !this.shuttingDown
        try {
          const child = startMcpSidecar(this.deps.sidecarPath, port, app.getVersion(), {
            current,
            guest: () => guestManager.state,
            state: () => this.readState(),
            devices: listDevices,
            readLog: (params) => this.readLog(params),
            tools: () => this.createServer(),
            exited: () => {
              if (this.native !== child) return
              this.native = null
              this.url = null
              if (!current()) return
              log.warn('MCP sidecar exited, switching to TypeScript')
              // Only accept new HTTP requests. Never retry any pending tool call.
              void this.restart(false)
            }
          })
          const status = await child.ready
          if (!current()) return child.close()
          if (status === 'occupied') {
            this.error = `port ${port} is already in use`
            return
          }
          if (status === 'ready') {
            this.native = child
            this.url = url
            log.info(`MCP Rust sidecar listening on ${url}`)
            return
          }
        } catch {
          // Synchronous spawn errors (for example an invalid executable path).
        }
        log.warn('MCP sidecar unavailable, switching to TypeScript')
      }

      const server = createServer((req, res) => void this.handle(req, res))
      const listenError = await this.listen(server, port)

      // A newer setting may arrive while listen() is pending. Never publish that older socket or
      // let its eventual callback overwrite the status of the requested configuration.
      if (generation !== this.lifecycleGeneration) {
        if (!listenError) await this.close(server)
        return
      }
      if (listenError) {
        this.error = this.listenErrorMessage(listenError, port)
        log.error('mcp listen failed', listenError)
        return
      }

      this.server = server
      this.url = url
      server.on('error', (err: NodeJS.ErrnoException) => {
        if (this.server !== server) return
        this.error = this.listenErrorMessage(err, port)
        log.error('mcp server failed', err)
      })
      server.once('close', () => {
        if (this.server !== server) return
        this.server = null
        this.url = null
      })
      log.info(`MCP TypeScript listening on ${this.url}`)
    })
  }

  async stop(): Promise<void> {
    const generation = ++this.lifecycleGeneration
    return this.enqueueLifecycle(generation, async () => {
      if (generation !== this.lifecycleGeneration) return
      await this.stopCurrentServer()
      if (generation === this.lifecycleGeneration) this.error = undefined
    })
  }

  shutdown(): Promise<void> {
    this.shuttingDown = true
    return this.stop()
  }

  private enqueueLifecycle(generation: number, operation: () => Promise<void>): Promise<void> {
    const queued = this.lifecycleQueue.then(async () => {
      try {
        await operation()
      } catch (err) {
        if (generation === this.lifecycleGeneration) {
          this.error = err instanceof Error ? err.message : String(err)
        }
        log.error('mcp lifecycle failed', err)
      }
    })
    this.lifecycleQueue = queued
    return queued
  }

  private async stopCurrentServer(): Promise<void> {
    const s = this.server
    const child = this.native
    this.native = null
    this.server = null
    this.url = null
    if (child) await child.close()
    if (s) await this.close(s)
  }

  private close(server: Server): Promise<void> {
    if (!server.listening) return Promise.resolve()
    return new Promise<void>((resolve) => {
      server.close(() => resolve())
      // Standalone GET SSE streams otherwise keep a port switch waiting indefinitely.
      server.closeAllConnections()
    })
  }

  private listen(server: Server, port: number): Promise<NodeJS.ErrnoException | undefined> {
    return new Promise((resolve) => {
      const cleanup = () => {
        server.off('error', onError)
        server.off('listening', onListening)
      }
      const onError = (err: NodeJS.ErrnoException) => {
        cleanup()
        resolve(err)
      }
      const onListening = () => {
        cleanup()
        resolve(undefined)
      }
      server.once('error', onError)
      server.once('listening', onListening)
      try {
        server.listen(port, '127.0.0.1')
      } catch (err) {
        cleanup()
        resolve(err as NodeJS.ErrnoException)
      }
    })
  }

  private listenErrorMessage(err: NodeJS.ErrnoException, port: number): string {
    return err.code === 'EADDRINUSE' ? `port ${port} is already in use` : err.message
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // Loopback-only server; still reject cross-origin browser callers (DNS rebinding).
    const host = req.headers.host ?? ''
    if (!/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host)) {
      res.writeHead(403).end('forbidden')
      return
    }
    let url: URL
    try {
      url = new URL(req.url ?? '/', `http://${host}`)
    } catch {
      res.writeHead(400).end('invalid request URL')
      return
    }
    if (url.pathname === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          ok: true,
          app: APP_NAME,
          version: app.getVersion(),
          guest: guestManager.state
        })
      )
      return
    }
    if (url.pathname !== '/mcp') {
      res.writeHead(404).end('not found')
      return
    }
    try {
      const generation = this.lifecycleGeneration
      const [{ StreamableHTTPServerTransport }, mcp] = await Promise.all([
        import('@modelcontextprotocol/sdk/server/streamableHttp.js'),
        this.createServer()
      ])
      // Loading the fallback transport can span a port change or shutdown.
      if (res.destroyed || generation !== this.lifecycleGeneration || this.shuttingDown) {
        if (!res.destroyed) res.writeHead(503).end()
        return
      }
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
      res.on('close', () => {
        void transport.close()
        void mcp.close()
      })
      await mcp.connect(transport)
      await transport.handleRequest(req, res)
    } catch (err) {
      log.error('mcp request failed', err)
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          error: { code: -32603, message: 'internal error' },
          id: null
        })
      )
    }
  }

  private readState() {
    const s = this.deps.settings.get()
    const state = this.deps.account.getState()
    return text({
      guest: guestManager.state,
      devtools: devToolsDock.state,
      zoom: s.autoFit ? this.deps.settings.displayZoom : s.zoom,
      theme: s.theme,
      showDevTools: s.showDevTools,
      env: s.env,
      account:
        'account' in state
          ? { ...state, account: withoutCredentialIds(state.account) }
          : state.status === 'signingIn'
            ? { status: state.status }
            : state,
      version: app.getVersion(),
      mcp: this.status()
    })
  }

  private readLog(params: Record<string, unknown>) {
    if (Object.keys(params).length !== 2 || !Object.hasOwn(params, 'arguments')) return
    switch (params.name) {
      case 'get_console': {
        const query = consoleQuery.safeParse(params.arguments)
        if (query.success) return this.readConsole(query.data.limit, query.data.level)
        return
      }
      case 'get_jsapi_log': {
        const query = jsapiQuery.safeParse(params.arguments)
        if (query.success) return this.readJsapi(query.data.limit)
        return
      }
      case 'network_log': {
        const query = networkQuery.safeParse(params.arguments)
        if (query.success) return this.readNetwork(query.data.limit, query.data.filter)
      }
    }
  }

  private readConsole(limit = 100, level?: ConsoleLevel) {
    return logResult(() => guestManager.consoleEntries(limit, level))
  }

  private readJsapi(limit = 100) {
    return logResult(() => this.jsapiLog.slice(-limit))
  }

  private readNetwork(limit = 50, filter: NetworkFilter = 'all') {
    return logResult(async () => {
      const report = await guestManager.network.read(this.deps.planClient)
      const rows = filterNetwork(report.rows, filter).slice(0, limit)
      return rows.map(
        ({
          id,
          startMs,
          origin,
          method,
          type,
          status,
          error,
          cached,
          durationMs,
          slow,
          state,
          issue
        }) => ({
          id,
          startMs,
          origin,
          method,
          type,
          status,
          error,
          cached,
          durationMs,
          slow,
          state,
          issue
        })
      )
    })
  }

  // Both transports use the same snapshots, filters and public projections.
  private async createServer() {
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
    const server = new McpServer({ name: APP_NAME.toLowerCase(), version: app.getVersion() })
    const requireGuest = (recover = false) => {
      const c = guestManager.contents
      if (!c) throw new Error('simulator webview is not attached yet')
      if (guestManager.pageLost && !recover)
        throw new Error('page renderer exited. Use reload or navigate to open a page.')
      return c
    }

    server.registerTool(
      'get_state',
      {
        title: 'Get simulator state',
        description:
          'Current URL, title, device, zoom, theme, DevTools visibility, account and MCP info.'
      },
      async () => this.readState()
    )

    server.registerTool(
      'navigate',
      {
        title: 'Navigate',
        description: 'Load a URL in the simulator (also records it in the address bar history).',
        inputSchema: {
          // Keep the published URI schema. Normalize local addresses and
          // unwrap opdev links before the SDK accepts a custom scheme as-is.
          url: z
            .string()
            .overwrite((raw) => {
              const result = inspectAddress(raw)
              return 'url' in result ? result.url : ''
            })
            .url()
        }
      },
      async ({ url }) => {
        if (url.length > MAX_URL_LENGTH) throw new Error('URL exceeds the address bar limit')
        const contents = requireGuest(true)
        if (!guestManager.canNavigate)
          throw new Error('simulator is still loading its startup page')
        const since = this.deps.settings.historyRevision
        await guestManager.navigate(contents, url, () =>
          this.deps.settings.updateHistory(url, since)
        )
        return text({ ok: true, url })
      }
    )

    server.registerTool(
      'focus_window',
      {
        title: 'Focus window',
        description:
          'Bring the Larto window to the front (screenshots of the DevTools panel need an unoccluded window).'
      },
      async () => {
        const win = getMainWindow()
        if (!win) throw new Error('main window is not available')
        if (win.isMinimized()) win.restore()
        win.show()
        app.focus({ steal: true })
        return text({ focused: win.isFocused() })
      }
    )

    server.registerTool(
      'reload',
      { title: 'Reload page', description: 'Reload the current page in the simulator.' },
      async () => {
        await guestManager.reloadPage(requireGuest(true))
        return text({ ok: true })
      }
    )

    server.registerTool(
      'list_devices',
      {
        title: 'List devices',
        description: 'Device presets available in the simulator, with their ids.'
      },
      async () => listDevices()
    )

    server.registerTool(
      'set_device',
      {
        title: 'Set device',
        description: 'Switch the simulated device (reloads the page with the matching user agent).',
        inputSchema: { deviceId: z.string() }
      },
      async ({ deviceId }) => {
        if (!guestManager.deviceProfiles.some((p) => p.device.id === deviceId))
          throw new Error('unknown device. Choose an id returned by list_devices')
        if (!guestManager.state.attached)
          throw new Error('simulator is not ready for a device switch')
        const requestId = `mcp-device-${++this.deviceRequestSequence}`
        // A second MCP caller supersedes the first command immediately. Waiting until the
        // renderer reaches its next CDP call is too late: changing the webview user agent can
        // stop the older reload, which used to let that older request report a false success.
        if (this.pendingDeviceRequest) {
          guestManager.failDeviceRequest({
            ...this.pendingDeviceRequest,
            message: 'device request was superseded'
          })
        }
        this.pendingDeviceRequest = { deviceId, requestId }
        const id = requireGuest().id
        const applied = guestManager.waitForDeviceApplied(deviceId, requestId)
        guestManager.deviceSwitch(id, requestId, 'begin')
        let ok = false
        try {
          this.deps.sendCommand({ type: 'setDevice', deviceId, requestId })
          await applied
          ok = true
          return text({ ok: true, deviceId })
        } finally {
          guestManager.deviceSwitch(id, requestId, ok ? 'applied' : 'failed')
          if (this.pendingDeviceRequest?.requestId === requestId) this.pendingDeviceRequest = null
        }
      }
    )

    server.registerTool(
      'set_zoom',
      {
        title: 'Set zoom',
        description: `Simulator zoom percentage. Allowed: ${ZOOM_LEVELS.join(', ')}.`,
        inputSchema: { zoom: z.number().int() }
      },
      async ({ zoom }) => {
        if (!ZOOM_LEVELS.includes(zoom))
          throw new Error(`zoom must be one of ${ZOOM_LEVELS.join(', ')}`)
        this.deps.settings.patch({ zoom })
        return text({ ok: true, zoom })
      }
    )

    server.registerTool(
      'set_theme',
      {
        title: 'Set appearance',
        description: 'Switch app appearance.',
        inputSchema: { mode: ThemeModeSchema }
      },
      async ({ mode }) => {
        this.deps.settings.patch({ theme: mode })
        return text({ ok: true, mode })
      }
    )

    server.registerTool(
      'toggle_devtools',
      {
        title: 'Toggle DevTools',
        description: 'Show or hide the docked Chromium DevTools panel.',
        inputSchema: { show: z.boolean().optional() }
      },
      async ({ show }) => {
        this.deps.settings.patch({ showDevTools: show ?? !this.deps.settings.get().showDevTools })
        if (show) this.deps.sendCommand({ type: 'selectDevTools' })
        return text({ ok: true })
      }
    )

    server.registerTool(
      'clear_cache',
      {
        title: 'Clear cache',
        description: 'Clear all site data of the simulator session and reload.'
      },
      async () => {
        await guestManager.clearCache(requireGuest().id, 'all')
        return text({ ok: true })
      }
    )

    server.registerTool(
      'screenshot',
      {
        title: 'Screenshot',
        description:
          'Capture a PNG of the page viewport (default), shell window without native DevTools, DevTools alone, or workspace including the visible docked DevTools. A detached inspector is a separate window.',
        inputSchema: { target: z.enum(['page', 'window', 'devtools', 'workspace']).optional() }
      },
      async ({ target }) => {
        let dock: Electron.Rectangle | null = null
        const capture = async (): Promise<Electron.NativeImage | null> => {
          if (target === 'devtools') return devToolsDock.capture()
          if (target === 'workspace') {
            const win = getMainWindow()
            const frame = win && (await captureWorkspace(win, this.deps.planClient))
            dock = frame?.dock?.rect ?? null
            return frame?.image ?? null
          }
          if (target === 'window')
            return storageAccess.captureWindow(
              async () => (await getMainWindow()?.webContents.capturePage()) ?? null
            )
          return requireGuest().capturePage()
        }
        // A freshly shown surface can briefly report "not available for capture"; retry a few frames.
        let image: Electron.NativeImage | null = null
        for (let attempt = 0; attempt < 8; attempt++) {
          try {
            image = await capture()
            if (image && !image.isEmpty()) break
          } catch (err) {
            if (attempt === 7) throw err
          }
          await new Promise((r) => setTimeout(r, 250))
        }
        if (!image || image.isEmpty()) throw new Error(`${target ?? 'page'} is not available`)
        return {
          ...(target === 'workspace' && { _meta: { 'larto/dock': dock } }),
          content: [
            {
              type: 'image' as const,
              data: image.toPNG().toString('base64'),
              mimeType: 'image/png'
            }
          ]
        }
      }
    )

    server.registerTool(
      'evaluate',
      {
        title: 'Evaluate JavaScript',
        description:
          'Run a JavaScript expression in the page (main world) and return its JSON-serialisable result.',
        inputSchema: { expression: z.string() }
      },
      async ({ expression }) => {
        const result: unknown = await requireGuest().executeJavaScript(expression, true)
        return text(result === undefined ? 'undefined' : result)
      }
    )

    server.registerTool(
      'get_dom',
      {
        title: 'Get DOM',
        description:
          'Return outerHTML of the first element matching a CSS selector (default: documentElement), truncated to maxLength.',
        inputSchema: {
          selector: z.string().optional(),
          maxLength: z.number().int().positive().max(200000).optional()
        }
      },
      async ({ selector, maxLength }) => {
        const html: string = await requireGuest().executeJavaScript(
          `(() => { const el = ${JSON.stringify(selector ?? '')} ? document.querySelector(${JSON.stringify(selector ?? '')}) : document.documentElement; return el ? el.outerHTML : ''; })()`,
          true
        )
        const limit = maxLength ?? 20000
        return text(
          html.length > limit
            ? `${html.slice(0, limit)}\n<!-- truncated ${html.length - limit} chars -->`
            : html
        )
      }
    )

    server.registerTool(
      'click',
      {
        title: 'Click element',
        description: 'Click the first element matching a CSS selector.',
        inputSchema: { selector: z.string() }
      },
      async ({ selector }) => {
        const ok: boolean = await requireGuest().executeJavaScript(
          `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.scrollIntoView({block:'center'}); el.click(); return true; })()`,
          true
        )
        if (!ok) throw new Error(`no element matches ${selector}`)
        return text({ ok: true })
      }
    )

    server.registerTool(
      'fill',
      {
        title: 'Fill input',
        description: 'Set the value of an input/textarea (dispatches input & change events).',
        inputSchema: { selector: z.string(), value: z.string() }
      },
      async ({ selector, value }) => {
        const ok: boolean = await requireGuest().executeJavaScript(
          `(() => { const el = document.querySelector(${JSON.stringify(selector)}); const prototype = el instanceof HTMLInputElement ? HTMLInputElement.prototype : el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : null;
            if (!prototype || el.matches(':disabled') || el.readOnly) return false;
            if (el instanceof HTMLInputElement && ['hidden', 'button', 'submit', 'reset', 'image', 'file', 'checkbox', 'radio'].includes(el.type)) return false;
            const requested = ${JSON.stringify(value)};
            const probe = el.cloneNode(false);
            probe.value = requested;
            if (probe.value !== requested && !(el instanceof HTMLTextAreaElement && probe.value === requested.replace(/\\r\\n?/g, '\\n'))) return false;
            el.focus();
            Object.getOwnPropertyDescriptor(prototype, 'value').set.call(el, probe.value);
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            return true; })()`,
          true
        )
        if (!ok) throw new Error(`input cannot accept the requested value: ${selector}`)
        return text({ ok: true })
      }
    )

    server.registerTool(
      'get_console',
      {
        title: 'Get console logs',
        description: 'Recent console messages from the page.',
        inputSchema: consoleQuery.partial({ limit: true }).shape
      },
      async ({ limit, level }) => this.readConsole(limit, level)
    )

    server.registerTool(
      'clear_console',
      { title: 'Clear console buffer', description: 'Discard buffered console messages.' },
      async () => {
        guestManager.clearConsole()
        return text({ ok: true })
      }
    )

    server.registerTool(
      'get_jsapi_log',
      {
        title: 'Get JSAPI log',
        description:
          'Recent Feishu JSAPI calls made by the page and how the simulator answered them.',
        inputSchema: jsapiQuery.partial().shape
      },
      async ({ limit }) => this.readJsapi(limit)
    )

    server.registerTool(
      'network_log',
      {
        title: 'Inspect page requests',
        description:
          'Recent HTTP(S) requests from the simulator, newest first. Returns request IDs, origins, timing and failures without paths, query strings, headers or bodies. Slow means at least 1000 ms. Filters apply before the limit.',
        inputSchema: networkQuery.partial().shape
      },
      async ({ filter, limit }) => this.readNetwork(limit, filter)
    )
    return server
  }
}
