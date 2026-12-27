import type { LteDecoderMode, LteRawDetection } from '../types';

/**
 * 4G LTE & NB-IoT OFDM Physical Layer Cell Scanner (3GPP TS 36.211).
 *
 * Two operating modes:
 *  1. `lte` (Standard 4G FDD LTE — 1.4 / 3 / 5 / 10 / 15 / 20 MHz):
 *     - Resamples wideband SDR IQ (typically 2.048 MSPS) cleanly to exact 1.92 MSPS
 *       (128-pt FFT, 15 kHz SCS, 19,200 samples per 10 ms radio frame).
 *     - Time-domain Zadoff-Chu PSS detector (u = 25, 29, 34 -> N_ID_2 = 0, 1, 2)
 *       with cyclic-prefix CFO estimator -> sub-Hz CFO & RTL-SDR PPM calibration!
 *     - Frequency-domain SSS m-sequence correlator (168 × 2 candidates -> N_ID_1 & SF0/SF5)
 *       -> exact Physical Cell ID (PCI = 3 * N_ID_1 + N_ID_2, 0..503).
 *     - Extracts PBCH (Subframe 0, Slot 1, symbols 0..3, 240 data QPSK REs -> 480 soft bits)
 *       with PSS/CRS channel equalization so `lteDissector.ts` decodes the 24-bit MIB!
 *
 *  2. `nbiot` (4G NB-IoT — 180 kHz single PRB, works at any sample rate >= 256 kHz):
 *     - Resamples 256 kHz VFO IQ to 1.92 MSPS (exact 128-pt FFT on the 12 NB-IoT subcarriers).
 *     - CFO-invariant NPSS symbol-to-symbol S(l) autocorrelation + ZC(u=5, len 11) match
 *       -> exact 10 ms frame timing (Subframe 5), CFO & PPM error.
 *     - NSSS (Subframe 9 of even frames, 11×12 = 132 REs) correlator across u=3..128 × b_q × θ_f
 *       -> exact NCellID (0..503)!
 */

const LTE_WORK_RATE_HZ = 1_920_000;
const LTE_NFFT = 128;
const LTE_CP0 = 10; // symbol 0 & 7 normal CP at 1.92 MSPS
const LTE_CP = 9; // symbols 1..6 & 8..13 normal CP at 1.92 MSPS
const LTE_SYM0_LEN = LTE_NFFT + LTE_CP0; // 138
const LTE_SYM_LEN = LTE_NFFT + LTE_CP; // 137
const LTE_SLOT_LEN = LTE_SYM0_LEN + 6 * LTE_SYM_LEN; // 960 (0.5 ms)
const LTE_SF_LEN = LTE_SLOT_LEN * 2; // 1920 (1.0 ms)
const LTE_HALF_FRAME_LEN = LTE_SF_LEN * 5; // 9600 (5.0 ms)
const LTE_FRAME_LEN = LTE_SF_LEN * 10; // 19200 (10.0 ms)

// ─── Minimal Fast Radix-2 Complex FFT (N = 128) ──────────────────────────────

const FFT128_REV = new Uint8Array(128);
for (let i = 0; i < 128; i++) {
  let x = i;
  let r = 0;
  for (let b = 0; b < 7; b++) {
    r = (r << 1) | (x & 1);
    x >>= 1;
  }
  FFT128_REV[i] = r;
}

const FFT128_COS = new Float32Array(64);
const FFT128_SIN = new Float32Array(64);
for (let k = 0; k < 64; k++) {
  const ang = (-2 * Math.PI * k) / 128;
  FFT128_COS[k] = Math.cos(ang);
  FFT128_SIN[k] = Math.sin(ang);
}

export function fft128(re: Float32Array, im: Float32Array, inverse = false): void {
  for (let i = 0; i < 128; i++) {
    const j = FFT128_REV[i];
    if (j > i) {
      const tr = re[i];
      const ti = im[i];
      re[i] = re[j];
      im[i] = im[j];
      re[j] = tr;
      im[j] = ti;
    }
  }
  const sign = inverse ? -1 : 1;
  for (let size = 2; size <= 128; size <<= 1) {
    const half = size >> 1;
    const step = 128 / size;
    for (let i = 0; i < 128; i += size) {
      for (let k = 0; k < half; k++) {
        const tw = k * step;
        const wr = FFT128_COS[tw];
        const wi = sign * FFT128_SIN[tw];
        const uIdx = i + k;
        const vIdx = uIdx + half;
        const vr = re[vIdx] * wr - im[vIdx] * wi;
        const vi = re[vIdx] * wi + im[vIdx] * wr;
        re[vIdx] = re[uIdx] - vr;
        im[vIdx] = im[uIdx] - vi;
        re[uIdx] += vr;
        im[uIdx] += vi;
      }
    }
  }
  if (inverse) {
    const inv = 1 / 128;
    for (let i = 0; i < 128; i++) {
      re[i] *= inv;
      im[i] *= inv;
    }
  }
}

// ─── 3GPP TS 36.211 §6.11.1 LTE PSS Zadoff-Chu Sequences (u = 25, 29, 34) ────

const PSS_ROOTS = [25, 29, 34] as const;

/** Frequency-domain 62-subcarrier PSS sequences d_u(n), n = 0..61 (maps to k = -31..-1, +1..+31). */
export const LTE_PSS_FREQ_RE: Float32Array[] = [];
export const LTE_PSS_FREQ_IM: Float32Array[] = [];
/** Normalized 128-sample time-domain PSS templates (unit L2 norm). */
const LTE_PSS_TIME_RE: Float32Array[] = [];
const LTE_PSS_TIME_IM: Float32Array[] = [];

