/**
 * ETSI EN 300 392-2 (TETRA V+D) Channel Coding, Scrambling, Interleaving & CRC.
 *
 * Verified bit-exact against live over-the-air UK TETRA Base Station captures:
 *   - 32-bit LFSR Scrambler (Section 8.2.5.2, polynomial p(x) = 1+x+x^2+x^4+...+x^32)
 *   - Block Interleaver (Section 8.2.4.1): k(i) = 1 + ((a * i) mod K)
 *       BSCH: K=120, a=11 | SCH/HD & BNCH: K=216, a=101 | SCH/F: K=432, a=103
 *   - K=5 (16-state) RCPC Rate-2/3 Soft-Decision Viterbi Decoder (Section 8.2.3.1):
 *       G1 = 1 + D + D^4 (0x19), G2 = 1 + D^2 + D^3 + D^4 (0x17), P = [1, 2, 5]
 *   - CRC-16-CCITT (Section 8.2.3.2): poly 0x1021, init 0xFFFF, valid remainder 0x1D0F
 */

const LFSR_TAPS = [0, 1, 3, 4, 6, 7, 9, 10, 11, 15, 21, 22, 25, 31] as const;

/** Pack 10-bit MCC, 14-bit MNC, and 6-bit Colour Code into the 30-bit extended colour code. */
export function makeTetraCellScrambleCode(mcc: number, mnc: number, colorCode: number): number {
  return (((mcc & 0x3ff) << 20) | ((mnc & 0x3fff) << 6) | (colorCode & 0x3f)) >>> 0;
}

/**
 * Generates `len` scrambling bits from the 30-bit extended colour code `e30`
 * (use `e30 = 0` for BSCH). Matches ETSI EN 300 392-2 Section 8.2.5.2.
 */
export function tetraScrambleSequence(e30: number, len: number): Uint8Array {
  const st = new Uint8Array(32);
  for (let i = 0; i < 30; i++) {
    st[i] = (e30 >>> (29 - i)) & 1;
  }
  st[30] = 1;
  st[31] = 1;

  const out = new Uint8Array(len);
  for (let k = 0; k < len; k++) {
    let fb = 0;
    for (let t = 0; t < LFSR_TAPS.length; t++) {
      fb ^= st[LFSR_TAPS[t]];
    }
    out[k] = fb;
    for (let i = 31; i >= 1; i--) {
      st[i] = st[i - 1];
    }
    st[0] = fb;
  }
  return out;
}

/**
 * Block deinterleaver (ETSI EN 300 392-2 Section 8.2.4.1):
 * Tx places `in[i-1]` at `k(i) = 1 + ((a * i) % K)` for `i = 1..K`.
 */
export function tetraDeinterleaveSoft(softBits: Float32Array, K: number, a: number): Float32Array {
  const out = new Float32Array(K);
  for (let i = 1; i <= K; i++) {
    const k = (a * i) % K; // 0-based index of 1 + ((a*i)%K) is ((a*i)%K)
    out[i - 1] = softBits[k];
  }
  return out;
}

/** Forward block interleaver (for synthetic encoders / unit tests). */
export function tetraInterleaveBits(bits: Uint8Array, K: number, a: number): Uint8Array {
  const out = new Uint8Array(K);
  for (let i = 1; i <= K; i++) {
    const k = (a * i) % K;
    out[k] = bits[i - 1];
  }
  return out;
}

/**
 * ETSI EN 300 392-2 Section 8.2.3.2 CRC-16 check over `infoBits + 16 FCS bits`.
 * Valid codeword yields exact remainder `0x1D0F`.
 */
export function checkTetraCrc16(bits: Uint8Array): boolean {
  let crc = 0xffff;
  for (let i = 0; i < bits.length; i++) {
    const fb = ((crc >>> 15) ^ bits[i]) & 1;
    crc = ((crc << 1) & 0xffff) ^ (fb ? 0x1021 : 0);
  }
  return crc === 0x1d0f;
}

