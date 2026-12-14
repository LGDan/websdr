/**
 * TPMS (Tire Pressure Monitoring System) Dual FSK + OOK Burst Physical Layer.
 *
 * Operates on 256 kHz complex baseband IQ (140 kHz channel bandwidth around 433.92 MHz EU/UK
 * or 315.00 MHz US/JP):
 *   1. Adaptive RF burst detector catches short 3–35 ms tire sensor bursts (> +7.5 dB SNR)
 *   2. Automatically classifies and demodulates BOTH:
 *        - 2-FSK Manchester / Differential Manchester (Schrader EG53MA4, Toyota/Pacific, Ford, Renault/Continental)
 *        - OOK Manchester (Schrader G4, GM/Vauxhall, Chrysler/Jeep)
 *   3. Self-clocking run-length half-bit estimator handles 4–25 kbps sensors automatically
 *      without hardcoding a single baud rate.
 */

import type { TpmsRawBurst } from '../types';

function decodeManchesterFromHalfBits(
  halfBits: number[],
  offset: number,
  invert: boolean,
): Uint8Array {
  const out: number[] = [];
  for (let i = offset; i + 1 < halfBits.length; i += 2) {
    const a = halfBits[i];
    const b = halfBits[i + 1];
    if (a === b) {
      // Synchronization slip -> resync at next pair
      if (out.length >= 40) break;
      out.length = 0;
      continue;
    }
    // IEEE 802.3: 0->1 is 1, 1->0 is 0; Thomas/inverted: 1->0 is 1, 0->1 is 0
    const bit = a === 0 && b === 1 ? 1 : 0;
    out.push(invert ? bit ^ 1 : bit);
  }
  return Uint8Array.from(out);
}

function decodeDiffManchesterFromHalfBits(halfBits: number[], offset: number): Uint8Array {
  // Differential Manchester (Toyota/Pacific): transition inside bit cell = 1, no transition = 0
  const out: number[] = [];
  for (let i = offset; i + 1 < halfBits.length; i += 2) {
    out.push(halfBits[i] !== halfBits[i + 1] ? 1 : 0);
  }
  return Uint8Array.from(out);
}

/** Quantizes binary sample trace into half-bit stream via adaptive pulse-width estimation. */
function extractHalfBits(
  binary: Uint8Array,
  sampleRateHz: number,
): { halfBits: number[]; baudHz: number } | null {
  // Build run-length list of consecutive 0s / 1s
  const runs: Array<{ val: number; len: number }> = [];
  let curVal = binary[0];
  let curLen = 1;
  for (let i = 1; i < binary.length; i++) {
    if (binary[i] === curVal) {
      curLen++;
    } else {
      runs.push({ val: curVal, len: curLen });
      curVal = binary[i];
      curLen = 1;
    }
  }
  runs.push({ val: curVal, len: curLen });

  // Need enough transitions for a TPMS burst (>= 32 transitions)
  if (runs.length < 32) return null;

  // Discard leading/trailing boundary runs and collect interior pulse widths within 15..250 us
  const minRun = Math.max(2, Math.floor((sampleRateHz * 15) / 1_000_000));
  const maxRun = Math.ceil((sampleRateHz * 260) / 1_000_000);
  const validLens: number[] = [];
  for (let i = 1; i < runs.length - 1; i++) {
    const l = runs[i].len;
    if (l >= minRun && l <= maxRun) validLens.push(l);
  }
  if (validLens.length < 24) return null;
  validLens.sort((a, b) => a - b);

  // In Manchester / Diff-Manchester, ~60-75% of runs are 1*T_half and ~25-40% are 2*T_half.
  // The 25th percentile reliably lands right on T_half!
  const tHalfEst = validLens[Math.floor(validLens.length * 0.25)];
  if (tHalfEst < minRun) return null;

  // Refine T_half by averaging all runs within [0.65..1.38] * tHalfEst
  let sum = 0;
  let cnt = 0;
  for (const l of validLens) {
    if (l >= tHalfEst * 0.65 && l <= tHalfEst * 1.38) {
      sum += l;
      cnt++;
    }
  }
  const tHalf = cnt >= 8 ? sum / cnt : tHalfEst;
  const baudHz = Math.round(sampleRateHz / (tHalf * 2));
  if (baudHz < 2_000 || baudHz > 30_000) return null;

  const halfBits: number[] = [];
  for (let i = 0; i < runs.length; i++) {
    const isBoundary = i === 0 || i === runs.length - 1;
    // Skip long leading/trailing idle noise runs, but preserve valid 1- or 2-chip boundary pulses (critical for OOK!)
    if (isBoundary && (runs[i].len < tHalf * 0.45 || runs[i].len > tHalf * 2.6)) continue;
    const nHalf = Math.round(runs[i].len / tHalf);
    if (nHalf <= 0) continue;
    const clamped = Math.min(4, nHalf);
    for (let k = 0; k < clamped; k++) halfBits.push(runs[i].val);
  }
  if (halfBits.length < 72) return null;
  return { halfBits, baudHz };
}

