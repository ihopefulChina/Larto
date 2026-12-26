/** previewImage data never enters the route table, diagnostics or MCP. */
export const IMAGE_LIMIT = 16 * 1024 * 1024
export const IMAGE_TIMEOUT = 15000

export interface ImagePreview {
  id: string
  urls: string[]
  current: number
  header: Record<string, string>
  allowSave: boolean
  documentId: string
}

export type PreviewContent =
  | { status: 'ready'; src: string; source: 'Rust' | 'TypeScript' }
  | { status: 'failed' | 'unsupported' | 'large' }
export type PreviewSave = 'saved' | 'cancelled' | 'failed'

export interface GuestImageRequest {
  kind: 'readImage'
  id: string
  documentId: string
  url: string
  header: Record<string, string>
}
export interface GuestImageResult {
  kind: 'imageBytes'
  id: string
  body: Uint8Array | 'large' | 'failed'
}

const forbidden =
  /^(?:proxy-|sec-|access-control-request-|(?:cookie2?|host|origin|referer|referrer|user-agent|connection|content-length|transfer-encoding|upgrade|via|trailer|te|expect|keep-alive|accept-encoding|set-cookie|x-http-method(?:-override)?|x-method-override|__proto__|constructor|prototype)$)/i
export function imageHeaders(value: unknown): Record<string, string> | null {
  if (value === undefined) return {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const entries = Object.entries(value)
  if (entries.length > 64) return null
  const headers: Record<string, string> = {}
  let size = 0
  for (const [name, v] of entries) {
    const key = name.toLowerCase()
    if (
      typeof v !== 'string' ||
      !/^[a-zA-Z0-9_-]+$/.test(name) ||
      forbidden.test(key) ||
      !/^[\x20-\x7E]*$/.test(v) ||
      Object.hasOwn(headers, key)
    )
      return null
    size += key.length + v.length
    if (size > 8192) return null
    headers[key] = v
  }
  return headers
}

export function imageUrl(input: string, base: string): string | null {
  if (!input.trim() || input.length > 2 * IMAGE_LIMIT) return null
  // Never normalize a virtual path through URL (which resolves dot segments).
  if (/^ttfile:\/\/(?:user|temp)\/(?!\.{1,2}$)[^/\\?#%\x00-\x1f\x7f]+$/.test(input)) return input
  try {
    const url = new URL(input, base)
    if (url.username || url.password) return null
    switch (url.protocol) {
      case 'https:':
      case 'http:':
      case 'blob:':
      case 'native-resource:':
        return url.href
      case 'data:':
        return /^data:image\/(?:png|jpe?g|gif|webp|bmp);base64,/i.test(url.href) ? url.href : null
      default:
        return null
    }
  } catch {
    return null
  }
}

/** Bound decoded bytes as well as Content-Length (which may be missing or compressed). */
export async function readImageBody(response: Response): Promise<GuestImageResult['body']> {
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    return 'failed'
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    if (Number(response.headers.get('content-length')) > IMAGE_LIMIT) return 'large'
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > IMAGE_LIMIT) return 'large'
      chunks.push(value)
    }
    const bytes = new Uint8Array(length)
    let offset = 0
    for (const chunk of chunks) {
      bytes.set(chunk, offset)
      offset += chunk.byteLength
    }
    return bytes
  } finally {
    await reader.cancel().catch(() => {})
  }
}
