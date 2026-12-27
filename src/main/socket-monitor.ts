import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { socketPattern, socketKinds, socketDirections, SOCKET_QUERY_LIMIT } from '@shared/sockets'
import type { Debugger } from 'electron'
import type {
  SocketAnalysis,
  SocketConnection,
  SocketMessage,
  SocketPreview,
  SocketSnapshot
} from '@shared/sockets'
import { copyDiagnosticText } from './diagnostic-text'
import { isPrivateDiagnosticHost } from './network-log'
import type { RustSidecarClient } from './rust-sidecar'

type Client = Pick<RustSidecarClient, 'request'>
const MAX_CONNECTIONS = 32
const MAX_MESSAGES = 300
const MAX_TEXT = 2048
type Sample = Pick<SocketMessage, 'sent' | 'bytes' | 'offsetMs'> & { slot: number }

const filterSchema = z.strictObject({
  direction: z.enum(socketDirections),
  kind: z.enum(socketKinds),
  minBytes: z.int().min(0).max(0xffff_ffff),
  text: z.string().max(SOCKET_QUERY_LIMIT)
})

function anonymousFilter(
  input: unknown,
  frames: SocketMessage[],
  previews: Map<number, SocketPreview>
) {
  if (input === undefined) return
  const { direction, kind, minBytes, text } = filterSchema.parse(input)
  if (!text && kind === 'all' && direction === 'all' && !minBytes) return
  const pattern = text ? socketPattern(text) : undefined
  return {
    direction,
    kind,
    minBytes,
    opcodes: frames.map((f) => f.opcode),
    eligible: frames.map((f) => !pattern || (f.preview && pattern.test(previews.get(f.id)!.text)))
  }
}

type Filter = ReturnType<typeof anonymousFilter>
function analyze(count: number, samples: Sample[], filter: Filter): SocketAnalysis {
  const streams = Array.from({ length: count }, () => ({
    sent: 0,
    received: 0,
    sentBytes: 0,
    receivedBytes: 0,
    longestGapMs: null as number | null
  }))
  const last = new Map<number, number>()
  const gapsMs = samples.map(({ slot, sent, bytes, offsetMs }) => {
    const stream = streams[slot]!
    if (sent) {
      stream.sent++
      stream.sentBytes += bytes
    } else {
      stream.received++
      stream.receivedBytes += bytes
    }
    const previous = last.get(slot)
    last.set(slot, offsetMs)
    if (previous === undefined) return null
    const gap = offsetMs - previous
    stream.longestGapMs = Math.max(stream.longestGapMs ?? 0, gap)
    return gap
  })
  if (!filter) return { streams, gapsMs }
  const selection = streams.map(() => ({ rows: [] as number[], bytes: 0 }))
  samples.forEach(({ slot, sent, bytes }, index) => {
    const opcode = filter.opcodes[index]!
    if (!filter.eligible[index] || bytes < filter.minBytes) return
    if (filter.direction !== 'all' && sent !== (filter.direction === 'sent')) return
    if (
      (filter.kind === 'text' && opcode !== 1) ||
      (filter.kind === 'binary' && opcode !== 2) ||
      (filter.kind === 'control' && opcode < 8)
    )
      return
    selection[slot]!.rows.push(index)
    selection[slot]!.bytes += bytes
  })
  return { streams, gapsMs, selection }
}

async function stats(connections: number, frames: Sample[], filter: Filter, client?: Client) {
  const local = analyze(connections, frames, filter)
  if (client && frames.length) {
    try {
      const native = await client.request<SocketAnalysis>('network.sockets', {
        connections,
        ...(filter && { filter }),
        frames
      })
      if (isDeepStrictEqual(native, local)) return { ...native, source: 'Rust' as const }
    } catch {
      // Old sidecars and timeouts must not break a recording.
    }
  }
  return { ...local, source: 'TypeScript' as const }
}

interface LiveConnection {
  row: SocketConnection
  start?: number
  last: number
}

type Params = {
  sessionId?: string
  requestId?: string
  timestamp?: number
  url?: string
  response?: { status?: number; opcode?: number; payloadData?: string }
  errorMessage?: string
}

function publicOrigin(raw: string) {
  const url = URL.parse(raw)
  if (!url || !/^https?:$/.test(url.protocol) || isPrivateDiagnosticHost(url)) return
  return copyDiagnosticText(url.origin)
}