/**
 * Streaming TPMS burst detector + dual FSK/OOK Manchester demodulator (256 kHz baseband).
 */
export class TpmsPhyScanner {
  private sampleRateHz = 256_000;
  private noisePwr = 0;
  private envPwr = 0;
  private warmupSamples = 0;
  private inBurst = false;
  private quietCount = 0;
  private burstPeakPwr = 0;
  private burstI = new Float32Array(12_000);
  private burstQ = new Float32Array(12_000);
  private burstLen = 0;

  constructor(sampleRateHz = 256_000) {
    this.configure(sampleRateHz);
  }

  public configure(sampleRateHz: number): void {
    const safeRate = Math.max(64_000, sampleRateHz);
    if (Math.abs(safeRate - this.sampleRateHz) < 1 && this.burstI.length >= Math.ceil(safeRate * 0.04)) {
      return;
    }
    this.sampleRateHz = safeRate;
    const maxSamples = Math.ceil(safeRate * 0.04); // 40 ms max burst capture
    this.burstI = new Float32Array(maxSamples);
    this.burstQ = new Float32Array(maxSamples);
    this.reset();
  }

  public reset(): void {
    this.noisePwr = 0;
    this.envPwr = 0;
    this.warmupSamples = 0;
    this.inBurst = false;
    this.quietCount = 0;
    this.burstPeakPwr = 0;
    this.burstLen = 0;
  }

  public processBasebandIq(
    iq: Float32Array,
    nComplex: number,
    freqHz: number,
    timestampMs = Date.now(),
  ): TpmsRawBurst[] {
    if (nComplex <= 0) return [];
    const out: TpmsRawBurst[] = [];
    const minBurstSamples = Math.round(this.sampleRateHz * 0.0022); // 2.2 ms
    const maxBurstSamples = this.burstI.length;
    const quietCloseSamples = Math.round(this.sampleRateHz * 0.0012); // 1.2 ms

    for (let i = 0; i < nComplex; i++) {
      const ci = iq[i * 2];
      const cq = iq[i * 2 + 1];
      const pwr = ci * ci + cq * cq;

      // Fast-start noise floor initialization so any SDR gain/floor works immediately
      if (this.warmupSamples < 64) {
        this.envPwr = this.warmupSamples === 0 ? pwr : this.envPwr * 0.85 + pwr * 0.15;
        this.noisePwr = this.warmupSamples === 0 ? pwr : this.noisePwr * 0.9 + pwr * 0.1;
        this.warmupSamples++;
        continue;
      }

      this.envPwr = this.envPwr * 0.88 + pwr * 0.12;
      const env = this.envPwr;

      if (!this.inBurst) {
        if (env < this.noisePwr) {
          this.noisePwr = this.noisePwr * 0.94 + env * 0.06;
        } else if (env < this.noisePwr * 3.5) {
          this.noisePwr = this.noisePwr * 0.996 + env * 0.004;
        } else {
          // Gentle rise prevents permanent lockup if RF gain increases suddenly
          this.noisePwr = this.noisePwr * 0.9999 + env * 0.0001;
        }
        if (this.noisePwr < 1e-11) this.noisePwr = 1e-11;

        if (env > this.noisePwr * 5.0) {
          this.inBurst = true;
          this.quietCount = 0;
          this.burstLen = 0;
          this.burstPeakPwr = env;
          this.burstI[this.burstLen] = ci;
          this.burstQ[this.burstLen] = cq;
          this.burstLen++;
        }
      } else {
        if (this.burstLen < maxBurstSamples) {
          this.burstI[this.burstLen] = ci;
          this.burstQ[this.burstLen] = cq;
          this.burstLen++;
        }
        if (env > this.burstPeakPwr) this.burstPeakPwr = env;

        if (env < this.noisePwr * 2.5) {
          this.quietCount++;
        } else {
          this.quietCount = 0;
        }

        if (this.quietCount >= quietCloseSamples || this.burstLen >= maxBurstSamples) {
          const hitMax = this.burstLen >= maxBurstSamples;
          const effectiveLen = Math.max(0, this.burstLen - this.quietCount);
          if (effectiveLen >= minBurstSamples) {
            const snrDb = Number(
              Math.min(
                45,
                Math.max(0, 10 * Math.log10(this.burstPeakPwr / Math.max(1e-10, this.noisePwr))),
              ).toFixed(1),
            );
            const parsed = this.demodCapturedBurst(effectiveLen, freqHz, snrDb, timestampMs);
            if (parsed) out.push(parsed);
          }
          if (hitMax) {
            // Re-baseline floor if a continuous carrier saturated the burst gate
            this.noisePwr = env;
          }
          this.inBurst = false;
          this.burstLen = 0;
          this.quietCount = 0;
        }
      }
    }

    return out;
  }

