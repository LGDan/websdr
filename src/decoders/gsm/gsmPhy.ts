import type { GsmRawBurst } from '../types';

/**
 * GSM 2G GMSK Physical Layer Scanner (3GPP TS 45.002 / TS 45.004).
 *
 * Uses Laurent-linearized coherent GMSK demodulation (OSR = 4 -> 1.0833 MSPS):
 *  1. Detects FCCH pure-tone bursts (+67,708.333 Hz for 148 symbols = 546 µs)
 *     to lock onto the tower's exact frequency and compute RTL-SDR PPM calibration error.
 *  2. Derotates CFO-corrected GMSK IQ by (-j)^k so the bit stream becomes pure coherent BPSK
 *     (zero differential error propagation; optimal soft-decision input for K=5 Viterbi).
 *  3. Correlates continuously against:
 *     - The 64-bit SCH extended training sequence (emits 78 coherent soft bits -> BSIC + TDMA FN).
 *     - The 8 GSM 26-bit Normal Burst TSCs (emits 114 coherent soft bits -> BCCH/CCCH L2/L3).
 */

export const GSM_SYMBOL_RATE_HZ = 1_625_000 / 6; // 270,833.3333... sym/s
export const GSM_FCCH_TONE_HZ = GSM_SYMBOL_RATE_HZ / 4; // +67,708.3333... Hz
const OSR = 4; // 4 samples per symbol -> 1,083,333.33 Hz
const WORK_RATE_HZ = GSM_SYMBOL_RATE_HZ * OSR;

/** 3GPP TS 45.002 §5.2.2 — 64-bit SCH Extended Training Sequence. */
export const GSM_SCH_SYNC_BITS = new Uint8Array([
  1, 0, 1, 1, 1, 0, 0, 1, 0, 1, 1, 0, 0, 0, 1, 0,
  0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 1, 1, 0, 1, 1,
  1, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1, 0, 1, 0, 0,
  0, 1, 0, 1, 1, 1, 1, 0, 0, 1, 0, 1, 0, 0, 1, 1,
]);

/** 3GPP TS 45.002 §5.2.3 — 8 Normal Burst Training Sequence Codes (26 bits each). */
export const GSM_TSC_BITS: Uint8Array[] = [
  new Uint8Array([0, 0, 1, 0, 0, 1, 0, 1, 1, 1, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 1, 1, 1]),
  new Uint8Array([0, 0, 1, 0, 1, 1, 0, 1, 1, 1, 0, 1, 1, 1, 1, 0, 0, 0, 1, 0, 1, 1, 0, 1, 1, 1]),
  new Uint8Array([0, 1, 0, 0, 0, 0, 1, 1, 1, 0, 1, 1, 1, 0, 1, 0, 0, 1, 0, 0, 0, 0, 1, 1, 1, 0]),
  new Uint8Array([0, 1, 0, 0, 0, 1, 1, 1, 1, 0, 1, 1, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 1, 1, 1, 0]),
  new Uint8Array([0, 0, 0, 1, 1, 0, 1, 0, 1, 1, 1, 0, 0, 1, 0, 0, 0, 0, 0, 1, 1, 0, 1, 0, 1, 1]),
  new Uint8Array([0, 1, 0, 0, 1, 1, 1, 0, 1, 0, 1, 1, 0, 0, 0, 0, 0, 1, 0, 0, 1, 1, 1, 0, 1, 0]),
  new Uint8Array([1, 0, 1, 0, 0, 1, 1, 1, 1, 1, 0, 1, 1, 0, 0, 0, 1, 0, 1, 0, 0, 1, 1, 1, 1, 1]),
  new Uint8Array([1, 1, 1, 0, 1, 1, 1, 1, 0, 0, 0, 1, 0, 0, 1, 0, 1, 1, 1, 0, 1, 1, 1, 1, 0, 0]),
];

