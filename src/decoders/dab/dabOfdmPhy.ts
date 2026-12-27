import { ComplexFft } from '../../dsp/fft';
import type { DabFicBlock, DabMscCif, DabTiiTransmitter } from '../types';
import {
  buildDabPrbs,
  buildMode1FreqDeinterleaver,
  buildMode1PrsTable,
  DAB_MODE1_K,
  DAB_MODE1_L,
  DAB_MODE1_TF,
  DAB_MODE1_TG,
  DAB_MODE1_TNULL,
  DAB_MODE1_TS,
  DAB_MODE1_TU,
  DAB_SAMPLE_RATE_HZ,
} from './dabTables';
import { DabTiiDetector } from './dabTiiDecoder';
import { computeFibCrc16, convolutionalEncodeDab, punctureFicMother } from './dabViterbi';

const U8_TO_F32_LUT = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  U8_TO_F32_LUT[i] = (i - 127.5) / 127.5;
}

const MAX_COARSE_OFFSET_BINS = 35; // ±35 kHz coarse carrier frequency offset search

/**
 * In-place radix-2 complex FFT / IFFT helper (TU = 2048).
 * Forward FFT: exp(-j 2pi k n / N); IFFT: exp(+j 2pi k n / N) / N.
 */
function complexRadix2(re: Float32Array, im: Float32Array, inverse: boolean): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; (j & bit) !== 0; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i];
      re[i] = re[j];
      re[j] = t;
      t = im[i];
      im[i] = im[j];
      im[j] = t;
    }
  }

  const sign = inverse ? 1 : -1;
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const ang = (sign * 2 * Math.PI) / len;
    const wStepRe = Math.cos(ang);
    const wStepIm = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      for (let j = 0; j < half; j++) {
        const uIdx = i + j;
        const vIdx = uIdx + half;
        const uRe = re[uIdx];
        const uIm = im[uIdx];
        const vRe = re[vIdx] * wRe - im[vIdx] * wIm;
        const vIm = re[vIdx] * wIm + im[vIdx] * wRe;
        re[uIdx] = uRe + vRe;
        im[uIdx] = uIm + vIm;
        re[vIdx] = uRe - vRe;
        im[vIdx] = uIm - vIm;
        const nextWRe = wRe * wStepRe - wIm * wStepIm;
        wIm = wRe * wStepIm + wIm * wStepRe;
        wRe = nextWRe;
      }
    }
  }

  if (inverse) {
    const invN = 1 / n;
    for (let i = 0; i < n; i++) {
      re[i] *= invN;
      im[i] *= invN;
    }
  }
}

export interface DabMscSelection {
  subChId: number;
  startCu: number;
  sizeCu: number;
}

export interface DabPhyStepResult {
  freqHz: number;
  ficBlocks: DabFicBlock[];
  mscCifs: DabMscCif[];
  tiiTransmitters: DabTiiTransmitter[];
  synced: boolean;
  snrDb: number;
  cfoHz: number;
}

/**
 * ETSI EN 300 401 Transmission Mode I OFDM PHY (2.048 MSPS) — Phase 1 FIC Scanner.
 *
 * State machine:
 *   1. Accumulates raw uint8 RTL-SDR IQ into a ring buffer (>= 1 full 96 ms frame).
 *   2. Detects the 2,656-sample Null symbol dip.
 *   3. Runs frequency-differential coarse CFO (±35 kHz) + IFFT PRS impulse-response fine
 *      timing lock + cyclic-prefix fine fractional CFO tracking.
 *   4. Demodulates OFDM Symbols 0..3 (PRS + 3 FIC symbols -> 4 × 2,304 soft-bit FIC blocks),
 *      emitting lightweight `DabFicBlock` chunks to the Decoder Worker (<1% CPU in Phase 1).
 */
export class DabMode1OfdmPhy {
  private readonly refRe: Float32Array;
  private readonly refIm: Float32Array;
  // Adjacent-carrier differential PRS reference for timing-invariant coarse CFO search
  private readonly diffRefRe = new Float32Array(DAB_MODE1_TU);
  private readonly diffRefIm = new Float32Array(DAB_MODE1_TU);
  private readonly freqDeinterleaver: Uint16Array;

  // Streaming complex sample FIFO (holds up to 2.2 full Mode I frames)
  private readonly ringCap = DAB_MODE1_TF * 2 + 32_768;
  private readonly bufRe: Float32Array;
  private readonly bufIm: Float32Array;
  private writeLen = 0;

  // Scratch FFT buffers
  private readonly fftRe = new Float32Array(DAB_MODE1_TU);
  private readonly fftIm = new Float32Array(DAB_MODE1_TU);
  private readonly prevSymRe = new Float32Array(DAB_MODE1_TU);
  private readonly prevSymIm = new Float32Array(DAB_MODE1_TU);
  private readonly diffRxRe = new Float32Array(DAB_MODE1_TU);
  private readonly diffRxIm = new Float32Array(DAB_MODE1_TU);
  private readonly softBits = new Int16Array(DAB_MODE1_K * 2);
  private readonly ficAccum = new Int16Array(DAB_MODE1_K * 2 * 3); // 9,216 soft bits = 4 × 2,304
  private readonly _unusedFftRef = ComplexFft; // keep module tree clean

  // Tracking state
  private synced = false;
  private hasFineCfo = false;
  private coarseOffsetBins = 0;
  private fineOffsetHz = 0;
  private totalCfoHz = 0;
  private snrDb = 0;
  private missCount = 0;
  private dcI = 0;
  private dcQ = 0;
  private selectedSubchannel: DabMscSelection | null = null;
  private tiiDetector = new DabTiiDetector();

