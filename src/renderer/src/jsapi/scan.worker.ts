import {
  BarcodeFormat as Format,
  BinaryBitmap,
  DecodeHintType,
  HybridBinarizer,
  MultiFormatReader,
  QRCodeReader,
  RGBLuminanceSource
} from '@zxing/library'
import { type ScanKind, type ScanFrame, type ScanCode, validFrame, validCode } from '@shared/scan'

const formats: Record<ScanKind, Format[]> = {
  qrCode: [Format.QR_CODE],
  barCode: [
    Format.CODABAR,
    Format.CODE_39,
    Format.CODE_93,
    Format.CODE_128,
    Format.EAN_8,
    Format.EAN_13,
    Format.ITF,
    Format.UPC_A,
    Format.UPC_E
  ],
  datamatrix: [Format.DATA_MATRIX],
  pdf417: [Format.PDF_417]
}

// Loaded only when the native decoder was unavailable or found no supported symbol.
function decode(frame: ScanFrame): ScanCode | null {
  if (!validFrame(frame)) return null
  const { width, height, kinds, pixels } = frame
  const hints = new Map()
  hints.set(
    DecodeHintType.POSSIBLE_FORMATS,
    kinds.flatMap((kind) => formats[kind])
  )
  hints.set(DecodeHintType.TRY_HARDER, true)
  const source = new RGBLuminanceSource(new Uint8ClampedArray(pixels), width, height)
  const bitmap = new BinaryBitmap(new HybridBinarizer(source))
  let result
  try {
    result = new MultiFormatReader().decode(bitmap, hints)
  } catch {
    // Dense square exports can fool the perspective detector. Sample the
    // original grid directly only when the page actually requested QR.
    if (width !== height || !kinds.includes('qrCode')) return null
    result = new QRCodeReader().decode(bitmap, new Map([[DecodeHintType.PURE_BARCODE, true]]))
  }
  const kind = kinds.find((k) => formats[k].includes(result.getBarcodeFormat()))
  const code = { kind, text: result.getText() }
  return validCode(code, kinds) ? code : null
}

self.onmessage = (event: MessageEvent<ScanFrame>) => {
  try {
    self.postMessage(decode(event.data))
  } catch {
    self.postMessage(null)
  }
}
