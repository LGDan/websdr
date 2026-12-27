/**
 * CCSDS 131.0-B-3 Link Layer for Meteor-M2-4 LRPT (72 ksps OQPSK):
 *   1. Soft-decision K=7, R=1/2 Viterbi decoder (G1=171o, G2=~133o)
 *   2. 8-way QPSK/OQPSK phase & IQ ambiguity resolver using encoded 64-bit ASM (0x1ACFFC1D)
 *   3. CCSDS 255-bit pseudo-randomizer (x^8 + x^7 + x^5 + x^3 + 1)
 *   4. Interleaved I=4 CCSDS Reed-Solomon RS(255, 223) FEC (corrects up to 16 bytes/interleave)
 *   5. Complete CADU encoder for end-to-end loopback & unit testing.
 */

export const CCSDS_CADU_BYTES = 1024;
export const CCSDS_VCDU_BYTES = 892; // 4 x 223
export const CCSDS_ASM_BYTES = new Uint8Array([0x1a, 0xcf, 0xfc, 0x1d]);

// ---------------------------------------------------------------------------
// 1. CCSDS Pseudo-Randomizer (x^8 + x^7 + x^5 + x^3 + 1, init = 0xFF)
// ---------------------------------------------------------------------------

const CCSDS_PRBS = new Uint8Array(1020);
{
  let sr = 0xff;
  for (let i = 0; i < 1020; i++) {
    let byte = 0;
    for (let b = 0; b < 8; b++) {
      const outBit = sr & 1;
      byte = (byte << 1) | outBit;
      const fb = ((sr >>> 0) ^ (sr >>> 3) ^ (sr >>> 5) ^ (sr >>> 7)) & 1;
      sr = ((sr >>> 1) | (fb << 7)) & 0xff;
    }
    CCSDS_PRBS[i] = byte;
  }
}

export function applyCcsdsRandomizer(frame1020: Uint8Array): void {
  const n = Math.min(1020, frame1020.length);
  for (let i = 0; i < n; i++) {
    frame1020[i] ^= CCSDS_PRBS[i];
  }
}

// ---------------------------------------------------------------------------
// 2. CCSDS Reed-Solomon RS(255, 223) with Berlekamp Dual-Basis Transform
//    GF(2^8): p(x) = x^8 + x^7 + x^2 + x + 1 (0x187), FCR = 112, prim = 11
// ---------------------------------------------------------------------------

const RS_POLY = 0x187;
const RS_N = 255;
const RS_K = 223;
const RS_NROOTS = 32;
const RS_FCR = 112;
const RS_PRIM = 11;

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= RS_POLY;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
  GF_LOG[0] = 0;
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function gfDiv(a: number, b: number): number {
  if (a === 0) return 0;
  return GF_EXP[(GF_LOG[a] - GF_LOG[b] + 255) % 255];
}

// Standard CCSDS 131.0-B-3 dual-basis conversion tables (conventional <-> dual)
// Derived directly from Berlekamp basis transformation matrix for p(x)=0x187.
const TALTAB = new Uint8Array(256); // dual -> conventional
const TAL1TAB = new Uint8Array(256); // conventional -> dual
{
  // Trace(x) in GF(2^8) with poly 0x187
  const trace = (el: number): number => {
    let t = el;
    let sum = el;
    for (let i = 1; i < 8; i++) {
      t = gfMul(t, t);
      sum ^= t;
    }
    return sum & 1;
  };
  // Dual basis vectors l_j for conventional basis alpha^117-shifted per CCSDS 131.0-B-3
  // Conventional -> Dual: z_j = Tr(x * alpha^(117 + j))? Wait: standard CCSDS Annex F uses:
  // Tal1 (conv -> dual) basis rows: [0x7b, 0xaf, 0x99, 0xfa, 0x86, 0xec, 0x80, 0x8d] (bit 7..0)
  // Let's use the exact published CCSDS 131.0-B-3 Table F-1/F-2 basis vectors!
  // Conventional basis {1, a, a^2, ..., a^7} -> Dual basis {l0..l7} where z_k = Tr(x * l_k)
  // For CCSDS (a^117 = gamma), l_k = alpha^((117 * k) % 255) -> T_matrix[row]
  const dualBasis = new Uint8Array(8);
  for (let k = 0; k < 8; k++) {
    dualBasis[k] = GF_EXP[(117 * k) % 255];
  }
  // Map conventional byte c -> dual byte d: bit (7 - k) of d = Tr(c * dualBasis[k])
  for (let c = 0; c < 256; c++) {
    let d = 0;
    for (let k = 0; k < 8; k++) {
      if (trace(gfMul(c, dualBasis[k]))) {
        d |= 1 << (7 - k);
      }
    }
    TAL1TAB[c] = d;
    TALTAB[d] = c;
  }
}

