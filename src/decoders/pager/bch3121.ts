/**
 * BCH(31,21) + Overall Even Parity (32-bit codeword) FEC shared by POCSAG & Motorola FLEX.
 *
 * Generator polynomial: g(x) = x^10 + x^9 + x^8 + x^6 + x^5 + x^3 + 1 (0x769).
 * Standard MSB-first 32-bit codeword layout (POCSAG native):
 *   bits 31..11 : 21 information bits
 *   bits 10..1  : 10 BCH parity bits
 *   bit  0      : overall even parity bit
 *
 * Motorola FLEX transmits the identical codeword LSB-first (bit-reversed).
 */

export const BCH3121_POLY = 0x769;

/** Reverses all 32 bits of an unsigned 32-bit integer. */
export function reverseBits32(v: number): number {
  let x = v >>> 0;
  x = ((x & 0x55555555) << 1) | ((x >>> 1) & 0x55555555);
  x = ((x & 0x33333333) << 2) | ((x >>> 2) & 0x33333333);
  x = ((x & 0x0f0f0f0f) << 4) | ((x >>> 4) & 0x0f0f0f0f);
  x = ((x & 0x00ff00ff) << 8) | ((x >>> 8) & 0x00ff00ff);
  return (((x & 0x0000ffff) << 16) | (x >>> 16)) >>> 0;
}

function popcount32(x: number): number {
  let v = x >>> 0;
  v = v - ((v >>> 1) & 0x55555555);
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

/** Computes the 10-bit BCH(31,21) syndrome over the upper 31 bits (bits 31..1). */
export function bch3121Syndrome(word32: number): number {
  let reg = (word32 >>> 1) & 0x7fffffff;
  for (let bit = 30; bit >= 10; bit--) {
    if ((reg >>> bit) & 1) {
      reg ^= BCH3121_POLY << (bit - 10);
    }
  }
  return reg & 0x3ff;
}

/** Encodes a 21-bit message (MSB-first in bits 20..0) into a 32-bit POCSAG codeword. */
export function encodeBch3121(info21: number): number {
  let reg = (info21 & 0x1fffff) << 10;
  for (let bit = 30; bit >= 10; bit--) {
    if ((reg >>> bit) & 1) {
      reg ^= BCH3121_POLY << (bit - 10);
    }
  }
  const cw31 = (((info21 & 0x1fffff) << 10) | (reg & 0x3ff)) >>> 0;
  const parity = popcount32(cw31) & 1;
  return ((cw31 << 1) | parity) >>> 0;
}

// Precompute 1-bit error syndrome table (bit positions 1..31 -> syndrome 0..1023)
const ONE_BIT_SYN = new Int8Array(1024).fill(-1);
const BIT_SYNDROMES = new Uint16Array(32);
for (let bit = 1; bit <= 31; bit++) {
  const syn = bch3121Syndrome((1 << bit) >>> 0);
  BIT_SYNDROMES[bit] = syn;
  ONE_BIT_SYN[syn] = bit;
}

/**
 * Decodes and error-corrects a 32-bit MSB-first BCH(31,21)+parity codeword
 * (corrects up to 2 bit errors across bits 1..31 + overall parity bit).
 */
export function decodeBch3121(word32: number): {
  word: number;
  errors: number;
  valid: boolean;
} {
  const w = word32 >>> 0;
  const syn = bch3121Syndrome(w);
  const evenParityOk = (popcount32(w) & 1) === 0;

  if (syn === 0) {
    if (evenParityOk) {
      return { word: w, errors: 0, valid: true };
    }
    // Single error in the overall parity bit (bit 0)
    return { word: (w ^ 1) >>> 0, errors: 1, valid: true };
  }

  // 1-bit error in bits 1..31
  const bit1 = ONE_BIT_SYN[syn];
  if (bit1 > 0) {
    const fixed = (w ^ (1 << bit1)) >>> 0;
    if ((popcount32(fixed) & 1) === 0) {
      return { word: fixed, errors: 1, valid: true };
    }
  }

  // 2-bit error in bits 1..31 (overall parity must match even parity!)
  if (evenParityOk) {
    for (let i = 1; i <= 30; i++) {
      const targetSyn = syn ^ BIT_SYNDROMES[i];
      const j = ONE_BIT_SYN[targetSyn];
      if (j > i) {
        const fixed = (w ^ (1 << i) ^ (1 << j)) >>> 0;
        return { word: fixed, errors: 2, valid: true };
      }
    }
  }

  return { word: w, errors: 3, valid: false };
}

/**
 * Decodes a 32-bit Motorola FLEX codeword (transmitted LSB-first, bit-reversed relative to POCSAG).
 * Returns the corrected word in **FLEX LSB-first** bit order (`info = word & 0x1FFFFF`).
 */
export function decodeFlexBch3121(flexWordLsbFirst: number): {
  word: number;
  errors: number;
  valid: boolean;
} {
  // FLEX transmits bits 0..31 in order: bit 0 is info LSB, bit 20 is info MSB, bit 21..30 BCH, bit 31 parity.
  // Reversing bit order puts info[0..20] into bits 31..11, BCH into 10..1, parity into bit 0!
  const msb = reverseBits32(flexWordLsbFirst);
  const res = decodeBch3121(msb);
  return {
    word: reverseBits32(res.word),
    errors: res.errors,
    valid: res.valid,
  };
}

/** Encodes a 21-bit FLEX info word into a 32-bit FLEX codeword (LSB-first layout). */
export function encodeFlexBch3121(flexInfo21: number): number {
  // Reverse 21-bit info into MSB-first for encodeBch3121, then reverse full 32-bit result back!
  let rev21 = 0;
  for (let i = 0; i < 21; i++) {
    rev21 = (rev21 << 1) | ((flexInfo21 >>> i) & 1);
  }
  return reverseBits32(encodeBch3121(rev21));
}
