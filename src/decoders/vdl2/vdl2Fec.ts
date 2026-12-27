/**
 * ICAO Doc 9776 / ETSI EN 301 841-1 VDL Mode 2 Channel Coding & FEC.
 *
 * Implements:
 *   - (25, 20) Header FEC encoder & 1-bit error-correcting syndrome decoder
 *   - 15-bit PN Scrambler (x^15 + x + 1, seed 0x6959 = 110100101011001)
 *   - Rectangular Byte Interleaver / Deinterleaver across RS blocks
 *   - Reed-Solomon RS(255, 249) over GF(2^8) (poly 0x187, FCR=120, 2/4/6 parity bytes)
 *     with Berlekamp-Massey + Chien search + Forney error evaluator
 *   - HDLC bit-destuffing & CRC-16-CCITT (0x8408 reflected, valid residual 0xF0B8)
 */

// ---------------------------------------------------------------------------
// 1. (25, 20) Header FEC (ICAO Annex 10 Vol III Section 6.3.5.3.3)
// ---------------------------------------------------------------------------

/** 20 column syndromes (5-bit values) for info bits 0..19 (R1..R3, TL1..TL17). */
const HEADER_FEC_COLS = [
  0b00110, 0b00111, 0b01001, 0b01010, 0b01011,
  0b01100, 0b01110, 0b01111, 0b10001, 0b10011,
  0b10101, 0b10110, 0b11000, 0b11001, 0b11010,
  0b11011, 0b11100, 0b11101, 0b11110, 0b11111,
] as const;

const HEADER_PARITY_COLS = [0b10000, 0b01000, 0b00100, 0b00010, 0b00001] as const;

/** Encodes 20 header bits (3 reserved + 17 LSB-first length) into 25 bits (appending P1..P5). */
export function encodeVdl2Header25(reserved3: number, lengthBits17: number): Uint8Array {
  const out = new Uint8Array(25);
  for (let i = 0; i < 3; i++) out[i] = (reserved3 >>> i) & 1;
  for (let i = 0; i < 17; i++) out[3 + i] = (lengthBits17 >>> i) & 1;

  let syn = 0;
  for (let i = 0; i < 20; i++) {
    if (out[i]) syn ^= HEADER_FEC_COLS[i];
  }
  for (let p = 0; p < 5; p++) {
    out[20 + p] = (syn >>> (4 - p)) & 1;
  }
  return out;
}

export interface Vdl2HeaderResult {
  valid: boolean;
  corrected: boolean;
  reserved: number;
  lengthBits: number;
}

/**
 * Decodes 25 VDL2 header bits using the (25, 20) syndrome table (corrects any single-bit error).
 */
export function decodeVdl2Header25(bits25: Uint8Array): Vdl2HeaderResult {
  if (bits25.length < 25) {
    return { valid: false, corrected: false, reserved: 0, lengthBits: 0 };
  }
  const work = new Uint8Array(25);
  for (let i = 0; i < 25; i++) work[i] = bits25[i] & 1;

  let syn = 0;
  for (let i = 0; i < 20; i++) {
    if (work[i]) syn ^= HEADER_FEC_COLS[i];
  }
  for (let p = 0; p < 5; p++) {
    if (work[20 + p]) syn ^= HEADER_PARITY_COLS[p];
  }

  let corrected = false;
  if (syn !== 0) {
    let foundIdx = -1;
    for (let i = 0; i < 20; i++) {
      if (HEADER_FEC_COLS[i] === syn) {
        foundIdx = i;
        break;
      }
    }
    if (foundIdx < 0) {
      for (let p = 0; p < 5; p++) {
        if (HEADER_PARITY_COLS[p] === syn) {
          foundIdx = 20 + p;
          break;
        }
      }
    }
    if (foundIdx < 0) {
      return { valid: false, corrected: false, reserved: 0, lengthBits: 0 };
    }
    work[foundIdx] ^= 1;
    corrected = true;
  }

  const reserved = work[0] | (work[1] << 1) | (work[2] << 2);
  let lengthBits = 0;
  for (let i = 0; i < 17; i++) {
    lengthBits |= work[3 + i] << i;
  }
  return {
    valid: reserved === 0 && lengthBits >= 16 && lengthBits <= 65_536,
    corrected,
    reserved,
    lengthBits,
  };
}