// Network emulation can disable its own Network domain. Use a dedicated
// flattened session on the same target and never issue commands on the page.
export class SocketMonitor {
  private revision = 0
  private epoch = 0
  private sequence = 0
  private origin?: string
  private release?: () => void
  private text = false
  private interrupted = false
  private omitted = 0
  private connections: SocketConnection[] = []
  private frames: SocketMessage[] = []
  private live = new Map<string, LiveConnection>()
  private previews = new Map<number, SocketPreview>()

  constructor(private changed: (recording: boolean) => void) {}

  get recording() {
    return !!this.release
  }

  async start(
    dbg: Debugger,
    page: string,
    text: boolean,
    current: () => boolean,
    afterAttach?: (targetId: string, valid: () => boolean) => Promise<void>
  ): Promise<boolean> {
    const origin = publicOrigin(page)
    if (!origin || this.recording || !current() || !dbg.isAttached()) return false
    const epoch = ++this.epoch
    let child: string | undefined
    let timeout: NodeJS.Timeout
    let cancelled = false
    const valid = () => !cancelled && epoch === this.epoch && current() && dbg.isAttached()
    const detach = () => {
      if (!child) return
      const sessionId = child
      child = undefined
      void dbg.sendCommand('Target.detachFromTarget', { sessionId }).catch(() => {})
    }
    const disconnected = (method: string, params: Params) =>
      method === 'Target.detachedFromTarget' && child && params.sessionId === child
    const message = (_event: unknown, method: string, params: Params, sid?: string) => {
      if (disconnected(method, params)) {
        child = undefined
        if (this.release === release) this.stop(true)
        else cancelled = true
      } else if (
        this.release === release &&
        sid === child &&
        method.startsWith('Network.webSocket')
      ) {
        this.observe(method, params)
      }
    }
    const release = () => {
      dbg.off('message', message)
      detach()
    }
    const attach = async () => {
      const { targetInfo } = await dbg.sendCommand('Target.getTargetInfo')
      if (!valid() || !targetInfo?.targetId) return false
      const { sessionId } = await dbg.sendCommand('Target.attachToTarget', {
        targetId: targetInfo.targetId,
        flatten: true
      })
      if (typeof sessionId !== 'string' || !sessionId) return false
      child = sessionId
      // The deadline may have elapsed while Electron was attaching.
      if (!valid()) {
        detach()
        return false
      }
      dbg.on('message', message)
      if (afterAttach) await afterAttach(targetInfo.targetId, valid)
      if (!valid()) return false
      await dbg.sendCommand(
        'Network.enable',
        { maxPostDataSize: 0, maxTotalBufferSize: 0, maxResourceBufferSize: 0 },
        sessionId
      )
      return valid()
    }
    const expired = new Promise<false>((resolve) => {
      timeout = setTimeout(() => resolve(false), 5000)
    })
    try {
      if (!(await Promise.race([attach(), expired])) || !valid()) return false
      this.reset()
      this.origin = origin
      this.text = text
      this.release = release
      this.changed(true)
      return true
    } catch {
      return false
    } finally {
      clearTimeout(timeout!)
      if (this.release !== release) {
        cancelled = true
        release()
      }
    }
  }

  private retire() {
    for (const { row } of this.live.values()) {
      if (row.state !== 'error') row.state = 'ended'
    }
    this.live.clear()
    this.revision++
  }

  navigate(page: string) {
    if (!this.origin) return
    if (publicOrigin(page) !== this.origin) this.clear()
    else if (this.recording) this.retire()
  }

  stop(interrupted = false) {
    this.epoch++
    if (!this.release) return
    const release = this.release
    this.release = undefined
    this.interrupted = interrupted
    this.retire()
    release()
    this.changed(false)
  }

  private reset() {
    this.origin = undefined
    this.text = false
    this.interrupted = false
    this.omitted = 0
    this.live.clear()
    this.connections = []
    this.frames = []
    this.previews.clear()
    this.revision++
  }

  clear() {
    const notify = !!this.origin && !this.recording
    this.stop()
    this.reset()
    if (notify) this.changed(false)
  }

  private create(key: string, raw: string) {
    const previous = this.live.get(key)
    if (previous) {
      previous.row.state = 'ended'
      this.live.delete(key)
      this.revision++
    }
    const url = URL.parse(raw)
    if (!url || !/^wss?:$/.test(url.protocol) || isPrivateDiagnosticHost(url)) return
    if (this.connections.length >= MAX_CONNECTIONS) {
      const victim =
        this.connections.find((c) => c.state !== 'open' && c.state !== 'connecting') ??
        this.connections[0]!
      this.connections.splice(this.connections.indexOf(victim), 1)
      for (const [id, { row }] of this.live) if (row === victim) this.live.delete(id)
      this.frames = this.frames.filter((frame) => {
        if (frame.connection !== victim.id) return true
        this.previews.delete(frame.id)
        return false
      })
      this.omitted++
    }
    const address = copyDiagnosticText(
      url.origin + url.pathname.slice(0, 512) + (url.pathname.length > 512 ? '…' : '')
    )
    const row: SocketConnection = { id: ++this.sequence, address, state: 'connecting', dropped: 0 }
    this.connections.push(row)
    this.live.set(key, { row, last: 0 })
    this.revision++
  }

