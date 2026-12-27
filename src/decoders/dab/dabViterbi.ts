import { DAB_FIC_PRBS, PI_15, PI_16, PI_X } from './dabTables';

/**
 * ETSI EN 300 401 Section 11.1.1 Rate-1/4, K=7 (64-state) Convolutional Code:
 *   G1 = 1 + D^2 + D^3 + D^5 + D^6  -> bit-LSB-first 0o155 (109)
 *   G2 = 1 + D + D^2 + D^3 + D^6    -> bit-LSB-first 0o117 (79)
 *   G3 = 1 + D + D^4 + D^6          -> bit-LSB-first 0o123 (83)
 *   G4 = G1                         -> bit-LSB-first 0o155 (109)
 */
const POLYS = [0o155, 0o117, 0o123, 0o155] as const;
const NUM_STATES = 64;

function parity7(x: number): number {
  let v = x & 0x7f;
  v ^= v >> 4;
  v ^= v >> 2;
  v ^= v >> 1;
  return v & 1;
}

// Precomputed 4 output bits for each 7-bit register value (prevState << 1 | inputBit) -> [0..127]
const BRANCH_OUT_0 = new Int8Array(128);
const BRANCH_OUT_1 = new Int8Array(128);
const BRANCH_OUT_2 = new Int8Array(128);
const BRANCH_OUT_3 = new Int8Array(128);

for (let reg = 0; reg < 128; reg++) {
  // Map output bit 0 -> -1, 1 -> +1 so correlation with signed soft bits (+ = 1, - = 0) is a dot product
  BRANCH_OUT_0[reg] = parity7(reg & POLYS[0]) ? 1 : -1;
  BRANCH_OUT_1[reg] = parity7(reg & POLYS[1]) ? 1 : -1;
  BRANCH_OUT_2[reg] = parity7(reg & POLYS[2]) ? 1 : -1;
  BRANCH_OUT_3[reg] = parity7(reg & POLYS[3]) ? 1 : -1;
}

/**
 * Fast 64-state soft-decision Viterbi decoder for ETSI EN 300 401 rate-1/4 K=7 code.
 * Soft-bit convention (matches welle.io / qt-dab):
 *   softBit > 0 => bit 1
 *   softBit < 0 => bit 0
 *   softBit == 0 => punctured (erasure)
 */
export class DabViterbiDecoder {
  private readonly totalSteps: number;
  private readonly infoBits: number;
  private pmA = new Int32Array(NUM_STATES);
  private pmB = new Int32Array(NUM_STATES);
  // Traceback survivor predecessor bit (0 or 1 in MSB of previous state) packed per step & state
  private traceback: Uint8Array;

  constructor(infoBits = 768) {
    this.infoBits = infoBits;
    this.totalSteps = infoBits + 6; // + 6 zero tail bits
    this.traceback = new Uint8Array(this.totalSteps * NUM_STATES);
  }

  /**
   * Decodes `4 * (infoBits + 6)` signed soft bits into `infoBits` hard bits (0/1).
   */
  decode(softMotherBits: Int16Array | Float32Array, outBits: Uint8Array): void {
    const steps = this.totalSteps;
    const tb = this.traceback;
    let cur = this.pmA;
    let next = this.pmB;

    const NEG_INF = -1_000_000_000;
    cur.fill(NEG_INF);
    cur[0] = 0;

    for (let t = 0; t < steps; t++) {
      const s0 = softMotherBits[t * 4];
      const s1 = softMotherBits[t * 4 + 1];
      const s2 = softMotherBits[t * 4 + 2];
      const s3 = softMotherBits[t * 4 + 3];
      const tbOff = t * NUM_STATES;

      // For each target state `ns` (0..63), the two predecessors are:
      //   p0 = (ns >> 1)       with input bit b = ns & 1 (old MSB = 0, reg = ns)
      //   p1 = (ns >> 1) | 32  with input bit b = ns & 1 (old MSB = 1, reg = ns | 64)
      for (let ns = 0; ns < NUM_STATES; ns++) {
        const p0 = ns >> 1;
        const p1 = p0 | 32;

        const r0 = ns; // (p0 << 1) | (ns & 1)
        const r1 = ns | 64; // (p1 << 1) | (ns & 1)

        const m0 =
          cur[p0] +
          BRANCH_OUT_0[r0] * s0 +
          BRANCH_OUT_1[r0] * s1 +
          BRANCH_OUT_2[r0] * s2 +
          BRANCH_OUT_3[r0] * s3;

        const m1 =
          cur[p1] +
          BRANCH_OUT_0[r1] * s0 +
          BRANCH_OUT_1[r1] * s1 +
          BRANCH_OUT_2[r1] * s2 +
          BRANCH_OUT_3[r1] * s3;

        if (m1 > m0) {
          next[ns] = m1;
          tb[tbOff + ns] = 1;
        } else {
          next[ns] = m0;
          tb[tbOff + ns] = 0;
        }
      }

      // Swap path metric buffers
      const tmp = cur;
      cur = next;
      next = tmp;
    }

    // Traceback from terminated state 0 (6 zero tail bits force encoder back to state 0)
    let state = 0;
    for (let t = steps - 1; t >= 0; t--) {
      const inputBit = state & 1;
      if (t < this.infoBits) {
        outBits[t] = inputBit;
      }
      const prevMsb = tb[t * NUM_STATES + state];
      state = (state >> 1) | (prevMsb << 5);
    }
  }
}

