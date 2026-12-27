/**
 * Pure-TypeScript RF Signal Detective & Automatic Classifier.
 *
 * Runs fast multi-stage RF forensics on a 2–5 s baseband IQ capture (typically 256 kHz):
 *   1. Averaged 4096-pt PSD (exact peak frequency, SNR, -6/-10/-20 dB bandwidth)
 *   2. Envelope & burst periodicity analyzer (continuous vs pulsed, AM/envelope CV)
 *   3. Narrowband carrier coherence (unmodulated CW / crystal spur detector)
 *   4. Cyclostationary symbol-rate finder (FM^2 + Envelope^2 FFT) & FM deviation histogram
 *   5. Crystal oscillator harmonic hunter (1x..64x of common electronics clocks) + RFI DB
 *   6. Live sync probing via DMR, POCSAG/FLEX Pager, and ISM OOK decoders
 */

import { findBandsAtFrequency } from '../data/bandPlan';
import type { RegionId } from '../data/regionProfiles';
import { findNearestRfiMarker } from '../data/rfiMarkers';
import { DmrSessionTracker } from '../decoders/dmr/dmrDissector';
import { DmrPhyScanner } from '../decoders/dmr/dmrPhy';
import { dissectIsmBurst } from '../decoders/ism/ismDissector';
import { IsmOokSlicer } from '../decoders/ism/ismPhy';
import { PagerSessionTracker } from '../decoders/pager/pagerDissector';
import { PagerPhyScanner } from '../decoders/pager/pagerPhy';
import { TetraSessionTracker } from '../decoders/tetra/tetraDissector';
import { TetraPhyScanner } from '../decoders/tetra/tetraPhy';
import type { ActiveDecoderId } from '../decoders/types';

export type SignalVerdictKind = 'confirmed' | 'likely' | 'rfi' | 'noise' | 'unknown';

export interface CrystalHarmonicMatch {
  label: string;
  fundamentalMhz: number;
  harmonic: number;
  errKhz: number;
  ppm: number;
}

export interface SignalDetectiveReport {
  timestampMs: number;
  durationSec: number;
  sampleRateHz: number;
  tunedFreqHz: number;
  exactPeakFreqHz: number;
  peakSnrDb: number;
  bw6DbHz: number;
  bw10DbHz: number;
  bw20DbHz: number;
  carrierCoherence: number;
  envelopeMode: 'continuous' | 'pulsed';
  envelopeCv: number;
  burstCount: number;
  avgBurstMs: number | null;
  repeatPeriodMs: number | null;
  dominantSymbolRateHz: number | null;
  fmStdHz: number;
  fmPeakCount: number;
  harmonicMatch: CrystalHarmonicMatch | null;
  knownRfiDetail: string | null;
  bandContext: string | null;
  verdictKind: SignalVerdictKind;
  title: string;
  confidencePct: number;
  explanation: string;
  recommendedDecoder: ActiveDecoderId | null;
  probeHighlights: string[];
  /** 64 normalized (0..1) bins across ±32 kHz around peak. */
  spectrumProfile: number[];
  /** 80 normalized (0..1) envelope power bins across capture duration. */
  envelopeTimeline: number[];
  /** 24 normalized (0..1) FM deviation histogram bins across -6..+6 kHz. */
  fmHistogram: number[];
}

interface KnownClock {
  mhz: number;
  name: string;
  maxHarmonic: number;
}

const COMMON_CLOCKS: readonly KnownClock[] = [
  { mhz: 28.8, name: 'RTL-SDR 28.8 MHz TCXO', maxHarmonic: 48 },
  { mhz: 148.351648, name: 'HDMI 1080p59.94 Pixel Clock', maxHarmonic: 10 },
  { mhz: 148.5, name: 'HDMI 1080p60 Pixel Clock', maxHarmonic: 10 },
  { mhz: 74.175824, name: 'HDMI 720p59.94 Pixel Clock', maxHarmonic: 16 },
  { mhz: 74.25, name: 'HDMI 720p60 Pixel Clock', maxHarmonic: 16 },
  { mhz: 27.0, name: '27 MHz Video / HDMI / STB Clock', maxHarmonic: 40 },
  { mhz: 25.0, name: '25 MHz Ethernet PHY Clock', maxHarmonic: 48 },
  { mhz: 50.0, name: '50 MHz Ethernet RMII Clock', maxHarmonic: 24 },
  { mhz: 24.0, name: '24 MHz USB / MCU Crystal', maxHarmonic: 48 },
  { mhz: 48.0, name: '48 MHz USB Full-Speed Clock', maxHarmonic: 24 },
  { mhz: 125.0, name: '125 MHz Gigabit Ethernet Clock', maxHarmonic: 12 },
  { mhz: 100.0, name: '100 MHz PCIe / System Clock', maxHarmonic: 16 },
  { mhz: 19.2, name: '19.2 MHz TCXO / SoC Clock', maxHarmonic: 48 },
  { mhz: 26.0, name: '26 MHz Cellular / Wi-Fi XTAL', maxHarmonic: 40 },
  { mhz: 32.0, name: '32 MHz MCU / RF Crystal', maxHarmonic: 32 },
  { mhz: 16.0, name: '16 MHz Digital / MCU Clock', maxHarmonic: 48 },
];

