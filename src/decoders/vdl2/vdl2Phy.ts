/**
 * VDL Mode 2 Physical Layer Demodulator (ICAO Doc 9776 / ETSI EN 301 841-1).
 *
 *   - 10,500 sym/s D8PSK (31,500 bps), RRC pulse shaping (alpha = 0.6), 25 kHz channels
 *   - CFO-invariant complex differential Unique Word (16-symbol) correlator:
 *       |R| peaks independently of CFO up to ±4 kHz, and angle(R) directly yields exact CFO!
 *   - Multi-channel simultaneous scanner (monitors up to 5 VHF VDL2 channels in one 1.024 MSPS span)
 *   - Includes synthetic D8PSK burst modulator for unit tests and in-app loopback testing
 */

import { ChannelDecimator } from '../../dsp/decimator';
import type { Vdl2RawFrame } from '../types';
import {
  buildHdlcBitStream,
  computeVdl2CodedPayloadBytes,
  decodeVdl2Header25,
  decodeVdl2PayloadFec,
  encodeVdl2Header25,
  encodeVdl2PayloadFec,
  extractHdlcFrames,
  vdl2ScrambleBitsInPlace,
} from './vdl2Fec';

export const VDL2_SYMBOL_RATE = 10_500;

/**
 * ICAO Doc 9776 Table 4-1 Gray-coded D8PSK mapping:
 * index k (0..7) = phase step k * (pi/4) -> 3 bits [b0, b1, b2] transmitted in order b0, b1, b2.
 */
export const VDL2_PHASE_TO_BITS: readonly [number, number, number][] = [
  [0, 0, 0], // 0 -> 0 deg
  [0, 0, 1], // 1 -> +45 deg
  [0, 1, 1], // 2 -> +90 deg
  [0, 1, 0], // 3 -> +135 deg
  [1, 1, 0], // 4 -> 180 deg
  [1, 1, 1], // 5 -> -135 deg (+225)
  [1, 0, 1], // 6 -> -90 deg (+270)
  [1, 0, 0], // 7 -> -45 deg (+315)
];

/** Inverse lookup: (b0<<2 | b1<<1 | b2) -> phase step k (0..7). */
const BITS_TO_PHASE = new Uint8Array([0, 1, 3, 2, 7, 6, 4, 5]);

/**
 * ICAO Doc 9776 16-symbol Synchronization & Ambiguity Resolution Unique Word (UW):
 * 000 010 011 110 000 001 101 110 001 100 011 111 101 111 100 010
 */
const UW_TRIBITS: readonly [number, number, number][] = [
  [0, 0, 0], [0, 1, 0], [0, 1, 1], [1, 1, 0],
  [0, 0, 0], [0, 0, 1], [1, 0, 1], [1, 1, 0],
  [0, 0, 1], [1, 0, 0], [0, 1, 1], [1, 1, 1],
  [1, 0, 1], [1, 1, 1], [1, 0, 0], [0, 1, 0],
];

const UW_PHASE_STEPS = Uint8Array.from(
  UW_TRIBITS,
  ([b0, b1, b2]) => BITS_TO_PHASE[(b0 << 2) | (b1 << 1) | b2],
);

const UW_DIFF_RE = Float32Array.from(UW_PHASE_STEPS, (k) => Math.cos((k * Math.PI) / 4));
const UW_DIFF_IM = Float32Array.from(UW_PHASE_STEPS, (k) => Math.sin((k * Math.PI) / 4));