/** Converts GSM burst bits (0 -> -1, 1 -> +1) into coherent Laurent-derotated complex reference: bit_k * (+j)^k. */
function buildCoherentRef(bits: Uint8Array): { re: Int8Array; im: Int8Array } {
  // Under GMSK: bit 0 -> +1, bit 1 -> -1 after (-j)^k derotation (equivalently z[k] ~ (1 - 2*b[k]) * j^k).
  // Wait: verify! If b[k] == b[k-1], d_hat = +1 => phase advances +pi/2 (* +j).
  // If b[k] != b[k-1], d_hat = -1 => phase advances -pi/2 (* -j = -1 * +j).
  // Thus s[k] = (1 - 2*b[k]) * j^k satisfies s[k]/s[k-1] = ((1-2*b[k])/(1-2*b[k-1])) * j = d_hat[k] * j!
  const re = new Int8Array(bits.length);
  const im = new Int8Array(bits.length);
  for (let k = 0; k < bits.length; k++) {
    const sgn = bits[k] ? -1 : 1;
    const mod4 = k & 3;
    if (mod4 === 0) {
      re[k] = sgn;
      im[k] = 0;
    } else if (mod4 === 1) {
      re[k] = 0;
      im[k] = sgn;
    } else if (mod4 === 2) {
      re[k] = -sgn;
      im[k] = 0;
    } else {
      re[k] = 0;
      im[k] = -sgn;
    }
  }
  return { re, im };
}

const SCH_COH_REF = buildCoherentRef(GSM_SCH_SYNC_BITS);
const TSC_COH_REFS = GSM_TSC_BITS.map(buildCoherentRef);

export class GsmPhyScanner {
  private inputRateHz = 512_000;
  private resampPhase = 0;
  private prevInI = 0;
  private prevInQ = 0;

  // Rolling work-rate IQ buffer (at OSR = 4 -> 1.0833 MSPS)
  private ringI = new Float32Array(0);
  private ringQ = new Float32Array(0);
  private ringLen = 0;
  private readonly maxRingSamples = 48_000;

  // Tracked CFO from FCCH bursts
  private trackedCfoHz = 0;
  private fcchLockAge = 999;
  private preferredTsc: number | null = null;
  private totalWorkSamples = 0;
  private lastFcchSample = -20_000;
  private lastSchSample = -20_000;
  private lastNbSample = -20_000;

  configure(inputRateHz: number): void {
    this.inputRateHz = Math.max(200_000, inputRateHz);
  }

  setPreferredTsc(tsc: number | null): void {
    this.preferredTsc = tsc;
  }

  reset(): void {
    this.resampPhase = 0;
    this.prevInI = 0;
    this.prevInQ = 0;
    this.ringLen = 0;
    this.trackedCfoHz = 0;
    this.fcchLockAge = 999;
    this.preferredTsc = null;
    this.totalWorkSamples = 0;
    this.lastFcchSample = -20_000;
    this.lastSchSample = -20_000;
    this.lastNbSample = -20_000;
  }