// ---------------------------------------------------------------------------
// 2. 15-bit PN Scrambler (x^15 + x + 1, seed 0x6959 = 110100101011001)
// ---------------------------------------------------------------------------

export function vdl2ScrambleBitsInPlace(bits: Uint8Array): void {
  let lfsr = 0x6959;
  for (let i = 0; i < bits.length; i++) {
    const pn = ((lfsr >>> 14) ^ lfsr) & 1;
    bits[i] ^= pn;
    lfsr = ((lfsr >>> 1) | (pn << 14)) & 0x7fff;
  }
}

// ---------------------------------------------------------------------------
// 3. Reed-Solomon RS(255, 249) over GF(2^8), poly = 0x187, FCR = 120
// ---------------------------------------------------------------------------

const GF_POLY = 0x187; // x^8 + x^7 + x^2 + x + 1
const RS_FCR = 120;

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);

(function initGfTables() {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= GF_POLY;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function gfDiv(a: number, b: number): number {
  if (a === 0) return 0;
  return GF_EXP[(GF_LOG[a] - GF_LOG[b] + 255) % 255];
}

function buildRsGenerator(nRoots: number): Uint8Array {
  let g = new Uint8Array([1]);
  for (let i = 0; i < nRoots; i++) {
    const root = GF_EXP[(RS_FCR + i) % 255];
    const next = new Uint8Array(g.length + 1);
    for (let j = 0; j < g.length; j++) {
      next[j] ^= g[j];
      next[j + 1] ^= gfMul(g[j], root);
    }
    g = next;
  }
  return g;
}

const RS_GEN: Record<number, Uint8Array> = {
  2: buildRsGenerator(2),
  4: buildRsGenerator(4),
  6: buildRsGenerator(6),
};

/** Returns number of RS parity bytes for a VDL2 block of `dataLen` (1..249) bytes per ICAO Doc 9776. */
export function vdl2RsParityLen(dataLen: number): number {
  if (dataLen <= 2) return 0;
  if (dataLen <= 30) return 2;
  if (dataLen <= 67) return 4;
  return 6;
}

/**
 * Encodes `data` (length <= 249) per ICAO Doc 9776 Section 5.4.1:
 *   1. Pad with trailing zeros to 249 data bytes
 *   2. Compute 6-byte RS(255, 249) parity (poly 0x187, FCR = 120)
 *   3. Transmit only the first `nRoots` (0, 2, 4, or 6) parity bytes (puncturing the rest)
 */
export function encodeVdl2RsBlock(data: Uint8Array): Uint8Array {
  const nRoots = vdl2RsParityLen(data.length);
  if (nRoots === 0) return new Uint8Array(data);
  const gen = RS_GEN[6];
  const par = new Uint8Array(6);

  for (let i = 0; i < 249; i++) {
    const byte = i < data.length ? data[i] : 0;
    const fb = byte ^ par[0];
    for (let j = 0; j < 5; j++) {
      par[j] = par[j + 1] ^ gfMul(fb, gen[j + 1]);
    }
    par[5] = gfMul(fb, gen[6]);
  }

  const out = new Uint8Array(data.length + nRoots);
  out.set(data, 0);
  out.set(par.subarray(0, nRoots), data.length);
  return out;
}

/**
 * Decodes a shortened & punctured ICAO Doc 9776 RS(255, 249) block in-place using
 * Errors-and-Erasures Berlekamp-Massey + Chien search + Forney error evaluator.
 *
 * Layout of `block`: `[data (d bytes), parity (nRoots bytes)]` where `nRoots` in {0, 2, 4, 6}.
 * The `249 - d` trailing data bytes are known zeros, and the `6 - nRoots` omitted parity bytes
 * at codeword indices `249 + nRoots .. 254` are treated as known erasures.
 *
 * Returns number of corrected unknown byte errors (`>= 0`) or `-1` if uncorrectable.
 */
export function decodeVdl2RsBlock(block: Uint8Array, nRoots: number): number {
  if (nRoots === 0) return 0;
  const dLen = block.length - nRoots;
  if (dLen <= 0 || dLen > 249 || (nRoots !== 2 && nRoots !== 4 && nRoots !== 6)) return -1;

  // Build full 255-byte codeword: [data(dLen), zeros(249-dLen), rxParity(nRoots), erasedParity(6-nRoots)]
  const cw = new Uint8Array(255);
  cw.set(block.subarray(0, dLen), 0);
  cw.set(block.subarray(dLen, dLen + nRoots), 249);

  // 1. Compute all 6 syndromes S_j = sum(cw[i] * alpha^((FCR+j) * (254-i)))
  const syn = new Uint8Array(6);
  let hasSyn = false;
  for (let j = 0; j < 6; j++) {
    const root = GF_EXP[(RS_FCR + j) % 255];
    let acc = 0;
    for (let i = 0; i < 255; i++) {
      acc = gfMul(acc, root) ^ cw[i];
    }
    syn[j] = acc;
    if (acc !== 0) hasSyn = true;
  }
  if (!hasSyn) return 0;

  // 2. Known erasure positions for the (6 - nRoots) punctured parity bytes:
  //    cw[254] -> pos 0, cw[253] -> pos 1, ..., cw[249 + nRoots] -> pos (5 - nRoots)
  const numEras = 6 - nRoots;
  const erasPos: number[] = [];
  let gamma = new Uint8Array([1]); // Erasure locator Gamma(x) = prod(1 - alpha^pos * x)
  for (let k = 0; k < numEras; k++) {
    erasPos.push(k);
    const xk = GF_EXP[k];
    const next = new Uint8Array(gamma.length + 1);
    for (let j = 0; j < gamma.length; j++) {
      next[j] ^= gamma[j];
      next[j + 1] ^= gfMul(gamma[j], xk);
    }
    gamma = next;
  }

  // 3. Forney modified syndrome polynomial T(x) = S(x) * Gamma(x) mod x^6
  const modSyn = new Uint8Array(6);
  for (let i = 0; i < 6; i++) {
    let acc = 0;
    for (let j = 0; j <= Math.min(i, numEras); j++) {
      acc ^= gfMul(gamma[j], syn[i - j]);
    }
    modSyn[i] = acc;
  }

  // If T[numEras..5] are all zero, all discrepancy is solely from punctured parity -> 0 data errors!
  let hasUnknownErr = false;
  for (let i = numEras; i < 6; i++) {
    if (modSyn[i] !== 0) {
      hasUnknownErr = true;
      break;
    }
  }
  if (!hasUnknownErr) return 0;

  // 4. Berlekamp-Massey on the nRoots remaining modified syndromes T[numEras..5]
  let C = new Uint8Array([1]);
  let B = new Uint8Array([1]);
  let L = 0;
  let m = 1;
  let b = 1;

  for (let r = 0; r < nRoots; r++) {
    let d = modSyn[numEras + r];
    for (let i = 1; i <= L; i++) {
      d ^= gfMul(C[i], modSyn[numEras + r - i]);
    }
    if (d === 0) {
      m++;
    } else {
      const T = C.slice();
      const coef = gfDiv(d, b);
      const neededLen = Math.max(C.length, B.length + m);
      if (C.length < neededLen) {
        const grown = new Uint8Array(neededLen);
        grown.set(C);
        C = grown;
      }
      for (let i = 0; i < B.length; i++) {
        C[i + m] ^= gfMul(coef, B[i]);
      }
      if (2 * L <= r) {
        L = r + 1 - L;
        B = T;
        b = d;
        m = 1;
      } else {
        m++;
      }
    }
  }

  if (L === 0 || L > nRoots >>> 1) return -1;

  // 5. Chien search for L unknown error positions ONLY over transmitted codeword indices
  const errPos: number[] = [];
  const checkPos = (pos: number) => {
    const invX = GF_EXP[(255 - pos) % 255];
    let val = 0;
    let xPow = 1;
    for (let i = 0; i <= L; i++) {
      val ^= gfMul(C[i], xPow);
      xPow = gfMul(xPow, invX);
    }
    if (val === 0) errPos.push(pos);
  };
  // Transmitted parity bytes: cw[249..249+nRoots-1] -> pos = numEras..5
  for (let pos = numEras; pos < 6; pos++) checkPos(pos);
  // Transmitted data bytes: cw[0..dLen-1] -> pos = 255-dLen..254
  for (let pos = 255 - dLen; pos < 255; pos++) checkPos(pos);

  if (errPos.length !== L) return -1;

  // 6. Combined errata locator Psi(x) = Lambda(x) * Gamma(x) (degree L + numEras <= 6)
  const psiLen = L + numEras + 1;
  const psi = new Uint8Array(psiLen);
  for (let i = 0; i <= L; i++) {
    for (let j = 0; j <= numEras; j++) {
      psi[i + j] ^= gfMul(C[i], gamma[j]);
    }
  }

  // 7. Combined errata evaluator Omega(x) = S(x) * Psi(x) mod x^6
  const omega = new Uint8Array(6);
  for (let i = 0; i < 6; i++) {
    let acc = 0;
    for (let j = 0; j <= Math.min(i, psiLen - 1); j++) {
      acc ^= gfMul(psi[j], syn[i - j]);
    }
    omega[i] = acc;
  }

  // 8. Forney algorithm over all errata positions (errors + erasures)
  const allPos = [...errPos, ...erasPos];
  for (const pos of allPos) {
    const invX = GF_EXP[(255 - pos) % 255];
    let num = 0;
    let xPow = 1;
    for (let i = 0; i < 6; i++) {
      num ^= gfMul(omega[i], xPow);
      xPow = gfMul(xPow, invX);
    }
    let den = 0;
    let xSq = 1;
    const invX2 = gfMul(invX, invX);
    for (let i = 1; i < psiLen; i += 2) {
      den ^= gfMul(psi[i], xSq);
      xSq = gfMul(xSq, invX2);
    }
    if (den === 0) return -1;
    const expScale = (((1 - RS_FCR) * pos) % 255 + 255) % 255;
    const mag = gfMul(GF_EXP[expScale], gfDiv(num, den));
    cw[254 - pos] ^= mag;
  }

  // 9. Final verification: all 6 syndromes must now be 0
  for (let j = 0; j < 6; j++) {
    const root = GF_EXP[(RS_FCR + j) % 255];
    let acc = 0;
    for (let i = 0; i < 255; i++) {
      acc = gfMul(acc, root) ^ cw[i];
    }
    if (acc !== 0) return -1;
  }

  // Write corrected data and transmitted parity bytes back in-place
  block.set(cw.subarray(0, dLen), 0);
  block.set(cw.subarray(249, 249 + nRoots), dLen);
  return L;
}

// ---------------------------------------------------------------------------
// 4. Block Layout, Interleaver & HDLC Frame Extraction
// ---------------------------------------------------------------------------

/** Computes total transmitted payload bits (including RS parity) for `dataBits` uncoded bits. */
export function computeVdl2CodedPayloadBytes(dataBits: number): {
  dataBytes: number;
  blockDataLens: number[];
  blockParityLens: number[];
  totalCodedBytes: number;
} {
  const dataBytes = Math.ceil(dataBits / 8);
  const fullBlocks = Math.floor(dataBytes / 249);
  const rem = dataBytes % 249;
  const blockDataLens: number[] = [];
  const blockParityLens: number[] = [];
  for (let i = 0; i < fullBlocks; i++) {
    blockDataLens.push(249);
    blockParityLens.push(6);
  }
  if (rem > 0) {
    blockDataLens.push(rem);
    blockParityLens.push(vdl2RsParityLen(rem));
  }
  let totalCodedBytes = 0;
  for (let i = 0; i < blockDataLens.length; i++) {
    totalCodedBytes += blockDataLens[i] + blockParityLens[i];
  }
  return { dataBytes, blockDataLens, blockParityLens, totalCodedBytes };
}

/**
 * Deinterleaves, RS-decodes, and unpacks a descrambled VDL2 payload bit buffer into
 * clean uncoded HDLC bitstream (`lengthBits` bits).
 */
export function decodeVdl2PayloadFec(
  descrambledBits: Uint8Array,
  lengthBits: number,
): { uncodedBits: Uint8Array; rsCorrectedBytes: number } | null {
  const { dataBytes, blockDataLens, blockParityLens, totalCodedBytes } =
    computeVdl2CodedPayloadBytes(lengthBits);
  if (descrambledBits.length < totalCodedBytes * 8) return null;

  // Pack transmitted bits LSB-first into bytes
  const txBytes = new Uint8Array(totalCodedBytes);
  for (let b = 0; b < totalCodedBytes; b++) {
    let val = 0;
    const base = b * 8;
    for (let k = 0; k < 8; k++) {
      val |= (descrambledBits[base + k] & 1) << k;
    }
    txBytes[b] = val;
  }

  // Rectangular byte deinterleave per ICAO Doc 9776 §5.4.2:
  //   Columns 0..248 carry data bytes across M blocks (skipping empty tail cells of the short block)
  //   Columns 249..254 carry RS parity bytes across M blocks (skipping punctured cells of the short block)
  const M = blockDataLens.length;
  const blocks: Uint8Array[] = blockDataLens.map(
    (dLen, idx) => new Uint8Array(dLen + blockParityLens[idx]),
  );

  let txPos = 0;
  for (let col = 0; col < 249; col++) {
    for (let row = 0; row < M; row++) {
      if (col < blockDataLens[row]) {
        blocks[row][col] = txBytes[txPos++];
      }
    }
  }
  for (let pcol = 0; pcol < 6; pcol++) {
    for (let row = 0; row < M; row++) {
      if (pcol < blockParityLens[row]) {
        blocks[row][blockDataLens[row] + pcol] = txBytes[txPos++];
      }
    }
  }

  // RS-decode each block and concatenate data bytes
  const dataOut = new Uint8Array(dataBytes);
  let outOff = 0;
  let totalCorrected = 0;
  for (let row = 0; row < M; row++) {
    const corr = decodeVdl2RsBlock(blocks[row], blockParityLens[row]);
    if (corr < 0) return null;
    totalCorrected += corr;
    dataOut.set(blocks[row].subarray(0, blockDataLens[row]), outOff);
    outOff += blockDataLens[row];
  }

  // Unpack LSB-first to bit array of exact lengthBits
  const uncodedBits = new Uint8Array(lengthBits);
  for (let i = 0; i < lengthBits; i++) {
    uncodedBits[i] = (dataOut[i >>> 3] >>> (i & 7)) & 1;
  }
  return { uncodedBits, rsCorrectedBytes: totalCorrected };
}

/**
 * Encodes raw uncoded HDLC bits -> RS blocks -> byte interleaver -> unscrambled TX bit array.
 * Note: Per ICAO Doc 9776 Section 5.4.3, the 15-bit PN scrambler runs continuously across
 * BOTH the 25-bit Header AND the interleaved RS payload starting at Header bit 0!
 */
export function encodeVdl2PayloadFec(uncodedBits: Uint8Array): Uint8Array {
  const { dataBytes, blockDataLens } = computeVdl2CodedPayloadBytes(uncodedBits.length);
  const packed = new Uint8Array(dataBytes);
  for (let i = 0; i < uncodedBits.length; i++) {
    if (uncodedBits[i] & 1) packed[i >>> 3] |= 1 << (i & 7);
  }

  const blocks: Uint8Array[] = [];
  let off = 0;
  let totalCoded = 0;
  for (const dLen of blockDataLens) {
    const rsBlk = encodeVdl2RsBlock(packed.subarray(off, off + dLen));
    blocks.push(rsBlk);
    totalCoded += rsBlk.length;
    off += dLen;
  }

  // Interleave per ICAO Doc 9776 §5.4.2: data columns 0..248 first, then parity columns 249..254
  const interleaved = new Uint8Array(totalCoded);
  let pos = 0;
  for (let col = 0; col < 249; col++) {
    for (let row = 0; row < blocks.length; row++) {
      if (col < blockDataLens[row]) interleaved[pos++] = blocks[row][col];
    }
  }
  for (let pcol = 0; pcol < 6; pcol++) {
    for (let row = 0; row < blocks.length; row++) {
      const pLen = blocks[row].length - blockDataLens[row];
      if (pcol < pLen) interleaved[pos++] = blocks[row][blockDataLens[row] + pcol];
    }
  }

  // Unpack LSB-first (caller scrambles Header + Payload continuously from bit 0)
  const txBits = new Uint8Array(totalCoded * 8);
  for (let b = 0; b < totalCoded; b++) {
    const v = interleaved[b];
    for (let k = 0; k < 8; k++) txBits[b * 8 + k] = (v >>> k) & 1;
  }
  return txBits;
}

/** HDLC CRC-16-CCITT (reflected 0x8408, init 0xFFFF, final XOR 0xFFFF). */
export function computeHdlcCrc16(bytes: Uint8Array, len = bytes.length): number {
  let crc = 0xffff;
  for (let i = 0; i < len; i++) {
    crc ^= bytes[i];
    for (let b = 0; b < 8; b++) {
      crc = crc & 1 ? (crc >>> 1) ^ 0x8408 : crc >>> 1;
    }
  }
  return (~crc) & 0xffff;
}

/**
 * Bit-destuffs and extracts all CRC-16-verified HDLC (AVLC) frames from an uncoded VDL2 bitstream.
 */
export function extractHdlcFrames(bits: Uint8Array): Uint8Array[] {
  const frames: Uint8Array[] = [];
  let inFrame = false;
  let ones = 0;
  let curByte = 0;
  let curBitCount = 0;
  const curBytes: number[] = [];

  for (let i = 0; i < bits.length; i++) {
    const bit = bits[i] & 1;
    if (bit === 1) {
      ones++;
      if (ones >= 7) {
        // Abort sequence
        inFrame = false;
        curBytes.length = 0;
        curByte = 0;
        curBitCount = 0;
        continue;
      }
    } else {
      if (ones === 6) {
        // 0x7E HDLC Flag (its leading 0 + six 1s fill 7 bits in curByte right before this closing 0)
        if (inFrame && curBytes.length >= 10 && curBitCount === 7) {
          const raw = Uint8Array.from(curBytes);
          const bodyLen = raw.length - 2;
          const expectedCrc = computeHdlcCrc16(raw, bodyLen);
          const rxCrc = raw[bodyLen] | (raw[bodyLen + 1] << 8);
          if (expectedCrc === rxCrc) {
            frames.push(raw.subarray(0, bodyLen));
          }
        }
        inFrame = true;
        curBytes.length = 0;
        curByte = 0;
        curBitCount = 0;
        ones = 0;
        continue;
      }
      if (ones === 5) {
        // Stuffed zero -> drop it
        ones = 0;
        continue;
      }
      ones = 0;
    }

    if (inFrame) {
      // Shift bit LSB-first; wait until we confirm it wasn't part of closing flag
      curByte |= bit << curBitCount;
      curBitCount++;
      if (curBitCount === 8) {
        curBytes.push(curByte);
        curByte = 0;
        curBitCount = 0;
      }
    }
  }

  return frames;
}

/** Bit-stuffs and wraps one or more AVLC frames (adding 2-byte FCS + 0x7E flags) for tests/loopback. */
export function buildHdlcBitStream(avlcFrames: Uint8Array[]): Uint8Array {
  const out: number[] = [];
  const pushFlag = () => {
    out.push(0, 1, 1, 1, 1, 1, 1, 0);
  };
  pushFlag();
  for (const frame of avlcFrames) {
    const crc = computeHdlcCrc16(frame);
    const full = new Uint8Array(frame.length + 2);
    full.set(frame, 0);
    full[frame.length] = crc & 0xff;
    full[frame.length + 1] = (crc >>> 8) & 0xff;

    let ones = 0;
    for (let i = 0; i < full.length; i++) {
      const b = full[i];
      for (let k = 0; k < 8; k++) {
        const bit = (b >>> k) & 1;
        out.push(bit);
        if (bit === 1) {
          ones++;
          if (ones === 5) {
            out.push(0);
            ones = 0;
          }
        } else {
          ones = 0;
        }
      }
    }
    pushFlag();
  }
  return Uint8Array.from(out);
}