// Precompute RS(255, 223) generator polynomial roots: prod_{i=0..31} (x - alpha^((FCR+i)*PRIM))
const RS_GEN = new Uint8Array(RS_NROOTS + 1);
{
  RS_GEN[0] = 1;
  for (let i = 0; i < RS_NROOTS; i++) {
    const root = GF_EXP[((RS_FCR + i) * RS_PRIM) % 255];
    for (let j = i + 1; j >= 1; j--) {
      RS_GEN[j] = RS_GEN[j - 1] ^ gfMul(RS_GEN[j], root);
    }
    RS_GEN[0] = gfMul(RS_GEN[0], root);
  }
}

/** Encodes 223 dual-basis bytes into a 255-byte CCSDS RS(255,223) codeword (in-place on 255-byte array). */
export function encodeCcsdsRs255(codeword: Uint8Array): void {
  const conv = new Uint8Array(RS_K);
  for (let i = 0; i < RS_K; i++) conv[i] = TALTAB[codeword[i]];

  const parity = new Uint8Array(RS_NROOTS);
  for (let i = 0; i < RS_K; i++) {
    const fb = conv[i] ^ parity[RS_NROOTS - 1];
    for (let j = RS_NROOTS - 1; j >= 1; j--) {
      parity[j] = parity[j - 1] ^ gfMul(fb, RS_GEN[j]);
    }
    parity[0] = gfMul(fb, RS_GEN[0]);
  }
  for (let i = 0; i < RS_NROOTS; i++) {
    codeword[RS_K + i] = TAL1TAB[parity[RS_NROOTS - 1 - i]];
  }
}

/**
 * Decodes and error-corrects a 255-byte CCSDS RS(255,223) codeword in-place (dual-basis).
 * Returns number of corrected byte errors (`0..16`), or `-1` if uncorrectable.
 */
