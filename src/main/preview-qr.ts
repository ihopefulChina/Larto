import { nativeImage } from 'electron'
import QRCode from 'qrcode'
import { finderRisk, localSymbol } from './preview-qr-mask'
import type { RustSidecarClient } from './rust-sidecar'
import type { PreviewQrResult } from '@shared/ipc'

type Client = Pick<RustSidecarClient, 'request'>
type Raster = Pick<PreviewQrResult, 'dataUrl' | 'error' | 'modules' | 'qrSource'>
type SymbolGrid = { size: number; mask: number; modules: string }

function byteInput(schema: string): QRCode.QRCodeSegment[] {
  return [{ mode: 'byte', data: Buffer.from(schema) }]
}

async function localPreview(schema: string) {
  const symbol = await localSymbol(schema)
  // Only try another segmentation if none of the eight mixed-mode masks
  // avoided extra finders. Keep the original module pitch or improve it.
  const risk = schema.length <= 2331 ? finderRisk(symbol.modules) : 0
  if (risk && symbol.segments.length > 1) {
    const bytes = byteInput(schema)
    const alt = await localSymbol(bytes)
    const pitch = (code: QRCode.QRCode) =>
      schema.length <= 144 ? Math.floor(240 / (code.modules.size + 8)) : 6
    if (pitch(alt) >= pitch(symbol) && finderRisk(alt.modules) < risk)
      return { input: bytes, symbol: alt }
  }
  return { input: schema, symbol }
}

// Verify the returned mask against the approved link before considering it.
// A stale or malformed grid must never redirect the phone.
export async function previewSymbol(schema: string, client?: Client) {
  if (client && schema.length <= 2331) {
    try {
      const { size, mask, modules } = await client.request<SymbolGrid>('preview.qr', { schema })
      if (
        Number.isInteger(size) &&
        size >= 21 &&
        size <= 177 &&
        (size - 17) % 4 === 0 &&
        Number.isInteger(mask) &&
        mask >= 0 &&
        mask <= 7 &&
        typeof modules === 'string' &&
        modules.length === Math.ceil((size * size) / 3) * 4
      ) {
        const data = Buffer.from(modules, 'base64')
        const input = byteInput(schema)
        const symbol = QRCode.create(input, {
          errorCorrectionLevel: 'M',
          maskPattern: mask as QRCode.QRCodeMaskPattern
        })
        if (symbol.modules.size === size && data.equals(symbol.modules.data)) {
          // Compare like-for-like with the native byte encoding. If an old
          // sidecar picked a more ambiguous mask, keep the same data segments.
          const risk = finderRisk(symbol.modules)
          if (risk) {
            const local = await localSymbol(input, symbol)
            if (finderRisk(local.modules) < risk)
              return {
                size,
                data: local.modules.data,
                input,
                mask: local.maskPattern,
                source: 'TypeScript' as const
              }
          }
          return { size, data, input, mask: symbol.maskPattern, source: 'Rust' as const }
        }
      }
    } catch {
      // Older versions may still generate the deep link.
    }
  }
  // Numeric and alphanumeric runs can fit even beyond the byte-mode limit.
  const { input, symbol } = await localPreview(schema)
  const { size, data } = symbol.modules
  return { size, data, input, mask: symbol.maskPattern, source: 'TypeScript' as const }
}

// Draw whole modules with a four-module quiet zone. All pixels are opaque
// monochrome so the bitmap is independent of BGRA/RGBA channel order.
function render(size: number, data: Uint8Array) {
  const black = Buffer.from([0, 0, 0, 255])
  const scale = 6
  const width = (size + 8) * scale
  const stride = width * 4
  const pixels = Buffer.alloc(width * stride, 255)
  for (let y = 0; y < size; y++) {
    const row = (y + 4) * scale * stride
    for (let x = 0; x < size; x++) {
      if (!data[y * size + x]) continue
      const start = row + (x + 4) * scale * 4
      pixels.fill(black, start, start + scale * 4)
    }
    for (let offset = 1; offset < scale; offset++)
      pixels.copy(pixels, row + offset * stride, row, row + stride)
  }
  return nativeImage.createFromBitmap(pixels, { width, height: width }).toDataURL()
}

export async function renderPreviewQr(schema: string, client?: Client): Promise<Raster> {
  // Never feed an arbitrarily long history.replaceState URL into the segmenter.
  if (schema.length > 5596) return { dataUrl: '', error: 'capacity' }
  let symbol
  try {
    symbol = await previewSymbol(schema, client)
  } catch {
    return { dataUrl: '', error: 'capacity' }
  }
  const { size, data, source } = symbol
  if (schema.length <= 144) {
    // A fixed two-cell margin stretches modules across fractional pixels.
    // Keep the 240px canvas, center whole cells and reserve at least four
    // cells on every edge. Reuse the checked mask and encoding mode.
    const width = 240
    const scale = Math.floor(width / (size + 8))
    const margin = (width / scale - size) / 2
    const dataUrl = await QRCode.toDataURL(symbol.input, {
      width,
      margin,
      errorCorrectionLevel: 'M',
      maskPattern: symbol.mask
    })
    return { dataUrl, qrSource: source }
  }
  return { dataUrl: render(size, data), modules: size, qrSource: source }
}