function fftRadix2(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >>> 1;
    for (; j & bit; bit >>>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wlenRe = Math.cos(ang);
    const wlenIm = Math.sin(ang);
    const half = len >>> 1;
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      for (let j = 0; j < half; j++) {
        const uRe = re[i + j];
        const uIm = im[i + j];
        const vRe = re[i + j + half] * wRe - im[i + j + half] * wIm;
        const vIm = re[i + j + half] * wIm + im[i + j + half] * wRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + half] = uRe - vRe;
        im[i + j + half] = uIm - vIm;
        const nextRe = wRe * wlenRe - wIm * wlenIm;
        wIm = wRe * wlenIm + wIm * wlenRe;
        wRe = nextRe;
      }
    }
  }
}

function decimateShift(
  iq: Float32Array,
  nComplex: number,
  factor: number,
  shiftHz: number,
  fsHz: number,
): { iq: Float32Array; n: number; fsHz: number } {
  const outN = Math.floor(nComplex / factor);
  const out = new Float32Array(outN * 2);
  let ph = 0;
  const step = (-2 * Math.PI * shiftHz) / fsHz;
  const invF = 1 / factor;

  for (let i = 0; i < outN; i++) {
    let si = 0;
    let sq = 0;
    for (let k = 0; k < factor; k++) {
      const idx = (i * factor + k) * 2;
      const re = iq[idx];
      const im = iq[idx + 1];
      const c = Math.cos(ph);
      const s = Math.sin(ph);
      ph += step;
      if (ph > Math.PI) ph -= 2 * Math.PI;
      else if (ph < -Math.PI) ph += 2 * Math.PI;
      si += re * c - im * s;
      sq += re * s + im * c;
    }
    out[i * 2] = si * invF;
    out[i * 2 + 1] = sq * invF;
  }
  return { iq: out, n: outN, fsHz: fsHz / factor };
}

/** Searches for an exact integer harmonic of common hardware crystal oscillators within ±55 ppm. */
export function findCrystalHarmonic(freqHz: number): CrystalHarmonicMatch | null {
  const fMhz = freqHz / 1_000_000;
  let best: CrystalHarmonicMatch | null = null;
  let bestScore = Infinity;

  for (const clk of COMMON_CLOCKS) {
    const mult = Math.round(fMhz / clk.mhz);
    if (mult < 1 || mult > clk.maxHarmonic) continue;
    const errKhz = (fMhz - mult * clk.mhz) * 1000;
    const ppm = (errKhz / (fMhz * 1000)) * 1e6;
    if (Math.abs(ppm) <= 55) {
      // Prefer tighter ppm & lower harmonic order
      const score = Math.abs(ppm) + mult * 0.25;
      if (score < bestScore) {
        bestScore = score;
        best = {
          label: `${mult}× ${clk.name}`,
          fundamentalMhz: clk.mhz,
          harmonic: mult,
          errKhz: Number(errKhz.toFixed(1)),
          ppm: Math.round(ppm),
        };
      }
    }
  }
  return best;
}

/** Parses a 16-bit stereo I/Q WAV file (such as WebSDR's IQ Recorder exports) into Int16 IQ. */
export function parseIqWavBuffer(
  arrayBuffer: ArrayBuffer,
  filename?: string,
): { samplesI16: Int16Array; sampleRateHz: number; tunedFreqHz: number } {
  const dv = new DataView(arrayBuffer);
  if (arrayBuffer.byteLength < 44) {
    throw new Error('WAV file is too short.');
  }
  const riff = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
  const wave = String.fromCharCode(dv.getUint8(8), dv.getUint8(9), dv.getUint8(10), dv.getUint8(11));
  if (riff !== 'RIFF' || wave !== 'WAVE') {
    throw new Error('Not a valid RIFF/WAVE file.');
  }
  const channels = dv.getUint16(22, true);
  const sampleRateHz = dv.getUint32(24, true);
  const bitsPerSample = dv.getUint16(34, true);
  if (channels !== 2 || bitsPerSample !== 16) {
    throw new Error(`Expected 16-bit stereo I/Q WAV (got ${channels}ch ${bitsPerSample}-bit).`);
  }

  // Locate 'data' chunk robustly
  let offset = 12;
  let dataStart = 44;
  let dataSize = arrayBuffer.byteLength - 44;
  while (offset + 8 <= arrayBuffer.byteLength) {
    const id = String.fromCharCode(
      dv.getUint8(offset),
      dv.getUint8(offset + 1),
      dv.getUint8(offset + 2),
      dv.getUint8(offset + 3),
    );
    const sz = dv.getUint32(offset + 4, true);
    if (id === 'data') {
      dataStart = offset + 8;
      dataSize = Math.min(sz, arrayBuffer.byteLength - dataStart);
      break;
    }
    offset += 8 + sz + (sz & 1);
  }

  const numInt16 = dataSize >>> 1;
  const samplesI16 = new Int16Array(numInt16);
  for (let i = 0; i < numInt16; i++) {
    samplesI16[i] = dv.getInt16(dataStart + i * 2, true);
  }

  // Extract nominal tuned frequency from filename like `websdr-iq-453.025MHz-256000Hz.wav`
  let tunedFreqHz = 0;
  if (filename) {
    const m = filename.match(/(\d+(?:\.\d+)?)\s*MHz/i);
    if (m) tunedFreqHz = Math.round(Number(m[1]) * 1_000_000);
  }

  return { samplesI16, sampleRateHz, tunedFreqHz };
}