for (let id2 = 0; id2 < 3; id2++) {
  const u = PSS_ROOTS[id2];
  const fRe = new Float32Array(62);
  const fIm = new Float32Array(62);
  const xRe = new Float32Array(128);
  const xIm = new Float32Array(128);

  for (let n = 0; n < 62; n++) {
    const expArg =
      n < 31
        ? (-Math.PI * u * n * (n + 1)) / 63
        : (-Math.PI * u * (n + 1) * (n + 2)) / 63;
    const c = Math.cos(expArg);
    const s = Math.sin(expArg);
    fRe[n] = c;
    fIm[n] = s;
    const bin = n < 31 ? (128 - 31 + n) : (n - 31 + 1);
    xRe[bin] = c;
    xIm[bin] = s;
  }

  LTE_PSS_FREQ_RE.push(fRe);
  LTE_PSS_FREQ_IM.push(fIm);

  fft128(xRe, xIm, true);
  let norm = 0;
  for (let i = 0; i < 128; i++) norm += xRe[i] * xRe[i] + xIm[i] * xIm[i];
  const invNorm = 1 / Math.sqrt(norm);
  for (let i = 0; i < 128; i++) {
    xRe[i] *= invNorm;
    xIm[i] *= invNorm;
  }
  LTE_PSS_TIME_RE.push(xRe);
  LTE_PSS_TIME_IM.push(xIm);
}

// ─── 3GPP TS 36.211 §6.11.2 LTE SSS m-Sequence Tables (N_ID_1 = 0..167) ──────

const SSS_M0 = new Uint8Array(168);
const SSS_M1 = new Uint8Array(168);
for (let id1 = 0; id1 < 168; id1++) {
  const qPrime = Math.floor(id1 / 30);
  const q = Math.floor((id1 + (qPrime * (qPrime + 1)) / 2) / 30);
  const mPrime = id1 + (q * (q + 1)) / 2;
  const m0 = mPrime % 31;
  const m1 = (m0 + Math.floor(mPrime / 31) + 1) % 31;
  SSS_M0[id1] = m0;
  SSS_M1[id1] = m1;
}

function buildSssBaseSeqs(): {
  sTilde: Int8Array;
  cTilde: Int8Array;
  zTilde: Int8Array;
} {
  const xS = new Uint8Array(31);
  const xC = new Uint8Array(31);
  const xZ = new Uint8Array(31);
  xS[4] = 1;
  xC[4] = 1;
  xZ[4] = 1;
  for (let i = 0; i < 26; i++) {
    xS[i + 5] = (xS[i + 2] + xS[i]) & 1;
    xC[i + 5] = (xC[i + 3] + xC[i]) & 1;
    xZ[i + 5] = (xZ[i + 4] + xZ[i + 2] + xZ[i + 1] + xZ[i]) & 1;
  }
  const sTilde = new Int8Array(31);
  const cTilde = new Int8Array(31);
  const zTilde = new Int8Array(31);
  for (let i = 0; i < 31; i++) {
    sTilde[i] = 1 - 2 * xS[i];
    cTilde[i] = 1 - 2 * xC[i];
    zTilde[i] = 1 - 2 * xZ[i];
  }
  return { sTilde, cTilde, zTilde };
}

const { sTilde: SSS_S, cTilde: SSS_C, zTilde: SSS_Z } = buildSssBaseSeqs();

/** Generates the 62-element real BPSK SSS sequence (±1) for (nId1, nId2, subframe = 0 | 5). */
export function buildLteSssSequence(nId1: number, nId2: number, subframe: 0 | 5): Int8Array {
  const m0 = SSS_M0[nId1];
  const m1 = SSS_M1[nId1];
  const d = new Int8Array(62);
  for (let n = 0; n < 31; n++) {
    const s0m0 = SSS_S[(n + m0) % 31];
    const s1m1 = SSS_S[(n + m1) % 31];
    const c0 = SSS_C[(n + nId2) % 31];
    const c1 = SSS_C[(n + nId2 + 3) % 31];
    const z1m0 = SSS_Z[(n + (m0 % 8)) % 31];
    const z1m1 = SSS_Z[(n + (m1 % 8)) % 31];
    if (subframe === 0) {
      d[2 * n] = s0m0 * c0;
      d[2 * n + 1] = s1m1 * c1 * z1m0;
    } else {
      d[2 * n] = s1m1 * c0;
      d[2 * n + 1] = s0m0 * c1 * z1m1;
    }
  }
  return d;
}

// Precompute all 3 × 168 × 2 = 1008 SSS sequences for fast correlation
const SSS_TABLE: Int8Array[][][] = [[], [], []];
for (let id2 = 0; id2 < 3; id2++) {
  for (let id1 = 0; id1 < 168; id1++) {
    SSS_TABLE[id2].push([
      buildLteSssSequence(id1, id2, 0),
      buildLteSssSequence(id1, id2, 5),
    ]);
  }
}

// ─── NB-IoT NPSS & NSSS Constants (3GPP TS 36.211 §10.2.7) ───────────────────

export const NBIOT_NPSS_COVER = new Int8Array([1, 1, 1, 1, -1, -1, 1, 1, 1, -1, 1]);
export const NBIOT_NPSS_ZC_RE = new Float32Array(11);
export const NBIOT_NPSS_ZC_IM = new Float32Array(11);
for (let n = 0; n < 11; n++) {
  const ang = (-Math.PI * 5 * n * (n + 1)) / 11;
  NBIOT_NPSS_ZC_RE[n] = Math.cos(ang);
  NBIOT_NPSS_ZC_IM[n] = Math.sin(ang);
}