/** Designs a unit-DC-gain Root-Raised-Cosine (RRC) filter (kept for utility/tests). */
export function designVdl2Rrc(sps: number, alpha = 0.6, halfSymbols = 5): Float32Array {
  const half = Math.max(4, Math.round(halfSymbols * sps));
  const len = half * 2 + 1;
  const h = new Float32Array(len);
  let sum = 0;
  for (let i = 0; i < len; i++) {
    const t = (i - half) / sps;
    let v: number;
    if (Math.abs(t) < 1e-8) {
      v = 1 - alpha + (4 * alpha) / Math.PI;
    } else if (Math.abs(Math.abs(4 * alpha * t) - 1) < 1e-6) {
      v =
        (alpha / Math.SQRT2) *
        ((1 + 2 / Math.PI) * Math.sin(Math.PI / (4 * alpha)) +
          (1 - 2 / Math.PI) * Math.cos(Math.PI / (4 * alpha)));
    } else {
      const num =
        Math.sin(Math.PI * t * (1 - alpha)) +
        4 * alpha * t * Math.cos(Math.PI * t * (1 + alpha));
      const den = Math.PI * t * (1 - (4 * alpha * t) ** 2);
      v = num / den;
    }
    h[i] = v;
    sum += v;
  }
  const inv = sum !== 0 ? 1 / sum : 1;
  for (let i = 0; i < len; i++) h[i] *= inv;
  return h;
}

/** Designs a unit-DC-gain Full Raised-Cosine (RC) TX pulse-shaping filter (ICAO Doc 9776, alpha = 0.6). */
export function designVdl2Rc(sps: number, alpha = 0.6, halfSymbols = 5): Float32Array {
  const half = Math.max(4, Math.round(halfSymbols * sps));
  const len = half * 2 + 1;
  const h = new Float32Array(len);
  let sum = 0;
  for (let i = 0; i < len; i++) {
    const t = (i - half) / sps;
    let v: number;
    if (Math.abs(t) < 1e-8) {
      v = 1;
    } else if (Math.abs(Math.abs(2 * alpha * t) - 1) < 1e-6) {
      v = (Math.PI / 4) * (Math.sin(Math.PI / (2 * alpha)) / (Math.PI / (2 * alpha)));
    } else {
      const sinc = Math.sin(Math.PI * t) / (Math.PI * t);
      const cosTerm = Math.cos(Math.PI * alpha * t) / (1 - (2 * alpha * t) ** 2);
      v = sinc * cosTerm;
    }
    h[i] = v;
    sum += v;
  }
  const inv = sum !== 0 ? 1 / sum : 1;
  for (let i = 0; i < len; i++) h[i] *= inv;
  return h;
}

/**
 * Designs a flat-passband Blackman-windowed sinc LPF for receiving full-RC VDL2 bursts
 * (8.4 kHz one-sided main lobe) with zero passband ISI and strong 25 kHz adjacent-channel rejection.
 */
export function designVdl2ChannelLpf(sampleRateHz: number, cutoffHz = 10_000, taps = 45): Float32Array {
  const len = taps % 2 === 0 ? taps + 1 : taps;
  const half = (len - 1) / 2;
  const fc = Math.min(0.45, Math.max(0.02, cutoffHz / sampleRateHz));
  const h = new Float32Array(len);
  let sum = 0;
  for (let i = 0; i < len; i++) {
    const x = i - half;
    const sinc = x === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * x) / (Math.PI * x);
    const r = i / (len - 1);
    const win = 0.42 - 0.5 * Math.cos(2 * Math.PI * r) + 0.08 * Math.cos(4 * Math.PI * r);
    h[i] = sinc * win;
    sum += h[i];
  }
  const inv = sum !== 0 ? 1 / sum : 1;
  for (let i = 0; i < len; i++) h[i] *= inv;
  return h;
}

/**
 * Single-channel VDL2 D8PSK burst demodulator operating on complex baseband IQ (>= 42 kHz).
 */
export class Vdl2ChannelDemodulator {
  private sampleRateHz = 63_000;
  private sps = 6;
  private rrcTaps: Float32Array = new Float32Array(0);
  private rrcLen = 0;
  private firI: Float32Array = new Float32Array(0);
  private firQ: Float32Array = new Float32Array(0);
  private firPos = 0;

