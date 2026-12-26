import { SCAN_EDGE, type ScanKind, type ScanFrame, type ScanCode, validCode } from '@shared/scan'
import { invoke } from '@/lib/bridge'

export const MAX_SCAN_FILE = 12 * 1024 * 1024

// Get intrinsic dimensions before allocating a full-resolution bitmap. Use a
// detached image and a local data URL so the shell's CSP needs no blob exception.
async function loadRaster(file: File): Promise<HTMLImageElement> {
  const source = new Image()
  source.decoding = 'async'
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    const failed = () => reject(new Error('image'))
    reader.onerror = failed
    reader.onload = () => {
      source.src = String(reader.result)
    }
    source.onerror = failed
    source.onload = () => {
      const { naturalWidth: w, naturalHeight: h } = source
      if (!w || !h || w > 16384 || h > 16384 || w * h > 32_000_000) return failed()
      resolve(source)
    }
    reader.readAsDataURL(file)
  })
}

export async function scanFrame(file: File, kinds: ScanKind[]): Promise<ScanFrame> {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type) || !file.size || file.size > MAX_SCAN_FILE)
    throw new Error('file')
  const bitmap = await loadRaster(file)
  try {
    const ratio = Math.min(1, SCAN_EDGE / Math.max(bitmap.naturalWidth, bitmap.naturalHeight))
    const canvas = document.createElement('canvas')
    const width = Math.round(bitmap.naturalWidth * ratio)
    const height = Math.round(bitmap.naturalHeight * ratio)
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d', { alpha: false })
    if (!ctx || width < 8 || height < 8) throw new Error('size')
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, width, height)
    ctx.drawImage(bitmap, 0, 0, width, height)
    const { data } = ctx.getImageData(0, 0, width, height)
    const pixels = new Uint8Array(width * height)
    for (let i = 0, j = 0; i < pixels.length; i++, j += 4) {
      pixels[i] = (data[j]! + data[j + 1]! * 2 + data[j + 2]!) >> 2
    }
    return { width, height, pixels, kinds }
  } finally {
    bitmap.removeAttribute('src')
  }
}

function fallback(frame: ScanFrame, signal: AbortSignal): Promise<ScanCode | null> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./scan.worker.ts', import.meta.url), { type: 'module' })
    const done = (code: ScanCode | null, failed = false) => {
      clearTimeout(timeout)
      signal.removeEventListener('abort', cancel)
      worker.terminate()
      if (failed) reject(new Error('decode'))
      else resolve(code)
    }
    const cancel = () => done(null)
    const timeout = setTimeout(() => done(null, true), 5000)
    signal.addEventListener('abort', cancel, { once: true })
    worker.onmessage = ({ data }) => done(validCode(data, frame.kinds) ? data : null)
    worker.onerror = () => done(null, true)
    worker.postMessage(frame, [frame.pixels.buffer])
  })
}

export async function readScan(
  guestId: number,
  documentId: string,
  frame: ScanFrame,
  signal: AbortSignal
) {
  if (signal.aborted) return null
  const code = await invoke('scan:decode', guestId, documentId, frame).catch(() => null)
  if (signal.aborted) return null
  if (validCode(code, frame.kinds)) return { ...code, source: 'Rust' }
  const local = await fallback(frame, signal)
  return local ? { ...local, source: 'TypeScript' } : null
}
