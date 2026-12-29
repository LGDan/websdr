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

export interface SignalDiagnosticItem {
  label: string;
  value: string;
  status: 'hit' | 'warn' | 'neutral' | 'miss';
}

export interface VideoEmiMatch {
  standard: string;
  hSyncHz: number;
  vSyncHz: number;
  sidebandSnrDb: number;
  hasVsyncComb: boolean;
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
  /** bw20 / bw6 skirt sharpness (<=2.2 sharp digital channel, >=2.6 soft Gaussian/SMPS hump). */
  skirtRatio: number;
  carrierCoherence: number;
  envelopeMode: 'continuous' | 'pulsed';
  envelopeCv: number;
  /** Normalized 4th moment E[|x|^4]/E[|x|^2]^2 (1.0=const-env FM/FSK, ~1.4=PSK, ~2.0=Gaussian/OFDM). */
  kurtosis: number;
  /** Peak-to-Average Power Ratio in dB. */
  paprDb: number;
  burstCount: number;
  avgBurstMs: number | null;
  repeatPeriodMs: number | null;
  dominantSymbolRateHz: number | null;
  fmStdHz: number;
  fmPeakCount: number;
  /** Peak-to-peak spectral centroid wander across capture windows (kHz). */
  freqWanderKhz: number;
  /** FM discriminator 1/f slope: (20–150 Hz dB) minus (300–3000 Hz dB). High (>=7 dB) indicates unstabilised oscillator/SMPS wander. */
  fm1fSlopeDb: number;
  /** SNR (dB) of 19.000 kHz FM stereo pilot tone in discriminator output, if detected. */
  pilot19kHzSnrDb: number | null;
  /** Detected standard EIA CTCSS sub-audible tone in FM discriminator (67.0–254.1 Hz), if present. */
  ctcssToneHz: number | null;
  ctcssSnrDb: number | null;
  /** Detected HDMI/DisplayPort/VGA video EMI H-sync + V-sync sideband signature, if present. */
  videoEmiMatch: VideoEmiMatch | null;
  /** Detected high-frequency switching ripple tone in 10–55 kHz discriminator output (Hz), if any. */
  switchingRippleHz: number | null;
  /** Higher-order carrier recovery SNR (dB) from x² FFT (BPSK/OQPSK). */
  bpskCarrierSnrDb: number | null;
  /** Higher-order carrier recovery SNR (dB) from x⁴ FFT (QPSK). */
  qpskCarrierSnrDb: number | null;
  /** Strongest complex autocorrelation lag in 0.12–4.0 ms (OFDM cyclic prefix / repeating sync). */
  ofdmCpMs: number | null;
  ofdmCpCorr: number;
  /** Narrow unmodulated CW/clock lines detected inside the captured passband. */
  embeddedCwFreqsHz: number[];
  harmonicMatch: CrystalHarmonicMatch | null;
  knownRfiDetail: string | null;
  bandContext: string | null;
  verdictKind: SignalVerdictKind;
  title: string;
  confidencePct: number;
  explanation: string;
  recommendedDecoder: ActiveDecoderId | null;
  probeHighlights: string[];
  /** Per-technique forensic summary checklist for UI display. */
  diagnostics: SignalDiagnosticItem[];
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

/** Standard EIA/TIA-603 CTCSS sub-audible squelch tones (Hz). */
const CTCSS_TONES_HZ: readonly number[] = [
  67.0, 69.3, 71.9, 74.4, 77.0, 79.7, 82.5, 85.4, 88.5, 91.5, 94.8, 97.4,
  100.0, 103.5, 107.2, 110.9, 114.8, 118.8, 123.0, 127.3, 131.8, 136.5,
  141.3, 146.2, 151.4, 156.7, 162.2, 167.9, 173.8, 179.9, 186.2, 192.8,
  203.5, 206.5, 210.7, 218.1, 225.7, 229.1, 233.6, 241.8, 250.3, 254.1,
];

/** Common display horizontal/vertical sync timing standards for HDMI/DP/VGA EMI detection. */
const VIDEO_EMI_STANDARDS: ReadonlyArray<{
  standard: string;
  hSyncHz: number;
  vSyncHz: number;
}> = [
  { standard: '1080p60 (HDMI/DP)', hSyncHz: 67_500, vSyncHz: 60 },
  { standard: '1080p59.94 (HDMI)', hSyncHz: 67_433, vSyncHz: 59.94 },
  { standard: '1080p50 (HDMI)', hSyncHz: 56_250, vSyncHz: 50 },
  { standard: '720p60 (HDMI/DP)', hSyncHz: 45_000, vSyncHz: 60 },
  { standard: '1440p60 CVT-RB', hSyncHz: 88_819, vSyncHz: 60 },
  { standard: '1080p75 / 1200p60', hSyncHz: 74_556, vSyncHz: 60 },
  { standard: '480p60 / VGA 640×480', hSyncHz: 31_469, vSyncHz: 60 },
  { standard: 'PAL 576i / 50 Hz', hSyncHz: 15_625, vSyncHz: 50 },
  { standard: 'NTSC 480i / 60 Hz', hSyncHz: 15_734, vSyncHz: 59.94 },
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
  // Estimate flat passband noise floor inside ±85 kHz (avoids baseband CIC rolloff at outer edges)
  const floorHalf = Math.min((N >>> 1) - 4, Math.round(Math.min(85_000, fsHz * 0.36) / binHz));
  const passbandDb = db.slice((N >>> 1) - floorHalf, (N >>> 1) + floorHalf + 1).sort();
  const floorDb = passbandDb[Math.floor(passbandDb.length * 0.25)];

  // Find dominant peak inside ±65 kHz of VFO center
  const searchHalf = Math.min((N >>> 1) - 4, Math.round(Math.min(65_000, fsHz * 0.3) / binHz));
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

  // Build a 25-bin median-filtered PSD (~1.56 kHz window) so thin embedded CW spurs (and their
  // Hann mainlobe/sidelobes) don't distort broadband signal bandwidth measurement.
  const smoothDb = new Float64Array(N);
  const smHalf = 12;
  const medScratch = new Float64Array(smHalf * 2 + 1);
  for (let k = 0; k < N; k++) {
    const loK = Math.max(0, k - smHalf);
    const hiK = Math.min(N - 1, k + smHalf);
    const len = hiK - loK + 1;
    for (let j = 0; j < len; j++) medScratch[j] = db[loK + j];
    medScratch.subarray(0, len).sort();
    smoothDb[k] = medScratch[len >>> 1];
  }
  const smoothFloorArr = smoothDb
    .slice((N >>> 1) - floorHalf, (N >>> 1) + floorHalf + 1)
    .sort();
  const smoothFloorDb = smoothFloorArr[Math.floor(smoothFloorArr.length * 0.1)];

  let smoothPeakBin = N >>> 1;
  let smoothPeakDb = -999;
  for (let k = (N >>> 1) - searchHalf; k <= (N >>> 1) + searchHalf; k++) {
    if (smoothDb[k] > smoothPeakDb) {
      smoothPeakDb = smoothDb[k];
      smoothPeakBin = k;
    }
  }
  const smoothSnrDb = smoothPeakDb - smoothFloorDb;

  // If a broadband signal (> 3.5 dB SNR in median-filtered PSD) exists underneath a sharp CW spike,
  // measure its true envelope on smoothDb; otherwise measure on raw db.
  const useSmoothedBw = smoothSnrDb >= 3.5 && peakDb - smoothPeakDb >= 2.0;
  const bwCurve = useSmoothedBw ? smoothDb : db;
  const bwPeakBin = useSmoothedBw ? smoothPeakBin : peakBin;
  const bwPeakDb = useSmoothedBw ? smoothPeakDb : peakDb;
  const bwFloorDb = useSmoothedBw ? smoothFloorDb : floorDb;

  const measureBw = (dropDb: number) => {
    const th = Math.max(bwFloorDb + 2.5, bwPeakDb - dropDb);
    let lo = bwPeakBin;
    let hi = bwPeakBin;
    // Bridge bimodal 2-FSK tones (up to ±4.5 kHz = 9 kHz apart)
    const maxGap = Math.max(2, Math.round(9_500 / binHz));
    const maxReach = Math.round(Math.min(90_000, fsHz * 0.39) / binHz);
    let gap = 0;
    for (let k = bwPeakBin; k >= Math.max(0, bwPeakBin - maxReach); k--) {
      if (bwCurve[k] >= th) {
        lo = k;
        gap = 0;
      } else if (++gap > maxGap) break;
    }
    gap = 0;
    for (let k = bwPeakBin; k <= Math.min(N - 1, bwPeakBin + maxReach); k++) {
      if (bwCurve[k] >= th) {
        hi = k;
        gap = 0;
      } else if (++gap > maxGap) break;
    }
    let activeBins = 0;
    for (let k = lo; k <= hi; k++) {
      if (bwCurve[k] >= bwFloorDb + 4.5) activeBins++;
    }
    const spanBins = Math.max(1, hi - lo + 1);
    return {
      bwHz: Math.round(spanBins * binHz),
      centerOffHz: Math.round(((lo + hi) * 0.5 - (N >>> 1)) * binHz),
      fillRatio: activeBins / spanBins,
    };
  };
  const bw6 = measureBw(6);
  const bw10 = measureBw(10);
  const bw20Raw = measureBw(20);
  const bw20 = {
    bwHz: Math.max(bw10.bwHz, bw20Raw.bwHz),
    centerOffHz: bw20Raw.centerOffHz,
    fillRatio: bw20Raw.fillRatio,
  };
  const skirtRatio = Number((bw20.bwHz / Math.max(1, bw6.bwHz)).toFixed(2));
  // Detect sparse unmodulated multi-tone CW spurs (1-4 narrow lines with mostly empty noise floor between them)
  const isSparseCwCluster =
    !useSmoothedBw &&
    bw6.bwHz <= 14_000 &&
    bw10.fillRatio < 0.22 &&
    peakDb - smoothPeakDb >= 8.0;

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

  // 2. Channelized baseband for envelope, kurtosis, wander, FM forensics, & higher-order carrier recovery
  const chFactor =
    bw10.bwHz > 36_000
      ? Math.max(1, Math.round(fsHz / 128_000))
      : bw10.bwHz > 16_000
        ? Math.max(1, Math.round(fsHz / 64_000))
        : Math.max(1, Math.round(fsHz / 32_000));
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

  // Active envelope CV, Kurtosis E[|x|^4]/E[|x|^2]^2, and PAPR
  let magSum = 0;
  let mag2Sum = 0;
  let mag4Sum = 0;
  let maxMag2 = 0;
  let activeCnt = 0;
  for (let m = 0; m < nWin; m++) {
    if (!isPulsed || envDb[m] > onThresh + 2) {
      for (let k = 0; k < win2ms; k++) {
        const idx = (m * win2ms + k) * 2;
        const p2 = ch.iq[idx] * ch.iq[idx] + ch.iq[idx + 1] * ch.iq[idx + 1];
        const a = Math.sqrt(p2);
        magSum += a;
        mag2Sum += p2;
        mag4Sum += p2 * p2;
        if (p2 > maxMag2) maxMag2 = p2;
        activeCnt++;
      }
    }
  }
  const meanMag = magSum / Math.max(1, activeCnt);
  const meanPwr = mag2Sum / Math.max(1, activeCnt);
  const stdMag = Math.sqrt(Math.max(0, meanPwr - meanMag * meanMag));
  const envelopeCv = Number((stdMag / Math.max(1e-9, meanMag)).toFixed(3));
  const kurtosis = Number(((mag4Sum / Math.max(1, activeCnt)) / Math.max(1e-18, meanPwr * meanPwr)).toFixed(2));
  const paprDb = Number((10 * Math.log10(maxMag2 / Math.max(1e-18, meanPwr))).toFixed(1));

  // 2b. Short-time spectral centroid wander across 10 equal blocks (~250 ms each)
  let freqWanderKhz = 0;
  {
    const blocks = 10;
    const blockLen = Math.floor(ch.n / blocks);
    if (blockLen >= 256) {
      const centroids: number[] = [];
      for (let b = 0; b < blocks; b++) {
        const bStart = b * blockLen;
        const winIdx = Math.min(nWin - 1, Math.floor((bStart + blockLen * 0.5) / win2ms));
        if (isPulsed && envDb[winIdx] <= onThresh) continue;
        let rAcc = 0;
        let iAcc = 0;
        for (let k = bStart + 1; k < bStart + blockLen; k++) {
          const i0 = ch.iq[(k - 1) * 2];
          const q0 = ch.iq[(k - 1) * 2 + 1];
          const i1 = ch.iq[k * 2];
          const q1 = ch.iq[k * 2 + 1];
          rAcc += i1 * i0 + q1 * q0;
          iAcc += q1 * i0 - i1 * q0;
        }
        centroids.push((Math.atan2(iAcc, rAcc) * chFs) / (2 * Math.PI) / 1000);
      }
      if (centroids.length >= 4) {
        const cMin = Math.min(...centroids);
        const cMax = Math.max(...centroids);
        freqWanderKhz = Number((cMax - cMin).toFixed(1));
      }
    }
  }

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

  // Cyclostationary symbol-rate search on Envelope^2 (finds PSK/QAM/TETRA/OOK) and FM^2 (finds FSK).
  // Compares each bin against its local shoulder (±20 bins) so smooth 1/f low-frequency slopes
  // don't produce false symbol-rate peaks near minHz.
  const findBestCycloPeak = (arr: Float64Array, minHz: number, maxHz: number) => {
    const cIm = new Float64Array(arr.length);
    fftRadix2(arr, cIm);
    const cBin = chFs / arr.length;
    const kMin = Math.max(8, Math.round(minHz / cBin));
    const kMax = Math.min((arr.length >>> 1) - 24, Math.round(maxHz / cBin));
    const nBins = arr.length >>> 1;
    const mags = new Float64Array(nBins);
    for (let k = 0; k < nBins; k++) {
      mags[k] = Math.hypot(arr[k], cIm[k]);
    }
    let bestK = 0;
    let bestRatio = 0;
    for (let k = kMin; k <= kMax; k++) {
      const m = mags[k];
      if (m < mags[k - 1] || m < mags[k + 1]) continue;
      let sumLocal = 0;
      let cntLocal = 0;
      for (let d = 5; d <= 22; d++) {
        if (k - d >= 2) {
          sumLocal += mags[k - d];
          cntLocal++;
        }
        if (k + d < nBins) {
          sumLocal += mags[k + d];
          cntLocal++;
        }
      }
      const localAvg = sumLocal / Math.max(1, cntLocal) || 1e-12;
      const ratio = m / localAvg;
      if (ratio > bestRatio) {
        bestRatio = ratio;
        bestK = k;
      }
    }
    return { hz: Math.round(bestK * cBin), ratio: bestRatio };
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

  // 4b. Welch-averaged FM Discriminator PSD: 1/f slope (SMPS detector), 19 kHz FM stereo pilot,
  // CTCSS sub-audible tones (67–254 Hz), V-sync 50/60 Hz harmonic comb, & switching ripple
  let fm1fSlopeDb = 0;
  let pilot19kHzSnrDb: number | null = null;
  let ctcssToneHz: number | null = null;
  let ctcssSnrDb: number | null = null;
  let hasVsync50Comb = false;
  let hasVsync60Comb = false;
  let switchingRippleHz: number | null = null;
  {
    // Compute full discriminator over up to 262k samples of ch.iq and Welch-average 4096-pt slices
    const maxDiscN = Math.min(ch.n - 1, 262_144);
    const fullFm = new Float32Array(maxDiscN);
    let fullMean = 0;
    for (let k = 0; k < maxDiscN; k++) {
      const i0 = ch.iq[k * 2];
      const q0 = ch.iq[k * 2 + 1];
      const i1 = ch.iq[(k + 1) * 2];
      const q1 = ch.iq[(k + 1) * 2 + 1];
      const v = Math.atan2(q1 * i0 - i1 * q0, i1 * i0 + q1 * q0) * fmGain;
      fullFm[k] = v;
      fullMean += v;
    }
    fullMean /= Math.max(1, maxDiscN);

    // Goertzel scan across all 42 standard EIA CTCSS tones (only when narrowband & continuous)
    if (peakSnrDb >= 8 && bw10.bwHz <= 18_000 && maxDiscN >= 4096) {
      // Decimate fullFm down to ~2 kHz for ultra-fast Goertzel tone detection
      const gDec = Math.max(1, Math.floor(chFs / 2_000));
      const gFs = chFs / gDec;
      const gLen = Math.min(8_000, Math.floor(maxDiscN / gDec));
      const gBuf = new Float32Array(gLen);
      for (let i = 0; i < gLen; i++) {
        let s = 0;
        const base = i * gDec;
        for (let j = 0; j < gDec; j++) s += fullFm[base + j] - fullMean;
        gBuf[i] = s / gDec;
      }
      const goertzelPwr = (targetHz: number): number => {
        const w = (2 * Math.PI * targetHz) / gFs;
        const coeff = 2 * Math.cos(w);
        let s1 = 0;
        let s2 = 0;
        for (let i = 0; i < gLen; i++) {
          const s0 = gBuf[i] + coeff * s1 - s2;
          s2 = s1;
          s1 = s0;
        }
        return s1 * s1 + s2 * s2 - coeff * s1 * s2;
      };
      const tonePowers = CTCSS_TONES_HZ.map((hz) => ({ hz, p: goertzelPwr(hz) }));
      const sortedTp = [...tonePowers].sort((a, b) => a.p - b.p);
      const medP = sortedTp[Math.floor(sortedTp.length * 0.5)].p || 1e-18;
      const bestTp = sortedTp[sortedTp.length - 1];
      const snr = 10 * Math.log10(bestTp.p / medP);
      // Confirm it is not a 50/60 Hz mains/video harmonic comb (check 120/180/300 Hz)
      const p120 = goertzelPwr(120);
      const p180 = goertzelPwr(180);
      const p300 = goertzelPwr(300);
      const p100 = goertzelPwr(100);
      const p150 = goertzelPwr(150);
      if (10 * Math.log10(p120 / medP) >= 10 && 10 * Math.log10(p180 / medP) >= 10 && 10 * Math.log10(p300 / medP) >= 8) {
        hasVsync60Comb = true;
      }
      if (10 * Math.log10(p100 / medP) >= 10 && 10 * Math.log10(p150 / medP) >= 10) {
        hasVsync50Comb = true;
      }
      if (snr >= 12.5 && !hasVsync60Comb && !hasVsync50Comb) {
        // Also check fine peak amplitude isn't tiny noise (< 25 Hz deviation)
        const estDevHz = (2 * Math.sqrt(Math.max(0, bestTp.p))) / gLen;
        if (estDevHz >= 30 && estDevHz <= 900) {
          ctcssToneHz = bestTp.hz;
          ctcssSnrDb = Number(snr.toFixed(1));
        }
      }
    } else if (maxDiscN >= 4096) {
      // Wideband check for 60 Hz / 50 Hz V-sync comb in FM discriminator
      const gDec = Math.max(1, Math.floor(chFs / 2_000));
      const gFs = chFs / gDec;
      const gLen = Math.min(8_000, Math.floor(maxDiscN / gDec));
      const gBuf = new Float32Array(gLen);
      for (let i = 0; i < gLen; i++) {
        let s = 0;
        const base = i * gDec;
        for (let j = 0; j < gDec; j++) s += fullFm[base + j] - fullMean;
        gBuf[i] = s / gDec;
      }
      const goertzelPwr = (targetHz: number): number => {
        const w = (2 * Math.PI * targetHz) / gFs;
        const coeff = 2 * Math.cos(w);
        let s1 = 0;
        let s2 = 0;
        for (let i = 0; i < gLen; i++) {
          const s0 = gBuf[i] + coeff * s1 - s2;
          s2 = s1;
          s1 = s0;
        }
        return s1 * s1 + s2 * s2 - coeff * s1 * s2;
      };
      const refVals = [73, 87, 137, 163, 213, 267, 333].map((f) => goertzelPwr(f)).sort((a, b) => a - b);
      const refMed = refVals[3] || 1e-18;
      if (
        10 * Math.log10(goertzelPwr(120) / refMed) >= 9 &&
        10 * Math.log10(goertzelPwr(180) / refMed) >= 9 &&
        10 * Math.log10(goertzelPwr(300) / refMed) >= 7
      ) {
        hasVsync60Comb = true;
      }
      if (
        10 * Math.log10(goertzelPwr(100) / refMed) >= 9 &&
        10 * Math.log10(goertzelPwr(150) / refMed) >= 9
      ) {
        hasVsync50Comb = true;
      }
    }

    const W = Math.min(4096, 1 << Math.floor(Math.log2(Math.max(512, maxDiscN))));
    const wRe = new Float64Array(W);
    const wIm = new Float64Array(W);
    const wAcc = new Float64Array(W >>> 1);
    const wWin = new Float32Array(W);
    for (let k = 0; k < W; k++) wWin[k] = 0.5 - 0.5 * Math.cos((2 * Math.PI * k) / (W - 1));
    const stepW = Math.max(W >>> 1, Math.floor((maxDiscN - W) / 24));
    let wCnt = 0;
    for (let off = 0; off + W <= maxDiscN; off += stepW) {
      for (let k = 0; k < W; k++) {
        wRe[k] = (fullFm[off + k] - fullMean) * wWin[k];
        wIm[k] = 0;
      }
      fftRadix2(wRe, wIm);
      for (let k = 0; k < W >>> 1; k++) {
        wAcc[k] += wRe[k] * wRe[k] + wIm[k] * wIm[k];
      }
      wCnt++;
    }
    const fBin = chFs / W;
    const bandAvgDb = (f0: number, f1: number): number => {
      const k0 = Math.max(1, Math.round(f0 / fBin));
      const k1 = Math.min((W >>> 1) - 2, Math.round(f1 / fBin));
      if (k1 <= k0 || wCnt === 0) return -120;
      let sum = 0;
      for (let k = k0; k <= k1; k++) sum += wAcc[k] / wCnt;
      return 10 * Math.log10(sum / (k1 - k0 + 1) + 1e-18);
    };
    const lowDb = bandAvgDb(25, 160);
    const midDb = bandAvgDb(300, 3000);
    fm1fSlopeDb = Number((lowDb - midDb).toFixed(1));

    // Check 19.000 kHz FM Stereo Pilot tone (requires chFs >= 48 kHz and Welch-averaged SNR >= 9.5 dB)
    if (chFs >= 48_000 && wCnt >= 2) {
      const pLo = Math.max(4, Math.round(18_950 / fBin));
      const pHi = Math.min((W >>> 1) - 4, Math.round(19_050 / fBin));
      const sLo = Math.max(4, Math.round(17_500 / fBin));
      const sHi = Math.min((W >>> 1) - 4, Math.round(20_500 / fBin));
      let pilotPk = 0;
      for (let k = pLo; k <= pHi; k++) {
        const p = wAcc[k] / wCnt;
        if (p > pilotPk) pilotPk = p;
      }
      const refP: number[] = [];
      for (let k = sLo; k <= sHi; k++) {
        if (k >= pLo - 3 && k <= pHi + 3) continue;
        refP.push(wAcc[k] / wCnt);
      }
      if (refP.length > 10 && pilotPk > 0) {
        refP.sort((a, b) => a - b);
        const med = refP[Math.floor(refP.length * 0.5)] || 1e-18;
        const snr = 10 * Math.log10(pilotPk / med);
        if (snr >= 9.5) {
          pilot19kHzSnrDb = Number(snr.toFixed(1));
        }
      }

      // Check switching regulator / inverter ripple tones in 10..55 kHz (Welch-averaged >= 7.5 dB above local shoulder)
      const rLo = Math.max(4, Math.round(10_000 / fBin));
      const rHi = Math.min((W >>> 1) - 16, Math.round(Math.min(55_000, chFs * 0.44) / fBin));
      let bestRK = 0;
      let bestRSnr = 0;
      for (let k = rLo; k <= rHi; k++) {
        const fHz = k * fBin;
        if (Math.abs(fHz - 19_000) < 350 || Math.abs(fHz - 38_000) < 500) continue;
        const p = wAcc[k] / wCnt;
        const shoulder =
          (wAcc[k - 10] + wAcc[k + 10] + wAcc[k - 6] + wAcc[k + 6]) / (4 * wCnt) + 1e-18;
        const snr = 10 * Math.log10(p / shoulder);
        if (snr > bestRSnr && p >= wAcc[k - 1] / wCnt && p >= wAcc[k + 1] / wCnt) {
          bestRSnr = snr;
          bestRK = k;
        }
      }
      if (bestRSnr >= 7.5 && bestRK > 0) {
        switchingRippleHz = Math.round(bestRK * fBin);
      }
    }
  }

  // 4c. Higher-order carrier recovery: x² (BPSK/OQPSK) and x⁴ (QPSK)
  // True BPSK/QPSK is suppressed-carrier: skip if raw x already consists of unmodulated CW spur(s),
  // because squaring a pure CW tone e^{j2πft} trivially creates a false spike at 2f.
  let bpskCarrierSnrDb: number | null = null;
  let qpskCarrierSnrDb: number | null = null;
  if (carrierCoherence < 0.72 && bw6.bwHz >= 400 && !isSparseCwCluster && bw10.fillRatio >= 0.25) {
    const checkPowerCarrier = (power: 2 | 4): number | null => {
      const pRe = new Float64Array(M);
      const pIm = new Float64Array(M);
      for (let k = 0; k < M; k++) {
        const idx = (bestChStart + k) * 2;
        const a = ch.iq[idx];
        const b = ch.iq[idx + 1];
        const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * k) / (M - 1));
        const r2 = a * a - b * b;
        const i2 = 2 * a * b;
        if (power === 2) {
          pRe[k] = r2 * w;
          pIm[k] = i2 * w;
        } else {
          pRe[k] = (r2 * r2 - i2 * i2) * w;
          pIm[k] = 2 * r2 * i2 * w;
        }
      }
      fftRadix2(pRe, pIm);
      const halfSpan = Math.round(M * 0.35);
      const vals: number[] = [];
      let bestP = 0;
      for (let d = -halfSpan; d <= halfSpan; d++) {
        const k = (d + M) & (M - 1);
        const p = pRe[k] * pRe[k] + pIm[k] * pIm[k];
        vals.push(p);
        if (p > bestP) bestP = p;
      }
      vals.sort((a, b) => a - b);
      const med = vals[Math.floor(vals.length * 0.5)] || 1e-18;
      const snr = 10 * Math.log10(bestP / med);
      return snr >= 13.5 ? Number(snr.toFixed(1)) : null;
    };
    // Also verify the carrier is actually suppressed in linear x (x¹ peak must not dominate by >= 14 dB over median)
    const x1Re = new Float64Array(M);
    const x1Im = new Float64Array(M);
    for (let k = 0; k < M; k++) {
      const idx = (bestChStart + k) * 2;
      const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * k) / (M - 1));
      x1Re[k] = ch.iq[idx] * w;
      x1Im[k] = ch.iq[idx + 1] * w;
    }
    fftRadix2(x1Re, x1Im);
    let x1Peak = 0;
    const x1Vals: number[] = [];
    const x1Half = Math.round(M * 0.35);
    for (let d = -x1Half; d <= x1Half; d++) {
      const k = (d + M) & (M - 1);
      const p = x1Re[k] * x1Re[k] + x1Im[k] * x1Im[k];
      x1Vals.push(p);
      if (p > x1Peak) x1Peak = p;
    }
    x1Vals.sort((a, b) => a - b);
    const x1Med = x1Vals[Math.floor(x1Vals.length * 0.5)] || 1e-18;
    const x1ToneSnrDb = 10 * Math.log10(x1Peak / x1Med);
    const x2Snr = checkPowerCarrier(2);
    const x4Snr = checkPowerCarrier(4);
    // Genuine suppressed-carrier BPSK/QPSK has x² or x⁴ peak strictly stronger than any residual CW line in x¹
    if (x2Snr !== null && x2Snr > x1ToneSnrDb - 1.5) {
      bpskCarrierSnrDb = x2Snr;
    }
    if (x4Snr !== null && x4Snr > x1ToneSnrDb - 1.5) {
      qpskCarrierSnrDb = x4Snr;
    }
  }

  // 4d. Complex autocorrelation for OFDM cyclic prefix / repeating frame sync (0.15 ms .. 4.0 ms)
  let ofdmCpMs: number | null = null;
  let ofdmCpCorr = 0;
  if (bw6.bwHz >= 12_000 && carrierCoherence < 0.65) {
    const lagMin = Math.max(12, Math.round(chFs * 0.00015));
    const lagMax = Math.min(Math.round(chFs * 0.004), Math.min(512, ch.n - 2048));
    const acLen = Math.min(16384, ch.n - lagMax - 1);
    if (acLen >= 2048 && lagMax > lagMin) {
      let norm0 = 0;
      for (let i = 0; i < acLen; i += 4) {
        const o = (bestChStart + i) * 2;
        if (o + 1 < ch.iq.length) {
          norm0 += ch.iq[o] * ch.iq[o] + ch.iq[o + 1] * ch.iq[o + 1];
        }
      }
      let bestLag = 0;
      let bestCorr = 0;
      for (let lag = lagMin; lag <= lagMax; lag++) {
        let rRe = 0;
        let rIm = 0;
        for (let i = 0; i < acLen; i += 4) {
          const o0 = (bestChStart + i) * 2;
          const o1 = (bestChStart + i + lag) * 2;
          if (o1 + 1 >= ch.iq.length) break;
          rRe += ch.iq[o0] * ch.iq[o1] + ch.iq[o0 + 1] * ch.iq[o1 + 1];
          rIm += ch.iq[o0 + 1] * ch.iq[o1] - ch.iq[o0] * ch.iq[o1 + 1];
        }
        const corr = Math.hypot(rRe, rIm) / Math.max(1e-12, norm0);
        if (corr > bestCorr) {
          bestCorr = corr;
          bestLag = lag;
        }
      }
      ofdmCpCorr = Number(bestCorr.toFixed(3));
      if (bestCorr >= 0.14 && bestLag > 0) {
        ofdmCpMs = Number(((bestLag / chFs) * 1000).toFixed(3));
      }
    }
  }

  // 4e. High-resolution (16384-pt) embedded narrow CW / crystal spur hunter & Video EMI H-sync detector
  const embeddedCwFreqsHz: number[] = [];
  let videoEmiMatch: VideoEmiMatch | null = null;
  if (nComplex >= 16384) {
    const H = 16384;
    const hPsd = new Float64Array(H);
    const hRe = new Float64Array(H);
    const hIm = new Float64Array(H);
    const hSlices = Math.max(1, Math.min(32, Math.floor(nComplex / (H >>> 1))));
    for (let s = 0; s < hSlices; s++) {
      const start =
        hSlices === 1 ? 0 : Math.floor((s * (nComplex - H)) / Math.max(1, hSlices - 1));
      for (let k = 0; k < H; k++) {
        const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * k) / (H - 1));
        hRe[k] = iq[(start + k) * 2] * w;
        hIm[k] = iq[(start + k) * 2 + 1] * w;
      }
      fftRadix2(hRe, hIm);
      for (let k = 0; k < H; k++) {
        const sh = (k + (H >>> 1)) & (H - 1);
        hPsd[sh] += hRe[k] * hRe[k] + hIm[k] * hIm[k];
      }
    }
    const hDb = new Float32Array(H);
    for (let k = 0; k < H; k++) {
      hDb[k] = 10 * Math.log10(hPsd[k] / hSlices + 1e-12);
    }
    const hBinHz = fsHz / H;
    const hSpan = Math.min((H >>> 1) - 100, Math.round(Math.min(95_000, fsHz * 0.38) / hBinHz));
    const found: { fHz: number; prom: number; bin: number; db: number }[] = [];
    for (let k = (H >>> 1) - hSpan; k <= (H >>> 1) + hSpan; k++) {
      const ref = (hDb[k - 48] + hDb[k + 48] + hDb[k - 24] + hDb[k + 24]) * 0.25;
      const prom = hDb[k] - ref;
      if (prom >= 10 && hDb[k] >= hDb[k - 1] && hDb[k] >= hDb[k + 1]) {
        // Confirm it is razor-narrow (drops >= 5 dB within ±5 bins ≈ ±78 Hz)
        const skirt = Math.max(hDb[k - 5], hDb[k + 5]);
        if (hDb[k] - skirt >= 5) {
          const fHz = Math.round(tunedFreqHz + (k - (H >>> 1)) * hBinHz);
          // Merge peaks within 250 Hz
          if (!found.some((x) => Math.abs(x.fHz - fHz) < 250)) {
            found.push({ fHz, prom, bin: k, db: hDb[k] });
          }
        }
      }
    }
    found.sort((a, b) => b.prom - a.prom);
    for (const f of found.slice(0, 6)) embeddedCwFreqsHz.push(f.fHz);

    // Check symmetric Display/HDMI H-sync sidebands around the strongest CW carrier line!
    if (found.length > 0 && found[0].prom >= 18) {
      const carBin = found[0].bin;
      const checkSb = (deltaHz: number): number => {
        const targetK = Math.round(carBin + deltaHz / hBinHz);
        if (targetK < 64 || targetK >= H - 64) return -99;
        let pk = -999;
        const tol = Math.max(2, Math.round(120 / hBinHz));
        for (let d = -tol; d <= tol; d++) {
          if (hDb[targetK + d] > pk) pk = hDb[targetK + d];
        }
        const refBins: number[] = [];
        for (let d = 14; d <= 42; d += 4) {
          refBins.push(hDb[targetK - d], hDb[targetK + d]);
        }
        refBins.sort((a, b) => a - b);
        const localRef = refBins[refBins.length >>> 1];
        return pk - localRef;
      };

      // Also check RF V-sync sidebands directly at ±60/±120 Hz and ±50/±100 Hz around carrier
      const rfVsync60 =
        checkSb(60) >= 6 && checkSb(-60) >= 6 && (checkSb(120) >= 5 || checkSb(-120) >= 5);
      const rfVsync50 =
        checkSb(50) >= 6 && checkSb(-50) >= 6 && (checkSb(100) >= 5 || checkSb(-100) >= 5);

      let bestVidScore = 0;
      for (const std of VIDEO_EMI_STANDARDS) {
        const loSnr = checkSb(-std.hSyncHz);
        const hiSnr = checkSb(+std.hSyncHz);
        const minSb = Math.min(loSnr, hiSnr);
        const avgSb = (loSnr + hiSnr) * 0.5;
        const vComb =
          std.vSyncHz >= 55 ? hasVsync60Comb || rfVsync60 : hasVsync50Comb || rfVsync50;
        if (
          (minSb >= 5.5 && avgSb >= 7.0) ||
          (Math.max(loSnr, hiSnr) >= 7.5 && minSb >= 4.0 && vComb)
        ) {
          const score = avgSb + (vComb ? 6 : 0);
          if (score > bestVidScore) {
            bestVidScore = score;
            videoEmiMatch = {
              standard: std.standard,
              hSyncHz: std.hSyncHz,
              vSyncHz: std.vSyncHz,
              sidebandSnrDb: Number(avgSb.toFixed(1)),
              hasVsyncComb: vComb,
            };
          }
        }
      }
    }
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
  let isTier3 = false;
  let isCapMaxRas = false;
  let tier3SiteSummary = '';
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
    const dmrLive = dmrTracker.getLiveState();
    if (dmrLive.tier3?.detected) {
      isTier3 = true;
      isCapMaxRas = Boolean(dmrLive.tier3.rasDetected);
      tier3SiteSummary = dmrLive.tier3.siteLabel ?? dmrLive.tier3.sysCodeHex ?? 'TSCC';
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

  // Detect SMPS / switching power supply / inverter radiated RFI hump:
  // Broad hump (>=18 kHz -6 dB BW or >=28 kHz -10 dB BW), 1/f random-walk FM wander,
  // erratic centroid drift (>=3.5 kHz), no 19 kHz FM stereo pilot, no symbol clock, no BPSK/QPSK/OFDM lock.
  const isSmpsRfi =
    peakSnrDb >= 6 &&
    (bw6.bwHz >= 18_000 || bw10.bwHz >= 28_000) &&
    pilot19kHzSnrDb === null &&
    dominantSymbolRateHz === null &&
    bpskCarrierSnrDb === null &&
    qpskCarrierSnrDb === null &&
    ofdmCpMs === null &&
    ((fm1fSlopeDb >= 6.5 && freqWanderKhz >= 3.5) ||
      (fm1fSlopeDb >= 8.0 && switchingRippleHz !== null) ||
      (freqWanderKhz >= 8.0 && fmStdHz >= 10_000 && fmPeakCount <= 1));

  if (peakSnrDb < 5.5) {
    verdictKind = 'noise';
    title = 'Noise Floor Only (No Signal)';
    confidencePct = 95;
    explanation = `Peak SNR is only +${peakSnrDb.toFixed(1)} dB. Center the VFO directly on an active signal trace and try again.`;
  } else if (dmrHits >= 1) {
    verdictKind = 'confirmed';
    title = isCapMaxRas
      ? 'Motorola Capacity Max (DMR Tier III + RAS)'
      : isTier3
        ? `DMR Tier III Trunked (${tier3SiteSummary})`
        : isCapPlus
          ? 'Motorola Capacity Plus (DMR)'
          : 'DMR Tier II Digital Radio';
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
  } else if (pilot19kHzSnrDb !== null && bw10.bwHz >= 35_000) {
    verdictKind = 'confirmed';
    title = 'Wideband FM Stereo Broadcast';
    confidencePct = 97;
    explanation = `Detected 19.000 kHz stereo pilot (+${pilot19kHzSnrDb.toFixed(1)} dB) inside ${(bw10.bwHz / 1000).toFixed(0)} kHz FM carrier. Tune in WFM mode for audio & RDS.`;
  } else if (videoEmiMatch !== null) {
    verdictKind = 'rfi';
    title = `HDMI / Monitor Video EMI — ${videoEmiMatch.standard}`;
    confidencePct = videoEmiMatch.hasVsyncComb ? 96 : 90;
    explanation = `Detected symmetric ±${(videoEmiMatch.hSyncHz / 1000).toFixed(2)} kHz horizontal scanline sidebands (+${videoEmiMatch.sidebandSnrDb.toFixed(1)} dB)${videoEmiMatch.hasVsyncComb ? ` plus ${videoEmiMatch.vSyncHz} Hz vertical refresh harmonics` : ''} around a strong carrier — classic monitor / HDMI / DisplayPort TEMPEST video leakage.`;
    recommendedDecoder = 'tempest';
  } else if (ctcssToneHz !== null && ctcssSnrDb !== null) {
    verdictKind = 'confirmed';
    title = `Analog NFM Voice / Repeater (CTCSS ${ctcssToneHz.toFixed(1)} Hz)`;
    confidencePct = 96;
    explanation = `Locked standard ${ctcssToneHz.toFixed(1)} Hz CTCSS sub-audible squelch tone (+${ctcssSnrDb.toFixed(1)} dB) inside ${(bw10.bwHz / 1000).toFixed(1)} kHz narrowband FM carrier. Switch to NFM mode to listen.`;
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
  } else if (
    (bw6.bwHz <= 350 && carrierCoherence >= 0.72) ||
    (isSparseCwCluster && embeddedCwFreqsHz.length >= 1)
  ) {
    verdictKind = 'rfi';
    if (harmonicMatch) {
      title = `Likely Local RFI — ${harmonicMatch.label}`;
      confidencePct = 93;
      explanation = `Unmodulated CW carrier (coherence ${carrierCoherence}) sitting ${harmonicMatch.errKhz >= 0 ? '+' : ''}${harmonicMatch.errKhz} kHz (${harmonicMatch.ppm} ppm) from ${harmonicMatch.label}.`;
    } else if (knownRfi) {
      title = `Likely Local RFI — ${knownRfi.shortLabel}`;
      confidencePct = 90;
      explanation = `Unmodulated CW spur (coherence ${carrierCoherence}) matching ${knownRfi.detail}.`;
    } else if (isSparseCwCluster && embeddedCwFreqsHz.length >= 2) {
      const spanKhz = Math.abs(embeddedCwFreqsHz[0] - embeddedCwFreqsHz[1]) / 1000;
      title = `Multi-Tone Unmodulated CW / Clock Spurs (RFI)`;
      confidencePct = 89;
      explanation = `Detected ${embeddedCwFreqsHz.length} razor-thin unmodulated CW carriers (${spanKhz.toFixed(2)} kHz apart, only ${Math.round(bw10.fillRatio * 100)}% channel fill) with empty noise floor between them — classic crystal/PLL clock harmonics from nearby electronics.`;
    } else {
      title = isPulsed ? 'Local Clock / Pulsed CW Spur (RFI)' : 'Unmodulated CW Carrier / Local Spur (RFI)';
      confidencePct = 82;
      explanation = `Ultra-narrow (${bw6.bwHz} Hz) coherent carrier (coherence ${carrierCoherence}) with no voice or digital data modulation${isPulsed && avgBurstMs ? `, pulsing in ~${avgBurstMs} ms bursts` : ''}.`;
    }
  } else if (isSmpsRfi) {
    verdictKind = 'rfi';
    const hasRipple = switchingRippleHz !== null;
    title = hasRipple
      ? `Likely SMPS / Switching Regulator RFI (${(switchingRippleHz! / 1000).toFixed(1)} kHz ripple)`
      : 'Likely Radiated SMPS / Electronics RFI';
    confidencePct = Math.min(
      94,
      78 +
        (hasRipple ? 8 : 0) +
        (freqWanderKhz >= 8 ? 5 : 0) +
        (fm1fSlopeDb >= 9 ? 4 : 0) +
        (embeddedCwFreqsHz.length > 0 ? 3 : 0),
    );
    explanation = `Broad bell-shaped hump (${(bw6.bwHz / 1000).toFixed(1)} kHz -6 dB BW, skirt ${skirtRatio}×) with ${fm1fSlopeDb >= 6 ? `1/f random-walk FM (+${fm1fSlopeDb.toFixed(1)} dB low-freq tilt)` : 'noisy FM'}, ±${(freqWanderKhz / 2).toFixed(1)} kHz centroid wander${hasRipple ? `, and ${(switchingRippleHz! / 1000).toFixed(1)} kHz switching ripple` : ''}. No symbol clock, pilot tone, or digital carrier recovery found — typical of a nearby PSU, USB-C charger, monitor backlight, or LED driver.`;
  } else if (ofdmCpMs !== null && ofdmCpCorr >= 0.14) {
    verdictKind = 'likely';
    title =
      exactPeakFreqHz >= 174_000_000 && exactPeakFreqHz <= 240_000_000
        ? 'DAB / DAB+ OFDM Multiplex'
        : exactPeakFreqHz >= 700_000_000
          ? '4G LTE / Broadband OFDM Carrier'
          : 'Broadband OFDM Digital Signal';
    confidencePct = 84;
    explanation = `Complex autocorrelation locked a repeating cyclic-prefix / symbol period at ${ofdmCpMs} ms (|R|=${ofdmCpCorr}) with Gaussian-like envelope (kurtosis ${kurtosis}, PAPR ${paprDb} dB).`;
    if (exactPeakFreqHz >= 174_000_000 && exactPeakFreqHz <= 240_000_000) {
      recommendedDecoder = 'dab';
    } else if (exactPeakFreqHz >= 700_000_000) {
      recommendedDecoder = 'lte';
    }
  } else if (bpskCarrierSnrDb !== null || qpskCarrierSnrDb !== null) {
    verdictKind = 'likely';
    const isBpsk = (bpskCarrierSnrDb ?? 0) >= (qpskCarrierSnrDb ?? 0);
    title = isBpsk
      ? `BPSK / OQPSK Digital Carrier${dominantSymbolRateHz ? ` (~${dominantSymbolRateHz} sym/s)` : ''}`
      : `QPSK Digital Carrier${dominantSymbolRateHz ? ` (~${dominantSymbolRateHz} sym/s)` : ''}`;
    confidencePct = 82;
    explanation = isBpsk
      ? `Strong x² carrier recovery line (+${bpskCarrierSnrDb!.toFixed(1)} dB) across ${(bw10.bwHz / 1000).toFixed(1)} kHz — typical of BPSK/OQPSK satellite telemetry, beacons, or data links.`
      : `Strong x⁴ carrier recovery line (+${qpskCarrierSnrDb!.toFixed(1)} dB) across ${(bw10.bwHz / 1000).toFixed(1)} kHz — typical of QPSK satellite downlinks (e.g. LRPT/Satcom) or trunked digital radio.`;
    if (exactPeakFreqHz >= 137_000_000 && exactPeakFreqHz <= 138_000_000) {
      recommendedDecoder = 'lrpt';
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

  // Build transparent forensic test checklist for UI display
  const diagnostics: SignalDiagnosticItem[] = [
    {
      label: 'Spectral Shape',
      value: `${(bw6.bwHz / 1000).toFixed(1)} kHz · skirt ${skirtRatio}×`,
      status: skirtRatio >= 2.0 && (bw6.bwHz >= 18_000 || bw10.bwHz >= 28_000) ? 'warn' : 'neutral',
    },
    {
      label: 'Envelope & Kurtosis',
      value: `CV ${envelopeCv} · κ=${kurtosis} · PAPR ${paprDb} dB`,
      status: kurtosis < 1.25 ? 'hit' : 'neutral',
    },
    {
      label: 'Centroid Drift',
      value: `±${(freqWanderKhz / 2).toFixed(1)} kHz p-p`,
      status: freqWanderKhz >= 4.0 ? 'warn' : 'neutral',
    },
    {
      label: 'FM 1/f Wander Slope',
      value: `${fm1fSlopeDb >= 0 ? '+' : ''}${fm1fSlopeDb.toFixed(1)} dB`,
      status: fm1fSlopeDb >= 6.5 && (bw6.bwHz >= 18_000 || bw10.bwHz >= 28_000) ? 'warn' : 'neutral',
    },
    {
      label: '19 kHz FM Pilot',
      value: pilot19kHzSnrDb !== null ? `+${pilot19kHzSnrDb.toFixed(1)} dB` : 'None',
      status: pilot19kHzSnrDb !== null ? 'hit' : 'miss',
    },
    {
      label: 'CTCSS Squelch Tone',
      value:
        ctcssToneHz !== null && ctcssSnrDb !== null
          ? `${ctcssToneHz.toFixed(1)} Hz (+${ctcssSnrDb.toFixed(1)} dB)`
          : 'None',
      status: ctcssToneHz !== null ? 'hit' : 'miss',
    },
    {
      label: 'Video Sync EMI',
      value: videoEmiMatch
        ? `${videoEmiMatch.standard} (±${(videoEmiMatch.hSyncHz / 1000).toFixed(1)} kHz)`
        : 'None',
      status: videoEmiMatch ? 'warn' : 'miss',
    },
    {
      label: 'Symbol Clock (Cyclo)',
      value: dominantSymbolRateHz !== null ? `${dominantSymbolRateHz} sym/s` : 'None',
      status: dominantSymbolRateHz !== null ? 'hit' : 'miss',
    },
    {
      label: 'BPSK / QPSK (x²/x⁴)',
      value:
        bpskCarrierSnrDb !== null
          ? `x² +${bpskCarrierSnrDb.toFixed(1)} dB`
          : qpskCarrierSnrDb !== null
            ? `x⁴ +${qpskCarrierSnrDb.toFixed(1)} dB`
            : 'None',
      status: bpskCarrierSnrDb !== null || qpskCarrierSnrDb !== null ? 'hit' : 'miss',
    },
    {
      label: 'OFDM / Sync Autocorr',
      value: ofdmCpMs !== null ? `${ofdmCpMs} ms (|R|=${ofdmCpCorr})` : 'None',
      status: ofdmCpMs !== null ? 'hit' : 'miss',
    },
    {
      label: 'Switching Ripple',
      value: switchingRippleHz !== null ? `${(switchingRippleHz / 1000).toFixed(2)} kHz` : 'None',
      status: switchingRippleHz !== null ? 'warn' : 'miss',
    },
    {
      label: 'Embedded CW Spurs',
      value:
        embeddedCwFreqsHz.length > 0
          ? `${embeddedCwFreqsHz.length} (${(embeddedCwFreqsHz[0] / 1e6).toFixed(4)} MHz)`
          : 'None',
      status: embeddedCwFreqsHz.length > 0 ? 'warn' : 'miss',
    },
  ];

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
    skirtRatio,
    carrierCoherence,
    envelopeMode: isPulsed ? 'pulsed' : 'continuous',
    envelopeCv,
    kurtosis,
    paprDb,
    burstCount: bursts.length,
    avgBurstMs,
    repeatPeriodMs,
    dominantSymbolRateHz,
    fmStdHz,
    fmPeakCount,
    freqWanderKhz,
    fm1fSlopeDb,
    pilot19kHzSnrDb,
    ctcssToneHz,
    ctcssSnrDb,
    videoEmiMatch,
    switchingRippleHz,
    bpskCarrierSnrDb,
    qpskCarrierSnrDb,
    ofdmCpMs,
    ofdmCpCorr,
    embeddedCwFreqsHz,
    harmonicMatch,
    knownRfiDetail: knownRfi?.detail ?? null,
    bandContext,
    verdictKind,
    title,
    confidencePct,
    explanation,
    recommendedDecoder,
    probeHighlights,
    diagnostics,
    spectrumProfile,
    envelopeTimeline,
    fmHistogram,
  };
}