  private observe(method: string, params: Params) {
    const key = params.requestId
    if (!key || typeof key !== 'string' || key.length > 128) return
    if (method === 'Network.webSocketCreated') {
      if (typeof params.url === 'string') this.create(key, params.url)
      return
    }
    // No late frame, handshake or close may recreate an evicted connection.
    const live = this.live.get(key)
    if (!live) return
    const { row } = live
    const ts = params.timestamp
    const ms = typeof ts === 'number' ? ts * 1000 : NaN
    const timed = ms >= 0 && Number.isSafeInteger(Math.round(ms))
    if (timed) live.start ??= ms
    const offsetMs = timed ? Math.max(live.last, Math.round(ms - live.start!)) : live.last
    const response = params.response
    switch (method) {
      case 'Network.webSocketWillSendHandshakeRequest':
        return
      case 'Network.webSocketHandshakeResponseReceived': {
        const code = response?.status
        if (typeof code === 'number' && Number.isInteger(code) && code >= 100 && code <= 599)
          row.status = code
        row.state = code === 101 || code === 200 ? 'open' : 'error'
        if (timed) row.handshakeMs = offsetMs
        break
      }
      case 'Network.webSocketClosed':
        if (row.state !== 'error') row.state = 'closed'
        this.live.delete(key)
        break
      case 'Network.webSocketFrameError': {
        row.state = 'error'
        // Chromium reports failed upgrades via a free-form error instead of a
        // handshake response. Keep only a recognized HTTP status.
        const code = /Unexpected response code: ([1-5]\d\d)\b/.exec(params.errorMessage ?? '')
        if (code) row.status = Number(code[1])
        break
      }
      case 'Network.webSocketFrameSent':
      case 'Network.webSocketFrameReceived': {
        const opcode = response?.opcode
        const payload = response?.payloadData
        if (
          typeof opcode !== 'number' ||
          !Number.isInteger(opcode) ||
          opcode < 0 ||
          opcode > 15 ||
          typeof payload !== 'string'
        )
          return
        if (row.state === 'connecting') row.state = 'open'
        live.last = offsetMs
        const id = ++this.sequence
        const preview = this.text && opcode === 1
        if (preview) {
          const clipped = payload.length > MAX_TEXT
          const text = clipped
            ? payload.slice(0, MAX_TEXT).replace(/[\uD800-\uDBFF]$/, '')
            : payload
          this.previews.set(id, { text: copyDiagnosticText(text), clipped })
        }
        this.frames.push({
          id,
          connection: row.id,
          sent: method === 'Network.webSocketFrameSent',
          offsetMs,
          opcode,
          bytes: Buffer.byteLength(payload, opcode === 1 ? 'utf8' : 'base64'),
          preview
        })
        if (this.frames.length > MAX_MESSAGES) {
          const removed = this.frames.shift()!
          this.previews.delete(removed.id)
          this.connections.find((c) => c.id === removed.connection)!.dropped++
        }
        break
      }
      default:
        return
    }
    this.revision++
  }

  preview(id: number) {
    return this.previews.get(id) ?? null
  }

  async read(since?: number, client?: Client, input?: unknown): Promise<SocketSnapshot | null> {
    const { revision, epoch, text, interrupted, omitted, recording } = this
    if (since === revision) return null
    const connections = this.connections.map((row) => ({ ...row }))
    const frames = this.frames.slice()
    const filter = anonymousFilter(input, frames, this.previews)
    const clipped = filter ? frames.filter((f) => this.previews.get(f.id)?.clipped).length : 0
    const slots = new Map(connections.map((row, i) => [row.id, i]))
    const data = await stats(
      connections.length,
      frames.map(({ connection, sent, bytes, offsetMs }) => ({
        slot: slots.get(connection)!,
        sent,
        bytes,
        offsetMs
      })),
      filter,
      client
    )
    if (this.epoch !== epoch) return null
    return {
      revision,
      recording,
      text,
      clipped,
      interrupted,
      omitted,
      connections,
      frames,
      ...data
    }
  }
}
