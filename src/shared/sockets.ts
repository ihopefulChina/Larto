export interface SocketConnection {
  id: number
  address: string
  state: 'connecting' | 'open' | 'closed' | 'error' | 'ended'
  status?: number
  handshakeMs?: number
  dropped: number
}

export interface SocketMessage {
  id: number
  connection: number
  sent: boolean
  opcode: number
  bytes: number
  offsetMs: number
  preview: boolean
}

export interface SocketStream {
  sent: number
  received: number
  sentBytes: number
  receivedBytes: number
  longestGapMs: number | null
}

export const socketKinds = ['all', 'text', 'binary', 'control'] as const
export const socketDirections = ['all', 'sent', 'received'] as const
export const SOCKET_QUERY_LIMIT = 128
export interface SocketFilter {
  direction: (typeof socketDirections)[number]
  kind: (typeof socketKinds)[number]
  minBytes: number
  text: string
}

export const emptySocketFilter: SocketFilter = {
  direction: 'all',
  kind: 'all',
  minBytes: 0,
  text: ''
}

// Match literal text, including punctuation and JSON fragments. Keep UTF-16
// indices aligned with the preview even when case mapping changes length.
export function socketPattern(text: string) {
  return new RegExp('(' + text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'iu')
}

export interface SocketAnalysis {
  selection?: { rows: number[]; bytes: number }[]

  streams: SocketStream[]
  gapsMs: (number | null)[]
}

export interface SocketSnapshot extends SocketAnalysis {
  revision: number
  recording: boolean
  text: boolean
  clipped: number
  interrupted: boolean
  omitted: number
  connections: SocketConnection[]
  frames: SocketMessage[]
  source: 'Rust' | 'TypeScript'
}

export interface SocketPreview {
  text: string
  clipped: boolean
}