  // Sliding RRC-filtered complex sample buffer
  private bufI = new Float32Array(0);
  private bufQ = new Float32Array(0);
  private bufLen = 0;
  private noisePwr = 1e-5;
  private scanCursor = 0;

  // Pending incomplete burst awaiting more samples
  private pendingBurst: {
    uwPos: number;
    startPos: number;
    cfoRadPerSym: number;
    snrDb: number;
    lengthBits: number;
    totalPayloadBits: number;
    neededEndPos: number;
  } | null = null;

  constructor(sampleRateHz = 63_000) {
    this.configure(sampleRateHz);
  }

  public configure(sampleRateHz: number): void {
    const safeRate = Math.max(31_500, sampleRateHz);
    if (this.rrcLen > 0 && Math.abs(safeRate - this.sampleRateHz) < 1) return;
    this.sampleRateHz = safeRate;
    this.sps = safeRate / VDL2_SYMBOL_RATE;
    // Flat-passband 9.5 kHz LPF matches ICAO Doc 9776 full-RC (alpha=0.6, 8.4 kHz main lobe) TX with ±1.5 kHz CFO margin
    this.rrcTaps = designVdl2ChannelLpf(safeRate, 9_500, 45);
    this.rrcLen = this.rrcTaps.length;
    this.firI = new Float32Array(this.rrcLen);
    this.firQ = new Float32Array(this.rrcLen);
    this.reset();
  }

  public reset(): void {
    this.firI.fill(0);
    this.firQ.fill(0);
    this.firPos = 0;
    this.bufLen = 0;
    this.scanCursor = 0;
    this.noisePwr = 1e-5;
    this.pendingBurst = null;
  }

  private interpSample(pos: number): [number, number] {
    const k = Math.floor(pos);
    const f = pos - k;
    if (k >= 1 && k + 2 < this.bufLen) {
      // 4-point Catmull-Rom cubic interpolation avoids high-frequency attenuation at ~6 sps
      const f2 = f * f;
      const f3 = f2 * f;
      const c0 = -0.5 * f3 + f2 - 0.5 * f;
      const c1 = 1.5 * f3 - 2.5 * f2 + 1;
      const c2 = -1.5 * f3 + 2.0 * f2 + 0.5 * f;
      const c3 = 0.5 * f3 - 0.5 * f2;
      return [
        c0 * this.bufI[k - 1] + c1 * this.bufI[k] + c2 * this.bufI[k + 1] + c3 * this.bufI[k + 2],
        c0 * this.bufQ[k - 1] + c1 * this.bufQ[k] + c2 * this.bufQ[k + 1] + c3 * this.bufQ[k + 2],
      ];
    }
    return [
      this.bufI[k] * (1 - f) + this.bufI[k + 1] * f,
      this.bufQ[k] * (1 - f) + this.bufQ[k + 1] * f,
    ];
  }

  /**
   * Computes normalized complex differential UW correlation at fractional start position `uwStart`
   * (where symbol 0 of UW transitions from `uwStart - sps` to `uwStart`).
   */
  private correlateUwAt(uwStart: number): { score: number; cfoRad: number; sigPwr: number } {
    const sps = this.sps;
    let sumRe = 0;
    let sumIm = 0;
    let normSum = 0;
    let pwrSum = 0;

    let [prevI, prevQ] = this.interpSample(uwStart - sps);
    for (let k = 0; k < 16; k++) {
      const [curI, curQ] = this.interpSample(uwStart + k * sps);
      const dI = curI * prevI + curQ * prevQ;
      const dQ = curQ * prevI - curI * prevQ;
      const mag = Math.hypot(dI, dQ);
      normSum += mag;
      pwrSum += curI * curI + curQ * curQ;
      const uRe = UW_DIFF_RE[k];
      const uIm = UW_DIFF_IM[k];
      // Multiply d * conj(uw)
      sumRe += dI * uRe + dQ * uIm;
      sumIm += dQ * uRe - dI * uIm;
      prevI = curI;
      prevQ = curQ;
    }

    const corrMag = Math.hypot(sumRe, sumIm);
    const score = normSum > 1e-9 ? corrMag / normSum : 0;
    const cfoRad = Math.atan2(sumIm, sumRe);
    return { score, cfoRad, sigPwr: pwrSum / 16 };
  }