  constructor() {
    const { refRe, refIm } = buildMode1PrsTable();
    this.refRe = refRe;
    this.refIm = refIm;
    this.freqDeinterleaver = buildMode1FreqDeinterleaver();

    // Precompute D_ref[k] = ref[k] * conj(ref[k-1]) for active carrier pairs
    for (let k = -767; k <= 768; k++) {
      if (k === 0 || k === 1) continue;
      const bCur = k >= 0 ? k : DAB_MODE1_TU + k;
      const bPrev = k - 1 >= 0 ? k - 1 : DAB_MODE1_TU + (k - 1);
      this.diffRefRe[bCur] = refRe[bCur] * refRe[bPrev] + refIm[bCur] * refIm[bPrev];
      this.diffRefIm[bCur] = refIm[bCur] * refRe[bPrev] - refRe[bCur] * refIm[bPrev];
    }

    this.bufRe = new Float32Array(this.ringCap);
    this.bufIm = new Float32Array(this.ringCap);
    void this._unusedFftRef;
  }

  reset(): void {
    this.writeLen = 0;
    this.synced = false;
    this.hasFineCfo = false;
    this.coarseOffsetBins = 0;
    this.fineOffsetHz = 0;
    this.totalCfoHz = 0;
    this.snrDb = 0;
    this.missCount = 0;
    this.dcI = 0;
    this.dcQ = 0;
    this.tiiDetector.reset();
  }

  setSelectedSubchannel(selection: DabMscSelection | null): void {
    this.selectedSubchannel = selection ? { ...selection } : null;
  }

  /**
   * Feeds raw RTL-SDR uint8 I/Q chunk (at 2.048 MSPS) and returns decoded FIC & optional MSC soft bits.
   */
  processU8Iq(rawU8Iq: Uint8Array, freqHz: number, timestampMs = Date.now()): DabPhyStepResult {
    const numComplex = rawU8Iq.byteLength >> 1;
    if (numComplex === 0) {
      return {
        freqHz,
        ficBlocks: [],
        mscCifs: [],
        tiiTransmitters: this.tiiDetector.transmitters,
        synced: this.synced,
        snrDb: this.snrDb,
        cfoHz: this.totalCfoHz,
      };
    }

    // Ensure room in linear FIFO buffer
    if (this.writeLen + numComplex > this.ringCap) {
      const drop = this.writeLen + numComplex - this.ringCap;
      if (drop >= this.writeLen) {
        this.writeLen = 0;
      } else {
        this.bufRe.copyWithin(0, drop, this.writeLen);
        this.bufIm.copyWithin(0, drop, this.writeLen);
        this.writeLen -= drop;
      }
    }

    // Fast U8 -> F32 with light DC removal
    let dcI = this.dcI;
    let dcQ = this.dcQ;
    const alpha = 0.0005;
    let dst = this.writeLen;
    for (let n = 0; n < numComplex; n++) {
      const i = U8_TO_F32_LUT[rawU8Iq[n * 2]];
      const q = U8_TO_F32_LUT[rawU8Iq[n * 2 + 1]];
      dcI += alpha * (i - dcI);
      dcQ += alpha * (q - dcQ);
      this.bufRe[dst] = i - dcI;
      this.bufIm[dst] = q - dcQ;
      dst++;
    }
    this.dcI = dcI;
    this.dcQ = dcQ;
    this.writeLen = dst;

    return this.drainFrames(freqHz, timestampMs);
  }

  /**
   * Feeds Float32 interleaved IQ directly (used by unit tests & loopback).
   */
  processF32Iq(iq: Float32Array, numComplex: number, freqHz: number, timestampMs = Date.now()): DabPhyStepResult {
    if (numComplex === 0) {
      return {
        freqHz,
        ficBlocks: [],
        mscCifs: [],
        tiiTransmitters: this.tiiDetector.transmitters,
        synced: this.synced,
        snrDb: this.snrDb,
        cfoHz: this.totalCfoHz,
      };
    }
    if (this.writeLen + numComplex > this.ringCap) {
      const drop = this.writeLen + numComplex - this.ringCap;
      if (drop >= this.writeLen) {
        this.writeLen = 0;
      } else {
        this.bufRe.copyWithin(0, drop, this.writeLen);
        this.bufIm.copyWithin(0, drop, this.writeLen);
        this.writeLen -= drop;
      }
    }
    let dst = this.writeLen;
    for (let n = 0; n < numComplex; n++) {
      this.bufRe[dst] = iq[n * 2];
      this.bufIm[dst] = iq[n * 2 + 1];
      dst++;
    }
    this.writeLen = dst;
    return this.drainFrames(freqHz, timestampMs);
  }