/**
 * Runs complete RF forensics + protocol probing on an interleaved 16-bit baseband IQ recording.
 */
export function analyzeIqSignal(options: {
  samplesI16: Int16Array;
  sampleRateHz: number;
  tunedFreqHz: number;
  regionId?: RegionId;
}): SignalDetectiveReport {
  const { samplesI16, sampleRateHz: fsHz, tunedFreqHz } = options;
  const regionId = options.regionId ?? 'global';
  const nComplex = samplesI16.length >>> 1;
  const durationSec = Number((nComplex / Math.max(1, fsHz)).toFixed(2));

  const iq = new Float32Array(nComplex * 2);
  const invScale = 1 / 32768;
  for (let i = 0; i < nComplex * 2; i++) {
    iq[i] = samplesI16[i] * invScale;
  }

  // 1. Averaged 4096-pt Hann PSD
  const N = Math.min(4096, 1 << Math.floor(Math.log2(Math.max(256, nComplex))));
  const psd = new Float64Array(N);
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  const numSlices = Math.max(1, Math.min(36, Math.floor(nComplex / N)));
  for (let s = 0; s < numSlices; s++) {
    const start =
      numSlices === 1 ? 0 : Math.floor((s * (nComplex - N)) / Math.max(1, numSlices - 1));
    for (let k = 0; k < N; k++) {
      const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * k) / (N - 1));
      re[k] = iq[(start + k) * 2] * w;
      im[k] = iq[(start + k) * 2 + 1] * w;
    }
    fftRadix2(re, im);
    for (let k = 0; k < N; k++) {
      const sh = (k + (N >>> 1)) & (N - 1);
      psd[sh] += re[k] * re[k] + im[k] * im[k];
    }
  }
  const db = new Float64Array(N);
  for (let k = 0; k < N; k++) {
    db[k] = 10 * Math.log10(psd[k] / numSlices + 1e-12);
  }
  const binHz = fsHz / N;
  // Estimate flat passband noise floor inside ±64 kHz (avoids baseband CIC rolloff at outer edges)
  const floorHalf = Math.min((N >>> 1) - 4, Math.round(Math.min(64_000, fsHz * 0.3) / binHz));
  const passbandDb = db.slice((N >>> 1) - floorHalf, (N >>> 1) + floorHalf + 1).sort();
  const floorDb = passbandDb[Math.floor(passbandDb.length * 0.25)];

  // Find dominant peak inside ±45 kHz of VFO center
  const searchHalf = Math.min((N >>> 1) - 4, Math.round(45_000 / binHz));
  let peakBin = N >>> 1;
  let peakDb = -999;
  for (let k = (N >>> 1) - searchHalf; k <= (N >>> 1) + searchHalf; k++) {
    if (db[k] > peakDb) {
      peakDb = db[k];
      peakBin = k;
    }
  }
  const peakOffHz = (peakBin - (N >>> 1)) * binHz;
  const peakSnrDb = Number(Math.max(0, peakDb - floorDb).toFixed(1));
  const exactPeakFreqHz = Math.round(tunedFreqHz + peakOffHz);

  // Measure contiguous bandwidth at -6, -10, -20 dB below peak
  const measureBw = (dropDb: number) => {
    const th = Math.max(floorDb + 4, peakDb - dropDb);
    let lo = peakBin;
    let hi = peakBin;
    // Bridge bimodal 2-FSK tones (up to ±4.5 kHz = 9 kHz apart) for -6/-10 dB while keeping -20 dB tight
    const maxGap = Math.max(2, Math.round((dropDb >= 18 ? 1_800 : 9_500) / binHz));
    const maxReach = Math.round(55_000 / binHz);
    let gap = 0;
    for (let k = peakBin; k >= Math.max(0, peakBin - maxReach); k--) {
      if (db[k] >= th) {
        lo = k;
        gap = 0;
      } else if (++gap > maxGap) break;
    }
    gap = 0;
    for (let k = peakBin; k <= Math.min(N - 1, peakBin + maxReach); k++) {
      if (db[k] >= th) {
        hi = k;
        gap = 0;
      } else if (++gap > maxGap) break;
    }
    return {
      bwHz: Math.round((hi - lo + 1) * binHz),
      centerOffHz: Math.round(((lo + hi) * 0.5 - (N >>> 1)) * binHz),
    };
  };
  const bw6 = measureBw(6);
  const bw10 = measureBw(10);
  const bw20 = measureBw(20);

  // Build 64-bin zoomed spectrum thumbnail (±32 kHz around bw10.centerOffHz)
  const spectrumProfile: number[] = [];
  const profHalfHz = 32_000;
  for (let i = 0; i < 64; i++) {
    const f0 = bw10.centerOffHz - profHalfHz + (i / 64) * (profHalfHz * 2);
    const f1 = f0 + (profHalfHz * 2) / 64;
    const k0 = Math.max(0, Math.floor(f0 / binHz + (N >>> 1)));
    const k1 = Math.min(N - 1, Math.ceil(f1 / binHz + (N >>> 1)));
    let maxV = floorDb;
    for (let k = k0; k <= k1; k++) {
      if (db[k] > maxV) maxV = db[k];
    }
    const norm = Math.max(0, Math.min(1, (maxV - floorDb) / Math.max(12, peakDb - floorDb)));
    spectrumProfile.push(Number(norm.toFixed(3)));
  }

  // 2. Channelized baseband for envelope, coherence, FM histogram, & cyclostationary baud rate
  const chFactor = bw10.bwHz > 16_000 ? Math.max(1, Math.round(fsHz / 64_000)) : Math.max(1, Math.round(fsHz / 32_000));
  const ch = decimateShift(iq, nComplex, chFactor, bw10.centerOffHz, fsHz);
  const chFs = ch.fsHz;

  // Envelope power per 2 ms window
  const win2ms = Math.max(4, Math.round(chFs * 0.002));
  const nWin = Math.max(1, Math.floor(ch.n / win2ms));
  const envDb = new Float32Array(nWin);
  for (let m = 0; m < nWin; m++) {
    let p = 0;
    for (let k = 0; k < win2ms; k++) {
      const idx = (m * win2ms + k) * 2;
      p += ch.iq[idx] * ch.iq[idx] + ch.iq[idx + 1] * ch.iq[idx + 1];
    }
    envDb[m] = 10 * Math.log10(p / win2ms + 1e-12);
  }
  const envSorted = Float32Array.from(envDb).sort();
  const p10 = envSorted[Math.floor(nWin * 0.1)];
  const p95 = envSorted[Math.floor(nWin * 0.95)];
  const isPulsed = p95 - p10 > 7.5;
  const onThresh = (p10 + p95) * 0.5;

  const bursts: { startMs: number; durMs: number }[] = [];
  if (isPulsed) {
    let inB = false;
    let bStart = 0;
    for (let m = 0; m < nWin; m++) {
      if (!inB && envDb[m] > onThresh) {
        inB = true;
        bStart = m;
      } else if (inB && envDb[m] <= onThresh) {
        const dur = (m - bStart) * 2;
        if (dur >= 8) bursts.push({ startMs: bStart * 2, durMs: dur });
        inB = false;
      }
    }
    if (inB) {
      const dur = (nWin - bStart) * 2;
      if (dur >= 8) bursts.push({ startMs: bStart * 2, durMs: dur });
    }
  }

  let avgBurstMs: number | null = null;
  let repeatPeriodMs: number | null = null;
  if (bursts.length > 0) {
    avgBurstMs = Math.round(bursts.reduce((s, b) => s + b.durMs, 0) / bursts.length);
    if (bursts.length >= 2) {
      const gaps: number[] = [];
      for (let i = 1; i < bursts.length; i++) {
        gaps.push(bursts[i].startMs - bursts[i - 1].startMs);
      }
      gaps.sort((a, b) => a - b);
      repeatPeriodMs = Math.round(gaps[Math.floor(gaps.length * 0.5)]);
    }
  }

  // 80-bin envelope timeline for UI sparkline
  const envelopeTimeline: number[] = [];
  const tlRange = Math.max(10, p95 - p10);
  for (let i = 0; i < 80; i++) {
    const m0 = Math.floor((i * nWin) / 80);
    const m1 = Math.max(m0 + 1, Math.floor(((i + 1) * nWin) / 80));
    let peak = p10;
    for (let m = m0; m < m1; m++) {
      if (envDb[m] > peak) peak = envDb[m];
    }
    envelopeTimeline.push(Number(Math.max(0, Math.min(1, (peak - p10) / tlRange)).toFixed(3)));
  }

  // Active envelope CV (constant-envelope FM/FSK vs variable-envelope AM/PSK/OFDM)
  let magSum = 0;
  let mag2Sum = 0;
  let activeCnt = 0;
  for (let m = 0; m < nWin; m++) {
    if (!isPulsed || envDb[m] > onThresh + 2) {
      for (let k = 0; k < win2ms; k++) {
        const idx = (m * win2ms + k) * 2;
        const a = Math.hypot(ch.iq[idx], ch.iq[idx + 1]);
        magSum += a;
        mag2Sum += a * a;
        activeCnt++;
      }
    }
  }
  const meanMag = magSum / Math.max(1, activeCnt);
  const stdMag = Math.sqrt(Math.max(0, mag2Sum / Math.max(1, activeCnt) - meanMag * meanMag));
  const envelopeCv = Number((stdMag / Math.max(1e-9, meanMag)).toFixed(3));

  // 3. Narrowband carrier coherence (4 kHz channel centered on exact peak)
  const narFactor = Math.max(1, Math.round(fsHz / 4_000));
  const nar = decimateShift(iq, nComplex, narFactor, peakOffHz, fsHz);
  let cohRe = 0;
  let cohIm = 0;
  let cohPwr = 0;
  // Find strongest 0.4 s window for coherence so pulsed CW spurs also score high
  const narWin = Math.min(nar.n - 1, Math.round(nar.fsHz * 0.4));
  let bestNarStart = 0;
  let bestNarPwr = -1;
  for (let st = 0; st <= Math.max(0, nar.n - narWin - 1); st += Math.max(1, Math.round(nar.fsHz * 0.1))) {
    let p = 0;
    for (let k = 0; k < narWin; k += 4) {
      const o = (st + k) * 2;
      p += nar.iq[o] * nar.iq[o] + nar.iq[o + 1] * nar.iq[o + 1];
    }
    if (p > bestNarPwr) {
      bestNarPwr = p;
      bestNarStart = st;
    }
  }
  for (let k = bestNarStart + 1; k < Math.min(nar.n, bestNarStart + narWin); k++) {
    const i0 = nar.iq[(k - 1) * 2];
    const q0 = nar.iq[(k - 1) * 2 + 1];
    const i1 = nar.iq[k * 2];
    const q1 = nar.iq[k * 2 + 1];
    cohRe += i1 * i0 + q1 * q0;
    cohIm += q1 * i0 - i1 * q0;
    cohPwr += i1 * i1 + q1 * q1;
  }
  const carrierCoherence = Number((Math.hypot(cohRe, cohIm) / Math.max(1e-12, cohPwr)).toFixed(3));

  // 4. Instantaneous FM histogram & Cyclostationary symbol rate (both FM^2 and Envelope^2)
  let bestChStart = 0;
  let bestChSum = -1e9;
  const segWins = Math.min(nWin, 250); // ~500 ms
  for (let m = 0; m <= nWin - segWins; m += 20) {
    let s = 0;
    for (let k = 0; k < segWins; k++) s += envDb[m + k];
    if (s > bestChSum) {
      bestChSum = s;
      bestChStart = m * win2ms;
    }
  }
  const M = Math.min(16384, 1 << Math.floor(Math.log2(Math.max(512, ch.n - bestChStart - 1))));
  const fmSeg = new Float32Array(M);
  const fmGain = chFs / (2 * Math.PI);
  let fmMean = 0;
  for (let k = 0; k < M; k++) {
    const idx = bestChStart + k + 1;
    const i0 = ch.iq[(idx - 1) * 2];
    const q0 = ch.iq[(idx - 1) * 2 + 1];
    const i1 = ch.iq[idx * 2];
    const q1 = ch.iq[idx * 2 + 1];
    const v = Math.atan2(q1 * i0 - i1 * q0, i1 * i0 + q1 * q0) * fmGain;
    fmSeg[k] = v;
    fmMean += v;
  }
  fmMean /= Math.max(1, M);

  // 24-bin FM histogram (-6 kHz..+6 kHz, 500 Hz bins)
  const histRaw = new Int32Array(24);
  let fmVar = 0;
  for (let k = 0; k < M; k++) {
    const df = fmSeg[k] - fmMean;
    fmVar += df * df;
    const b = Math.floor((df + 6000) / 500);
    if (b >= 0 && b < 24) histRaw[b]++;
  }
  const fmStdHz = Math.round(Math.sqrt(fmVar / Math.max(1, M)));
  let histMax = 1;
  for (let b = 0; b < 24; b++) if (histRaw[b] > histMax) histMax = histRaw[b];
  const fmHistogram = Array.from(histRaw, (v) => Number((v / histMax).toFixed(3)));
  let fmPeakCount = 0;
  for (let b = 1; b < 23; b++) {
    if (histRaw[b] > histMax * 0.28 && histRaw[b] >= histRaw[b - 1] && histRaw[b] >= histRaw[b + 1]) {
      fmPeakCount++;
    }
  }

  // Cyclostationary symbol-rate search on Envelope^2 (finds PSK/QAM/TETRA/OOK) and FM^2 (finds FSK)
  const findBestCycloPeak = (arr: Float64Array, minHz: number, maxHz: number) => {
    const cIm = new Float64Array(arr.length);
    fftRadix2(arr, cIm);
    const cBin = chFs / arr.length;
    const kMin = Math.max(4, Math.round(minHz / cBin));
    const kMax = Math.min((arr.length >>> 1) - 4, Math.round(maxHz / cBin));
    const mags: number[] = [];
    let bestK = 0;
    let bestM = 0;
    for (let k = kMin; k <= kMax; k++) {
      const m = Math.hypot(arr[k], cIm[k]);
      mags.push(m);
      if (m > bestM) {
        bestM = m;
        bestK = k;
      }
    }
    mags.sort((a, b) => a - b);
    const med = mags[Math.floor(mags.length * 0.5)] || 1e-12;
    return { hz: Math.round(bestK * cBin), ratio: bestM / med };
  };

  const envArr = new Float64Array(M);
  const fmArr = new Float64Array(M);
  let meanP = 0;
  for (let k = 0; k < M; k++) {
    const idx = (bestChStart + k) * 2;
    meanP += ch.iq[idx] * ch.iq[idx] + ch.iq[idx + 1] * ch.iq[idx + 1];
  }
  meanP /= Math.max(1, M);
  for (let k = 0; k < M; k++) {
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * k) / (M - 1));
    const idx = (bestChStart + k) * 2;
    const p = ch.iq[idx] * ch.iq[idx] + ch.iq[idx + 1] * ch.iq[idx + 1] - meanP;
    envArr[k] = p * w;
    const df = fmSeg[k] - fmMean;
    fmArr[k] = df * df * w;
  }
  const envCyclo = findBestCycloPeak(envArr, 450, Math.min(24_000, chFs * 0.46));
  const fmCyclo = findBestCycloPeak(fmArr, 450, Math.min(12_000, chFs * 0.44));
  let dominantSymbolRateHz: number | null = null;
  if (envCyclo.ratio >= 6.5 && envCyclo.ratio >= fmCyclo.ratio) {
    dominantSymbolRateHz = envCyclo.hz;
  } else if (fmCyclo.ratio >= 5.5) {
    dominantSymbolRateHz = fmCyclo.hz;
  }

  // 5. Crystal Harmonic & Known RFI / Band Plan lookup
  const harmonicMatch = tunedFreqHz > 0 ? findCrystalHarmonic(exactPeakFreqHz) : null;
  const knownRfi = tunedFreqHz > 0 ? findNearestRfiMarker(exactPeakFreqHz, 15_000) : null;
  const bands = tunedFreqHz > 0 ? findBandsAtFrequency(exactPeakFreqHz, regionId) : [];
  const bandContext =
    bands.length > 0
      ? `${bands.map((b) => b.shortLabel).join(' › ')} — ${bands[bands.length - 1].usage}`
      : null;

  // 6. Live Sync Probes (DMR, POCSAG/FLEX Pager, ISM OOK)
  const probeHighlights: string[] = [];

  // 6a. DMR probe (only when bandwidth is plausible for 12.5 kHz 4-FSK and SNR > 6 dB)
  let dmrHits = 0;
  let isCapPlus = false;
  if (peakSnrDb >= 6 && bw6.bwHz >= 1_500 && bw10.bwHz <= 18_000) {
    const f64 = Math.max(1, Math.round(fsHz / 64_000));
    const ch64 = decimateShift(iq, nComplex, f64, bw10.centerOffHz, fsHz);
    const dmrPhy = new DmrPhyScanner(ch64.fsHz);
    const dmrTracker = new DmrSessionTracker();
    const dmrBursts = dmrPhy.processBasebandIq(ch64.iq, ch64.n, exactPeakFreqHz);
    dmrHits = dmrBursts.length;
    for (const b of dmrBursts) {
      const p = dmrTracker.processBurst(b);
      if (p) {
        if (p.summary.includes('Cap+')) isCapPlus = true;
        if (probeHighlights.length < 4 && !probeHighlights.includes(p.summary)) {
          probeHighlights.push(p.summary);
        }
      }
    }
  }

  // 6b. Pager (POCSAG + FLEX) probe
  let flexHits = 0;
  let pocsagHits = 0;
  let flexModeLabel = '';
  if (dmrHits === 0 && peakSnrDb >= 6 && bw10.bwHz >= 800 && bw10.bwHz <= 24_000) {
    const runPagerAt = (offsetHz: number) => {
      const f32 = Math.max(1, Math.round(fsHz / 32_000));
      const ch32 = decimateShift(iq, nComplex, f32, offsetHz, fsHz);
      const pagerPhy = new PagerPhyScanner(ch32.fsHz);
      const pagerTracker = new PagerSessionTracker();
      const evs = pagerPhy.processBasebandIq(ch32.iq, ch32.n, exactPeakFreqHz);
      for (const ev of evs) {
        if (ev.kind === 'flex') {
          flexHits++;
          flexModeLabel = ev.mode;
          const note = `FLEX ${ev.mode} · Cycle ${ev.fiw.cycle} Frame ${ev.fiw.frame}/127`;
          if (probeHighlights.length < 4 && !probeHighlights.includes(note)) probeHighlights.push(note);
        } else {
          pocsagHits++;
        }
        for (const p of pagerTracker.processEvent(ev)) {
          if (probeHighlights.length < 4) probeHighlights.push(p.summary);
        }
      }
    };
    runPagerAt(bw10.centerOffHz);
    if (flexHits === 0 && pocsagHits === 0 && Math.abs(bw10.centerOffHz) > 1_200) {
      runPagerAt(0);
    }
  }

  // 6c. TETRA V+D (18 ksps pi/4-DQPSK) live BSCH / SYSINFO probe
  let tetraBschHits = 0;
  let tetraStateSummary = '';
  let tetraTitle = 'TETRA Base Station (π/4-DQPSK)';
  if (
    dmrHits === 0 &&
    flexHits === 0 &&
    pocsagHits === 0 &&
    peakSnrDb >= 6 &&
    bw10.bwHz >= 12_000 &&
    bw10.bwHz <= 30_000
  ) {
    const f64 = Math.max(1, Math.round(fsHz / 64_000));
    const chTetra = decimateShift(iq, nComplex, f64, bw10.centerOffHz, fsHz);
    const tetraPhy = new TetraPhyScanner(chTetra.fsHz);
    const tetraTracker = new TetraSessionTracker();
    const tBursts = tetraPhy.processBasebandIq(chTetra.iq, chTetra.n, exactPeakFreqHz);
    for (const tb of tBursts) {
      const pkts = tetraTracker.processBurst(tb);
      for (const p of pkts) {
        if (probeHighlights.length < 4 && !probeHighlights.includes(p.summary)) {
          probeHighlights.push(p.summary);
        }
      }
    }
    const ts = tetraTracker.getLiveState();
    tetraBschHits = ts.bschDecoded;
    if (tetraBschHits > 0) {
      if (ts.networkHint) tetraTitle = `TETRA — ${ts.networkHint}`;
      const encTag = ts.airEncryption === null ? '' : ts.airEncryption ? ' · Encrypted (AIE)' : ' · Clear';
      tetraStateSummary = `MCC ${ts.mcc} / MNC ${ts.mnc} · CC${ts.colorCode}${ts.locationArea !== null ? ` · LA ${ts.locationArea}` : ''}${encTag}`;
      if (probeHighlights.length === 0) probeHighlights.push(tetraStateSummary);
    }
  }

  // 6d. ISM OOK probe (when pulsed near ISM bands or OOK-like)
  let ismHits = 0;
  if (
    dmrHits === 0 &&
    flexHits === 0 &&
    pocsagHits === 0 &&
    tetraBschHits === 0 &&
    isPulsed &&
    peakSnrDb >= 8
  ) {
    const slicer = new IsmOokSlicer();
    slicer.configure(true, fsHz, 9);
    const ismBursts = slicer.processBasebandIq(iq, nComplex, exactPeakFreqHz, Date.now());
    for (const b of ismBursts) {
      const pkt = dissectIsmBurst(b, false); // Only confirmed named ISM protocols!
      if (pkt) {
        ismHits++;
        if (probeHighlights.length < 4) probeHighlights.push(pkt.summary);
      }
    }
  }

  // 7. Classification & Verdict Synthesis
  let verdictKind: SignalVerdictKind = 'unknown';
  let title = 'Unidentified RF Signal';
  let confidencePct = 50;
  let explanation =
    'Modulated signal detected, but it did not match a built-in sync word or known crystal harmonic.';
  let recommendedDecoder: ActiveDecoderId | null = null;

  if (peakSnrDb < 5.5) {
    verdictKind = 'noise';
    title = 'Noise Floor Only (No Signal)';
    confidencePct = 95;
    explanation = `Peak SNR is only +${peakSnrDb.toFixed(1)} dB. Center the VFO directly on an active signal trace and try again.`;
  } else if (dmrHits >= 1) {
    verdictKind = 'confirmed';
    title = isCapPlus ? 'Motorola Capacity Plus (DMR)' : 'DMR Tier II Digital Radio';
    confidencePct = 99;
    explanation = `Confirmed 4800 sym/s 4-FSK DMR sync (${dmrHits} bursts decoded${repeatPeriodMs ? `, ${repeatPeriodMs} ms repeat` : ''}).`;
    recommendedDecoder = 'dmr';
  } else if (flexHits >= 1) {
    verdictKind = 'confirmed';
    title = `Motorola FLEX Pager (${flexModeLabel || 'FSK'})`;
    confidencePct = 99;
    explanation = `Confirmed Motorola FLEX Sync 1 + valid BCH(31,21) Frame Information Word (${flexHits} frame${flexHits > 1 ? 's' : ''} locked).`;
    recommendedDecoder = 'pager';
  } else if (pocsagHits >= 1) {
    verdictKind = 'confirmed';
    title = 'POCSAG Pager Transmission';
    confidencePct = 98;
    explanation = `Confirmed POCSAG sync word & BCH(31,21) batch framing (${pocsagHits} batch${pocsagHits > 1 ? 'es' : ''}).`;
    recommendedDecoder = 'pager';
  } else if (tetraBschHits >= 1) {
    verdictKind = 'confirmed';
    title = tetraTitle;
    confidencePct = 99;
    explanation = `Confirmed 18 ksps π/4-DQPSK TETRA Base Station (${tetraBschHits} BSCH sync frames decoded: ${tetraStateSummary}).`;
    recommendedDecoder = 'tetra';
  } else if (ismHits >= 1) {
    verdictKind = 'confirmed';
    title = 'ISM OOK Sensor / Remote';
    confidencePct = 95;
    explanation = `Confirmed OOK pulse-coded ISM device (${ismHits} packet${ismHits > 1 ? 's' : ''} decoded).`;
    recommendedDecoder = 'ism';
  } else if (
    bw10.bwHz >= 15_000 &&
    bw10.bwHz <= 26_000 &&
    envelopeCv >= 0.28 &&
    dominantSymbolRateHz !== null &&
    Math.abs(dominantSymbolRateHz - 18_000) <= 350
  ) {
    verdictKind = 'likely';
    title = 'TETRA Base Station (π/4-DQPSK)';
    confidencePct = 94;
    explanation = `Exact ${dominantSymbolRateHz} sym/s symbol clock with ${Math.round(bw10.bwHz / 1000)} kHz flat-topped RRC spectrum and variable π/4-DQPSK envelope (CV ${envelopeCv}).`;
    recommendedDecoder = 'tetra';
  } else if (bw6.bwHz <= 350 && carrierCoherence >= 0.72) {
    verdictKind = 'rfi';
    if (harmonicMatch) {
      title = `Likely Local RFI — ${harmonicMatch.label}`;
      confidencePct = 93;
      explanation = `Unmodulated ${bw6.bwHz} Hz CW carrier (coherence ${carrierCoherence}) sitting ${harmonicMatch.errKhz >= 0 ? '+' : ''}${harmonicMatch.errKhz} kHz (${harmonicMatch.ppm} ppm) from ${harmonicMatch.label}.`;
    } else if (knownRfi) {
      title = `Likely Local RFI — ${knownRfi.shortLabel}`;
      confidencePct = 90;
      explanation = `Unmodulated ${bw6.bwHz} Hz CW spur (coherence ${carrierCoherence}) matching ${knownRfi.detail}.`;
    } else {
      title = isPulsed ? 'Local Clock / Pulsed CW Spur (RFI)' : 'Unmodulated CW Carrier / Local Spur (RFI)';
      confidencePct = 82;
      explanation = `Ultra-narrow (${bw6.bwHz} Hz) coherent carrier (coherence ${carrierCoherence}) with no voice or digital data modulation${isPulsed && avgBurstMs ? `, pulsing in ~${avgBurstMs} ms bursts` : ''}.`;
    }
  } else if (
    exactPeakFreqHz >= 117_975_000 &&
    exactPeakFreqHz <= 137_000_000 &&
    bw10.bwHz <= 12_000 &&
    envelopeCv >= 0.2
  ) {
    verdictKind = 'likely';
    title = 'Civil Airband AM Voice / ACARS';
    confidencePct = 82;
    explanation = `AM-envelope signal (${(bw10.bwHz / 1000).toFixed(1)} kHz wide) inside the 118–137 MHz Civil Airband.`;
    recommendedDecoder = exactPeakFreqHz >= 131_400_000 && exactPeakFreqHz <= 131_900_000 ? 'acars' : null;
  } else if (
    exactPeakFreqHz >= 137_000_000 &&
    exactPeakFreqHz <= 138_000_000 &&
    bw10.bwHz >= 45_000
  ) {
    verdictKind = 'likely';
    title = 'Meteor-M2-4 LRPT Weather Satellite';
    confidencePct = 85;
    explanation = `Wideband ${(bw10.bwHz / 1000).toFixed(0)} kHz digital carrier in the 137 MHz weather satellite band.`;
    recommendedDecoder = 'lrpt';
  } else if (envelopeCv < 0.19 && bw10.bwHz >= 2_500 && bw10.bwHz <= 16_000) {
    verdictKind = 'likely';
    if (fmPeakCount === 2) {
      title = dominantSymbolRateHz
        ? `2-FSK Digital Signal (~${dominantSymbolRateHz} bps)`
        : '2-FSK Digital Data / Telemetry';
      confidencePct = 78;
      explanation = `Constant-envelope 2-level FSK (${(bw10.bwHz / 1000).toFixed(1)} kHz wide, FM std ${fmStdHz} Hz). Could be POCSAG/FLEX paging, telemetry, or SCADA.`;
      recommendedDecoder = 'pager';
    } else if (fmPeakCount >= 3 && dominantSymbolRateHz && Math.abs(dominantSymbolRateHz - 2400) < 250) {
      title = 'NXDN48 / dPMR 4-FSK Digital';
      confidencePct = 80;
      explanation = `Ultra-narrow ${(bw10.bwHz / 1000).toFixed(1)} kHz constant-envelope 4-FSK at ~2400 sym/s.`;
    } else {
      title = 'Narrowband FM (Analog Voice or FSK)';
      confidencePct = 72;
      explanation = `Constant-envelope FM carrier (${(bw10.bwHz / 1000).toFixed(1)} kHz wide, CV ${envelopeCv}). Try listening in NFM mode.`;
    }
  } else if (isPulsed && bw10.bwHz <= 40_000) {
    verdictKind = 'likely';
    title = 'Pulsed Digital / Telemetry Burst';
    confidencePct = 68;
    explanation = `Detected ${bursts.length} burst${bursts.length === 1 ? '' : 's'} (avg ~${avgBurstMs ?? '?'} ms${repeatPeriodMs ? `, repeat ~${repeatPeriodMs} ms` : ''}) across ${(bw10.bwHz / 1000).toFixed(1)} kHz.`;
    if (exactPeakFreqHz >= 433_000_000 && exactPeakFreqHz <= 435_000_000) {
      recommendedDecoder = 'ism';
    }
  }

  return {
    timestampMs: Date.now(),
    durationSec,
    sampleRateHz: fsHz,
    tunedFreqHz,
    exactPeakFreqHz,
    peakSnrDb,
    bw6DbHz: bw6.bwHz,
    bw10DbHz: bw10.bwHz,
    bw20DbHz: bw20.bwHz,
    carrierCoherence,
    envelopeMode: isPulsed ? 'pulsed' : 'continuous',
    envelopeCv,
    burstCount: bursts.length,
    avgBurstMs,
    repeatPeriodMs,
    dominantSymbolRateHz,
    fmStdHz,
    fmPeakCount,
    harmonicMatch,
    knownRfiDetail: knownRfi?.detail ?? null,
    bandContext,
    verdictKind,
    title,
    confidencePct,
    explanation,
    recommendedDecoder,
    probeHighlights,
    spectrumProfile,
    envelopeTimeline,
    fmHistogram,
  };
}