  /** Demodulates `numSymbols` D8PSK symbols starting at `firstSymPos` (ref symbol is `firstSymPos - sps`). */
  private demodSymbols(
    firstSymPos: number,
    numSymbols: number,
    initCfoRad: number,
  ): { bits: Uint8Array; endCfoRad: number } {
    const sps = this.sps;
    const bits = new Uint8Array(numSymbols * 3);
    let cfoRad = initCfoRad;
    let [prevI, prevQ] = this.interpSample(firstSymPos - sps);

    for (let k = 0; k < numSymbols; k++) {
      const [curI, curQ] = this.interpSample(firstSymPos + k * sps);
      const dI = curI * prevI + curQ * prevQ;
      const dQ = curQ * prevI - curI * prevQ;
      const ang = Math.atan2(dQ, dI) - cfoRad;

      // Quantize angle to nearest multiple of pi/4 (0..7)
      const qFloat = ang / (Math.PI / 4);
      const qRound = Math.round(qFloat);
      const phaseStep = ((qRound % 8) + 8) & 7;
      const phaseErr = (qFloat - qRound) * (Math.PI / 4);
      // Gentle decision-directed CFO tracking across burst (clamped to avoid noise pull)
      cfoRad += 0.015 * phaseErr;
      if (cfoRad > initCfoRad + 0.15) cfoRad = initCfoRad + 0.15;
      else if (cfoRad < initCfoRad - 0.15) cfoRad = initCfoRad - 0.15;

      const [b0, b1, b2] = VDL2_PHASE_TO_BITS[phaseStep];
      bits[k * 3] = b0;
      bits[k * 3 + 1] = b1;
      bits[k * 3 + 2] = b2;

      prevI = curI;
      prevQ = curQ;
    }

    return { bits, endCfoRad: cfoRad };
  }