  private drainFrames(freqHz: number, timestampMs: number): DabPhyStepResult {
    const ficBlocks: DabFicBlock[] = [];
    const mscCifs: DabMscCif[] = [];
    // Minimum buffered samples required to inspect a full frame + timing margin
    const minNeeded = DAB_MODE1_TF + DAB_MODE1_TS * 2;

    while (this.writeLen >= minNeeded) {
      if (!this.synced) {
        const nullEnd = this.findNullSymbolEnd(DAB_MODE1_TF + DAB_MODE1_TNULL);
        if (nullEnd < 0) {
          // No null symbol found in first frame window — advance by half a frame and retry
          this.consume(DAB_MODE1_TF >> 1);
          continue;
        }

        // Advance so buffer[0] sits right at the estimated start of the PRS symbol (incl. CP)
        if (nullEnd > 0) {
          this.consume(nullEnd);
        }
        if (this.writeLen < DAB_MODE1_TS * 6) break;

        // Lock onto exact PRS useful-symbol start & coarse CFO
        const lock = this.synchronizePrs(DAB_MODE1_TG);
        if (!lock) {
          this.consume(DAB_MODE1_TNULL);
          continue;
        }

        this.coarseOffsetBins = lock.coarseBins;
        this.fineOffsetHz = 0;
        this.hasFineCfo = false;
        this.totalCfoHz = lock.coarseBins * 1000;
        this.synced = true;
        this.missCount = 0;

        // Align buffer[0] so that PRS symbol (with CP) starts at index 0 -> useful PRS starts at TG
        const alignShift = lock.prsUsefulStart - DAB_MODE1_TG;
        if (alignShift > 0 && alignShift < this.writeLen) {
          this.consume(alignShift);
        }
      }

      if (this.writeLen < DAB_MODE1_TF + DAB_MODE1_TS) break;

      // Fine timing check on PRS (buffer[TG .. TG+TU])
      const fineTiming = this.measurePrsTimingAndSnr(DAB_MODE1_TG);
      if (!fineTiming.valid) {
        this.missCount++;
        if (this.missCount >= 3) {
          this.synced = false;
          this.missCount = 0;
          this.consume(DAB_MODE1_TS * 4);
          continue;
        }
      } else {
        this.missCount = 0;
        this.snrDb = this.snrDb === 0 ? fineTiming.snrDb : 0.7 * this.snrDb + 0.3 * fineTiming.snrDb;
      }

      // Compute exact PRS useful start (incorporating signed timing delta)
      const prsUsefulStart = Math.max(
        DAB_MODE1_TG - 128,
        Math.min(DAB_MODE1_TG + 384, DAB_MODE1_TG + fineTiming.deltaSamples),
      );

      // Estimate fine fractional CFO from cyclic prefixes of Symbols 0..3
      const fracCfo = this.estimateFineCfoHz(prsUsefulStart - DAB_MODE1_TG);
      if (!this.hasFineCfo) {
        this.fineOffsetHz = fracCfo;
        this.hasFineCfo = true;
      } else {
        this.fineOffsetHz = 0.7 * this.fineOffsetHz + 0.3 * fracCfo;
      }
      this.totalCfoHz = this.coarseOffsetBins * 1000 + this.fineOffsetHz;

      // Demodulate PRS (Sym 0) + 3 FIC Symbols (Syms 1, 2, 3) -> 4 × 2,304 soft-bit FIC blocks
      this.demodulateFicSymbols(prsUsefulStart, this.totalCfoHz, freqHz, timestampMs, ficBlocks);

      // If an audio station is selected, also demodulate its MSC subchannel slice across all 4 CIFs
      if (this.selectedSubchannel) {
        this.demodulateSelectedMscCifs(
          prsUsefulStart,
          this.totalCfoHz,
          this.selectedSubchannel,
          mscCifs,
        );
      }

      // Run Null-symbol TII comb detection on the trailing Null symbol (after Symbol 75)
      this.processTrailingNullForTii(prsUsefulStart, this.totalCfoHz, freqHz);

      // Advance exactly 1 Mode I frame (adjusted by fine timing delta so clock drift stays locked!)
      const frameStep = Math.max(
        DAB_MODE1_TF - 128,
        Math.min(DAB_MODE1_TF + 128, DAB_MODE1_TF + fineTiming.deltaSamples),
      );
      this.consume(frameStep);
    }

    return {
      freqHz,
      ficBlocks,
      mscCifs,
      tiiTransmitters: this.tiiDetector.transmitters,
      synced: this.synced,
      snrDb: this.snrDb,
      cfoHz: this.totalCfoHz,
    };
  }

  private consume(n: number): void {
    if (n <= 0) return;
    if (n >= this.writeLen) {
      this.writeLen = 0;
      return;
    }
    this.bufRe.copyWithin(0, n, this.writeLen);
    this.bufIm.copyWithin(0, n, this.writeLen);
    this.writeLen -= n;
  }

  /**
   * Scans `searchLen` samples for the Mode I 2,656-sample Null symbol power dip.
   * Returns sample index of the approximate end of the Null symbol (= start of PRS CP), or -1.
   */
  private findNullSymbolEnd(searchLen: number): number {
    const limit = Math.min(this.writeLen, searchLen);
    if (limit < DAB_MODE1_TNULL * 2) return -1;

    // Decimate power into 128-sample blocks (~20 blocks per Null symbol)
    const blockSize = 128;
    const numBlocks = Math.floor(limit / blockSize);
    const blkPwr = new Float32Array(numBlocks);
    let totalPwr = 0;

    for (let b = 0; b < numBlocks; b++) {
      let s = 0;
      const base = b * blockSize;
      for (let i = 0; i < blockSize; i++) {
        const re = this.bufRe[base + i];
        const im = this.bufIm[base + i];
        s += re * re + im * im;
      }
      blkPwr[b] = s / blockSize;
      totalPwr += blkPwr[b];
    }

    const avgPwr = totalPwr / Math.max(1, numBlocks);
    if (avgPwr < 1e-7) return -1;

    // Look for a dip of ~14..24 consecutive blocks (< 0.35 * avgPwr) followed by rising edge
    const lowThresh = avgPwr * 0.38;
    const highThresh = avgPwr * 0.55;
    let run = 0;
    for (let b = 0; b < numBlocks; b++) {
      if (blkPwr[b] < lowThresh) {
        run++;
      } else {
        if (run >= 10 && run <= 32 && blkPwr[b] >= highThresh) {
          // Refine sample-level rising edge around b * blockSize
          const edgeBlockStart = Math.max(0, (b - 1) * blockSize);
          const edgeBlockEnd = Math.min(limit, (b + 1) * blockSize);
          let winSum = 0;
          const win = 64;
          for (let i = edgeBlockStart; i < Math.min(limit, edgeBlockStart + win); i++) {
            winSum += this.bufRe[i] * this.bufRe[i] + this.bufIm[i] * this.bufIm[i];
          }
          for (let i = edgeBlockStart; i < edgeBlockEnd - win; i++) {
            if (winSum / win >= highThresh) {
              return i;
            }
            const outIdx = i;
            const inIdx = i + win;
            winSum -= this.bufRe[outIdx] * this.bufRe[outIdx] + this.bufIm[outIdx] * this.bufIm[outIdx];
            winSum += this.bufRe[inIdx] * this.bufRe[inIdx] + this.bufIm[inIdx] * this.bufIm[inIdx];
          }
          return b * blockSize;
        }
        run = 0;
      }
    }
    return -1;
  }

