// qrcode 1.5.4 exposes these scoring functions separately from its public encoder types.
declare module 'qrcode/lib/core/mask-pattern.js' {
  import type { BitMatrix } from 'qrcode'
  export function getPenaltyN1(matrix: BitMatrix): number
  export function getPenaltyN2(matrix: BitMatrix): number
  export function getPenaltyN3(matrix: BitMatrix): number
  export function getPenaltyN4(matrix: BitMatrix): number
}