  public processBasebandIq(
    iq: Float32Array,
    nComplex: number,
    freqHz: number,
    timestampMs = Date.now(),
  ): Vdl2RawFrame[] {
    if (nComplex <= 0) return [];
    const frames: Vdl2RawFrame[] = [];

    // 1. Append RRC-filtered complex samples to sliding buffer
    const needed = this.bufLen + nComplex + 8;
    if (this.bufI.length < needed) {
      const nextCap = Math.max(needed, this.bufI.length * 2, 16_384);
      const nI = new Float32Array(nextCap);
      const nQ = new Float32Array(nextCap);
      if (this.bufLen > 0) {
        nI.set(this.bufI.subarray(0, this.bufLen), 0);
        nQ.set(this.bufQ.subarray(0, this.bufLen), 0);
      }
      this.bufI = nI;
      this.bufQ = nQ;
    }

    const taps = this.rrcTaps;
    const rLen = this.rrcLen;
    const fI = this.firI;
    const fQ = this.firQ;
    let fPos = this.firPos;

    for (let i = 0; i < nComplex; i++) {
      fI[fPos] = iq[i * 2];
      fQ[fPos] = iq[i * 2 + 1];
      let si = 0;
      let sq = 0;
      let p = fPos;
      for (let t = 0; t < rLen; t++) {
        const w = taps[t];
        si += fI[p] * w;
        sq += fQ[p] * w;
        p--;
        if (p < 0) p = rLen - 1;
      }
      this.bufI[this.bufLen] = si;
      this.bufQ[this.bufLen] = sq;
      const pwr = si * si + sq * sq;
      if (pwr < this.noisePwr) {
        // Fast tracking down to the true quiet noise floor
        this.noisePwr = this.noisePwr * 0.96 + pwr * 0.04;
      } else if (pwr < this.noisePwr * 3) {
        this.noisePwr = this.noisePwr * 0.998 + pwr * 0.002;
      } else {
        // Nearly frozen during strong +30 dB bursts so weak bursts immediately after aren't gated out
        this.noisePwr = this.noisePwr * 0.99995 + pwr * 0.00005;
      }
      if (this.noisePwr < 1e-11) this.noisePwr = 1e-11;
      this.bufLen++;
      fPos++;
      if (fPos >= rLen) fPos = 0;
    }
    this.firPos = fPos;

    const sps = this.sps;
    const uwSpan = Math.ceil(17 * sps);
    const hdrEndOffset = Math.ceil(26 * sps); // 16 UW + 9 header symbols + margin

    // 2. Finish any pending burst if enough samples have now arrived
    if (this.pendingBurst && this.bufLen > this.pendingBurst.neededEndPos + 2) {
      const ok = this.finishBurst(this.pendingBurst, freqHz, timestampMs, frames);
      this.scanCursor = ok
        ? Math.max(this.scanCursor, Math.floor(this.pendingBurst.neededEndPos))
        : Math.max(this.scanCursor, Math.ceil(this.pendingBurst.uwPos + sps * 2));
      this.pendingBurst = null;
    }

    // 3. Scan for new bursts via UW correlation when no burst is pending
    if (!this.pendingBurst) {
      const startMin = Math.ceil(sps) + 2;
      if (this.scanCursor < startMin) this.scanCursor = startMin;
      const scanStep = Math.max(1, Math.floor(sps * 0.5));

      while (this.scanCursor + hdrEndOffset + 4 < this.bufLen) {
        // Fast energy pre-gate: check max power at current pos and 8 symbols ahead (covers ramp-up)
        const curI = this.bufI[this.scanCursor];
        const curQ = this.bufQ[this.scanCursor];
        const aheadIdx = Math.min(this.bufLen - 1, this.scanCursor + Math.round(8 * sps));
        const ahI = this.bufI[aheadIdx];
        const ahQ = this.bufQ[aheadIdx];
        const sigPwr = Math.max(curI * curI + curQ * curQ, ahI * ahI + ahQ * ahQ);
        if (sigPwr < this.noisePwr * 1.2) {
          this.scanCursor += scanStep;
          continue;
        }

        const coarse = this.correlateUwAt(this.scanCursor);
        if (coarse.score >= 0.55) {
          // Refine fractional timing peak over [-sps, +1.5*sps] in 0.25-sample steps
          let bestPos = this.scanCursor;
          let best = coarse;
          const searchLo = Math.max(startMin, this.scanCursor - sps);
          const searchHi = Math.min(this.bufLen - hdrEndOffset - 2, this.scanCursor + sps * 1.5);
          for (let pos = searchLo; pos <= searchHi; pos += 0.25) {
            const c = this.correlateUwAt(pos);
            if (c.score > best.score) {
              best = c;
              bestPos = pos;
            }
          }

          if (best.score >= 0.68) {
            // Demodulate 9 symbols (27 bits: 25-bit scrambled Header + 2 payload bits)
            const hdrStart = bestPos + 16 * sps;
            const { bits: hdrBits } = this.demodSymbols(hdrStart, 9, best.cfoRad);
            vdl2ScrambleBitsInPlace(hdrBits);
            const hdr = decodeVdl2Header25(hdrBits);
            // Sanity cap: real VDL2 bursts are <= 16384 uncoded bits (~0.55 s)
            if (hdr.valid && hdr.lengthBits <= 16_384) {
              const { totalCodedBytes } = computeVdl2CodedPayloadBytes(hdr.lengthBits);
              const totalPayloadBits = totalCodedBytes * 8;
              const totalSymsAfterUw = Math.ceil((25 + totalPayloadBits) / 3);
              const neededEndPos = hdrStart + totalSymsAfterUw * sps + 2;
              const snrDb = Number(
                (10 * Math.log10(Math.max(1, best.sigPwr / Math.max(1e-10, this.noisePwr)))).toFixed(1),
              );
              const pending = {
                uwPos: bestPos,
                startPos: hdrStart,
                cfoRadPerSym: best.cfoRad,
                snrDb,
                lengthBits: hdr.lengthBits,
                totalPayloadBits,
                neededEndPos,
              };

              if (this.bufLen > neededEndPos + 2) {
                const ok = this.finishBurst(pending, freqHz, timestampMs, frames);
                this.scanCursor = ok
                  ? Math.floor(neededEndPos)
                  : Math.max(this.scanCursor + scanStep, Math.ceil(bestPos + sps * 2));
                continue;
              } else {
                this.pendingBurst = pending;
                break;
              }
            }
          }
          this.scanCursor += scanStep;
          continue;
        }
        this.scanCursor += scanStep;
      }
    }

    // 4. Compact consumed samples while preserving pending burst or UW tail
    const keepFrom = this.pendingBurst
      ? Math.max(0, Math.floor(this.pendingBurst.startPos - uwSpan))
      : Math.max(0, this.scanCursor - Math.ceil(sps) - 4);
    if (keepFrom > 4096) {
      const rem = this.bufLen - keepFrom;
      if (rem > 0) {
        this.bufI.copyWithin(0, keepFrom, this.bufLen);
        this.bufQ.copyWithin(0, keepFrom, this.bufLen);
      }
      this.bufLen = Math.max(0, rem);
      this.scanCursor = Math.max(0, this.scanCursor - keepFrom);
      if (this.pendingBurst) {
        this.pendingBurst.uwPos -= keepFrom;
        this.pendingBurst.startPos -= keepFrom;
        this.pendingBurst.neededEndPos -= keepFrom;
      }
    }

    return frames;
  }