/** Appends the 16-bit inverted FCS (ETSI EN 300 392-2 Section 8.2.3.2) to `infoBits`. */
export function appendTetraCrc16(infoBits: Uint8Array): Uint8Array {
  let crc = 0xffff;
  for (let i = 0; i < infoBits.length; i++) {
    const fb = ((crc >>> 15) ^ infoBits[i]) & 1;
    crc = ((crc << 1) & 0xffff) ^ (fb ? 0x1021 : 0);
  }
  const fcs = (~crc) & 0xffff;
  const out = new Uint8Array(infoBits.length + 16);
  out.set(infoBits, 0);
  for (let i = 0; i < 16; i++) {
    out[infoBits.length + i] = (fcs >>> (15 - i)) & 1;
  }
  return out;
}

/**
 * Rate-2/3 RCPC Convolutional Encoder (K=5, G1=1+D+D^4, G2=1+D^2+D^3+D^4, P=[1,2,5]).
 * Input: `infoPlusCrcBits` (length N, even); appends 4 zero tail bits internally -> produces `1.5 * (N + 4)` coded bits.
 */
export function encodeTetraRcpc23(infoPlusCrcBits: Uint8Array): Uint8Array {
  const nTotal = infoPlusCrcBits.length + 4;
  const out = new Uint8Array((nTotal * 3) >>> 1);
  let state = 0; // [u(t-1), u(t-2), u(t-3), u(t-4)] in bits 3..0
  let pos = 0;
  for (let t = 0; t < nTotal; t++) {
    const u = t < infoPlusCrcBits.length ? infoPlusCrcBits[t] & 1 : 0;
    const d1 = (state >>> 3) & 1;
    const d2 = (state >>> 2) & 1;
    const d3 = (state >>> 1) & 1;
    const d4 = state & 1;
    const g1 = u ^ d1 ^ d4;
    const g2 = u ^ d2 ^ d3 ^ d4;
    out[pos++] = g1;
    if ((t & 1) === 0) {
      out[pos++] = g2;
    }
    state = ((u << 3) | (state >>> 1)) & 0x0f;
  }
  return out;
}

/**
 * Soft-decision 16-state K=5 RCPC Rate-2/3 Viterbi Decoder (ETSI EN 300 392-2).
 * `softBits` convention: negative = likely bit 0, positive = likely bit 1.
 * Returns decoded `nInfoPlusCrc` bits (tail bits stripped).
 */
export function viterbiTetraRcpc23(softBits: Float32Array, nInfoPlusCrc: number): Uint8Array {
  const nTotal = nInfoPlusCrc + 4;
  const NUM_STATES = 16;
  const INF = 1e9;

  let prevMetric = new Float64Array(NUM_STATES);
  prevMetric.fill(INF);
  prevMetric[0] = 0;

  const trace = new Uint8Array(nTotal * NUM_STATES);
  let pos = 0;

  for (let t = 0; t < nTotal; t++) {
    const nextMetric = new Float64Array(NUM_STATES);
    nextMetric.fill(INF);
    const isEven = (t & 1) === 0;
    const sG1 = softBits[pos++];
    const sG2 = isEven ? softBits[pos++] : 0;
    const maxU = t >= nInfoPlusCrc ? 0 : 1;

    for (let st = 0; st < NUM_STATES; st++) {
      const pm = prevMetric[st];
      if (pm >= INF * 0.5) continue;

      const d1 = (st >>> 3) & 1;
      const d2 = (st >>> 2) & 1;
      const d3 = (st >>> 1) & 1;
      const d4 = st & 1;

      for (let u = 0; u <= maxU; u++) {
        const g1 = u ^ d1 ^ d4;
        const g2 = u ^ d2 ^ d3 ^ d4;
        let bm = g1 ? -sG1 : sG1;
        if (isEven) bm += g2 ? -sG2 : sG2;

        const nextSt = ((u << 3) | (st >>> 1)) & 0x0f;
        const cand = pm + bm;
        if (cand < nextMetric[nextSt]) {
          nextMetric[nextSt] = cand;
          trace[t * NUM_STATES + nextSt] = (st << 1) | u;
        }
      }
    }
    prevMetric = nextMetric;
  }

  const decoded = new Uint8Array(nTotal);
  let st = 0;
  for (let t = nTotal - 1; t >= 0; t--) {
    const v = trace[t * NUM_STATES + st];
    decoded[t] = v & 1;
    st = v >>> 1;
  }
  return decoded.subarray(0, nInfoPlusCrc);
}