  private demodCapturedBurst(
    len: number,
    freqHz: number,
    snrDb: number,
    timestampMs: number,
  ): TpmsRawBurst | null {
    const bI = this.burstI;
    const bQ = this.burstQ;
    const mags = new Float32Array(len);
    for (let i = 0; i < len; i++) mags[i] = Math.hypot(bI[i], bQ[i]);

    // Check amplitude modulation depth (p90 vs p20) to distinguish OOK vs constant-envelope FSK
    const magSorted = Float32Array.from(mags).sort();
    const magLow = magSorted[Math.floor(len * 0.2)];
    const magHigh = magSorted[Math.floor(len * 0.9)];
    const isOok = magHigh > 1e-4 && magLow < magHigh * 0.32;

    if (isOok) {
      // OOK Manchester demodulation
      const thr = (magHigh + magLow) * 0.5;
      const bin = new Uint8Array(len);
      for (let i = 0; i < len; i++) bin[i] = mags[i] >= thr ? 1 : 0;
      const hb = extractHalfBits(bin, this.sampleRateHz);
      if (!hb) return null;
      // In OOK, a trailing Manchester '0' ([1, 0]) ends with a silent half-bit absorbed by quietClose;
      // append one silent half-bit so the final bit always pairs cleanly.
      const ookHalfBits = hb.halfBits.slice();
      if (ookHalfBits[ookHalfBits.length - 1] === 1) ookHalfBits.push(0);
      const streams = [
        decodeManchesterFromHalfBits(ookHalfBits, 0, false),
        decodeManchesterFromHalfBits(ookHalfBits, 1, false),
        decodeManchesterFromHalfBits(ookHalfBits, 0, true),
        decodeManchesterFromHalfBits(ookHalfBits, 1, true),
      ].filter((s) => s.length >= 36);
      if (streams.length === 0) return null;
      return {
        timestampMs,
        freqHz,
        snrDb,
        cfoHz: 0,
        modulation: 'OOK',
        baudHz: hb.baudHz,
        bitStreams: streams,
      };
    }

    // FSK quadrature discriminator + smoothing (3-sample moving average trims FM click noise)
    const fm = new Float32Array(len);
    for (let i = 1; i < len; i++) {
      const re = bI[i] * bI[i - 1] + bQ[i] * bQ[i - 1];
      const im = bQ[i] * bI[i - 1] - bI[i] * bQ[i - 1];
      fm[i] = Math.atan2(im, re);
    }
    const smooth = new Float32Array(len);
    for (let i = 1; i < len - 1; i++) {
      smooth[i] = (fm[i - 1] + fm[i] + fm[i + 1]) / 3;
    }

    // Estimate FSK high/low tones from 10th and 90th percentiles (automatically cancels CFO!)
    const fmSorted = Float32Array.from(smooth).sort();
    const fLo = fmSorted[Math.floor(len * 0.12)];
    const fHi = fmSorted[Math.floor(len * 0.88)];
    const devHz = ((fHi - fLo) * 0.5 * this.sampleRateHz) / (2 * Math.PI);
    if (devHz < 5_000) return null; // Not a wideband FSK TPMS burst

    const mid = (fLo + fHi) * 0.5;
    const cfoHz = Math.round((mid * this.sampleRateHz) / (2 * Math.PI));
    const bin = new Uint8Array(len);
    for (let i = 0; i < len; i++) bin[i] = smooth[i] >= mid ? 1 : 0;

    const hb = extractHalfBits(bin, this.sampleRateHz);
    if (!hb) return null;

    const streams = [
      decodeManchesterFromHalfBits(hb.halfBits, 0, false),
      decodeManchesterFromHalfBits(hb.halfBits, 1, false),
      decodeManchesterFromHalfBits(hb.halfBits, 0, true),
      decodeManchesterFromHalfBits(hb.halfBits, 1, true),
      decodeDiffManchesterFromHalfBits(hb.halfBits, 0),
      decodeDiffManchesterFromHalfBits(hb.halfBits, 1),
    ].filter((s) => s.length >= 40);

    if (streams.length === 0) return null;

    return {
      timestampMs,
      freqHz,
      snrDb,
      cfoHz,
      modulation: 'FSK',
      baudHz: hb.baudHz,
      bitStreams: streams,
    };
  }
}