  /**
   * Acquires coarse integer subcarrier offset (±35 kHz) and exact PRS useful-symbol index.
   */
  private synchronizePrs(approxUsefulStart: number): { coarseBins: number; prsUsefulStart: number } | null {
    if (approxUsefulStart + DAB_MODE1_TU > this.writeLen) return null;

    for (let i = 0; i < DAB_MODE1_TU; i++) {
      this.fftRe[i] = this.bufRe[approxUsefulStart + i];
      this.fftIm[i] = this.bufIm[approxUsefulStart + i];
    }
    complexRadix2(this.fftRe, this.fftIm, false);

    // Compute adjacent-carrier differential product D_rx[b] = Z[b] * conj(Z[b - 1])
    for (let b = 0; b < DAB_MODE1_TU; b++) {
      const prev = (b - 1) & 2047;
      this.diffRxRe[b] = this.fftRe[b] * this.fftRe[prev] + this.fftIm[b] * this.fftIm[prev];
      this.diffRxIm[b] = this.fftIm[b] * this.fftRe[prev] - this.fftRe[b] * this.fftIm[prev];
    }

    // Correlate D_rx shifted by Δk against D_ref (timing-invariant coarse CFO search!)
    let bestShift = 0;
    let bestMag = -1;
    for (let shift = -MAX_COARSE_OFFSET_BINS; shift <= MAX_COARSE_OFFSET_BINS; shift++) {
      let sumRe = 0;
      let sumIm = 0;
      for (let k = -767; k <= 768; k++) {
        if (k === 0 || k === 1) continue;
        const bRef = k >= 0 ? k : DAB_MODE1_TU + k;
        const bRx = (bRef + shift) & 2047;
        const drRe = this.diffRxRe[bRx];
        const drIm = this.diffRxIm[bRx];
        const rfRe = this.diffRefRe[bRef];
        const rfIm = this.diffRefIm[bRef];
        sumRe += drRe * rfRe + drIm * rfIm;
        sumIm += drIm * rfRe - drRe * rfIm;
      }
      const mag = sumRe * sumRe + sumIm * sumIm;
      if (mag > bestMag) {
        bestMag = mag;
        bestShift = shift;
      }
    }

    // Correlate shifted PRS in frequency domain and IFFT to get exact impulse-response timing peak
    const corrRe = this.diffRxRe;
    const corrIm = this.diffRxIm;
    corrRe.fill(0);
    corrIm.fill(0);
    for (let b = 0; b < DAB_MODE1_TU; b++) {
      const bRx = (b + bestShift) & 2047;
      const rxRe = this.fftRe[bRx];
      const rxIm = this.fftIm[bRx];
      const rfRe = this.refRe[b];
      const rfIm = this.refIm[b];
      corrRe[b] = rxRe * rfRe + rxIm * rfIm;
      corrIm[b] = rxIm * rfRe - rxRe * rfIm;
    }
    complexRadix2(corrRe, corrIm, true);

    let maxVal = 0;
    let maxIdx = 0;
    let meanSum = 0;
    for (let i = 0; i < DAB_MODE1_TU; i++) {
      const v = Math.hypot(corrRe[i], corrIm[i]);
      meanSum += v;
      if (v > maxVal) {
        maxVal = v;
        maxIdx = i;
      }
    }
    const meanVal = meanSum / DAB_MODE1_TU;
    if (meanVal <= 0 || maxVal < meanVal * 4.5) {
      return null;
    }

    // Signed circular shift: [0..1023] => +delta, [1024..2047] => delta - 2048
    const delta = maxIdx <= DAB_MODE1_TU / 2 ? maxIdx : maxIdx - DAB_MODE1_TU;
    return {
      coarseBins: bestShift,
      prsUsefulStart: approxUsefulStart + delta,
    };
  }

  /**
   * Computes fine PRS timing offset & SNR (in-band active carriers vs out-of-band guard bins).
   */
  private measurePrsTimingAndSnr(approxUsefulStart: number): {
    valid: boolean;
    deltaSamples: number;
    snrDb: number;
  } {
    const cfoStep = (-2 * Math.PI * this.totalCfoHz) / DAB_SAMPLE_RATE_HZ;
    for (let i = 0; i < DAB_MODE1_TU; i++) {
      const idx = approxUsefulStart + i;
      const c = Math.cos(cfoStep * i);
      const s = Math.sin(cfoStep * i);
      const x = this.bufRe[idx];
      const y = this.bufIm[idx];
      this.fftRe[i] = x * c - y * s;
      this.fftIm[i] = x * s + y * c;
    }
    complexRadix2(this.fftRe, this.fftIm, false);

    // SNR: active carriers [1..768] + [1280..2047] vs out-of-band guard carriers [800..1248]
    let sigPwr = 0;
    for (let k = 1; k <= 768; k++) {
      sigPwr += this.fftRe[k] * this.fftRe[k] + this.fftIm[k] * this.fftIm[k];
      const nk = DAB_MODE1_TU - k;
      sigPwr += this.fftRe[nk] * this.fftRe[nk] + this.fftIm[nk] * this.fftIm[nk];
    }
    let noisePwr = 0;
    let noiseCount = 0;
    for (let b = 800; b <= 1248; b++) {
      noisePwr += this.fftRe[b] * this.fftRe[b] + this.fftIm[b] * this.fftIm[b];
      noiseCount++;
    }
    const sigMean = sigPwr / DAB_MODE1_K;
    const noiseMean = noisePwr / Math.max(1, noiseCount);
    const snrDb = Math.max(0, 10 * Math.log10((sigMean + 1e-12) / (noiseMean + 1e-12)));

    // PRS impulse response
    const corrRe = this.diffRxRe;
    const corrIm = this.diffRxIm;
    for (let b = 0; b < DAB_MODE1_TU; b++) {
      const rxRe = this.fftRe[b];
      const rxIm = this.fftIm[b];
      const rfRe = this.refRe[b];
      const rfIm = this.refIm[b];
      corrRe[b] = rxRe * rfRe + rxIm * rfIm;
      corrIm[b] = rxIm * rfRe - rxRe * rfIm;
    }
    complexRadix2(corrRe, corrIm, true);

    let maxVal = 0;
    let maxIdx = 0;
    let meanSum = 0;
    for (let i = 0; i < DAB_MODE1_TU; i++) {
      const v = Math.hypot(corrRe[i], corrIm[i]);
      meanSum += v;
      if (v > maxVal) {
        maxVal = v;
        maxIdx = i;
      }
    }
    const meanVal = meanSum / DAB_MODE1_TU;
    const valid = meanVal > 0 && maxVal >= meanVal * 4.0;
    const delta = maxIdx <= DAB_MODE1_TU / 2 ? maxIdx : maxIdx - DAB_MODE1_TU;
    return { valid, deltaSamples: delta, snrDb };
  }