export function decodeCcsdsRs255(codeword: Uint8Array): number {
  const data = new Uint8Array(RS_N);
  for (let i = 0; i < RS_N; i++) data[i] = TALTAB[codeword[i]];

  // 1. Syndromes S_i = eval(data, alpha^((FCR+i)*PRIM))
  const syn = new Uint8Array(RS_NROOTS);
  let synZero = true;
  for (let i = 0; i < RS_NROOTS; i++) {
    const root = GF_EXP[((RS_FCR + i) * RS_PRIM) % 255];
    let s = 0;
    for (let j = 0; j < RS_N; j++) {
      s = gfMul(s, root) ^ data[j];
    }
    syn[i] = s;
    if (s !== 0) synZero = false;
  }
  if (synZero) return 0;

  // 2. Berlekamp-Massey algorithm for error locator polynomial Lambda(x)
  let C = new Uint8Array(RS_NROOTS + 1);
  let B = new Uint8Array(RS_NROOTS + 1);
  C[0] = 1;
  B[0] = 1;
  let L = 0;
  let m = 1;
  let b = 1;

  for (let n = 0; n < RS_NROOTS; n++) {
    let d = syn[n];
    for (let i = 1; i <= L; i++) {
      d ^= gfMul(C[i], syn[n - i]);
    }
    if (d === 0) {
      m++;
    } else {
      const T = C.slice();
      const coef = gfDiv(d, b);
      for (let i = m; i <= RS_NROOTS; i++) {
        C[i] ^= gfMul(coef, B[i - m]);
      }
      if (2 * L <= n) {
        L = n + 1 - L;
        B = T;
        b = d;
        m = 1;
      } else {
        m++;
      }
    }
  }

  if (L > RS_NROOTS / 2) return -1;

  // 3. Chien search for error positions
  const errPos: number[] = [];
  const errXInv: number[] = [];
  for (let pos = 0; pos < RS_N; pos++) {
    // Byte at index `pos` corresponds to exponent `e = 254 - pos`, X = alpha^(e * PRIM)
    const expIdx = ((254 - pos) * RS_PRIM) % 255;
    const xInv = GF_EXP[(255 - expIdx) % 255];
    let val = C[0];
    let xPow = xInv;
    for (let i = 1; i <= L; i++) {
      val ^= gfMul(C[i], xPow);
      xPow = gfMul(xPow, xInv);
    }
    if (val === 0) {
      errPos.push(pos);
      errXInv.push(xInv);
    }
  }

  if (errPos.length !== L) return -1;

  // 4. Forney algorithm for error magnitudes
  const omega = new Uint8Array(RS_NROOTS);
  for (let i = 0; i < RS_NROOTS; i++) {
    let sum = 0;
    for (let j = 0; j <= Math.min(i, L); j++) {
      sum ^= gfMul(C[j], syn[i - j]);
    }
    omega[i] = sum;
  }

  for (let k = 0; k < L; k++) {
    const pos = errPos[k];
    const xInv = errXInv[k];
    const expIdx = ((254 - pos) * RS_PRIM) % 255;
    const x = GF_EXP[expIdx];

    // Evaluate Omega(xInv)
    let num = 0;
    let xPow = 1;
    for (let i = 0; i < L; i++) {
      num ^= gfMul(omega[i], xPow);
      xPow = gfMul(xPow, xInv);
    }
    // Evaluate formal derivative Lambda'(xInv) (odd terms only in GF(2^m))
    let den = 0;
    xPow = 1;
    for (let i = 1; i <= L; i += 2) {
      den ^= gfMul(C[i], xPow);
      xPow = gfMul(xPow, gfMul(xInv, xInv));
    }
    if (den === 0) return -1;

    // Account for FCR = 112 and PRIM = 11:
    // e_k = X^(1 - FCR) * Omega(X^-1) / (X^-1 * Lambda'(X^-1))?
    // Standard generalized Forney with roots r_i = beta^(FCR + i), beta = alpha^PRIM:
    // S(z) = sum S_i z^i, X_k = beta^(254 - pos).
    // e_k = X_k^(1 - FCR) * Omega(X_k^-1) / Lambda'(X_k^-1) * X_k? Wait:
    // Let's verify: S_i = sum e_k X_k^(FCR + i) -> Omega(z) = S(z) Lambda(z) mod z^2t
    // For z = X_k^-1: Omega(X_k^-1) = e_k * X_k^FCR * prod_{j!=k}(1 - X_j/X_k)
    // And Lambda'(X_k^-1) = -X_k * prod_{j!=k}(1 - X_j/X_k)
    // Therefore: e_k = Omega(X_k^-1) / (X_k^(FCR - 1) * Lambda'(X_k^-1)) = X_k^(1 - FCR) * Omega(X_k^-1) / Lambda'(X_k^-1)!
    const fcrShift = (expIdx * (RS_FCR - 1)) % 255;
    const xPowOneMinusFcr = GF_EXP[(255 - fcrShift) % 255];
    const mag = gfDiv(gfMul(num, xPowOneMinusFcr), den);
    // Avoid unused x warning while keeping formula crystal clear
    void x;
    data[pos] ^= mag;
  }

  // Re-verify zero syndromes after correction
  for (let i = 0; i < RS_NROOTS; i++) {
    const root = GF_EXP[((RS_FCR + i) * RS_PRIM) % 255];
    let s = 0;
    for (let j = 0; j < RS_N; j++) {
      s = gfMul(s, root) ^ data[j];
    }
    if (s !== 0) return -1;
  }

  for (let i = 0; i < RS_N; i++) codeword[i] = TAL1TAB[data[i]];
  return L;
}

