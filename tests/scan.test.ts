import { describe, expect, it } from 'vitest'
import QRCode from 'qrcode'
import { scanKinds, scanOptions, validCode, validFrame, type ScanFrame } from '@shared/scan'
import { jsapiLogEntry } from '@shared/jsapi'
import { decodeScan } from '../src/main/scan'

describe('H5 scanner', () => {
  it('honors modern and legacy type restrictions and manual barcode input', () => {
    expect(scanOptions('scanCode', {})).toEqual({ kinds: scanKinds, manual: false })
    expect(scanOptions('scanCode', { scanType: ['qrCode', 'qrCode'], barCodeInput: true })).toEqual(
      { kinds: ['qrCode'], manual: false }
    )
    expect(
      scanOptions('scanCode', { scanType: ['pdf417', 'barCode'], barCodeInput: true })
    ).toEqual({ kinds: ['pdf417', 'barCode'], manual: true })
    expect(scanOptions('biz.util.scan', { type: 'barCode', barCodeInput: true })).toEqual({
      kinds: ['barCode'],
      manual: true
    })
    expect(scanOptions('biz.util.scan', { type: ['qrCode'] })).toEqual({
      kinds: ['qrCode'],
      manual: false
    })
    for (const params of [
      { scanType: [] },
      { scanType: 'qrCode' },
      { scanType: ['qrCode', 'unknown'] },
      { scanType: ['__proto__'] },
      { scanType: null },
      { barCodeInput: 1 }
    ]) {
      expect(scanOptions('scanCode', params)).toBeNull()
    }
    for (const type of [undefined, 'pdf417', [], ['datamatrix']])
      expect(scanOptions('biz.util.scan', { type })).toBeNull()
  })

  it('rejects malformed frames and unrelated decoded symbols', () => {
    const frame: ScanFrame = { width: 8, height: 8, kinds: ['qrCode'], pixels: new Uint8Array(64) }
    expect(validFrame(frame)).toBe(true)
    for (const patch of [
      { width: 0 },
      { height: 1281 },
      { height: 8.1 },
      { kinds: ['other'] },
      { kinds: ['qrCode', 'qrCode'] },
      { pixels: new Uint8Array(63) },
      { pixels: ['url'] }
    ]) {
      expect(validFrame({ ...frame, ...patch } as ScanFrame)).toBe(false)
    }
    for (const code of [
      null,
      { kind: 'barCode', text: 'wrong' },
      { kind: 'qrCode', text: '' },
      { kind: 'qrCode', text: 'x'.repeat(8193) }
    ]) {
      expect(validCode(code, frame.kinds)).toBe(false)
    }
  })

  it.each(['scanCode', 'biz.util.scan'])(
    'keeps %s metadata but drops the actual scanned text',
    (method) => {
      for (const handler of ['shell', 'mock'] as const) {
        const entry = {
          method,
          handler,
          ts: 3,
          params: { raw: 'private' },
          result: { result: 'private' },
          ok: true
        }
        expect(jsapiLogEntry(jsapiLogEntry(entry))).toEqual({ ...entry, params: {}, result: {} })
      }
    }
  )
  if (process.env.LARTO_TEST_SIDECAR) {
    it('decodes a real UTF-8 symbol and refuses it in barcode-only mode', async () => {
      const value = 'Larto-扫码-01'
      const qr = QRCode.create(value).modules
      const width = (qr.size + 8) * 5
      const pixels = new Uint8Array(width * width).fill(255)
      for (let y = 20; y < width - 20; y++)
        for (let x = 20; x < width - 20; x++) {
          if (qr.get(Math.floor(y / 5) - 4, Math.floor(x / 5) - 4)) pixels[y * width + x] = 0
        }
      const data = { width, height: width, pixels }
      expect(
        await decodeScan({ ...data, kinds: ['qrCode'] }, process.env.LARTO_TEST_SIDECAR)
      ).toEqual({
        text: value,
        kind: 'qrCode'
      })
      expect(
        await decodeScan({ ...data, kinds: ['barCode'] }, process.env.LARTO_TEST_SIDECAR)
      ).toBeNull()
    })
  }
})