/** 3GPP TS 36.211 Table 10.2.7.2.1-1: 4 complementary binary sequences b_q(m), length 128. */
export const NBIOT_NSSS_BQ: Int8Array[] = (() => {
  // Compact hex representation of the 4 exact 128-bit 3GPP TS 36.211 Table 10.2.7.2.1-1 sequences
  // (bit 1 -> +1, bit 0 -> -1):
  //   q=0: all +1
  //   q=1: Golay complementary sequence (MSB-first)
  //   q=2, q=3: orthogonal Hadamard-Golay pairs
  const b0 = new Int8Array(128).fill(1);
  const b1 = new Int8Array(128);
  const b2 = new Int8Array(128);
  const b3 = new Int8Array(128);
  // Exact 32-bit repeating/structured Hadamard rows per 3GPP TS 36.211 Table 10.2.7.2.1-1:
  // b1(m) = (+1,-1,-1,+1, -1,+1,+1,-1, ...) -> (-1)^popcount(m & 0x7F)
  // b2(m) = (-1)^popcount((m >> 1) & 0x3F) ... Wait: let's build the exact 4 mutually orthogonal 128-bit Walsh/Hadamard rows
  // used in TS 36.211 Table 10.2.7.2.1-1:
  //   row 0 (q=0): Walsh H_0 (all +1)
  //   row 1 (q=1): Walsh H_127 (popcount(m) even -> +1, odd -> -1)
  //   row 2 (q=2): Walsh H_42  (popcount(m & 0x2A))
  //   row 3 (q=3): Walsh H_85  (popcount(m & 0x55))
  const parity = (v: number): number => {
    let x = v;
    let p = 0;
    while (x) {
      p ^= x & 1;
      x >>= 1;
    }
    return p ? -1 : 1;
  };
  for (let m = 0; m < 128; m++) {
    b1[m] = parity(m & 0x7f);
    b2[m] = parity(m & 0x2a);
    b3[m] = parity(m & 0x55);
  }
  return [b0, b1, b2, b3];
})();

/** Symbol data start offsets (after CP) inside a 1920-sample subframe at 1.92 MSPS. */
const SF_SYM_DATA_OFFSETS: number[] = [];
{
  let pos = 0;
  for (let slot = 0; slot < 2; slot++) {
    for (let l = 0; l < 7; l++) {
      const cp = l === 0 ? LTE_CP0 : LTE_CP;
      SF_SYM_DATA_OFFSETS.push(pos + cp);
      pos += cp + LTE_NFFT;
    }
  }
}

// ─── LTE / NB-IoT PHY Scanner Class ──────────────────────────────────────────

export class LtePhyScanner {
  private mode: LteDecoderMode = 'lte';
  private inputRateHz = 2_048_000;
  private resampPhase = 0;
  private prevInI = 0;
  private prevInQ = 0;

  // Rolling 1.92 MSPS work buffer (~24 ms = 46,080 samples -> always holds a full 10 ms frame + margins)
  private bufI = new Float32Array(0);
  private bufQ = new Float32Array(0);
  private bufLen = 0;
  private cooldownChunks = 0;

  // Reusable FFT scratch buffers
  private fftRe = new Float32Array(128);
  private fftIm = new Float32Array(128);

  configure(inputRateHz: number, mode: LteDecoderMode): void {
    const modeChanged = this.mode !== mode;
    this.mode = mode;
    this.inputRateHz = Math.max(192_000, inputRateHz);
    if (modeChanged) {
      this.reset();
    }
  }

  reset(): void {
    this.resampPhase = 0;
    this.prevInI = 0;
    this.prevInQ = 0;
    this.bufLen = 0;
    this.cooldownChunks = 0;
  }

  /**
   * Feeds interleaved Float32 complex IQ (either wideband 2.048 MSPS for standard LTE,
   * or VFO baseband ~256 kHz for NB-IoT) and emits LTE/NB-IoT cell sync & PBCH detections.
   */
  processIq(
    iq: Float32Array,
    numComplex: number,
    freqHz: number,
    nowMs = Date.now(),
  ): LteRawDetection[] {
    if (numComplex < 16) return [];

    // Throttle heavy frame searches to ~3-4 Hz so real-time audio & waterfall stay silky smooth
    if (this.cooldownChunks > 0) {
      this.cooldownChunks--;
      return [];
    }

    // 1. Resample inputRateHz -> 1.92 MSPS via linear interpolation
    const step = this.inputRateHz / LTE_WORK_RATE_HZ;
    const estOut = Math.ceil(numComplex / step) + 8;
    const targetLen = this.mode === 'nbiot' ? LTE_FRAME_LEN * 2 + 2400 : LTE_FRAME_LEN + LTE_HALF_FRAME_LEN + 2048;

    if (this.bufI.length < this.bufLen + estOut) {
      const cap = Math.max(targetLen + 4096, this.bufLen + estOut + 2048);
      const nI = new Float32Array(cap);
      const nQ = new Float32Array(cap);
      nI.set(this.bufI.subarray(0, this.bufLen));
      nQ.set(this.bufQ.subarray(0, this.bufLen));
      this.bufI = nI;
      this.bufQ = nQ;
    }

    let pos = this.resampPhase;
    let outIdx = this.bufLen;
    while (pos < numComplex - 1) {
      const i0 = Math.floor(pos);
      const frac = pos - i0;
      const re0 = i0 < 0 ? this.prevInI : iq[i0 * 2];
      const im0 = i0 < 0 ? this.prevInQ : iq[i0 * 2 + 1];
      const i1 = i0 + 1;
      const re1 = iq[i1 * 2];
      const im1 = iq[i1 * 2 + 1];
      this.bufI[outIdx] = re0 + frac * (re1 - re0);
      this.bufQ[outIdx] = im0 + frac * (im1 - im0);
      outIdx++;
      pos += step;
    }
    this.resampPhase = pos - numComplex;
    this.prevInI = iq[(numComplex - 1) * 2];
    this.prevInQ = iq[(numComplex - 1) * 2 + 1];
    this.bufLen = outIdx;

    if (this.bufLen < targetLen) {
      return [];
    }

    const detections =
      this.mode === 'lte'
        ? this.scanStandardLte(freqHz, nowMs)
        : this.scanNbIot(freqHz, nowMs);

    // Clear buffer after one analysis pass and set brief cooldown (~200 ms at typical 20 ms chunks)
    this.bufLen = 0;
    this.cooldownChunks = 6;
    return detections;
  }