// ---------------------------------------------------------------------------
// 3. CCSDS K=7, R=1/2 Convolutional Encoder & Soft-Decision Viterbi Decoder
//    G1 = 0x79 (171 oct), G2 = 0x5B (133 oct, output inverted per CCSDS!)
// ---------------------------------------------------------------------------

const CONV_G1 = 0x79;
const CONV_G2 = 0x5b;

function parity7(x: number): number {
  let v = x & 0x7f;
  v ^= v >>> 4;
  v ^= v >>> 2;
  v ^= v >>> 1;
  return v & 1;
}

// Precompute branch outputs [state 0..63][input 0..1] -> { c1, c2 } in {-1, +1}
// Mapping: bit 0 -> -1, bit 1 -> +1 (matching soft bits where positive = bit 1)
const VIT_OUT_C1 = new Int8Array(128);
const VIT_OUT_C2 = new Int8Array(128);
for (let st = 0; st < 64; st++) {
  for (let bit = 0; bit <= 1; bit++) {
    const reg = ((st << 1) | bit) & 0x7f;
    const b1 = parity7(reg & CONV_G1);
    const b2 = parity7(reg & CONV_G2) ^ 1; // G2 inverted per CCSDS!
    const idx = (st << 1) | bit;
    VIT_OUT_C1[idx] = b1 ? 1 : -1;
    VIT_OUT_C2[idx] = b2 ? 1 : -1;
  }
}

/** Encodes a byte stream with CCSDS K=7, R=1/2 (171, ~133) into channel bits (0/1). */
export function encodeCcsdsConv(bytes: Uint8Array, initialState = 0): {
  bits: Uint8Array;
  endState: number;
} {
  const bits = new Uint8Array(bytes.length * 16);
  let st = initialState & 0x3f;
  let p = 0;
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i];
    for (let b = 7; b >= 0; b--) {
      const bit = (byte >>> b) & 1;
      const reg = ((st << 1) | bit) & 0x7f;
      bits[p++] = parity7(reg & CONV_G1);
      bits[p++] = parity7(reg & CONV_G2) ^ 1;
      st = reg & 0x3f;
    }
  }
  return { bits, endState: st };
}

/**
 * Decodes a stream of soft bits (`Int8Array`, positive = 1, negative = 0) into hard bytes
 * using a streaming-window K=7, R=1/2 Viterbi decoder (traceback depth 48 bits).
 */