  /**
   * Estimates fine fractional CFO (±500 Hz) by correlating cyclic prefixes across Symbols 0..3.
   */
  private estimateFineCfoHz(prsSymStart: number): number {
    const coarseStep = (-2 * Math.PI * this.coarseOffsetBins * 1000) / DAB_SAMPLE_RATE_HZ;
    let sumRe = 0;
    let sumIm = 0;

    for (let sym = 0; sym < 4; sym++) {
      const base = prsSymStart + sym * DAB_MODE1_TS;
      if (base < 0 || base + DAB_MODE1_TS > this.writeLen) continue;
      for (let i = 0; i < DAB_MODE1_TG; i++) {
        const i0 = base + i;
        const i1 = i0 + DAB_MODE1_TU;
        // Apply coarse shift to both before correlating
        const p0 = coarseStep * i0;
        const p1 = coarseStep * i1;
        const c0 = Math.cos(p0);
        const s0 = Math.sin(p0);
        const c1 = Math.cos(p1);
        const s1 = Math.sin(p1);
        const r0 = this.bufRe[i0] * c0 - this.bufIm[i0] * s0;
        const q0 = this.bufRe[i0] * s0 + this.bufIm[i0] * c0;
        const r1 = this.bufRe[i1] * c1 - this.bufIm[i1] * s1;
        const q1 = this.bufRe[i1] * s1 + this.bufIm[i1] * c1;
        // x[n + TU] * conj(x[n]) -> phase = +2π * fineCfoHz * (TU / fs) = +2π * fineCfoHz / 1000
        sumRe += r1 * r0 + q1 * q0;
        sumIm += q1 * r0 - r1 * q0;
      }
    }

    if (sumRe === 0 && sumIm === 0) return 0;
    return (Math.atan2(sumIm, sumRe) / (2 * Math.PI)) * 1000;
  }

  /**
   * Extracts OFDM Symbols 0..3 with continuous CFO correction, runs DQPSK + frequency
   * deinterleaving, and slices the 9,216 soft bits into 4 × 2,304-bit FIC blocks.
   */
  private demodulateFicSymbols(
    prsUsefulStart: number,
    cfoHz: number,
    freqHz: number,
    timestampMs: number,
    outBlocks: DabFicBlock[],
  ): void {
    const cfoStep = (-2 * Math.PI * cfoHz) / DAB_SAMPLE_RATE_HZ;
    let ficWriteOff = 0;

    for (let sym = 0; sym < 4; sym++) {
      const start = prsUsefulStart + sym * DAB_MODE1_TS;
      if (start < 0 || start + DAB_MODE1_TU > this.writeLen) return;

      for (let i = 0; i < DAB_MODE1_TU; i++) {
        const idx = start + i;
        const ang = cfoStep * (idx - prsUsefulStart);
        const c = Math.cos(ang);
        const s = Math.sin(ang);
        const x = this.bufRe[idx];
        const y = this.bufIm[idx];
        this.fftRe[i] = x * c - y * s;
        this.fftIm[i] = x * s + y * c;
      }

      complexRadix2(this.fftRe, this.fftIm, false);

      if (sym === 0) {
        this.prevSymRe.set(this.fftRe);
        this.prevSymIm.set(this.fftIm);
        continue;
      }

      // Differential QPSK + frequency deinterleaving (exact welle.io / ETSI convention)
      let sumNorm = 0;
      for (let i = 0; i < DAB_MODE1_K; i++) {
        const bin = this.freqDeinterleaver[i];
        const cRe = this.fftRe[bin];
        const cIm = this.fftIm[bin];
        const pRe = this.prevSymRe[bin];
        const pIm = this.prevSymIm[bin];

        // r = Z_l[bin] * conj(Z_{l-1}[bin])
        const rRe = cRe * pRe + cIm * pIm;
        const rIm = cIm * pRe - cRe * pIm;
        this.diffRxRe[i] = rRe;
        this.diffRxIm[i] = rIm;
        this.prevSymRe[bin] = cRe;
        this.prevSymIm[bin] = cIm;
        sumNorm += Math.abs(rRe) + Math.abs(rIm);
      }

      const meanNorm = sumNorm / DAB_MODE1_K;
      for (let i = 0; i < DAB_MODE1_K; i++) {
        const rRe = this.diffRxRe[i];
        const rIm = this.diffRxIm[i];
        const l1 = Math.abs(rRe) + Math.abs(rIm);
        const norm = l1 * meanNorm;
        const scale = norm > 0 ? 127 / Math.sqrt(norm) : 0;
        // ETSI Section 14.5: negative Re/Im => bit 1 (positive soft bit)
        this.softBits[i] = Math.max(-127, Math.min(127, Math.round(-rRe * scale)));
        this.softBits[DAB_MODE1_K + i] = Math.max(-127, Math.min(127, Math.round(-rIm * scale)));
      }

      this.ficAccum.set(this.softBits, ficWriteOff);
      ficWriteOff += DAB_MODE1_K * 2;
    }

    // Emit 4 × 2,304-soft-bit FIC blocks
    for (let f = 0; f < 4; f++) {
      outBlocks.push({
        timestampMs,
        freqHz,
        snrDb: this.snrDb,
        cfoHz: this.totalCfoHz,
        softBits: this.ficAccum.slice(f * 2304, (f + 1) * 2304),
      });
    }
  }