/**
 * Synthesizes an FSK or OOK Manchester / Differential-Manchester TPMS RF burst at 256 kHz
 * for unit tests and in-app loopback testing.
 */
export function modulateTpmsBurstIq(options: {
  bits: Uint8Array;
  modulation: 'FSK' | 'OOK';
  encoding?: 'manchester' | 'diff_manchester';
  baudHz?: number;
  deviationHz?: number;
  sampleRateHz?: number;
  freqOffsetHz?: number;
  snrDb?: number;
  seed?: number;
}): { iq: Float32Array; sampleRateHz: number } {
  const fs = options.sampleRateHz ?? 256_000;
  const baud = options.baudHz ?? 10_000;
  const devHz = options.deviationHz ?? 35_000;
  const freqOff = options.freqOffsetHz ?? 0;
  const snrDb = options.snrDb ?? 22;
  const enc = options.encoding ?? 'manchester';

  // Encode bits into half-bit chips (2 chips per bit)
  const chips: number[] = [];
  let level = 0;
  for (let i = 0; i < options.bits.length; i++) {
    const b = options.bits[i] & 1;
    if (enc === 'diff_manchester') {
      // Transition at start of every bit cell; if bit === 1, also transition mid-cell
      level ^= 1;
      chips.push(level);
      if (b === 1) level ^= 1;
      chips.push(level);
    } else {
      // IEEE 802.3 Manchester: 1 -> [0, 1], 0 -> [1, 0]
      if (b === 1) chips.push(0, 1);
      else chips.push(1, 0);
    }
  }

  const samplesPerChip = fs / (baud * 2);
  const lead = Math.round(fs * 0.003);
  const body = Math.ceil(chips.length * samplesPerChip);
  const tail = Math.round(fs * 0.003);
  const total = lead + body + tail;
  const iq = new Float32Array(total * 2);

  let seed = (options.seed ?? 0x43392001) >>> 0;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  const noiseStd = Math.pow(10, -snrDb / 20) * Math.SQRT1_2;

  let ph = 0;
  const wOff = (2 * Math.PI * freqOff) / fs;
  const wDev = (2 * Math.PI * devHz) / fs;

  for (let n = 0; n < total; n++) {
    const u1 = Math.max(1e-7, rand());
    const u2 = rand();
    const mag = Math.sqrt(-2 * Math.log(u1)) * noiseStd;
    const nI = mag * Math.cos(2 * Math.PI * u2);
    const nQ = mag * Math.sin(2 * Math.PI * u2);

    if (n < lead || n >= lead + body) {
      iq[n * 2] = nI;
      iq[n * 2 + 1] = nQ;
      continue;
    }

    const chipIdx = Math.min(chips.length - 1, Math.floor((n - lead) / samplesPerChip));
    const chip = chips[chipIdx];
    if (options.modulation === 'OOK') {
      ph += wOff;
      const amp = chip === 1 ? 1.0 : 0.0;
      iq[n * 2] = amp * Math.cos(ph) + nI;
      iq[n * 2 + 1] = amp * Math.sin(ph) + nQ;
    } else {
      ph += wOff + (chip === 1 ? wDev : -wDev);
      iq[n * 2] = Math.cos(ph) + nI;
      iq[n * 2 + 1] = Math.sin(ph) + nQ;
    }
  }

  return { iq, sampleRateHz: fs };
}