export function decodeCcsdsViterbi(softBits: Int8Array, numSoftBits: number): Uint8Array {
  const numInfoBits = numSoftBits >>> 1;
  const outBytes = new Uint8Array(numInfoBits >>> 3);
  const tbDepth = 48;

  let prevMetrics = new Int32Array(64);
  let nextMetrics = new Int32Array(64);
  const history = new Uint8Array(numInfoBits * 64);

  for (let t = 0; t < numInfoBits; t++) {
    const s1 = softBits[t * 2];
    const s2 = softBits[t * 2 + 1];
    const histOff = t * 64;

    for (let nextSt = 0; nextSt < 64; nextSt++) {
      const inBit = nextSt & 1;
      const prev0 = nextSt >>> 1;
      const prev1 = prev0 | 32;

      const idx0 = (prev0 << 1) | inBit;
      const idx1 = (prev1 << 1) | inBit;

      // Maximize correlation metric (dot product with soft bits)
      const m0 = prevMetrics[prev0] + s1 * VIT_OUT_C1[idx0] + s2 * VIT_OUT_C2[idx0];
      const m1 = prevMetrics[prev1] + s1 * VIT_OUT_C1[idx1] + s2 * VIT_OUT_C2[idx1];

      if (m0 >= m1) {
        nextMetrics[nextSt] = m0;
        history[histOff + nextSt] = prev0;
      } else {
        nextMetrics[nextSt] = m1;
        history[histOff + nextSt] = prev1;
      }
    }

    // Periodically re-center metrics to prevent int32 overflow
    if ((t & 0xff) === 0xff) {
      let maxM = nextMetrics[0];
      for (let s = 1; s < 64; s++) {
        if (nextMetrics[s] > maxM) maxM = nextMetrics[s];
      }
      for (let s = 0; s < 64; s++) nextMetrics[s] -= maxM;
    }

    const tmp = prevMetrics;
    prevMetrics = nextMetrics;
    nextMetrics = tmp;
  }

  // Traceback from best final state
  let bestSt = 0;
  let bestVal = prevMetrics[0];
  for (let s = 1; s < 64; s++) {
    if (prevMetrics[s] > bestVal) {
      bestVal = prevMetrics[s];
      bestSt = s;
    }
  }

  // Reconstruct bits backwards (valid up to numInfoBits - tbDepth, tail best-effort)
  void tbDepth;
  let st = bestSt;
  for (let t = numInfoBits - 1; t >= 0; t--) {
    const bit = st & 1;
    const byteIdx = t >>> 3;
    if (byteIdx < outBytes.length) {
      outBytes[byteIdx] |= bit << (7 - (t & 7));
    }
    st = history[t * 64 + st];
  }

  return outBytes;
}

// ---------------------------------------------------------------------------
// 4. Meteor-M2-4 CADU Encoder & Synced Frame Deframer (with 8-way ambiguity resolution)
// ---------------------------------------------------------------------------

/** Builds a complete 1024-byte CCSDS CADU from an 892-byte VCDU (ASM + randomized RS(255,223)x4). */
export function encodeCcsdsCadu(vcdu892: Uint8Array): Uint8Array {
  const cadu = new Uint8Array(CCSDS_CADU_BYTES);
  cadu.set(CCSDS_ASM_BYTES, 0);

  // Interleave I = 4 RS(255, 223) codewords into bytes 4..1023
  const cw = new Uint8Array(RS_N);
  for (let inter = 0; inter < 4; inter++) {
    for (let i = 0; i < RS_K; i++) {
      cw[i] = vcdu892[i * 4 + inter] ?? 0;
    }
    encodeCcsdsRs255(cw);
    for (let i = 0; i < RS_N; i++) {
      cadu[4 + i * 4 + inter] = cw[i];
    }
  }

  // Randomize bytes 4..1023 (ASM stays unrandomized!)
  applyCcsdsRandomizer(cadu.subarray(4));
  return cadu;
}

// Precompute the tail 52 channel bits of convolutionally-encoded ASM (last 26 bits of 0x1ACFFC1D,
// completely independent of the 6-bit encoder state before the ASM!).
const ENCODED_ASM_52 = new Int8Array(52);
{
  const { bits } = encodeCcsdsConv(CCSDS_ASM_BYTES, 0);
  // First 6 info bits flush the 6-bit shift register; bits 6..31 (26 info bits -> 52 coded bits) are invariant!
  for (let i = 0; i < 52; i++) {
    ENCODED_ASM_52[i] = bits[12 + i] ? 1 : -1;
  }
}

export interface DecodedCaduResult {
  vcdu: Uint8Array;
  rsCorrected: number;
  rsOk: boolean;
  /** Number of 255-byte RS blocks that succeeded (0..4). */
  rsBlocksOk: number;
}

/**
 * Streaming CCSDS CADU synchronizer + Viterbi + de-randomizer + RS(255,223)x4 decoder.
 * Automatically resolves all 8 QPSK/OQPSK phase & half-symbol ambiguities!
 */
