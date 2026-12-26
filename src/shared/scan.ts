export const scanKinds = ['qrCode', 'barCode', 'datamatrix', 'pdf417'] as const
export type ScanKind = (typeof scanKinds)[number]
export interface ScanOptions {
  kinds: ScanKind[]
  manual: boolean
}
export interface ScanCode {
  kind: ScanKind
  text: string
}
export interface ScanFrame {
  width: number
  height: number
  pixels: Uint8Array
  kinds: ScanKind[]
}
export const SCAN_EDGE = 1280
export const SCAN_LIMIT = 8192

export const SCAN_METHODS = new Set(['scanCode', 'biz.util.scan'])

export function isScanMethod(name: string) {
  return SCAN_METHODS.has(name)
}

function supported(value: unknown): value is ScanKind {
  return scanKinds.some((k) => k === value)
}

export function scanOptions(name: string, params: Record<string, unknown>): ScanOptions | null {
  const legacy = name === 'biz.util.scan'
  if (
    !isScanMethod(name) ||
    (params.barCodeInput !== undefined && typeof params.barCodeInput !== 'boolean')
  )
    return null
  const types = legacy
    ? typeof params.type === 'string'
      ? [params.type]
      : params.type
    : params.scanType === undefined
      ? scanKinds
      : params.scanType
  if (!Array.isArray(types) || !types.length || types.length > 32 || !types.every(supported))
    return null
  if (legacy && types.some((k) => k !== 'qrCode' && k !== 'barCode')) return null
  const kinds = [...new Set(types)]
  return { kinds, manual: params.barCodeInput === true && kinds.includes('barCode') }
}

export function validFrame(f: ScanFrame): boolean {
  return (
    !!f &&
    [f.width, f.height].every((n) => Number.isInteger(n) && n >= 8 && n <= SCAN_EDGE) &&
    f.pixels instanceof Uint8Array &&
    f.pixels.length === f.width * f.height &&
    Array.isArray(f.kinds) &&
    f.kinds.length > 0 &&
    f.kinds.length <= 4 &&
    f.kinds.every(supported) &&
    new Set(f.kinds).size === f.kinds.length
  )
}

export function validCode(code: unknown, kinds: ScanKind[]): code is ScanCode {
  if (!code || typeof code !== 'object' || !('kind' in code) || !('text' in code)) return false
  return (
    supported(code.kind) &&
    kinds.includes(code.kind) &&
    typeof code.text === 'string' &&
    code.text.length > 0 &&
    code.text.length <= SCAN_LIMIT
  )
}