  private finishBurst(
    burst: {
      uwPos: number;
      startPos: number;
      cfoRadPerSym: number;
      snrDb: number;
      lengthBits: number;
      totalPayloadBits: number;
    },
    freqHz: number,
    timestampMs: number,
    outFrames: Vdl2RawFrame[],
  ): boolean {
    const totalSyms = Math.ceil((25 + burst.totalPayloadBits) / 3);
    const { bits: allBits, endCfoRad } = this.demodSymbols(
      burst.startPos,
      totalSyms,
      burst.cfoRadPerSym,
    );
    // Descramble continuously from bit 0 of the 25-bit Header through the entire RS payload
    vdl2ScrambleBitsInPlace(allBits);
    const payloadBits = allBits.subarray(25, 25 + burst.totalPayloadBits);

    const fecRes = decodeVdl2PayloadFec(payloadBits, burst.lengthBits);
    if (!fecRes) return false;

    const avlcFrames = extractHdlcFrames(fecRes.uncodedBits);
    if (avlcFrames.length === 0) return false;
    const cfoHz = Math.round(((burst.cfoRadPerSym + endCfoRad) * 0.5 * VDL2_SYMBOL_RATE) / (2 * Math.PI));
    for (const avlcBytes of avlcFrames) {
      outFrames.push({
        timestampMs,
        freqHz,
        snrDb: burst.snrDb,
        cfoHz,
        rsCorrectedBytes: fecRes.rsCorrectedBytes,
        avlcBytes,
      });
    }
    return true;
  }
}

interface Vdl2ChannelTap {
  freqHz: number;
  offsetHz: number;
  phase: number;
  phaseInc: number;
  decimator: ChannelDecimator;
  demod: Vdl2ChannelDemodulator;
  shiftBuf: Float32Array;
  outBuf: Float32Array;
}

/**
 * Simultaneous multi-channel VHF VDL2 scanner (monitors up to 6 VDL2 channels inside one SDR span).
 * Uses a sharp multi-stage ChannelDecimator per tap so simultaneous adjacent bursts never alias.
 */