  /**
   * Feeds interleaved Float32 complex baseband IQ centered on a GSM ARFCN.
   * Returns any detected FCCH, SCH, or Normal Bursts.
   */
  processBasebandIq(
    iq: Float32Array,
    numComplex: number,
    freqHz: number,
    nowMs = Date.now(),
  ): GsmRawBurst[] {
    if (numComplex < 4) return [];

    // 1. Fractional linear resampling inputRateHz -> WORK_RATE_HZ (1,083,333.33 Hz)
    const step = this.inputRateHz / WORK_RATE_HZ;
    const estOut = Math.ceil(numComplex / step) + 8;
    if (this.ringI.length < this.ringLen + estOut) {
      const nextCap = Math.max(this.maxRingSamples * 2, this.ringLen + estOut + 4096);
      const nI = new Float32Array(nextCap);
      const nQ = new Float32Array(nextCap);
      nI.set(this.ringI.subarray(0, this.ringLen));
      nQ.set(this.ringQ.subarray(0, this.ringLen));
      this.ringI = nI;
      this.ringQ = nQ;
    }

    let pos = this.resampPhase;
    let outIdx = this.ringLen;
    while (pos < numComplex - 1) {
      const i0 = Math.floor(pos);
      const frac = pos - i0;
      const re0 = i0 < 0 ? this.prevInI : iq[i0 * 2];
      const im0 = i0 < 0 ? this.prevInQ : iq[i0 * 2 + 1];
      const i1 = i0 + 1;
      const re1 = iq[i1 * 2];
      const im1 = iq[i1 * 2 + 1];

      this.ringI[outIdx] = re0 + frac * (re1 - re0);
      this.ringQ[outIdx] = im0 + frac * (im1 - im0);
      outIdx++;
      pos += step;
    }
    this.resampPhase = pos - numComplex;
    this.prevInI = iq[(numComplex - 1) * 2];
    this.prevInQ = iq[(numComplex - 1) * 2 + 1];
    this.ringLen = outIdx;

    const burstSpan = 160 * OSR; // 640 samples
    if (this.ringLen < burstSpan + 128) return [];

    const bursts: GsmRawBurst[] = [];
    const scanEnd = this.ringLen - burstSpan;

    // 2. FCCH Pure-Tone Detector (+67,708.333 Hz over 115 symbols) using 2-sample lag (~541.7 kHz)
    const lag = 2;
    const dPhiRaw = new Float32Array(this.ringLen);
    const powerArr = new Float32Array(this.ringLen);
    const radToHz = (WORK_RATE_HZ / lag) / (2 * Math.PI);

    for (let n = lag; n < this.ringLen; n++) {
      const i0 = this.ringI[n - lag];
      const q0 = this.ringQ[n - lag];
      const i1 = this.ringI[n];
      const q1 = this.ringQ[n];
      dPhiRaw[n] = Math.atan2(q1 * i0 - i1 * q0, i1 * i0 + q1 * q0);
      powerArr[n] = i1 * i1 + q1 * q1;
    }

    const fcchWin = 115 * OSR;
    const fcchTargetRad = (2 * Math.PI * GSM_FCCH_TONE_HZ) / (WORK_RATE_HZ / lag);
    const fcchMaxDevRad = (2 * Math.PI * 18_000) / (WORK_RATE_HZ / lag);

    for (let n = 16; n < scanEnd; n += 32) {
      const absSample = this.totalWorkSamples + n;
      if (absSample - this.lastFcchSample < 1200 * OSR) continue;

      let sum = 0;
      let sumPow = 0;
      for (let k = 0; k < fcchWin; k += 2) {
        sum += dPhiRaw[n + k];
        sumPow += powerArr[n + k];
      }
      const cnt = fcchWin >> 1;
      const meanRad = sum / cnt;
      if (Math.abs(meanRad - fcchTargetRad) > fcchMaxDevRad) continue;
      if (sumPow / cnt < 1e-7) continue;

      let varSum = 0;
      for (let k = 0; k < fcchWin; k += 2) {
        const diff = dPhiRaw[n + k] - meanRad;
        varSum += diff * diff;
      }
      const stdHz = Math.sqrt(varSum / cnt) * radToHz;
      if (stdHz < 16_000) {
        // Refine plateau center
        let bestVar = varSum;
        let bestN = n;
        let bestMean = meanRad;
        const lo = Math.max(lag, n - 64);
        const hi = Math.min(scanEnd - 1, n + 64);
        for (let m = lo; m <= hi; m += 8) {
          let s = 0;
          for (let k = 0; k < fcchWin; k += 2) s += dPhiRaw[m + k];
          const mr = s / cnt;
          let vs = 0;
          for (let k = 0; k < fcchWin; k += 2) {
            const d = dPhiRaw[m + k] - mr;
            vs += d * d;
          }
          if (vs < bestVar) {
            bestVar = vs;
            bestN = m;
            bestMean = mr;
          }
        }

        const measuredHz = bestMean * radToHz;
        const cfoHz = measuredHz - GSM_FCCH_TONE_HZ;
        const ppmError = freqHz > 1e6 ? (cfoHz / freqHz) * 1e6 : null;
        const bestStdHz = Math.sqrt(bestVar / cnt) * radToHz;
        const estSnrDb = Math.max(
          0,
          Math.min(35, 28 - 20 * Math.log10(Math.max(500, bestStdHz) / 1000)),
        );

        this.trackedCfoHz =
          this.fcchLockAge > 20 ? cfoHz : 0.7 * this.trackedCfoHz + 0.3 * cfoHz;
        this.fcchLockAge = 0;
        this.lastFcchSample = this.totalWorkSamples + bestN;

        bursts.push({
          timestampMs: nowMs,
          freqHz,
          cfoHz,
          ppmError,
          snrDb: estSnrDb,
          kind: 'fcch',
          tsc: null,
          softBits: null,
        });
        n = bestN + fcchWin;
      }
    }
    this.fcchLockAge++;

    // 3. Apply tracked CFO derotation to create coherent baseband buffer (derotI, derotQ)
    const derotI = new Float32Array(this.ringLen);
    const derotQ = new Float32Array(this.ringLen);
    const omega = (-2 * Math.PI * this.trackedCfoHz) / WORK_RATE_HZ;
    for (let n = 0; n < this.ringLen; n++) {
      const ang = omega * n;
      const c = Math.cos(ang);
      const s = Math.sin(ang);
      const r = this.ringI[n];
      const q = this.ringQ[n];
      derotI[n] = r * c - q * s;
      derotQ[n] = r * s + q * c;
    }

    // 4. Coherent Laurent-matched sync search for 64-bit SCH and 26-bit Normal Burst TSCs
    const minStart = 64 * OSR;
    const maxEnd = this.ringLen - 90 * OSR;

    for (let n = minStart; n < maxEnd; n += 2) {
      const absSample = this.totalWorkSamples + n;

      // 4a. SCH 64-bit coherent correlation
      if (absSample - this.lastSchSample >= 120 * OSR) {
        const res = this.correlateCoherent(derotI, derotQ, n, SCH_COH_REF.re, SCH_COH_REF.im, 64);
        if (res.norm > 0.62) {
          // Fine 1-sample peak search around n (-2 .. +6)
          let bestN = n;
          let bestRes = res;
          for (let d = -2; d <= 6; d++) {
            const candN = n + d;
            if (candN < minStart || candN >= maxEnd) continue;
            const r2 = this.correlateCoherent(
              derotI,
              derotQ,
              candN,
              SCH_COH_REF.re,
              SCH_COH_REF.im,
              64,
            );
            if (r2.norm > bestRes.norm) {
              bestRes = r2;
              bestN = candN;
            }
          }
          if (bestRes.norm < 0.70) continue;

          // Estimate fine residual CFO from first half vs second half of the 64-bit SCH sync
          const h1 = this.correlateCoherent(derotI, derotQ, bestN, SCH_COH_REF.re, SCH_COH_REF.im, 32, 0);
          const h2 = this.correlateCoherent(derotI, derotQ, bestN, SCH_COH_REF.re, SCH_COH_REF.im, 32, 32);
          const dRe = h2.cRe * h1.cRe + h2.cIm * h1.cIm;
          const dIm = h2.cIm * h1.cRe - h2.cRe * h1.cIm;
          // Only apply fine residual CFO from sync halves when FCCH hasn't recently locked;
          // when FCCH is locked, CFO is already tracked to < 20 Hz so sync-half ISI adds noise.
          const rawResRad = Math.atan2(dIm, dRe) / 32;
          const maxResRad = (2 * Math.PI * 300) / GSM_SYMBOL_RATE_HZ;
          const resCfoPerSymRad =
            this.fcchLockAge < 40
              ? 0
              : Math.max(-maxResRad, Math.min(maxResRad, rawResRad));
          const totalCfo =
            this.trackedCfoHz + (resCfoPerSymRad * GSM_SYMBOL_RATE_HZ) / (2 * Math.PI);

          const soft78 = this.extractSchCoherentSoftBits(
            derotI,
            derotQ,
            bestN,
            bestRes.cRe,
            bestRes.cIm,
            resCfoPerSymRad,
          );
          const snrDb = Math.max(
            0,
            Math.min(
              35,
              10 * Math.log10(Math.max(0.1, (bestRes.norm * bestRes.norm) / Math.max(0.004, 1 - bestRes.norm * bestRes.norm))),
            ),
          );
          const ppmError = freqHz > 1e6 ? (totalCfo / freqHz) * 1e6 : null;

          this.lastSchSample = this.totalWorkSamples + bestN;
          bursts.push({
            timestampMs: nowMs,
            freqHz,
            cfoHz: totalCfo,
            ppmError,
            snrDb,
            kind: 'sch',
            tsc: null,
            softBits: soft78,
          });
          n = bestN + 90 * OSR;
          continue;
        }
      }

      // 4b. Normal Burst 26-bit coherent TSC correlation
      if (absSample - this.lastNbSample >= 130 * OSR) {
        const tscStart = this.preferredTsc !== null ? this.preferredTsc : 0;
        const tscEnd = this.preferredTsc !== null ? this.preferredTsc : 7;
        let bestTsc = -1;
        let bestRes = { norm: 0.64, cRe: 0, cIm: 0 };

        for (let t = tscStart; t <= tscEnd; t++) {
          const ref = TSC_COH_REFS[t];
          const r = this.correlateCoherent(derotI, derotQ, n, ref.re, ref.im, 26);
          if (r.norm > bestRes.norm) {
            bestRes = r;
            bestTsc = t;
          }
        }

        if (bestTsc >= 0) {
          const ref = TSC_COH_REFS[bestTsc];
          let bestN = n;
          for (let d = -2; d <= 6; d++) {
            const candN = n + d;
            if (candN < minStart || candN >= maxEnd) continue;
            const r2 = this.correlateCoherent(derotI, derotQ, candN, ref.re, ref.im, 26);
            if (r2.norm > bestRes.norm) {
              bestRes = r2;
              bestN = candN;
            }
          }
          if (bestRes.norm < 0.72) continue;

          const h1 = this.correlateCoherent(derotI, derotQ, bestN, ref.re, ref.im, 13, 0);
          const h2 = this.correlateCoherent(derotI, derotQ, bestN, ref.re, ref.im, 13, 13);
          const dRe = h2.cRe * h1.cRe + h2.cIm * h1.cIm;
          const dIm = h2.cIm * h1.cRe - h2.cRe * h1.cIm;
          const rawResRad = Math.atan2(dIm, dRe) / 13;
          const maxResRad = (2 * Math.PI * 300) / GSM_SYMBOL_RATE_HZ;
          const resCfoPerSymRad =
            this.fcchLockAge < 40
              ? 0
              : Math.max(-maxResRad, Math.min(maxResRad, rawResRad));

          const soft114 = this.extractNbCoherentSoftBits(
            derotI,
            derotQ,
            bestN,
            bestRes.cRe,
            bestRes.cIm,
            resCfoPerSymRad,
          );
          const snrDb = Math.max(
            0,
            Math.min(
              35,
              10 * Math.log10(Math.max(0.1, (bestRes.norm * bestRes.norm) / Math.max(0.004, 1 - bestRes.norm * bestRes.norm))),
            ),
          );
          const ppmError = freqHz > 1e6 ? (this.trackedCfoHz / freqHz) * 1e6 : null;

          this.lastNbSample = this.totalWorkSamples + bestN;
          bursts.push({
            timestampMs: nowMs,
            freqHz,
            cfoHz: this.trackedCfoHz,
            ppmError,
            snrDb,
            kind: 'nb',
            tsc: bestTsc,
            softBits: soft114,
          });
          n = bestN + 90 * OSR;
        }
      }
    }

    // Slide ring buffer forward, retaining burstSpan overlap
    const consume = Math.max(0, this.ringLen - burstSpan);
    if (consume > 0) {
      this.ringI.copyWithin(0, consume, this.ringLen);
      this.ringQ.copyWithin(0, consume, this.ringLen);
      this.ringLen -= consume;
      this.totalWorkSamples += consume;
    }

    return bursts;
  }