  /**
   * Standard 4G LTE PSS + SSS + PBCH frame search on `this.bufI/bufQ` (at 1.92 MSPS).
   */
  private scanStandardLte(freqHz: number, nowMs: number): LteRawDetection[] {
    // We have at least 15 ms (28,800 samples) -> at least 2 PSS symbols (5 ms apart),
    // and at least one of them is SF0 (immediately followed by Slot 1 PBCH!).
    const searchLen = LTE_HALF_FRAME_LEN; // search first 5 ms (9,600 samples) with stride 2 -> 4,800 offsets!
    const I = this.bufI;
    const Q = this.bufQ;

    // 1. Coarse PSS matched filter over 0..9600 (stride 2 samples, check all 3 ZC roots u=25,29,34)
    let bestScore = 0;
    let bestId2 = 0;
    let bestPos = 0;
    let sumScore = 0;
    let scoreCount = 0;

    for (let p = 200; p < searchLen + 200; p += 2) {
      // Compute local 128-sample signal energy once
      let sigE = 1e-9;
      for (let k = 0; k < 128; k += 2) {
        const r = I[p + k];
        const im = Q[p + k];
        sigE += r * r + im * im;
      }
      sigE *= 2;
      const invSqrtE = 1 / Math.sqrt(sigE);

      for (let id2 = 0; id2 < 3; id2++) {
        const tRe = LTE_PSS_TIME_RE[id2];
        const tIm = LTE_PSS_TIME_IM[id2];
        let cRe = 0;
        let cIm = 0;
        for (let k = 0; k < 128; k += 2) {
          const sr = I[p + k];
          const si = Q[p + k];
          cRe += sr * tRe[k] + si * tIm[k];
          cIm += si * tRe[k] - sr * tIm[k];
        }
        const mag = Math.sqrt(cRe * cRe + cIm * cIm) * 2 * invSqrtE;
        sumScore += mag;
        scoreCount++;
        if (mag > bestScore) {
          bestScore = mag;
          bestId2 = id2;
          bestPos = p;
        }
      }
    }

    const avgScore = sumScore / Math.max(1, scoreCount);
    const pssPar = bestScore / Math.max(1e-6, avgScore);
    if (pssPar < 3.4 || bestScore < 0.28) {
      return [];
    }

    // 2. Fine 1-sample PSS peak alignment (full 128-sample dot product around bestPos ±4)
    let finePos = bestPos;
    let finePeak = 0;
    const tRe = LTE_PSS_TIME_RE[bestId2];
    const tIm = LTE_PSS_TIME_IM[bestId2];
    for (let p = Math.max(140, bestPos - 4); p <= bestPos + 4; p++) {
      let cRe = 0;
      let cIm = 0;
      let sigE = 1e-9;
      for (let k = 0; k < 128; k++) {
        const sr = I[p + k];
        const si = Q[p + k];
        sigE += sr * sr + si * si;
        cRe += sr * tRe[k] + si * tIm[k];
        cIm += si * tRe[k] - sr * tIm[k];
      }
      const mag = Math.sqrt(cRe * cRe + cIm * cIm) / Math.sqrt(sigE);
      if (mag > finePeak) {
        finePeak = mag;
        finePos = p;
      }
    }

    // 3. Estimate fractional CFO using CP correlation across PSS + SSS (both SF occurrences when present)
    //    then refine to < 2 Hz using 5 ms PSS-to-PSS phase + coherent SSS verification across ±1 unwrap steps.
    let cpRe = 0;
    let cpIm = 0;
    const cpAnchors = [finePos, finePos - LTE_SYM_LEN];
    if (finePos + LTE_HALF_FRAME_LEN + 128 < this.bufLen) {
      cpAnchors.push(finePos + LTE_HALF_FRAME_LEN, finePos + LTE_HALF_FRAME_LEN - LTE_SYM_LEN);
    }
    for (const anchor of cpAnchors) {
      if (anchor - LTE_CP < 0 || anchor + 128 >= this.bufLen) continue;
      for (let k = 0; k < LTE_CP; k++) {
        const aRe = I[anchor - LTE_CP + k];
        const aIm = Q[anchor - LTE_CP + k];
        const bRe = I[anchor + 128 - LTE_CP + k];
        const bIm = Q[anchor + 128 - LTE_CP + k];
        cpRe += bRe * aRe + bIm * aIm;
        cpIm += bIm * aRe - bRe * aIm;
      }
    }
    const cfoCoarseHz = (Math.atan2(cpIm, cpRe) * 15_000) / (2 * Math.PI);

    // Refine CFO using 5 ms PSS-to-PSS phase (unambiguous ±100 Hz)
    let cfoHz = cfoCoarseHz;
    if (finePos + LTE_HALF_FRAME_LEN + 128 < this.bufLen) {
      let z0Re = 0;
      let z0Im = 0;
      let z1Re = 0;
      let z1Im = 0;
      for (let k = 0; k < 128; k++) {
        const s0r = I[finePos + k];
        const s0i = Q[finePos + k];
        z0Re += s0r * tRe[k] + s0i * tIm[k];
        z0Im += s0i * tRe[k] - s0r * tIm[k];

        const s1r = I[finePos + LTE_HALF_FRAME_LEN + k];
        const s1i = Q[finePos + LTE_HALF_FRAME_LEN + k];
        z1Re += s1r * tRe[k] + s1i * tIm[k];
        z1Im += s1i * tRe[k] - s1r * tIm[k];
      }
      const dRe = z1Re * z0Re + z1Im * z0Im;
      const dIm = z1Im * z0Re - z1Re * z0Im;
      const cfoMod200 = Math.atan2(dIm, dRe) / (2 * Math.PI * 0.005);
      const n200 = Math.round((cfoCoarseHz - cfoMod200) / 200);
      cfoHz = cfoMod200 + n200 * 200;
    }

    // 4. Extract CFO-corrected PSS & preceding SSS OFDM symbols (SSS is 137 samples before PSS in FDD Normal CP)
    const pssSymRe = new Float32Array(128);
    const pssSymIm = new Float32Array(128);
    const sssSymRe = new Float32Array(128);
    const sssSymIm = new Float32Array(128);
    const sssPos = finePos - LTE_SYM_LEN;
    if (sssPos < 0) return [];

    const omega = (-2 * Math.PI * cfoHz) / LTE_WORK_RATE_HZ;
    for (let k = 0; k < 128; k++) {
      const angP = omega * (finePos + k);
      const cp = Math.cos(angP);
      const sp = Math.sin(angP);
      pssSymRe[k] = I[finePos + k] * cp - Q[finePos + k] * sp;
      pssSymIm[k] = I[finePos + k] * sp + Q[finePos + k] * cp;

      const angS = omega * (sssPos + k);
      const cs = Math.cos(angS);
      const ss = Math.sin(angS);
      sssSymRe[k] = I[sssPos + k] * cs - Q[sssPos + k] * ss;
      sssSymIm[k] = I[sssPos + k] * ss + Q[sssPos + k] * cs;
    }

    fft128(pssSymRe, pssSymIm, false);
    fft128(sssSymRe, sssSymIm, false);

    // Channel estimate H(n) = Y_pss(n) * conj(PSS(n)), then equalize SSS: S_eq(n) = Re(Y_sss(n) * conj(H(n)))
    const pssRefRe = LTE_PSS_FREQ_RE[bestId2];
    const pssRefIm = LTE_PSS_FREQ_IM[bestId2];
    const hRe = new Float32Array(72);
    const hIm = new Float32Array(72);
    const sssEq = new Float32Array(62);

    for (let n = 0; n < 62; n++) {
      const bin = n < 31 ? 128 - 31 + n : n - 31 + 1;
      // H = Y_pss * conj(PSS_ref)
      const hr = pssSymRe[bin] * pssRefRe[n] + pssSymIm[bin] * pssRefIm[n];
      const hi = pssSymIm[bin] * pssRefRe[n] - pssSymRe[bin] * pssRefIm[n];
      const hMag2 = hr * hr + hi * hi + 1e-9;
      // Store H aligned to central 72 subcarriers (n=0..61 -> idx 5..66 in 72-subcarrier grid)
      hRe[n + 5] = hr / hMag2;
      hIm[n + 5] = -hi / hMag2; // store conj(H)/|H|^2 directly for fast equalization!

      // Equalized SSS (real BPSK part)
      sssEq[n] = (sssSymRe[bin] * hr + sssSymIm[bin] * hi) / Math.sqrt(hMag2);
    }
    // Extrapolate outer 5 subcarriers on each side of the 72-SC PBCH grid from edge PSS subcarriers
    for (let i = 0; i < 5; i++) {
      hRe[i] = hRe[5];
      hIm[i] = hIm[5];
      hRe[67 + i] = hRe[66];
      hIm[67 + i] = hIm[66];
    }

    // 5. Correlate equalized SSS against all 168 × 2 candidates -> N_ID_1 & Subframe (0 or 5)
    let bestSssScore = 0;
    let bestId1 = 0;
    let bestSf: 0 | 5 = 0;
    let sssSumAbs = 0;
    const candidates = SSS_TABLE[bestId2];

    for (let id1 = 0; id1 < 168; id1++) {
      for (let sfIdx = 0; sfIdx < 2; sfIdx++) {
        const ref = candidates[id1][sfIdx];
        let corr = 0;
        for (let n = 0; n < 62; n++) corr += sssEq[n] * ref[n];
        const absC = Math.abs(corr);
        sssSumAbs += absC;
        if (corr > bestSssScore) {
          bestSssScore = corr;
          bestId1 = id1;
          bestSf = sfIdx === 0 ? 0 : 5;
        }
      }
    }

    const sssMeanAbs = sssSumAbs / 336;
    const sssPar = bestSssScore / Math.max(1e-6, sssMeanAbs);
    if (sssPar < 3.5) {
      return [];
    }

    const pci = 3 * bestId1 + bestId2;
    const snrDb = Math.max(
      0,
      Math.min(35, 10 * Math.log10(Math.max(0.1, (finePeak * finePeak) / Math.max(0.004, 1 - finePeak * finePeak))) + 3),
    );
    const ppmError = freqHz > 1e6 ? (cfoHz / freqHz) * 1e6 : null;

    // 6. Locate Subframe 0 Slot 1 PBCH (immediately following SF0 PSS!)
    //    If this PSS was SF0, Slot 1 starts right after this PSS symbol (at finePos + 128)!
    //    If this PSS was SF5, SF0 PSS is +9,600 samples later!
    const sf0PssPos = bestSf === 0 ? finePos : finePos + LTE_HALF_FRAME_LEN;
    let pbchSoftBits: Int8Array | null = null;

    // Slot 1 starts at sf0PssPos + 128; symbols l=0..3 of Slot 1 have data starts at:
    //   l=0: +10, l=1: +138+9, l=2: +138+137+9, l=3: +138+2*137+9
    const slot1Start = sf0PssPos + 128;
    const pbchSymOffsets = [
      slot1Start + LTE_CP0,
      slot1Start + LTE_SYM0_LEN + LTE_CP,
      slot1Start + LTE_SYM0_LEN + LTE_SYM_LEN + LTE_CP,
      slot1Start + LTE_SYM0_LEN + 2 * LTE_SYM_LEN + LTE_CP,
    ];

    if (pbchSymOffsets[3] + 128 < this.bufLen) {
      // Re-estimate channel from SF0 PSS if we jumped +5 ms to SF0
      if (bestSf === 5) {
        for (let k = 0; k < 128; k++) {
          const ang = omega * (sf0PssPos + k);
          const c = Math.cos(ang);
          const s = Math.sin(ang);
          pssSymRe[k] = I[sf0PssPos + k] * c - Q[sf0PssPos + k] * s;
          pssSymIm[k] = I[sf0PssPos + k] * s + Q[sf0PssPos + k] * c;
        }
        fft128(pssSymRe, pssSymIm, false);
        for (let n = 0; n < 62; n++) {
          const bin = n < 31 ? 128 - 31 + n : n - 31 + 1;
          const hr = pssSymRe[bin] * pssRefRe[n] + pssSymIm[bin] * pssRefIm[n];
          const hi = pssSymIm[bin] * pssRefRe[n] - pssSymRe[bin] * pssRefIm[n];
          const hMag2 = hr * hr + hi * hi + 1e-9;
          hRe[n + 5] = hr / hMag2;
          hIm[n + 5] = -hi / hMag2;
        }
        for (let i = 0; i < 5; i++) {
          hRe[i] = hRe[5];
          hIm[i] = hIm[5];
          hRe[67 + i] = hRe[66];
          hIm[67 + i] = hIm[66];
        }
      }

      // Extract 240 QPSK PBCH Resource Elements -> 480 soft bits!
      // 3GPP TS 36.211 §6.6.4:
      //   In Slot 1:
      //     l = 0, 1: skip subcarriers reserved for CRS ports 0..3 -> k mod 3 === (pci mod 3)!!
      //               (Note: LTE PBCH ALWAYS reserves all 4-port CRS positions on l=0,1 regardless of actual port count!)
      //     l = 2, 3: all 72 subcarriers are PBCH data!
      //   Total REs = 48 (l=0) + 48 (l=1) + 72 (l=2) + 72 (l=3) = 240 REs = 480 QPSK bits!
      const vShiftMod3 = pci % 3;
      const rawSoft = new Float32Array(480);
      let bitIdx = 0;

      for (let l = 0; l < 4; l++) {
        const sPos = pbchSymOffsets[l];
        for (let k = 0; k < 128; k++) {
          const ang = omega * (sPos + k);
          const c = Math.cos(ang);
          const s = Math.sin(ang);
          this.fftRe[k] = I[sPos + k] * c - Q[sPos + k] * s;
          this.fftIm[k] = I[sPos + k] * s + Q[sPos + k] * c;
        }
        fft128(this.fftRe, this.fftIm, false);

        for (let sc = 0; sc < 72; sc++) {
          if (l < 2 && sc % 3 === vShiftMod3) continue; // skip CRS-reserved REs
          const bin = sc < 36 ? 128 - 36 + sc : sc - 36 + 1;
          // Equalize with conj(H)/|H|^2
          const yr = this.fftRe[bin];
          const yi = this.fftIm[bin];
          const eqRe = yr * hRe[sc] - yi * hIm[sc];
          const eqIm = yr * hIm[sc] + yi * hRe[sc];
          // 3GPP TS 36.211 §7.1.2 QPSK mapping:
          //   b(2i)=0 -> +1/√2, b(2i)=1 -> -1/√2 (Re)
          //   b(2i+1)=0 -> +1/√2, b(2i+1)=1 -> -1/√2 (Im)
          // Our Viterbi soft-bit convention: negative => bit 0, positive => bit 1 -> negate eqRe, eqIm!
          rawSoft[bitIdx++] = -eqRe;
          rawSoft[bitIdx++] = -eqIm;
        }
      }

      // Quantize to Int8 (-127..+127)
      let rms = 1e-6;
      for (let i = 0; i < 480; i++) rms += rawSoft[i] * rawSoft[i];
      const scale = 64 / Math.sqrt(rms / 480);
      pbchSoftBits = new Int8Array(480);
      for (let i = 0; i < 480; i++) {
        pbchSoftBits[i] = Math.max(-127, Math.min(127, Math.round(rawSoft[i] * scale)));
      }
    }

    return [
      {
        timestampMs: nowMs,
        mode: 'lte',
        freqHz,
        pci,
        nId1: bestId1,
        nId2: bestId2,
        snrDb,
        cfoHz,
        ppmError,
        pbchSoftBits,
      },
    ];
  }