export class Vdl2MultiChannelScanner {
  private centerFreqHz = 0;
  private inputSampleRateHz = 1_024_000;
  private taps: Vdl2ChannelTap[] = [];

  public configure(centerFreqHz: number, inputSampleRateHz: number, channelsHz: readonly number[]): void {
    const sameCenter = Math.abs(centerFreqHz - this.centerFreqHz) < 1;
    const sameRate = Math.abs(inputSampleRateHz - this.inputSampleRateHz) < 1;
    const sameList =
      this.taps.length === channelsHz.length &&
      this.taps.every((t, i) => Math.abs(t.freqHz - channelsHz[i]) < 1);
    if (sameCenter && sameRate && sameList) return;

    this.centerFreqHz = centerFreqHz;
    this.inputSampleRateHz = inputSampleRateHz;
    this.taps = [];

    const maxOffset = inputSampleRateHz * 0.45;

    for (const chHz of channelsHz) {
      const offsetHz = chHz - centerFreqHz;
      if (Math.abs(offsetHz) > maxOffset) continue;
      const decimator = new ChannelDecimator(inputSampleRateHz, 64_000, 22_000);
      const chFs = decimator.configure(inputSampleRateHz, 64_000, 22_000);
      this.taps.push({
        freqHz: chHz,
        offsetHz,
        phase: 0,
        phaseInc: (-2 * Math.PI * offsetHz) / inputSampleRateHz,
        decimator,
        demod: new Vdl2ChannelDemodulator(chFs),
        shiftBuf: new Float32Array(0),
        outBuf: new Float32Array(0),
      });
    }
  }

  public reset(): void {
    for (const tap of this.taps) {
      tap.phase = 0;
      tap.decimator.reset();
      tap.demod.reset();
    }
  }

  public getActiveChannelsHz(): number[] {
    return this.taps.map((t) => t.freqHz);
  }

  public processIq(f32Iq: Float32Array, numComplex: number, timestampMs = Date.now()): Vdl2RawFrame[] {
    if (this.taps.length === 0 || numComplex <= 0) return [];
    const allFrames: Vdl2RawFrame[] = [];

    for (const tap of this.taps) {
      if (tap.shiftBuf.length < numComplex * 2) {
        tap.shiftBuf = new Float32Array(numComplex * 2);
        tap.outBuf = new Float32Array(numComplex * 2);
      }
      const shifted = tap.shiftBuf;
      let ph = tap.phase;
      const dPh = tap.phaseInc;

      for (let i = 0; i < numComplex; i++) {
        const sI = f32Iq[i * 2];
        const sQ = f32Iq[i * 2 + 1];
        const c = Math.cos(ph);
        const s = Math.sin(ph);
        shifted[i * 2] = sI * c - sQ * s;
        shifted[i * 2 + 1] = sI * s + sQ * c;
        ph += dPh;
      }

      if (ph > Math.PI * 2 || ph < -Math.PI * 2) {
        ph %= Math.PI * 2;
      }
      tap.phase = ph;

      const outCount = tap.decimator.process(shifted, numComplex, tap.outBuf);
      if (outCount > 0) {
        const rx = tap.demod.processBasebandIq(tap.outBuf, outCount, tap.freqHz, timestampMs);
        for (const f of rx) allFrames.push(f);
      }
    }

    return allFrames;
  }
}

/**
 * Synthetic VDL Mode 2 D8PSK burst modulator for unit tests and in-app loopback testing.
 */
