/**
 * MPT-1327 (UK DTI) Channel Coding & FEC:
 *   - 64-bit codewords: 48 information bits + 15-bit BCH(63,48) + 1 overall even-parity bit
 *   - Generator polynomial: g(x) = x^15 + x^14 + x^13 + x^11 + x^4 + x^2 + 1 (0x6815)
 *   - Per MPT-1327 Section 3.3.1, bit 62 (LSB of the 15-bit BCH check word) is inverted on air
 *     before appending overall even parity in bit 63.
 *   - Control Channel System Codeword (CCSC): 64-bit BCH codeword structured as
 *     [0 (1b) | SYS (15b) | CCS (16b) | 0xAAAA (16b) | 0xC4D7 (16b)], where the 16-bit
 *     Codeword Completion Sequence (CCS) is solved over GF(2) so the trailing 16 check bits
 *     equal SYNT = 0xC4D7 (or SYND = 0x3B28 on traffic channels).
 */

export const MPT1327_POLY = 0x6815;
export const MPT1327_SYNT = 0xc4d7; // Control channel sync pattern
export const MPT1327_SYND = 0x3b28; // Traffic/data channel sync pattern (~SYNT)
export const MPT1327_LET = 0xaaaa; // 16-bit bit-reversal preamble inside CCSC

/** Computes the 15-bit BCH(63,48) remainder for 48 MSB-first information bits (in 6 bytes). */
export function computeMpt1327Bch15(info6: Uint8Array): number {
  let rem = 0;
  for (let byteIdx = 0; byteIdx < 6; byteIdx++) {
    const b = info6[byteIdx];
    for (let k = 7; k >= 0; k--) {
      const bit = (b >>> k) & 1;
      const fb = ((rem >>> 14) & 1) ^ bit;
      rem = (rem << 1) & 0x7fff;
      if (fb) rem ^= MPT1327_POLY;
    }
  }
  return rem;
}

/** Computes the transmitted 16-bit check field: [(bch15 ^ 1) << 1 | overallEvenParity]. */
export function computeMpt1327Check16(info6: Uint8Array): number {
  const bch15 = computeMpt1327Bch15(info6) ^ 1;
  let par = 0;
  for (let i = 0; i < 6; i++) {
    let v = info6[i];
    v ^= v >>> 4;
    v ^= v >>> 2;
    v ^= v >>> 1;
    par ^= v & 1;
  }
  let c = bch15;
  c ^= c >>> 8;
  c ^= c >>> 4;
  c ^= c >>> 2;
  c ^= c >>> 1;
  par ^= c & 1;
  return ((bch15 << 1) | par) & 0xffff;
}

/** Encodes a 6-byte (48-bit) payload into a 64-bit MPT-1327 codeword (MSB-first bits 0..63). */
export function encodeMpt1327Codeword(info6: Uint8Array): Uint8Array {
  const check16 = computeMpt1327Check16(info6);
  const out = new Uint8Array(64);
  for (let i = 0; i < 6; i++) {
    const b = info6[i];
    for (let k = 0; k < 8; k++) {
      out[i * 8 + k] = (b >>> (7 - k)) & 1;
    }
  }
  for (let k = 0; k < 16; k++) {
    out[48 + k] = (check16 >>> (15 - k)) & 1;
  }
  return out;
}

// Precompute 63 single-bit BCH15 syndromes (bit positions 0..62) for O(1) 1-bit error correction
const SINGLE_BIT_SYN = new Int8Array(32_768).fill(-1);
(function initSingleBitTable() {
  for (let pos = 0; pos < 63; pos++) {
    let syn = 0;
    if (pos < 48) {
      const tmp = new Uint8Array(6);
      tmp[pos >>> 3] = 1 << (7 - (pos & 7));
      syn = computeMpt1327Bch15(tmp);
    } else {
      syn = 1 << (62 - pos);
    }
    SINGLE_BIT_SYN[syn] = pos;
  }
})();

export interface Mpt1327BchResult {
  valid: boolean;
  corrected: boolean;
  info6: Uint8Array;
}

/**
 * Decodes a 64-bit MPT-1327 codeword (bits 0..63 MSB-first).
 * Verifies BCH(63,48) + overall even parity and corrects any single-bit error.
 */