  private correlateCoherent(
    I: Float32Array,
    Q: Float32Array,
    startIdx: number,
    refRe: Int8Array,
    refIm: Int8Array,
    len: number,
    kOff = 0,
  ): { norm: number; cRe: number; cIm: number } {
    let cRe = 0;
    let cIm = 0;
    let energy = 1e-9;
    for (let k = kOff; k < kOff + len; k++) {
      const idx = startIdx + k * OSR;
      const sr = I[idx];
      const si = Q[idx];
      const rr = refRe[k];
      const ri = refIm[k];
      // z * conj(ref)
      cRe += sr * rr + si * ri;
      cIm += si * rr - sr * ri;
      energy += sr * sr + si * si;
    }
    const mag = Math.sqrt(cRe * cRe + cIm * cIm);
    return { norm: mag / Math.sqrt(energy * len), cRe, cIm };
  }

  /**
   * Projects one symbol at relative offset `relSym` (from the start of the sync sequence)
   * onto the coherent Laurent BPSK axis `(1 - 2*bit) * (+j)^relSym * H * exp(j*resCfo*(relSym - midSym))`.
   * Returns soft bit (-127..+127 where negative => bit 0, positive => bit 1).
   */
  private demodCoherentSym(
    I: Float32Array,
    Q: Float32Array,
    syncStartIdx: number,
    relSym: number,
    midSym: number,
    hUnitRe: number,
    hUnitIm: number,
    resCfoPerSymRad: number,
  ): number {
    const idx = syncStartIdx + relSym * OSR;
    const sr = I[idx];
    const si = Q[idx];

    // Derotate by channel phase H and residual linear phase drift from midSym
    const drift = -resCfoPerSymRad * (relSym - midSym);
    const cd = Math.cos(drift);
    const sd = Math.sin(drift);
    const pr = sr * cd - si * sd;
    const pi = sr * sd + si * cd;

    // Multiply by conj(H_unit)
    const er = pr * hUnitRe + pi * hUnitIm;
    const ei = pi * hUnitRe - pr * hUnitIm;

    // Multiply by (-j)^relSym to recover real BPSK: bit 0 -> +1, bit 1 -> -1
    const mod4 = ((relSym % 4) + 4) & 3;
    let bpsk: number;
    if (mod4 === 0) bpsk = er;
    else if (mod4 === 1) bpsk = ei;
    else if (mod4 === 2) bpsk = -er;
    else bpsk = -ei;

    // Negate so bit 0 -> negative, bit 1 -> positive (matching Viterbi soft-bit convention)
    return -bpsk;
  }