export function modulateVdl2BurstIq(options: {
  avlcFrames: Uint8Array[];
  sampleRateHz?: number;
  freqOffsetHz?: number;
  snrDb?: number;
  leadPadMs?: number;
  tailPadMs?: number;
  seed?: number;
}): { iq: Float32Array; sampleRateHz: number } {
  const fs = options.sampleRateHz ?? 63_000;
  const sps = fs / VDL2_SYMBOL_RATE;
  const freqOff = options.freqOffsetHz ?? 0;
  const snrDb = options.snrDb ?? 22;

  // 1. Build HDLC bitstream -> RS + interleave -> prepend 25-bit Header -> scramble continuously from bit 0
  const hdlcBits = buildHdlcBitStream(options.avlcFrames);
  const hdr25 = encodeVdl2Header25(0, hdlcBits.length);
  const payloadUnscrambled = encodeVdl2PayloadFec(hdlcBits);

  const bodyBits = new Uint8Array(Math.ceil((25 + payloadUnscrambled.length) / 3) * 3);
  bodyBits.set(hdr25, 0);
  bodyBits.set(payloadUnscrambled, 25);
  vdl2ScrambleBitsInPlace(bodyBits);

  // 2. Assemble D8PSK differential phase steps: 5 ramp-up (0) + 16 UW + body symbols
  const nBodySyms = bodyBits.length / 3;
  const phaseSteps: number[] = [0, 0, 0, 0, 0];
  for (let i = 0; i < 16; i++) phaseSteps.push(UW_PHASE_STEPS[i]);
  for (let i = 0; i < nBodySyms; i++) {
    const idx = (bodyBits[i * 3] << 2) | (bodyBits[i * 3 + 1] << 1) | bodyBits[i * 3 + 2];
    phaseSteps.push(BITS_TO_PHASE[idx]);
  }

  // Convert differential steps into complex constellation symbols
  const symI = new Float32Array(phaseSteps.length + 1);
  const symQ = new Float32Array(phaseSteps.length + 1);
  let phase = 0;
  symI[0] = 1;
  symQ[0] = 0;
  for (let i = 0; i < phaseSteps.length; i++) {
    phase += (phaseSteps[i] * Math.PI) / 4;
    symI[i + 1] = Math.cos(phase);
    symQ[i + 1] = Math.sin(phase);
  }

  // Pulse-shape with ICAO Doc 9776 Full Raised Cosine (alpha = 0.6)
  const leadSamples = Math.round(((options.leadPadMs ?? 12) / 1000) * fs);
  const tailSamples = Math.round(((options.tailPadMs ?? 12) / 1000) * fs);
  const burstSamples = Math.ceil(symI.length * sps) + Math.ceil(12 * sps);
  const totalSamples = leadSamples + burstSamples + tailSamples;

  const h = designVdl2Rc(sps, 0.6, 5);
  const half = (h.length - 1) >>> 1;
  const baseI = new Float32Array(totalSamples);
  const baseQ = new Float32Array(totalSamples);

  for (let k = 0; k < symI.length; k++) {
    const center = leadSamples + Math.round((k + 6) * sps);
    const si = symI[k];
    const sq = symQ[k];
    for (let t = 0; t < h.length; t++) {
      const idx = center - half + t;
      if (idx >= 0 && idx < totalSamples) {
        const w = h[t] * sps;
        baseI[idx] += si * w;
        baseQ[idx] += sq * w;
      }
    }
  }

  let seed = (options.seed ?? 0x2468ace1) >>> 0;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  const noiseStd = Math.pow(10, -snrDb / 20) * Math.sqrt(sps * 0.5);
  const wOff = (2 * Math.PI * freqOff) / fs;

  const iq = new Float32Array(totalSamples * 2);
  for (let n = 0; n < totalSamples; n++) {
    const ph = wOff * n;
    const c = Math.cos(ph);
    const s = Math.sin(ph);
    const rI = baseI[n] * c - baseQ[n] * s;
    const rQ = baseI[n] * s + baseQ[n] * c;
    const u1 = Math.max(1e-7, rand());
    const u2 = rand();
    const mag = Math.sqrt(-2 * Math.log(u1)) * noiseStd;
    iq[n * 2] = rI + mag * Math.cos(2 * Math.PI * u2);
    iq[n * 2 + 1] = rQ + mag * Math.sin(2 * Math.PI * u2);
  }

  return { iq, sampleRateHz: fs };
}