  /**
   * Computes a CFO-corrected 2048-point FFT of OFDM symbol `sym` (0..75) into `(outRe, outIm)`.
   */
  private computeSymbolFft(
    prsUsefulStart: number,
    sym: number,
    cfoStep: number,
    outRe: Float32Array,
    outIm: Float32Array,
  ): boolean {
    const start = prsUsefulStart + sym * DAB_MODE1_TS;
    if (start < 0 || start + DAB_MODE1_TU > this.writeLen) return false;

    for (let i = 0; i < DAB_MODE1_TU; i++) {
      const idx = start + i;
      const ang = cfoStep * (idx - prsUsefulStart);
      const c = Math.cos(ang);
      const s = Math.sin(ang);
      const x = this.bufRe[idx];
      const y = this.bufIm[idx];
      outRe[i] = x * c - y * s;
      outIm[i] = x * s + y * c;
    }
    complexRadix2(outRe, outIm, false);
    return true;
  }

  /**
   * Demodulates ONLY the OFDM symbols overlapping the selected MSC subchannel `[startCu .. startCu + sizeCu)`
   * across all 4 Mode I CIFs (Symbols 4..75, 18 symbols/CIF, 64 soft bits/CU), cutting FFT CPU by ~5x.
   */
  private demodulateSelectedMscCifs(
    prsUsefulStart: number,
    cfoHz: number,
    sel: DabMscSelection,
    outCifs: DabMscCif[],
  ): void {
    const bitStart = sel.startCu * 64;
    const totalBits = sel.sizeCu * 64;
    const bitEnd = bitStart + totalBits;
    if (totalBits <= 0 || bitEnd > 18 * DAB_MODE1_K * 2) return;

    const bitsPerSym = DAB_MODE1_K * 2; // 3,072 soft bits per OFDM symbol
    const sFirst = Math.floor(bitStart / bitsPerSym);
    const sLast = Math.floor((bitEnd - 1) / bitsPerSym);
    const cfoStep = (-2 * Math.PI * cfoHz) / DAB_SAMPLE_RATE_HZ;

    // After demodulateFicSymbols, prevSymRe/prevSymIm already hold Symbol 3
    let prevSymIdx = 3;

    for (let cif = 0; cif < 4; cif++) {
      const symBase = 4 + cif * 18;
      const symFirst = symBase + sFirst;

      // Ensure prevSym holds (symFirst - 1) for differential QPSK
      if (prevSymIdx !== symFirst - 1) {
        if (!this.computeSymbolFft(prsUsefulStart, symFirst - 1, cfoStep, this.prevSymRe, this.prevSymIm)) {
          return;
        }
        prevSymIdx = symFirst - 1;
      }

      const cifSlice = new Int16Array(totalBits);

      for (let s = sFirst; s <= sLast; s++) {
        const sym = symBase + s;
        if (!this.computeSymbolFft(prsUsefulStart, sym, cfoStep, this.fftRe, this.fftIm)) {
          return;
        }

        let sumNorm = 0;
        for (let i = 0; i < DAB_MODE1_K; i++) {
          const bin = this.freqDeinterleaver[i];
          const cRe = this.fftRe[bin];
          const cIm = this.fftIm[bin];
          const pRe = this.prevSymRe[bin];
          const pIm = this.prevSymIm[bin];

          const rRe = cRe * pRe + cIm * pIm;
          const rIm = cIm * pRe - cRe * pIm;
          this.diffRxRe[i] = rRe;
          this.diffRxIm[i] = rIm;
          this.prevSymRe[bin] = cRe;
          this.prevSymIm[bin] = cIm;
          sumNorm += Math.abs(rRe) + Math.abs(rIm);
        }
        prevSymIdx = sym;

        const meanNorm = sumNorm / DAB_MODE1_K;
        for (let i = 0; i < DAB_MODE1_K; i++) {
          const rRe = this.diffRxRe[i];
          const rIm = this.diffRxIm[i];
          const l1 = Math.abs(rRe) + Math.abs(rIm);
          const norm = l1 * meanNorm;
          const scale = norm > 0 ? 127 / Math.sqrt(norm) : 0;
          this.softBits[i] = Math.max(-127, Math.min(127, Math.round(-rRe * scale)));
          this.softBits[DAB_MODE1_K + i] = Math.max(-127, Math.min(127, Math.round(-rIm * scale)));
        }

        const symBitStart = s * bitsPerSym;
        const symBitEnd = symBitStart + bitsPerSym;
        const copyFrom = Math.max(bitStart, symBitStart);
        const copyTo = Math.min(bitEnd, symBitEnd);
        if (copyTo > copyFrom) {
          cifSlice.set(
            this.softBits.subarray(copyFrom - symBitStart, copyTo - symBitStart),
            copyFrom - bitStart,
          );
        }
      }

      outCifs.push({
        subChId: sel.subChId,
        softBits: cifSlice,
      });
    }
  }

  /**
   * Computes a CFO-corrected 2048-point FFT on the trailing Mode I Null symbol
   * (skipping its 608-sample cyclic prefix) and feeds it into the TII comb detector.
   */
  private processTrailingNullForTii(prsUsefulStart: number, cfoHz: number, freqHz: number): void {
    const prsSymStart = prsUsefulStart - DAB_MODE1_TG;
    const nullStart = prsSymStart + DAB_MODE1_L * DAB_MODE1_TS;
    const nullUsefulStart = nullStart + (DAB_MODE1_TNULL - DAB_MODE1_TU);
    if (nullUsefulStart < 0 || nullUsefulStart + DAB_MODE1_TU > this.writeLen) return;

    const cfoStep = (-2 * Math.PI * cfoHz) / DAB_SAMPLE_RATE_HZ;
    for (let i = 0; i < DAB_MODE1_TU; i++) {
      const idx = nullUsefulStart + i;
      const ang = cfoStep * i;
      const c = Math.cos(ang);
      const s = Math.sin(ang);
      const x = this.bufRe[idx];
      const y = this.bufIm[idx];
      this.fftRe[i] = x * c - y * s;
      this.fftIm[i] = x * s + y * c;
    }
    complexRadix2(this.fftRe, this.fftIm, false);
    this.tiiDetector.feedNullFft(this.fftRe, this.fftIm, freqHz);
  }
}