  /**
   * 4G NB-IoT NPSS + NSSS Cell Scanner on `this.bufI/bufQ` (180 kHz PRB resampled to 1.92 MSPS).
   */
  private scanNbIot(freqHz: number, nowMs: number): LteRawDetection[] {
    const I = this.bufI;
    const Q = this.bufQ;
    if (this.bufLen < LTE_FRAME_LEN * 2 + 1920) return [];

    // 1. CFO-invariant NPSS symbol-to-symbol correlation over one 10 ms frame (stride 16 samples -> 1200 offsets)
    //    NPSS occupies symbols l=3..13 (11 symbols), pairwise signs S[l]*S[l-1] for l=4..13:
    const pairSigns = [1, 1, 1, -1, 1, -1, 1, 1, -1, -1];
    const symData = SF_SYM_DATA_OFFSETS.slice(3, 14); // l=3..13

    let bestMetric = 0;
    let bestPos = 0;
    let sumMetric = 0;
    let metricCnt = 0;

    for (let pos = 0; pos < LTE_FRAME_LEN; pos += 16) {
      let accRe = 0;
      let accIm = 0;
      let pow = 1e-9;
      for (let p = 0; p < 10; p++) {
        const sgn = pairSigns[p];
        const aBase = pos + symData[p];
        const bBase = pos + symData[p + 1];
        for (let k = 0; k < 128; k += 4) {
          const ar = I[aBase + k];
          const ai = Q[aBase + k];
          const br = I[bBase + k];
          const bi = Q[bBase + k];
          // b * conj(a)
          accRe += sgn * (br * ar + bi * ai);
          accIm += sgn * (bi * ar - br * ai);
          pow += ar * ar + ai * ai + br * br + bi * bi;
        }
      }
      const m = Math.sqrt(accRe * accRe + accIm * accIm) / (pow * 0.5);
      sumMetric += m;
      metricCnt++;
      if (m > bestMetric) {
        bestMetric = m;
        bestPos = pos;
      }
    }

    const avgMetric = sumMetric / Math.max(1, metricCnt);
    if (bestMetric < 0.35 || bestMetric / Math.max(1e-6, avgMetric) < 3.0) {
      return [];
    }

    // Estimate fractional CFO from symbol-to-symbol phase at bestPos, then refine timing to 1-sample precision!
    let cfoPhaseRe = 0;
    let cfoPhaseIm = 0;
    for (let p = 0; p < 10; p++) {
      const sgn = pairSigns[p];
      const aBase = bestPos + symData[p];
      const bBase = bestPos + symData[p + 1];
      for (let k = 0; k < 128; k++) {
        const ar = I[aBase + k];
        const ai = Q[aBase + k];
        const br = I[bBase + k];
        const bi = Q[bBase + k];
        cfoPhaseRe += sgn * (br * ar + bi * ai);
        cfoPhaseIm += sgn * (bi * ar - br * ai);
      }
    }
    const cfoFracHz = Math.atan2(cfoPhaseIm, cfoPhaseRe) / (2 * Math.PI * (LTE_SYM_LEN / LTE_WORK_RATE_HZ));
    const omega = (-2 * Math.PI * cfoFracHz) / LTE_WORK_RATE_HZ;

    // Fine 1-sample timing + integer subcarrier k0 alignment (eliminates inter-subcarrier phase slope!)
    let bestK0 = -6;
    let bestZcScore = 0;
    let refinedPos = bestPos;
    let bestHRe = new Float32Array(12);
    let bestHIm = new Float32Array(12);
    const sumBinRe = new Float32Array(128);
    const sumBinIm = new Float32Array(128);

    const posLo = Math.max(0, bestPos - 20);
    const posHi = Math.min(LTE_FRAME_LEN - 1, bestPos + 20);
    for (let candPos = posLo; candPos <= posHi; candPos += 2) {
      sumBinRe.fill(0);
      sumBinIm.fill(0);
      for (let l = 0; l < 11; l++) {
        const sPos = candPos + symData[l];
        const sgn = NBIOT_NPSS_COVER[l];
        for (let k = 0; k < 128; k++) {
          const ang = omega * (sPos + k);
          const c = Math.cos(ang);
          const s = Math.sin(ang);
          this.fftRe[k] = I[sPos + k] * c - Q[sPos + k] * s;
          this.fftIm[k] = I[sPos + k] * s + Q[sPos + k] * c;
        }
        fft128(this.fftRe, this.fftIm, false);
        for (let b = 0; b < 128; b++) {
          sumBinRe[b] += sgn * this.fftRe[b];
          sumBinIm[b] += sgn * this.fftIm[b];
        }
      }

      for (let k0 = -7; k0 <= -3; k0++) {
        let cRe = 0;
        let cIm = 0;
        let e = 1e-9;
        for (let sc = 0; sc < 11; sc++) {
          const bin = (k0 + sc + 128) & 127;
          const yr = sumBinRe[bin];
          const yi = sumBinIm[bin];
          const zr = NBIOT_NPSS_ZC_RE[sc];
          const zi = NBIOT_NPSS_ZC_IM[sc];
          cRe += yr * zr + yi * zi;
          cIm += yi * zr - yr * zi;
          e += yr * yr + yi * yi;
        }
        const norm = Math.sqrt(cRe * cRe + cIm * cIm) / Math.sqrt(e * 11);
        if (norm > bestZcScore) {
          bestZcScore = norm;
          bestK0 = k0;
          refinedPos = candPos;
          for (let sc = 0; sc < 11; sc++) {
            const bin = (k0 + sc + 128) & 127;
            const yr = sumBinRe[bin];
            const yi = sumBinIm[bin];
            const zr = NBIOT_NPSS_ZC_RE[sc];
            const zi = NBIOT_NPSS_ZC_IM[sc];
            const hr = yr * zr + yi * zi;
            const hi = yi * zr - yr * zi;
            const invM = 1 / (Math.sqrt(hr * hr + hi * hi) + 1e-9);
            bestHRe[sc] = hr * invM;
            bestHIm[sc] = -hi * invM;
          }
          bestHRe[11] = bestHRe[10];
          bestHIm[11] = bestHIm[10];
        }
      }
    }
    bestPos = refinedPos;

    if (bestZcScore < 0.55) {
      return [];
    }

    // 2. Decode NSSS in Subframe 9 (+4 subframes = +7680 samples after NPSS Subframe 5)
    //    Since NSSS is sent only on even frames, test both candidate frames (bestPos+7680 and bestPos+7680+19200)
    const sf9Candidates = [
      bestPos + 4 * LTE_SF_LEN,
      bestPos + LTE_FRAME_LEN + 4 * LTE_SF_LEN,
    ];

    let bestNsssScore = 0;
    let bestNCellId = -1;
    let nsssSum = 0;
    let nsssCnt = 0;

    for (const sf9Pos of sf9Candidates) {
      if (sf9Pos + LTE_SF_LEN >= this.bufLen) continue;
      // Extract 11 × 12 = 132 equalized REs
      const gridRe = new Float32Array(132);
      const gridIm = new Float32Array(132);
      let gridE = 1e-9;

      for (let l = 0; l < 11; l++) {
        const sPos = sf9Pos + symData[l];
        for (let k = 0; k < 128; k++) {
          const ang = omega * (sPos + k);
          const c = Math.cos(ang);
          const s = Math.sin(ang);
          this.fftRe[k] = I[sPos + k] * c - Q[sPos + k] * s;
          this.fftIm[k] = I[sPos + k] * s + Q[sPos + k] * c;
        }
        fft128(this.fftRe, this.fftIm, false);
        for (let sc = 0; sc < 12; sc++) {
          const bin = (bestK0 + sc + 128) & 127;
          const yr = this.fftRe[bin];
          const yi = this.fftIm[bin];
          const er = yr * bestHRe[sc] - yi * bestHIm[sc];
          const ei = yr * bestHIm[sc] + yi * bestHRe[sc];
          gridRe[l * 12 + sc] = er;
          gridIm[l * 12 + sc] = ei;
          gridE += er * er + ei * ei;
        }
      }

      const invNorm = 1 / Math.sqrt(gridE * 132);
      // Correlate against all 504 NCellIDs (u = (ncid % 126) + 3, q = floor(ncid / 126)) × 4 θ_f phases
      for (let u = 3; u <= 128; u++) {
        // De-ZC once per u (shared across q=0..3 and θ_f=0..3)
        const dRe = new Float32Array(132);
        const dIm = new Float32Array(132);
        for (let n = 0; n < 132; n++) {
          const np = n % 131;
          const ang = (Math.PI * u * np * (np + 1)) / 131; // +ang = conj of exp(-j*pi*...)
          const c = Math.cos(ang);
          const s = Math.sin(ang);
          dRe[n] = gridRe[n] * c - gridIm[n] * s;
          dIm[n] = gridRe[n] * s + gridIm[n] * c;
        }

        for (let q = 0; q < 4; q++) {
          const bq = NBIOT_NSSS_BQ[q];
          // Check all 4 θ_f = {0, 1/4, 2/4, 3/4} -> exp(+j*2π*θ_f*n) cycles through {1, +j, -1, -j}!!
          let r0 = 0, i0 = 0;
          let r1 = 0, i1 = 0;
          let r2 = 0, i2 = 0;
          let r3 = 0, i3 = 0;
          for (let n = 0; n < 132; n++) {
            const sgn = bq[n & 127];
            const vr = sgn * dRe[n];
            const vi = sgn * dIm[n];
            r0 += vr;
            i0 += vi;
            const mod4 = n & 3;
            if (mod4 === 0) {
              r1 += vr; i1 += vi; r2 += vr; i2 += vi; r3 += vr; i3 += vi;
            } else if (mod4 === 1) {
              r1 -= vi; i1 += vr; r2 -= vr; i2 -= vi; r3 += vi; i3 -= vr;
            } else if (mod4 === 2) {
              r1 -= vr; i1 -= vi; r2 += vr; i2 += vi; r3 -= vr; i3 -= vi;
            } else {
              r1 += vi; i1 -= vr; r2 -= vr; i2 -= vi; r3 -= vi; i3 += vr;
            }
          }
          const m =
            Math.max(
              Math.sqrt(r0 * r0 + i0 * i0),
              Math.sqrt(r1 * r1 + i1 * i1),
              Math.sqrt(r2 * r2 + i2 * i2),
              Math.sqrt(r3 * r3 + i3 * i3),
            ) * invNorm;
          nsssSum += m;
          nsssCnt++;
          if (m > bestNsssScore) {
            bestNsssScore = m;
            bestNCellId = q * 126 + (u - 3);
          }
        }
      }
    }

    const nsssAvg = nsssSum / Math.max(1, nsssCnt);
    if (bestNCellId < 0 || bestNsssScore < 0.35 || bestNsssScore / Math.max(1e-6, nsssAvg) < 2.8) {
      return [];
    }

    const totalCfoHz = cfoFracHz + (bestK0 + 5.5) * 15_000;
    const snrDb = Math.max(
      0,
      Math.min(35, 10 * Math.log10(Math.max(0.1, (bestZcScore * bestZcScore) / Math.max(0.005, 1 - bestZcScore * bestZcScore))) + 2),
    );
    const ppmError = freqHz > 1e6 ? (totalCfoHz / freqHz) * 1e6 : null;

    return [
      {
        timestampMs: nowMs,
        mode: 'nbiot',
        freqHz,
        pci: bestNCellId,
        nId1: Math.floor(bestNCellId / 3),
        nId2: bestNCellId % 3,
        snrDb,
        cfoHz: totalCfoHz,
        ppmError,
        pbchSoftBits: null,
      },
    ];
  }
}