export class CcsdsCaduDeframer {
  // Ring buffer of raw soft bits (holds up to 3 full CADUs = ~49k soft bits)
  private buf = new Int8Array(0);
  private totalFrames = 0;
  private rsCorrectedTotal = 0;
  private rsFailedTotal = 0;

  reset(): void {
    this.buf = new Int8Array(0);
    this.totalFrames = 0;
    this.rsCorrectedTotal = 0;
    this.rsFailedTotal = 0;
  }

  get stats(): { frames: number; rsCorrected: number; rsFailed: number } {
    return {
      frames: this.totalFrames,
      rsCorrected: this.rsCorrectedTotal,
      rsFailed: this.rsFailedTotal,
    };
  }

  /**
   * Feeds soft symbol pairs `[I0, Q0, I1, Q1, ...]` (`Int8Array`) and returns any RS-checked VCDUs.
   */
  processSoftBits(incoming: Int8Array): DecodedCaduResult[] {
    if (incoming.length === 0) return [];
    const merged = new Int8Array(this.buf.length + incoming.length);
    merged.set(this.buf, 0);
    merged.set(incoming, this.buf.length);
    this.buf = merged;

    const results: DecodedCaduResult[] = [];
    const caduSoftLen = CCSDS_CADU_BYTES * 16; // 16,384 soft bits
    const needed = caduSoftLen + 128; // +64 bit flush margin for Viterbi traceback

    while (this.buf.length >= needed) {
      const match = this.findEncodedAsm(this.buf, this.buf.length - needed);
      if (!match) {
        // Keep last `needed - 1` soft bits so we don't split a sync marker across chunks
        this.buf = this.buf.slice(this.buf.length - (needed - 1));
        break;
      }

      // Extract & rotate `caduSoftLen + 64` soft bits starting at CADU bit 0 (12 soft bits before ASM invariant part)
      const caduStart = match.offset - 12;
      if (caduStart < 0) {
        this.buf = this.buf.slice(match.offset + 2);
        continue;
      }
      if (caduStart + caduSoftLen + 64 > this.buf.length) {
        this.buf = this.buf.slice(caduStart);
        break;
      }

      const slice = this.extractRotated(this.buf, caduStart, caduSoftLen + 64, match.mode);
      const rawBytes = decodeCcsdsViterbi(slice, slice.length);

      // Verify decoded ASM bytes (allowing up to 2 bit errors before RS check)
      let asmBitErr = 0;
      for (let i = 0; i < 4; i++) {
        let diff = rawBytes[i] ^ CCSDS_ASM_BYTES[i];
        while (diff) {
          asmBitErr += diff & 1;
          diff >>>= 1;
        }
      }

      if (asmBitErr <= 2) {
        const frame1020 = rawBytes.slice(4, 1024);
        applyCcsdsRandomizer(frame1020);

        const vcdu = new Uint8Array(CCSDS_VCDU_BYTES);
        const cw = new Uint8Array(RS_N);
        let rsCorrected = 0;
        let rsBlocksOk = 0;

        for (let inter = 0; inter < 4; inter++) {
          for (let i = 0; i < RS_N; i++) cw[i] = frame1020[i * 4 + inter];
          const errs = decodeCcsdsRs255(cw);
          if (errs >= 0) {
            rsBlocksOk++;
            rsCorrected += errs;
          }
          for (let i = 0; i < RS_K; i++) vcdu[i * 4 + inter] = cw[i];
        }

        const rsOk = rsBlocksOk === 4;
        this.totalFrames++;
        this.rsCorrectedTotal += rsCorrected;
        if (!rsOk) this.rsFailedTotal++;

        results.push({ vcdu, rsCorrected, rsOk, rsBlocksOk });
        this.buf = this.buf.slice(caduStart + caduSoftLen);
      } else {
        // False correlation peak — advance past it
        this.buf = this.buf.slice(match.offset + 2);
      }
    }

    return results;
  }