/**
 * Encodes `infoBits` (0/1) + 6 zero tail bits with the exact ETSI EN 300 401 K=7 rate-1/4 code.
 * Used by our synthetic Mode I DAB generator and unit tests.
 */
export function convolutionalEncodeDab(infoBits: Uint8Array): Uint8Array {
  const steps = infoBits.length + 6;
  const mother = new Uint8Array(steps * 4);
  let state = 0;
  for (let t = 0; t < steps; t++) {
    const b = t < infoBits.length ? infoBits[t] & 1 : 0;
    const reg = (state << 1) | b;
    mother[t * 4] = parity7(reg & POLYS[0]);
    mother[t * 4 + 1] = parity7(reg & POLYS[1]);
    mother[t * 4 + 2] = parity7(reg & POLYS[2]);
    mother[t * 4 + 3] = parity7(reg & POLYS[3]);
    state = reg & 0x3f;
  }
  return mother;
}

/**
 * Punctures a 3,096-bit FIC mother codeword into 2,304 transmitted bits (PI_16 × 21, PI_15 × 3, PI_X).
 */
export function punctureFicMother(mother3096: Uint8Array): Uint8Array {
  const out = new Uint8Array(2304);
  let src = 0;
  let dst = 0;
  for (let i = 0; i < 21; i++) {
    for (let k = 0; k < 128; k++) {
      if (PI_16[k & 31]) out[dst++] = mother3096[src];
      src++;
    }
  }
  for (let i = 0; i < 3; i++) {
    for (let k = 0; k < 128; k++) {
      if (PI_15[k & 31]) out[dst++] = mother3096[src];
      src++;
    }
  }
  for (let k = 0; k < 24; k++) {
    if (PI_X[k]) out[dst++] = mother3096[src];
    src++;
  }
  return out;
}

/**
 * Depunctures a 2,304-soft-bit FIC block into 3,096 mother soft bits (0 = punctured erasure).
 */
export function depunctureFicBlock(ficSoft2304: Int16Array, motherOut3096: Int16Array): void {
  motherOut3096.fill(0);
  let src = 0;
  let dst = 0;
  for (let i = 0; i < 21; i++) {
    for (let k = 0; k < 128; k++) {
      if (PI_16[k & 31]) {
        motherOut3096[dst] = ficSoft2304[src++];
      }
      dst++;
    }
  }
  for (let i = 0; i < 3; i++) {
    for (let k = 0; k < 128; k++) {
      if (PI_15[k & 31]) {
        motherOut3096[dst] = ficSoft2304[src++];
      }
      dst++;
    }
  }
  for (let k = 0; k < 24; k++) {
    if (PI_X[k]) {
      motherOut3096[dst] = ficSoft2304[src++];
    }
    dst++;
  }
}

/**
 * Computes ETSI EN 300 401 FIB CRC-16-CCITT (poly 0x1021, init 0xFFFF, xorout 0xFFFF)
 * over the 30 data bytes of a 32-byte Fast Information Block.
 */
export function computeFibCrc16(bytes30: Uint8Array, length = 30): number {
  let crc = 0xffff;
  for (let i = 0; i < length; i++) {
    crc ^= bytes30[i] << 8;
    for (let b = 0; b < 8; b++) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return (crc ^ 0xffff) & 0xffff;
}

/**
 * Decodes one 2,304-soft-bit FIC block -> 3 × 32-byte FIBs with CRC-16 validation.
 */
export class DabFicDecoder {
  private viterbi = new DabViterbiDecoder(768);
  private motherBuf = new Int16Array(3096);
  private bitsOut = new Uint8Array(768);

  decodeFicBlock(ficSoft2304: Int16Array): { fibs: Uint8Array[]; crcOkCount: number } {
    depunctureFicBlock(ficSoft2304, this.motherBuf);
    this.viterbi.decode(this.motherBuf, this.bitsOut);

    // Energy dispersal descrambling
    for (let i = 0; i < 768; i++) {
      this.bitsOut[i] ^= DAB_FIC_PRBS[i];
    }

    const fibs: Uint8Array[] = [];
    let crcOkCount = 0;

    for (let f = 0; f < 3; f++) {
      const fib = new Uint8Array(32);
      const bitBase = f * 256;
      for (let byteIdx = 0; byteIdx < 32; byteIdx++) {
        let v = 0;
        const bOff = bitBase + byteIdx * 8;
        for (let b = 0; b < 8; b++) {
          v = (v << 1) | this.bitsOut[bOff + b];
        }
        fib[byteIdx] = v;
      }

      const expected = computeFibCrc16(fib, 30);
      const received = (fib[30] << 8) | fib[31];
      if (expected === received) {
        crcOkCount++;
        fibs.push(fib);
      }
    }

    return { fibs, crcOkCount };
  }
}