  private extractSchCoherentSoftBits(
    I: Float32Array,
    Q: Float32Array,
    syncStartIdx: number,
    cRe: number,
    cIm: number,
    resCfoPerSymRad: number,
  ): Int8Array {
    const invH = 1 / (Math.sqrt(cRe * cRe + cIm * cIm) + 1e-9);
    const hRe = cRe * invH;
    const hIm = cIm * invH;
    const raw = new Float32Array(78);

    // 39 left bits: burst bits 3..41 -> relSym = -39..-1
    for (let i = 0; i < 39; i++) {
      raw[i] = this.demodCoherentSym(I, Q, syncStartIdx, i - 39, 31.5, hRe, hIm, resCfoPerSymRad);
    }
    // 39 right bits: burst bits 106..144 -> relSym = 64..102
    for (let i = 0; i < 39; i++) {
      raw[39 + i] = this.demodCoherentSym(I, Q, syncStartIdx, 64 + i, 31.5, hRe, hIm, resCfoPerSymRad);
    }

    return this.quantizeSoft(raw);
  }

  private extractNbCoherentSoftBits(
    I: Float32Array,
    Q: Float32Array,
    tscStartIdx: number,
    cRe: number,
    cIm: number,
    resCfoPerSymRad: number,
  ): Int8Array {
    const invH = 1 / (Math.sqrt(cRe * cRe + cIm * cIm) + 1e-9);
    const hRe = cRe * invH;
    const hIm = cIm * invH;
    const raw = new Float32Array(114);

    // 57 left bits: burst bits 3..59 (skipping stealing bit 60 at relSym=-1) -> relSym = -58..-2
    for (let i = 0; i < 57; i++) {
      raw[i] = this.demodCoherentSym(I, Q, tscStartIdx, i - 58, 12.5, hRe, hIm, resCfoPerSymRad);
    }
    // 57 right bits: burst bits 88..144 (skipping stealing bit 87 at relSym=26) -> relSym = 27..83
    for (let i = 0; i < 57; i++) {
      raw[57 + i] = this.demodCoherentSym(I, Q, tscStartIdx, 27 + i, 12.5, hRe, hIm, resCfoPerSymRad);
    }

    return this.quantizeSoft(raw);
  }

  private quantizeSoft(raw: Float32Array): Int8Array {
    let rms = 1e-9;
    for (let i = 0; i < raw.length; i++) rms += raw[i] * raw[i];
    const scale = 80 / Math.sqrt(rms / raw.length);
    const out = new Int8Array(raw.length);
    for (let i = 0; i < raw.length; i++) {
      out[i] = Math.max(-127, Math.min(127, Math.round(raw[i] * scale)));
    }
    return out;
  }
}
