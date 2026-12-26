import { setImmediate } from 'node:timers/promises'
import QRCode from 'qrcode'
import penalty from 'qrcode/lib/core/mask-pattern.js'

type Stripe = { line: number; start: number; end: number; width: number }

// See larto-core/preview/qr_mask.rs. Mark dark/light/dark/light/dark
// stripes whose run lengths are close to a finder's 1:1:3:1:1 proportions.
function stripes({ size, data }: QRCode.BitMatrix, vertical: boolean) {
  const found: Stripe[] = []
  for (let line = 0; line < size; line++) {
    const runs = [0, 0, 0, 0, 0] as [number, number, number, number, number]
    let black = false
    for (let i = 0; i <= size; i++) {
      const next = i < size && !!data[vertical ? i * size + line : line * size + i]
      if (next !== black) {
        if (black && runs[0]) {
          const [a, b, c, d, e] = runs
          const width = a + b + c + d + e
          if (
            14 * Math.min(a, b, d, e) > width &&
            14 * Math.max(a, b, d, e) < 3 * width &&
            3 * width < 14 * c &&
            14 * c < 9 * width
          ) {
            const end = i - e - d
            found.push({ line, start: end - c, end, width })
          }
        }
        runs[0] = runs[1]
        runs[1] = runs[2]
        runs[2] = runs[3]
        runs[3] = runs[4]
        runs[4] = 0
        black = next
      }
      runs[4]++
    }
  }
  return found
}

function center(s: Stripe, reverse: boolean) {
  return Math.floor((s.start + s.end - Number(reverse)) / 2)
}

// The two perpendicular runs must agree in width and the refined
// intersection must still be on a finder-like stripe.
function extra(rows: Stripe[], cols: Stripe[], last: number, reverseX: boolean, reverseY: boolean) {
  for (const row of rows) {
    const x = center(row, reverseX)
    for (const col of cols) {
      if (
        col.line !== x ||
        row.line < col.start ||
        row.line >= col.end ||
        5 * Math.abs(row.width - col.width) >= 2 * row.width
      )
        continue
      const y = center(col, reverseY)
      if ((x === 3 && (y === 3 || y === last)) || (x === last && y === 3)) continue
      if (
        rows.some(
          (r) =>
            r.line === y &&
            r.start <= x &&
            x < r.end &&
            5 * Math.abs(row.width - r.width) < row.width
        )
      )
        return true
    }
  }
  return false
}

// Prefer an unambiguous upright image, then cover the remaining three rotations.
export function finderRisk(matrix: QRCode.BitMatrix) {
  const rows = stripes(matrix, false)
  const cols = stripes(matrix, true)
  const last = matrix.size - 4
  return (
    (extra(rows, cols, last, false, false) ? 4 : 0) +
    Number(extra(cols, rows, last, true, false)) +
    Number(extra(rows, cols, last, true, true)) +
    Number(extra(cols, rows, last, false, true))
  )
}

function score(matrix: QRCode.BitMatrix) {
  return (
    penalty.getPenaltyN1(matrix) +
    penalty.getPenaltyN2(matrix) +
    penalty.getPenaltyN3(matrix) +
    penalty.getPenaltyN4(matrix)
  )
}

// Reuse the encoder's segments so larger symbols only pay for text
// segmentation once. The data is already ASCII percent-encoded.
function segmentsOf(code: QRCode.QRCode): QRCode.QRCodeSegment[] {
  return code.segments.map(({ mode, data }): QRCode.QRCodeSegment => {
    if (typeof data !== 'string') return { mode: 'byte', data }
    return { mode: mode.id === 'Numeric' ? 'numeric' : 'alphanumeric', data }
  })
}

export async function localSymbol(
  input: string | QRCode.QRCodeSegment[],
  original = QRCode.create(input, { errorCorrectionLevel: 'M' })
) {
  let risk = finderRisk(original.modules)
  if (!risk) return original
  let lowest = score(original.modules)
  let best = original
  const segments = typeof input === 'string' ? segmentsOf(original) : input
  for (const maskPattern of [0, 1, 2, 3, 4, 5, 6, 7] as const) {
    if (maskPattern === original.maskPattern) continue
    // Yield between dense candidates so other main-process IPC can run.
    if (original.modules.size > 49) await setImmediate()
    const candidate = QRCode.create(segments, { errorCorrectionLevel: 'M', maskPattern })
    const rank = finderRisk(candidate.modules)
    if (rank > risk) continue
    const value = score(candidate.modules)
    if (rank < risk || value < lowest) {
      best = candidate
      lowest = value
      risk = rank
    }
  }
  return best
}