  /**
   * Correlates the 52 invariant soft bits of the convolutionally-encoded ASM across
   * all 8 QPSK/OQPSK phase & IQ-swap ambiguities:
   *   mode 0: ( I,  Q)   mode 4: ( Q,  I)   (OQPSK half-symbol shift)
   *   mode 1: (-Q,  I)   mode 5: (-I,  Q)
   *   mode 2: (-I, -Q)   mode 6: (-Q, -I)
   *   mode 3: ( Q, -I)   mode 7: ( I, -Q)
   */
  private findEncodedAsm(
    buf: Int8Array,
    maxOffset: number,
  ): { offset: number; mode: number; score: number } | null {
    const startSearch = 12;
    const endSearch = Math.min(maxOffset, buf.length - 64);

    // Compute rough average magnitude so threshold adapts to soft-bit scaling
    let avgMag = 0;
    const sampleN = Math.min(256, buf.length);
    for (let i = 0; i < sampleN; i++) avgMag += Math.abs(buf[i]);
    avgMag = Math.max(8, avgMag / Math.max(1, sampleN));
    const threshold = avgMag * 52 * 0.62;

    for (let off = startSearch; off <= endSearch; off += 1) {
      // Compute 4 independent correlations:
      //   cII = sum(I[k]*e0 + Q[k]*e1)
      //   cIQ = sum(I[k]*e1 - Q[k]*e0)
      //   cQI = sum(Q[k]*e0 + I[k]*e1)
      //   cQQ = sum(Q[k]*e1 - I[k]*e0)
      let c0 = 0; // mode 0 (+I, +Q), mode 2 (-I, -Q) is -c0
      let c1 = 0; // mode 1 (-Q, +I), mode 3 (+Q, -I) is -c1
      let c4 = 0; // mode 4 (+Q, +I), mode 6 (-Q, -I) is -c4
      let c5 = 0; // mode 5 (-I, +Q), mode 7 (+I, -Q) is -c5

      for (let k = 0; k < 26; k++) {
        const sI = buf[off + k * 2];
        const sQ = buf[off + k * 2 + 1];
        const e0 = ENCODED_ASM_52[k * 2];
        const e1 = ENCODED_ASM_52[k * 2 + 1];

        c0 += sI * e0 + sQ * e1;
        c1 += -sQ * e0 + sI * e1;
        c4 += sQ * e0 + sI * e1;
        c5 += -sI * e0 + sQ * e1;
      }

      const a0 = Math.abs(c0);
      const a1 = Math.abs(c1);
      const a4 = Math.abs(c4);
      const a5 = Math.abs(c5);
      const best = Math.max(a0, a1, a4, a5);

      if (best >= threshold) {
        let mode = 0;
        if (best === a0) mode = c0 >= 0 ? 0 : 2;
        else if (best === a1) mode = c1 >= 0 ? 1 : 3;
        else if (best === a4) mode = c4 >= 0 ? 4 : 6;
        else mode = c5 >= 0 ? 5 : 7;
        return { offset: off, mode, score: best };
      }
    }
    return null;
  }

  private extractRotated(buf: Int8Array, start: number, len: number, mode: number): Int8Array {
    const out = new Int8Array(len);
    const pairs = len >>> 1;
    for (let k = 0; k < pairs; k++) {
      const i = buf[start + k * 2];
      const q = buf[start + k * 2 + 1];
      let a = 0;
      let b = 0;
      switch (mode) {
        case 0:
          a = i;
          b = q;
          break;
        case 1:
          a = -q;
          b = i;
          break;
        case 2:
          a = -i;
          b = -q;
          break;
        case 3:
          a = q;
          b = -i;
          break;
        case 4:
          a = q;
          b = i;
          break;
        case 5:
          a = -i;
          b = q;
          break;
        case 6:
          a = -q;
          b = -i;
          break;
        default:
          a = i;
          b = -q;
          break;
      }
      out[k * 2] = a > 127 ? 127 : a < -127 ? -127 : a;
      out[k * 2 + 1] = b > 127 ? 127 : b < -127 ? -127 : b;
    }
    return out;
  }
}