/**
 * Helper: Builds a valid 32-byte FIB (30 bytes of FIGs padded with 0xFF + 2-byte CRC-16).
 */
function buildFibWithCrc(figs: Uint8Array[]): Uint8Array {
  const fib = new Uint8Array(32);
  let pos = 0;
  for (const fig of figs) {
    if (pos + fig.length <= 30) {
      fib.set(fig, pos);
      pos += fig.length;
    }
  }
  if (pos < 30) {
    fib[pos] = 0xff; // end marker
  }
  const crc = computeFibCrc16(fib, 30);
  fib[30] = (crc >> 8) & 0xff;
  fib[31] = crc & 0xff;
  return fib;
}

function makeFig1Label(ext: 0 | 1, id: number, label: string): Uint8Array {
  const fig = new Uint8Array(22);
  fig[0] = (1 << 5) | 21; // FIG Type 1, len 21
  fig[1] = ext; // charset=0 (EBU Latin), ext=0 (Ensemble) or 1 (Service)
  fig[2] = (id >> 8) & 0xff;
  fig[3] = id & 0xff;
  const padded = label.padEnd(16, ' ').slice(0, 16);
  for (let i = 0; i < 16; i++) {
    fig[4 + i] = padded.charCodeAt(i) & 0x7f;
  }
  fig[20] = 0xff;
  fig[21] = 0xff;
  return fig;
}

/**
 * Synthesizes a genuine ETSI EN 300 401 Transmission Mode I 96 ms DAB OFDM frame
 * (Null symbol + PRS + 3 FIC symbols encoding a realistic UK BBC National DAB ensemble
 * + MSC carrier fill) with configurable CFO and AWGN for unit tests and in-browser loopback!
 */