export function decodeMpt1327Codeword(bits64: Uint8Array): Mpt1327BchResult {
  if (bits64.length < 64) {
    return { valid: false, corrected: false, info6: new Uint8Array(6) };
  }

  const info6 = new Uint8Array(6);
  for (let i = 0; i < 6; i++) {
    let v = 0;
    const base = i * 8;
    for (let k = 0; k < 8; k++) v = (v << 1) | (bits64[base + k] & 1);
    info6[i] = v;
  }

  let rxCheck16 = 0;
  for (let k = 0; k < 16; k++) {
    rxCheck16 = (rxCheck16 << 1) | (bits64[48 + k] & 1);
  }

  const expCheck16 = computeMpt1327Check16(info6);
  const diff16 = expCheck16 ^ rxCheck16;
  if (diff16 === 0) {
    return { valid: true, corrected: false, info6 };
  }

  // Overall parity discrepancy (bit 0 of diff16) vs BCH15 syndrome (bits 15..1 of diff16)
  const syn15 = diff16 >>> 1;
  // Overall parity across all 64 received bits must be 0 when error-free, 1 on any single-bit error
  let rxPar = 0;
  for (let i = 0; i < 64; i++) rxPar ^= bits64[i] & 1;

  if (rxPar === 1) {
    if (syn15 === 0) {
      // Single-bit error in bit 63 (overall parity bit only) -> info6 is already clean!
      return { valid: true, corrected: true, info6 };
    }
    const errPos = SINGLE_BIT_SYN[syn15];
    if (errPos >= 0) {
      if (errPos < 48) {
        info6[errPos >>> 3] ^= 1 << (7 - (errPos & 7));
      }
      return { valid: true, corrected: true, info6 };
    }
  }

  return { valid: false, corrected: false, info6 };
}

// Precompute GF(2) inverse 16x16 matrix for solving the 16-bit CCS in a CCSC codeword
const CCS_INV_ROWS = new Uint16Array(16);
(function initCcsSolver() {
  // Linear response of check16 (without the constant ^1 mask!) to each bit j (0..15) of bytes [2..3]
  const zeroCheck = computeMpt1327Check16(new Uint8Array(6));
  const cols = new Uint16Array(16);
  for (let j = 0; j < 16; j++) {
    const tmp = new Uint8Array(6);
    if (j < 8) tmp[2] = 1 << (7 - j);
    else tmp[3] = 1 << (15 - j);
    cols[j] = computeMpt1327Check16(tmp) ^ zeroCheck;
  }

  // Build augmented [M | I] over GF(2) where row r has M[r][j] = bit (15-r) of cols[j]
  const mat = new Uint16Array(16);
  const inv = new Uint16Array(16);
  for (let r = 0; r < 16; r++) {
    let rowBits = 0;
    for (let j = 0; j < 16; j++) {
      if ((cols[j] >>> (15 - r)) & 1) rowBits |= 1 << (15 - j);
    }
    mat[r] = rowBits;
    inv[r] = 1 << (15 - r);
  }

  // Gauss-Jordan elimination over GF(2)
  for (let col = 0; col < 16; col++) {
    const mask = 1 << (15 - col);
    let pivot = -1;
    for (let r = col; r < 16; r++) {
      if (mat[r] & mask) {
        pivot = r;
        break;
      }
    }
    if (pivot < 0) continue;
    if (pivot !== col) {
      const tm = mat[col];
      mat[col] = mat[pivot];
      mat[pivot] = tm;
      const ti = inv[col];
      inv[col] = inv[pivot];
      inv[pivot] = ti;
    }
    for (let r = 0; r < 16; r++) {
      if (r !== col && (mat[r] & mask)) {
        mat[r] ^= mat[col];
        inv[r] ^= inv[col];
      }
    }
  }
  CCS_INV_ROWS.set(inv);
})();

/**
 * Builds a spec-compliant 64-bit MPT-1327 CCSC (or DCSC on traffic channels):
 *   [0 | sysId15 (15b) | CCS (16b) | 0xAAAA (16b) | 0xC4D7 (or 0x3B28)]
 * such that the entire 64-bit block is a valid BCH(63,48)+1 codeword.
 */
export function buildMpt1327CcscCodeword(sysId15: number, isTrafficChannel = false): Uint8Array {
  const sys16 = sysId15 & 0x7fff; // Bit 0 = 0 (System codeword)
  const targetSync = isTrafficChannel ? MPT1327_SYND : MPT1327_SYNT;
  const baseInfo = new Uint8Array([
    (sys16 >>> 8) & 0xff,
    sys16 & 0xff,
    0,
    0,
    (MPT1327_LET >>> 8) & 0xff,
    MPT1327_LET & 0xff,
  ]);
  const baseCheck = computeMpt1327Check16(baseInfo);
  const delta = baseCheck ^ targetSync;

  // Solve ccs16 = M^-1 * delta over GF(2)
  let ccs16 = 0;
  for (let r = 0; r < 16; r++) {
    let v = CCS_INV_ROWS[r] & delta;
    v ^= v >>> 8;
    v ^= v >>> 4;
    v ^= v >>> 2;
    v ^= v >>> 1;
    if (v & 1) ccs16 |= 1 << (15 - r);
  }

  baseInfo[2] = (ccs16 >>> 8) & 0xff;
  baseInfo[3] = ccs16 & 0xff;
  return encodeMpt1327Codeword(baseInfo);
}