/**
 * Convenience helper: descramble -> block deinterleave -> RCPC Rate-2/3 Viterbi -> CRC-16 check.
 * Returns the decoded `info` bits (without the trailing 16 CRC bits) on CRC pass, or `null`.
 */
export function decodeTetraBlock23(options: {
  rawSoftBits: Float32Array;
  scrambleBits: Uint8Array;
  K: number;
  a: number;
  infoBitsLen: number;
}): Uint8Array | null {
  const { rawSoftBits, scrambleBits, K, a, infoBitsLen } = options;
  if (rawSoftBits.length < K || scrambleBits.length < K) return null;
  const unscrambled = new Float32Array(K);
  for (let i = 0; i < K; i++) {
    unscrambled[i] = scrambleBits[i] ? -rawSoftBits[i] : rawSoftBits[i];
  }
  const deint = tetraDeinterleaveSoft(unscrambled, K, a);
  const decoded = viterbiTetraRcpc23(deint, infoBitsLen + 16);
  if (!checkTetraCrc16(decoded)) return null;
  return decoded.subarray(0, infoBitsLen);
}

/**
 * Parses the systematic 14-bit AACH (ACCESS-ASSIGN) block from 30 descrambled soft bits.
 * Also checks RM(30,14) doubly-even Hamming weight property (`wt % 4 === 0`) as a fast quality gate.
 */
export interface TetraAachInfo {
  header: number;
  field1: number;
  field2: number;
  dlUsage: number | null;
  ulUsage: number | null;
  parityOk: boolean;
}

export function parseTetraAach(rawSoft30: Float32Array, scramble30: Uint8Array): TetraAachInfo {
  const bits = new Uint8Array(30);
  let weight = 0;
  for (let i = 0; i < 30; i++) {
    const s = scramble30[i] ? -rawSoft30[i] : rawSoft30[i];
    const b = s > 0 ? 1 : 0;
    bits[i] = b;
    weight += b;
  }
  const header = (bits[0] << 1) | bits[1];
  let field1 = 0;
  let field2 = 0;
  for (let i = 0; i < 6; i++) {
    field1 = (field1 << 1) | bits[2 + i];
    field2 = (field2 << 1) | bits[8 + i];
  }
  // ETSI EN 300 392-2 Table 21.47 (ACCESS-ASSIGN):
  // header 00: common + assigned UL access fields (no DL usage marker)
  // header 01/10: field1 = DL usage (0=Unalloc, 1=Assigned Ctrl, 2=Common Ctrl, 4..63=Traffic), field2 = UL access field
  // header 11: field1 = DL usage, field2 = UL usage
  const dlUsage = header === 0 ? null : field1;
  const ulUsage = header === 3 ? field2 : null;
  return {
    header,
    field1,
    field2,
    dlUsage,
    ulUsage,
    parityOk: (weight & 3) === 0,
  };
}

/** Read unsigned big-endian integer of `len` bits (1..32) from a bit array. */
export function readTetraBits(bits: Uint8Array, offset: number, len: number): number {
  let v = 0;
  for (let i = 0; i < len; i++) {
    v = (v << 1) | (bits[offset + i] & 1);
  }
  return v >>> 0;
}