export function modulateSyntheticDabMode1Frame(options?: {
  cfoHz?: number;
  snrDb?: number;
  ensembleLabel?: string;
  ensembleId?: number;
}): Float32Array {
  const cfoHz = options?.cfoHz ?? 2_350; // tests BOTH coarse (+2 kHz) and fine (+350 Hz) CFO!
  const snrDb = options?.snrDb ?? 16;
  const ensembleLabel = options?.ensembleLabel ?? 'BBC National DAB';
  const ensembleId = options?.ensembleId ?? 0xce15;

  // Build authentic UK BBC National DAB FIGs:
  // FIG 0/1 (Subchannels):
  //   SubCh 1: UEP index 35 -> 128 kbps DAB MP2 (UEP-3, 96 CU)
  //   SubCh 2: EEP-3A, 96 kbps DAB+ (72 CU)
  //   SubCh 3: EEP-3A, 80 kbps DAB+ (60 CU)
  const fig01 = new Uint8Array([
    (0 << 5) | 12,
    0x01, // ext 1
    (1 << 2) | 0, 0, 35, // SubCh 1, start 0, UEP idx 35 (128k MP2)
    (2 << 2) | 0, 96, 0x80 | (0 << 4) | (2 << 2), 72, // SubCh 2, start 96, EEP-3A 72 CU (96k)
    (3 << 2) | 0, 168, 0x80 | (0 << 4) | (2 << 2), 60, // SubCh 3, start 168, EEP-3A 60 CU (80k)
  ]);

  // FIG 0/2 (Services -> Subchannels + DAB/DAB+ codec):
  //   0xC221 -> SubCh 1 (DAB MP2, ASCTy=0)
  //   0xC22B -> SubCh 2 (DAB+ HE-AACv2, ASCTy=63)
  //   0xC224 -> SubCh 3 (DAB+ HE-AACv2, ASCTy=63)
  const fig02 = new Uint8Array([
    (0 << 5) | 16,
    0x02, // ext 2, pd=0
    0xc2, 0x21, 0x01, 0x00, (1 << 2) | 0x02, // BBC Radio 1 (MP2)
    0xc2, 0x2b, 0x01, 63, (2 << 2) | 0x02, // BBC Radio 6Music (DAB+)
    0xc2, 0x24, 0x01, 63, (3 << 2) | 0x02, // BBC Radio 4 (DAB+)
  ]);

  // FIG 0/17 (Programme Types)
  const fig017 = new Uint8Array([
    (0 << 5) | 13,
    17,
    0xc2, 0x21, 0x00, 10, // Pop Music
    0xc2, 0x2b, 0x00, 11, // Rock Music
    0xc2, 0x24, 0x00, 1, // News
  ]);

  const fib0 = buildFibWithCrc([makeFig1Label(0, ensembleId, ensembleLabel)]);
  const fib1 = buildFibWithCrc([fig01, fig02]);
  const fib2 = buildFibWithCrc([makeFig1Label(1, 0xc221, 'BBC Radio 1')]);
  const fib3 = buildFibWithCrc([makeFig1Label(1, 0xc22b, 'BBC Radio 6Music')]);
  const fib4 = buildFibWithCrc([makeFig1Label(1, 0xc224, 'BBC Radio 4')]);
  const fib5 = buildFibWithCrc([fig017]);

  const allFibGroups = [
    [fib0, fib1, fib2],
    [fib3, fib4, fib5],
    [fib0, fib1, fib2],
    [fib3, fib4, fib5],
  ];

  // Encode all 4 FIC blocks (each -> 2,304 punctured bits) into 9,216 total FIC bits
  const prbs = buildDabPrbs(768);
  const ficBits9216 = new Uint8Array(9216);
  for (let g = 0; g < 4; g++) {
    const infoBits = new Uint8Array(768);
    for (let f = 0; f < 3; f++) {
      const fib = allFibGroups[g][f];
      for (let byteIdx = 0; byteIdx < 32; byteIdx++) {
        for (let b = 0; b < 8; b++) {
          const idx = f * 256 + byteIdx * 8 + b;
          infoBits[idx] = ((fib[byteIdx] >> (7 - b)) & 1) ^ prbs[idx];
        }
      }
    }
    const mother = convolutionalEncodeDab(infoBits);
    const punctured = punctureFicMother(mother);
    ficBits9216.set(punctured, g * 2304);
  }

  // Modulate Mode I frame (1.25 frames so Null symbol is bracketed cleanly by signal on both sides)
  const preSamples = DAB_MODE1_TS * 4;
  const totalSamples = preSamples + DAB_MODE1_TF + DAB_MODE1_TS * 4;
  const iq = new Float32Array(totalSamples * 2);

  const { refRe, refIm } = buildMode1PrsTable();
  const deint = buildMode1FreqDeinterleaver();

  const curSymRe = new Float32Array(DAB_MODE1_TU);
  const curSymIm = new Float32Array(DAB_MODE1_TU);
  const prevRe = new Float32Array(DAB_MODE1_TU);
  const prevIm = new Float32Array(DAB_MODE1_TU);
  const timeRe = new Float32Array(DAB_MODE1_TU);
  const timeIm = new Float32Array(DAB_MODE1_TU);

  // Helper: write one OFDM symbol (with 504-sample cyclic prefix) at `sampleOffset`
  const writeOfdmSymbol = (freqRe: Float32Array, freqIm: Float32Array, sampleOffset: number) => {
    timeRe.set(freqRe);
    timeIm.set(freqIm);
    complexRadix2(timeRe, timeIm, true);
    // Normalize OFDM symbol amplitude (~0.25 RMS)
    const gain = 14.0;
    for (let i = 0; i < DAB_MODE1_TG; i++) {
      const src = DAB_MODE1_TU - DAB_MODE1_TG + i;
      const dst = (sampleOffset + i) * 2;
      iq[dst] = timeRe[src] * gain;
      iq[dst + 1] = timeIm[src] * gain;
    }
    for (let i = 0; i < DAB_MODE1_TU; i++) {
      const dst = (sampleOffset + DAB_MODE1_TG + i) * 2;
      iq[dst] = timeRe[i] * gain;
      iq[dst + 1] = timeIm[i] * gain;
    }
  };

  // Fill lead-in symbols before Null so Null dip stands out cleanly
  for (let s = 0; s < 4; s++) {
    writeOfdmSymbol(refRe, refIm, s * DAB_MODE1_TS);
  }

  // Null symbol at [preSamples .. preSamples + TNULL - 1] stays 0
  const frameStart = preSamples + DAB_MODE1_TNULL;

  // Symbol 0: PRS
  prevRe.set(refRe);
  prevIm.set(refIm);
  writeOfdmSymbol(refRe, refIm, frameStart);

  // Symbols 1..3: FIC DQPSK
  const invSqrt2 = Math.SQRT1_2;
  for (let sym = 1; sym <= 3; sym++) {
    curSymRe.fill(0);
    curSymIm.fill(0);
    const bitBase = (sym - 1) * DAB_MODE1_K * 2;
    for (let i = 0; i < DAB_MODE1_K; i++) {
      const b0 = ficBits9216[bitBase + i];
      const b1 = ficBits9216[bitBase + DAB_MODE1_K + i];
      // ETSI Section 14.5 QPSK: 0 -> +1/sqrt(2), 1 -> -1/sqrt(2)
      const qRe = b0 === 0 ? invSqrt2 : -invSqrt2;
      const qIm = b1 === 0 ? invSqrt2 : -invSqrt2;
      const bin = deint[i];
      const pRe = prevRe[bin];
      const pIm = prevIm[bin];
      // Z_l[bin] = Z_{l-1}[bin] * q
      const zRe = pRe * qRe - pIm * qIm;
      const zIm = pRe * qIm + pIm * qRe;
      curSymRe[bin] = zRe;
      curSymIm[bin] = zIm;
      prevRe[bin] = zRe;
      prevIm[bin] = zIm;
    }
    writeOfdmSymbol(curSymRe, curSymIm, frameStart + sym * DAB_MODE1_TS);
  }

  // Fill remaining 72 MSC symbols + trailing symbols with valid OFDM carrier energy
  for (let sym = 4; sym < 76 + 4; sym++) {
    const pos = frameStart + sym * DAB_MODE1_TS;
    if (pos + DAB_MODE1_TS <= totalSamples) {
      writeOfdmSymbol(refRe, refIm, pos);
    }
  }

  // Apply CFO and deterministic AWGN
  let seed = 0xdab01234;
  const randNorm = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    const u1 = Math.max(1e-7, ((t ^ (t >>> 14)) >>> 0) / 4294967296);
    seed = (seed + 0x6d2b79f5) | 0;
    t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    const u2 = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  };

  // Measure active OFDM RMS for calibrated SNR
  let sigPwrSum = 0;
  const p0 = frameStart + DAB_MODE1_TG;
  for (let i = 0; i < DAB_MODE1_TU; i++) {
    const r = iq[(p0 + i) * 2];
    const q = iq[(p0 + i) * 2 + 1];
    sigPwrSum += r * r + q * q;
  }
  const sigRms = Math.sqrt(sigPwrSum / DAB_MODE1_TU);
  const noiseStd = snrDb < 80 ? sigRms / Math.pow(10, snrDb / 20) / Math.SQRT2 : 0;

  const cfoStep = (2 * Math.PI * cfoHz) / DAB_SAMPLE_RATE_HZ;
  for (let n = 0; n < totalSamples; n++) {
    const ang = cfoStep * n;
    const c = Math.cos(ang);
    const s = Math.sin(ang);
    const x = iq[n * 2];
    const y = iq[n * 2 + 1];
    let re = x * c - y * s;
    let im = x * s + y * c;
    if (noiseStd > 0) {
      re += randNorm() * noiseStd;
      im += randNorm() * noiseStd;
    }
    iq[n * 2] = re;
    iq[n * 2 + 1] = im;
  }

  return iq;
}
