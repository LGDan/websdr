import {
  findBandsAtFrequency,
  getVisibleBands,
  type BandAllocation,
  type BandCategory,
} from '../data/bandPlan';
import type { RegionId } from '../data/regionProfiles';
import { findNearestRfiMarker } from '../data/rfiMarkers';
import type { DemodulationMode } from '../types/sdr';

export interface SweepRangePreset {
  id: string;
  label: string;
  shortLabel: string;
  startFreqHz: number;
  endFreqHz: number;
}

export const RTL_MIN_FREQ_HZ = 24_000_000;
export const RTL_MAX_FREQ_HZ = 1_766_000_000;

export const SWEEP_RANGE_PRESETS: readonly SweepRangePreset[] = [
  {
    id: 'full',
    label: 'Full RTL-SDR (24 – 1766 MHz)',
    shortLabel: 'Full 24–1766',
    startFreqHz: 24_000_000,
    endFreqHz: 1_766_000_000,
  },
  {
    id: 'fm-air',
    label: 'FM & Airband (87.5 – 137 MHz)',
    shortLabel: 'FM / Air',
    startFreqHz: 87_500_000,
    endFreqHz: 137_000_000,
  },
  {
    id: 'vhf-biz',
    label: 'VHF Business, 2m & Marine (136 – 174 MHz)',
    shortLabel: 'VHF 136–174',
    startFreqHz: 136_000_000,
    endFreqHz: 174_000_000,
  },
  {
    id: 'dab-vhf',
    label: 'DAB & VHF-Hi (174 – 240 MHz)',
    shortLabel: 'DAB 174–240',
    startFreqHz: 174_000_000,
    endFreqHz: 240_000_000,
  },
  {
    id: 'uhf-biz',
    label: 'UHF Business, 70cm & PMR (400 – 470 MHz)',
    shortLabel: 'UHF 400–470',
    startFreqHz: 400_000_000,
    endFreqHz: 470_000_000,
  },
  {
    id: 'cell-ism',
    label: 'Cellular 4G/GSM & ISM 868 (790 – 960 MHz)',
    shortLabel: 'Cell / 868',
    startFreqHz: 790_000_000,
    endFreqHz: 960_000_000,
  },
  {
    id: 'lband',
    label: 'ADS-B & L-Band (960 – 1766 MHz)',
    shortLabel: 'L-Band 960+',
    startFreqHz: 960_000_000,
    endFreqHz: 1_766_000_000,
  },
];

export const SWEEP_DWELL_PRESETS_MS = [50, 150, 350, 1000, 2000, 5000] as const;

export type SweepSignalProfile = 'cw' | 'narrowband' | 'medium' | 'wideband';

export type SweepBaselineStatus = 'new' | 'stronger' | 'baseline-rfi' | 'same' | null;

export interface SweepPeak {
  id: string;
  freqHz: number;
  startHz: number;
  endHz: number;
  peakDb: number;
  avgDb: number;
  floorDb: number;
  snrDb: number;
  /** MaxHold - Avg dB; high values (>= 6 dB) indicate bursty / intermittent transmissions. */
  burstinessDb: number;
  estBandwidthHz: number;
  profile: SweepSignalProfile;
  bandId: string | null;
  bandLabel: string;
  bandCategory: BandCategory | 'unknown';
  rfiLabel: string | null;
  rfiDetail: string | null;
  baselineDeltaDb: number | null;
  baselineStatus: SweepBaselineStatus;
  /** True if flagged by known RFI database OR matched within ±3 dB of a baseline RFI sweep. */
  isSuspectedRfi: boolean;
  hits: number;
  passes: number;
  suggestedMode: DemodulationMode;
  suggestedBandwidthHz: number;
}

export interface SweepSnapshot {
  id: string;
  name: string;
  createdAtMs: number;
  updatedAtMs: number;
  startFreqHz: number;
  endFreqHz: number;
  binWidthHz: number;
  numBins: number;
  sampleRateHz: number;
  dwellMs: number;
  gainTenthsDb: number;
  autoGain: boolean;
  regionId: RegionId;
  passesCompleted: number;
  hopsCompleted: number;
  totalHops: number;
  /** Average dB per bin (NaN = not yet measured). */
  avgDb: Float32Array;
  /** Max-Hold dB per bin (NaN = not yet measured). */
  maxDb: Float32Array;
  /** Local median noise floor dB per bin (NaN = not yet measured). */
  floorDb: Float32Array;
  /** Number of FFT samples averaged into each bin. */
  sampleCounts: Uint32Array;
  /** Number of passes where this bin exceeded floor + 6 dB. */
  hitCounts: Uint16Array;
}

export interface SweepSummaryMeta {
  id: string;
  name: string;
  createdAtMs: number;
  updatedAtMs: number;
  startFreqHz: number;
  endFreqHz: number;
  binWidthHz: number;
  numBins: number;
  sampleRateHz: number;
  dwellMs: number;
  gainTenthsDb: number;
  autoGain: boolean;
  regionId: RegionId;
  passesCompleted: number;
  peakCount: number;
}

export interface SweepHop {
  index: number;
  centerFreqHz: number;
  usableStartHz: number;
  usableEndHz: number;
}

export interface BandMatrixSummary {
  band: BandAllocation;
  peakCount: number;
  rfPeakCount: number;
  burstyCount: number;
  maxSnrDb: number;
  occupancyPct: number;
  topFreqHz: number | null;
  sparkline: Float32Array;
}

/** Usable center fraction of the SDR passband (discards outer 12.5% IF filter roll-off skirts on each side). */
export const SWEEP_USABLE_SPAN_FRACTION = 0.75;

/** Typical retune + USB buffer settle overhead per hop (ms) used for initial ETA prediction before calibration. */
export const DEFAULT_HOP_OVERHEAD_MS = 48;

/**
 * Picks an optimal bin width for the sweep span:
 * - Full 24–1766 MHz -> 10 kHz (~174k bins, resolves 12.5 kHz channels cleanly)
 * - Medium spans (> 150 MHz) -> 5 kHz
 * - Band spans (> 40 MHz) -> 2.5 kHz
 * - Narrow spans (<= 40 MHz) -> 1.25 kHz
 */
export function computeSweepBinWidthHz(startFreqHz: number, endFreqHz: number): number {
  const span = Math.max(100_000, endFreqHz - startFreqHz);
  if (span > 600_000_000) return 10_000;
  if (span > 150_000_000) return 5_000;
  if (span > 40_000_000) return 2_500;
  return 1_250;
}

/** Plans non-overlapping usable hops covering `[startFreqHz, endFreqHz]` cleanly. */
export function planSweepHops(
  startFreqHz: number,
  endFreqHz: number,
  sampleRateHz: number,
): SweepHop[] {
  const lo = Math.max(500_000, Math.min(startFreqHz, endFreqHz));
  const hi = Math.max(lo + 50_000, Math.max(startFreqHz, endFreqHz));
  const usableSpan = Math.max(150_000, Math.round(sampleRateHz * SWEEP_USABLE_SPAN_FRACTION));
  const hops: SweepHop[] = [];
  let cursor = lo;
  let idx = 0;
  while (cursor < hi) {
    const uEnd = Math.min(hi, cursor + usableSpan);
    const centerFreqHz = Math.round((cursor + uEnd) * 0.5);
    hops.push({
      index: idx++,
      centerFreqHz,
      usableStartHz: cursor,
      usableEndHz: uEnd,
    });
    if (uEnd >= hi) break;
    cursor = uEnd;
  }
  return hops;
}

/** Predicts total single-pass sweep duration in milliseconds from hop count, dwell time, and measured overhead. */
export function estimateSweepDurationMs(
  totalHops: number,
  dwellMs: number,
  overheadMs = DEFAULT_HOP_OVERHEAD_MS,
): number {
  if (totalHops <= 0) return 0;
  return Math.round(totalHops * (Math.max(20, dwellMs) + Math.max(10, overheadMs)));
}

/** Formats milliseconds into human-readable ETA (e.g. `42s`, `2m 15s`, `1h 04m`). */
export function formatDurationShort(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (min < 60) return `${min}m ${String(sec).padStart(2, '0')}s`;
  const hr = Math.floor(min / 60);
  const remMin = min % 60;
  return `${hr}h ${String(remMin).padStart(2, '0')}m`;
}

/** Creates an empty SweepSnapshot ready to accumulate incoming FFT frames. */
export function createSweepSnapshot(opts: {
  name?: string;
  startFreqHz: number;
  endFreqHz: number;
  sampleRateHz: number;
  dwellMs: number;
  gainTenthsDb: number;
  autoGain: boolean;
  regionId: RegionId;
  binWidthHz?: number;
}): SweepSnapshot {
  const lo = Math.round(Math.min(opts.startFreqHz, opts.endFreqHz));
  const hi = Math.round(Math.max(opts.startFreqHz, opts.endFreqHz));
  const binWidthHz = opts.binWidthHz ?? computeSweepBinWidthHz(lo, hi);
  const numBins = Math.max(32, Math.ceil((hi - lo) / binWidthHz));
  const hops = planSweepHops(lo, hi, opts.sampleRateHz);
  const now = Date.now();
  const avgDb = new Float32Array(numBins);
  const maxDb = new Float32Array(numBins);
  const floorDb = new Float32Array(numBins);
  avgDb.fill(Number.NaN);
  maxDb.fill(Number.NaN);
  floorDb.fill(Number.NaN);

  const dateTag = new Date(now).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const defaultName =
    opts.name ??
    `Sweep ${(lo / 1e6).toFixed(1)}–${(hi / 1e6).toFixed(1)} MHz (${dateTag})`;

  return {
    id: `sweep-${now}-${Math.random().toString(36).slice(2, 7)}`,
    name: defaultName,
    createdAtMs: now,
    updatedAtMs: now,
    startFreqHz: lo,
    endFreqHz: lo + numBins * binWidthHz,
    binWidthHz,
    numBins,
    sampleRateHz: opts.sampleRateHz,
    dwellMs: opts.dwellMs,
    gainTenthsDb: opts.gainTenthsDb,
    autoGain: opts.autoGain,
    regionId: opts.regionId,
    passesCompleted: 0,
    hopsCompleted: 0,
    totalHops: hops.length,
    avgDb,
    maxDb,
    floorDb,
    sampleCounts: new Uint32Array(numBins),
    hitCounts: new Uint16Array(numBins),
  };
}

/**
 * Stitches one dwell-averaged + max-hold hop FFT into the panoramic SweepSnapshot.
 * Excises center DC bins (±1 bin) via linear interpolation and estimates the hop's local noise floor.
 */
export function stitchHopIntoSnapshot(
  snapshot: SweepSnapshot,
  hop: SweepHop,
  hopAvgFftDb: Float32Array,
  hopMaxFftDb: Float32Array,
  fftFramesInHop: number,
  sampleRateHz: number,
): void {
  const fftSize = hopAvgFftDb.length;
  if (fftSize < 16 || fftFramesInHop <= 0) return;

  // 1. Copy and excise DC spike at center bin (fftSize/2 ± 1)
  const cleanAvg = new Float32Array(hopAvgFftDb);
  const cleanMax = new Float32Array(hopMaxFftDb);
  const mid = fftSize >>> 1;
  if (mid >= 3 && mid + 3 < fftSize) {
    const leftAvg = cleanAvg[mid - 2];
    const rightAvg = cleanAvg[mid + 2];
    const leftMax = cleanMax[mid - 2];
    const rightMax = cleanMax[mid + 2];
    for (let d = -1; d <= 1; d++) {
      const t = (d + 2) / 4;
      cleanAvg[mid + d] = leftAvg + (rightAvg - leftAvg) * t;
      cleanMax[mid + d] = leftMax + (rightMax - leftMax) * t;
    }
  }

  // 2. Estimate local noise floor from 35th percentile of usable center bins
  const binHz = sampleRateHz / fftSize;
  const fMinFft = hop.centerFreqHz - sampleRateHz * 0.5;
  const iStart = Math.max(0, Math.floor((hop.usableStartHz - fMinFft) / binHz));
  const iEnd = Math.min(fftSize - 1, Math.ceil((hop.usableEndHz - fMinFft) / binHz));
  if (iEnd <= iStart) return;

  const usableVals: number[] = [];
  for (let i = iStart; i <= iEnd; i++) {
    const v = cleanAvg[i];
    if (Number.isFinite(v)) usableVals.push(v);
  }
  if (usableVals.length === 0) return;
  usableVals.sort((a, b) => a - b);
  const hopFloorDb = usableVals[Math.floor(usableVals.length * 0.35)];

  // 3. Map FFT bins onto panoramic snapshot bins (peak-preserving downsampling inside each target bin)
  const outStart = Math.max(0, Math.floor((hop.usableStartHz - snapshot.startFreqHz) / snapshot.binWidthHz));
  const outEnd = Math.min(
    snapshot.numBins - 1,
    Math.floor((hop.usableEndHz - snapshot.startFreqHz) / snapshot.binWidthHz),
  );

  // Temporary per-bin accumulators for this hop
  const len = outEnd - outStart + 1;
  if (len <= 0) return;
  const binAvgAcc = new Float32Array(len);
  const binMaxAcc = new Float32Array(len);
  const binFftCnt = new Uint16Array(len);
  binAvgAcc.fill(-999);
  binMaxAcc.fill(-999);

  for (let i = iStart; i <= iEnd; i++) {
    const freqHz = fMinFft + (i + 0.5) * binHz;
    const outIdx = Math.floor((freqHz - snapshot.startFreqHz) / snapshot.binWidthHz) - outStart;
    if (outIdx < 0 || outIdx >= len) continue;
    const a = cleanAvg[i];
    const m = cleanMax[i];
    if (!Number.isFinite(a) || !Number.isFinite(m)) continue;
    // Preserve narrowband peaks when multiple FFT bins fall inside one panoramic bin
    if (a > binAvgAcc[outIdx]) binAvgAcc[outIdx] = a;
    if (m > binMaxAcc[outIdx]) binMaxAcc[outIdx] = m;
    binFftCnt[outIdx]++;
  }

  for (let k = 0; k < len; k++) {
    const idx = outStart + k;
    if (binFftCnt[k] === 0) {
      // Fill any sparse gap by nearest FFT bin
      const freqHz = snapshot.startFreqHz + (idx + 0.5) * snapshot.binWidthHz;
      const fi = Math.max(iStart, Math.min(iEnd, Math.round((freqHz - fMinFft) / binHz)));
      binAvgAcc[k] = cleanAvg[fi];
      binMaxAcc[k] = cleanMax[fi];
    }

    const prevCount = snapshot.sampleCounts[idx];
    const newAvg = binAvgAcc[k];
    const newMax = binMaxAcc[k];

    if (prevCount === 0 || Number.isNaN(snapshot.avgDb[idx])) {
      snapshot.avgDb[idx] = newAvg;
      snapshot.maxDb[idx] = newMax;
      snapshot.floorDb[idx] = hopFloorDb;
      snapshot.sampleCounts[idx] = 1;
    } else {
      const nextCount = prevCount + 1;
      snapshot.avgDb[idx] = (snapshot.avgDb[idx] * prevCount + newAvg) / nextCount;
      if (newMax > snapshot.maxDb[idx]) snapshot.maxDb[idx] = newMax;
      snapshot.floorDb[idx] = (snapshot.floorDb[idx] * prevCount + hopFloorDb) / nextCount;
      snapshot.sampleCounts[idx] = nextCount;
    }

    if (newMax - hopFloorDb >= 6.0 && snapshot.hitCounts[idx] < 65535) {
      snapshot.hitCounts[idx]++;
    }
  }

  snapshot.updatedAtMs = Date.now();
}

function suggestDemodForBand(
  band: BandAllocation | null,
  estBandwidthHz: number,
): { mode: DemodulationMode; bandwidthHz: number } {
  if (band) {
    if (band.id.includes('fm') && !band.id.includes('nfm')) {
      return { mode: 'WFM', bandwidthHz: 200_000 };
    }
    if (band.category === 'aviation') {
      return { mode: 'AM', bandwidthHz: 10_000 };
    }
    if (band.id.includes('mw-am') || band.id.includes('sw')) {
      return { mode: 'AM', bandwidthHz: 9_000 };
    }
    if (band.category === 'pmr' || band.category === 'marine') {
      return { mode: 'NFM', bandwidthHz: 12_500 };
    }
    if (band.category === 'amateur' && band.startHz < 30_000_000) {
      return { mode: 'USB', bandwidthHz: 2_800 };
    }
  }
  if (estBandwidthHz >= 120_000 && estBandwidthHz <= 320_000) {
    return { mode: 'WFM', bandwidthHz: 200_000 };
  }
  if (estBandwidthHz <= 20_000) {
    return { mode: 'NFM', bandwidthHz: 12_500 };
  }
  return { mode: 'NFM', bandwidthHz: Math.min(250_000, Math.max(12_500, Math.round(estBandwidthHz))) };
}

function classifyProfile(estBandwidthHz: number): SweepSignalProfile {
  if (estBandwidthHz <= 2_500) return 'cw';
  if (estBandwidthHz <= 22_000) return 'narrowband';
  if (estBandwidthHz <= 260_000) return 'medium';
  return 'wideband';
}

/** Samples a baseline snapshot's Max-Hold dB at `freqHz` (returns null if outside baseline range or unmeasured). */
export function sampleSnapshotMaxDbAt(baseline: SweepSnapshot, freqHz: number): number | null {
  if (freqHz < baseline.startFreqHz || freqHz > baseline.endFreqHz) return null;
  const idx = Math.floor((freqHz - baseline.startFreqHz) / baseline.binWidthHz);
  if (idx < 0 || idx >= baseline.numBins) return null;
  let best = Number.NEGATIVE_INFINITY;
  // Check ±1 bin tolerance to accommodate crystal drift or slight bin-grid differences
  for (let d = -1; d <= 1; d++) {
    const j = idx + d;
    if (j >= 0 && j < baseline.numBins) {
      const v = baseline.maxDb[j];
      if (Number.isFinite(v) && v > best) best = v;
    }
  }
  return Number.isFinite(best) ? best : null;
}

/**
 * Estimates the statistical dB offset between the Max-Hold noise grass (`maxDb`)
 * and the averaged noise floor (`floorDb`). On short dwells (50 ms) this is ~1.5–2 dB;
 * on long dwells (5s) or multi-pass sweeps Rayleigh extreme-value statistics push pure
 * noise Max-Hold ~6–7 dB above `floorDb`. Accounting for this offset prevents long-dwell
 * noise grass from merging neighboring peaks or inflating occupancy %.
 */
export function estimateMaxHoldGrassOffsetDb(snapshot: SweepSnapshot): number {
  const { numBins, maxDb, floorDb } = snapshot;
  if (numBins <= 0) return 0;
  const stride = Math.max(1, Math.floor(numBins / 4096));
  const diffs: number[] = [];
  for (let i = 0; i < numBins; i += stride) {
    const m = maxDb[i];
    const f = floorDb[i];
    if (Number.isFinite(m) && Number.isFinite(f)) {
      diffs.push(m - f);
    }
  }
  if (diffs.length < 16) return 0;
  diffs.sort((a, b) => a - b);
  // 40th percentile sits squarely on the Max-Hold noise grass even in busy bands
  const p40 = diffs[Math.floor(diffs.length * 0.4)];
  return Number.isFinite(p40) && p40 > 0 ? p40 : 0;
}

/**
 * Extracts merged RF peaks from a SweepSnapshot, tagging each peak with:
 * SNR, occupied bandwidth, burstiness, regional band allocation, RFI warnings, and optional baseline diff.
 */
export function extractSweepPeaks(
  snapshot: SweepSnapshot,
  opts: {
    minSnrDb?: number;
    baseline?: SweepSnapshot | null;
    maxPeaks?: number;
  } = {},
): SweepPeak[] {
  const minSnrDb = opts.minSnrDb ?? 8;
  const maxPeaks = opts.maxPeaks ?? 800;
  const baseline = opts.baseline ?? null;
  const { numBins, startFreqHz, binWidthHz, maxDb, avgDb, floorDb, hitCounts, sampleCounts } =
    snapshot;

  const maxGrassOffsetDb = estimateMaxHoldGrassOffsetDb(snapshot);
  // Measure bin prominence above BOTH the average floor AND the Max-Hold noise grass
  // so 5s-dwell / multi-pass Max-Hold noise (~+6.5 dB) never merges separate transmitters.
  const skirtPromDb = Math.max(3.5, Math.min(6.0, minSnrDb * 0.5));
  const minPromDb = Math.min(minSnrDb, Math.max(4.5, minSnrDb * 0.6));
  const peaks: SweepPeak[] = [];

  const binProminence = (idx: number): number => {
    const m = maxDb[idx];
    const f = floorDb[idx];
    if (!Number.isFinite(m) || !Number.isFinite(f)) return Number.NEGATIVE_INFINITY;
    const maxExcess = m - (f + maxGrassOffsetDb);
    const a = avgDb[idx];
    const avgExcess = Number.isFinite(a) ? a - f : Number.NEGATIVE_INFINITY;
    return maxExcess > avgExcess ? maxExcess : avgExcess;
  };

  let i = 0;
  while (i < numBins) {
    const promI = binProminence(i);
    if (promI < skirtPromDb) {
      i++;
      continue;
    }

    // Walk contiguous signal region (allowing 1-bin dip inside wideband signals)
    const regStart = i;
    let regEnd = i;
    let bestBin = i;
    let bestMax = maxDb[i];
    let bestFloor = floorDb[i];
    let bestSnr = bestMax - bestFloor;
    let bestProm = promI;

    let j = i + 1;
    while (j < numBins) {
      const promJ = binProminence(j);
      if (promJ >= skirtPromDb) {
        regEnd = j;
        const mj = maxDb[j];
        const fj = floorDb[j];
        const snrJ = mj - fj;
        if (promJ > bestProm || (promJ === bestProm && snrJ > bestSnr)) {
          bestProm = promJ;
          bestSnr = snrJ;
          bestMax = mj;
          bestFloor = fj;
          bestBin = j;
        }
        j++;
      } else if (
        j + 1 < numBins &&
        binProminence(j + 1) >= skirtPromDb &&
        j - regStart < 400
      ) {
        // Bridge 1-bin notch inside modulated wideband channel
        j++;
      } else {
        break;
      }
    }

    if (bestSnr >= minSnrDb && bestProm >= minPromDb) {
      // Measure -6 dB bandwidth around the local peak inside [regStart, regEnd]
      const bestAvg = Number.isFinite(avgDb[bestBin]) ? avgDb[bestBin] : bestFloor;
      const isSteady = bestAvg - bestFloor >= bestMax - (bestFloor + maxGrassOffsetDb);
      const bwFloor = isSteady ? bestFloor + 2.5 : bestFloor + maxGrassOffsetDb + 2.5;
      const bwThresh = Math.max(bwFloor, bestMax - 6);
      let bwL = bestBin;
      let bwR = bestBin;
      while (bwL > regStart && Number.isFinite(maxDb[bwL - 1]) && maxDb[bwL - 1] >= bwThresh) {
        bwL--;
      }
      while (bwR < regEnd && Number.isFinite(maxDb[bwR + 1]) && maxDb[bwR + 1] >= bwThresh) {
        bwR++;
      }

      // Power-weighted centroid within [bwL, bwR]
      let sumW = 0;
      let sumF = 0;
      let peakAvgDb = avgDb[bestBin];
      let maxHits = hitCounts[bestBin];
      let maxPasses = sampleCounts[bestBin];
      for (let k = bwL; k <= bwR; k++) {
        const mk = maxDb[k];
        if (!Number.isFinite(mk)) continue;
        const w = Math.pow(10, (mk - bestMax) / 10);
        const fHz = startFreqHz + (k + 0.5) * binWidthHz;
        sumW += w;
        sumF += w * fHz;
        if (Number.isFinite(avgDb[k]) && avgDb[k] > peakAvgDb) peakAvgDb = avgDb[k];
        if (hitCounts[k] > maxHits) maxHits = hitCounts[k];
        if (sampleCounts[k] > maxPasses) maxPasses = sampleCounts[k];
      }

      const centroidHz = sumW > 0 ? Math.round(sumF / sumW) : Math.round(startFreqHz + (bestBin + 0.5) * binWidthHz);
      const estBandwidthHz = Math.max(binWidthHz, (bwR - bwL + 1) * binWidthHz);
      const safeAvg = Number.isFinite(peakAvgDb) ? peakAvgDb : bestMax;
      const burstinessDb = Math.max(0, bestMax - safeAvg);

      const bands = findBandsAtFrequency(centroidHz, snapshot.regionId);
      const specificBand = bands.length > 0 ? bands[bands.length - 1] : null;
      const rfiTol = Math.max(25_000, binWidthHz * 2.5);
      const rfi = findNearestRfiMarker(centroidHz, rfiTol);

      let baselineDeltaDb: number | null = null;
      let baselineStatus: SweepBaselineStatus = null;
      if (baseline) {
        const baseDb = sampleSnapshotMaxDbAt(baseline, centroidHz);
        if (baseDb !== null) {
          baselineDeltaDb = +(bestMax - baseDb).toFixed(1);
          const baseFloorIdx = Math.max(
            0,
            Math.min(
              baseline.numBins - 1,
              Math.floor((centroidHz - baseline.startFreqHz) / baseline.binWidthHz),
            ),
          );
          const baseFloor = baseline.floorDb[baseFloorIdx];
          const wasPresentInBase = Number.isFinite(baseFloor) && baseDb - baseFloor >= minSnrDb * 0.75;
          if (!wasPresentInBase && baselineDeltaDb >= 5) {
            baselineStatus = 'new';
          } else if (baselineDeltaDb >= 6) {
            baselineStatus = 'stronger';
          } else if (wasPresentInBase && Math.abs(baselineDeltaDb) <= 3.5) {
            baselineStatus = 'baseline-rfi';
          } else {
            baselineStatus = 'same';
          }
        }
      }

      const profile = classifyProfile(estBandwidthHz);
      const suggested = suggestDemodForBand(specificBand, estBandwidthHz);
      const isSuspectedRfi = Boolean(rfi) || baselineStatus === 'baseline-rfi';

      peaks.push({
        id: `pk-${Math.round(centroidHz / 100)}`,
        freqHz: centroidHz,
        startHz: startFreqHz + regStart * binWidthHz,
        endHz: startFreqHz + (regEnd + 1) * binWidthHz,
        peakDb: +bestMax.toFixed(1),
        avgDb: +safeAvg.toFixed(1),
        floorDb: +bestFloor.toFixed(1),
        snrDb: +bestSnr.toFixed(1),
        burstinessDb: +burstinessDb.toFixed(1),
        estBandwidthHz: Math.round(estBandwidthHz),
        profile,
        bandId: specificBand?.id ?? null,
        bandLabel: specificBand?.label ?? 'Unallocated / Utility',
        bandCategory: specificBand?.category ?? 'unknown',
        rfiLabel: rfi?.shortLabel ?? null,
        rfiDetail: rfi?.detail ?? null,
        baselineDeltaDb,
        baselineStatus,
        isSuspectedRfi,
        hits: Math.max(1, maxHits),
        passes: Math.max(1, maxPasses),
        suggestedMode: suggested.mode,
        suggestedBandwidthHz: suggested.bandwidthHz,
      });
    }

    i = j + 1;
  }

  // Sort strongest SNR first if truncating to maxPeaks
  if (peaks.length > maxPeaks) {
    peaks.sort((a, b) => b.snrDb - a.snrDb);
    peaks.length = maxPeaks;
  }
  return peaks;
}

/** Builds per-band occupancy & sparkline summaries for the Band Matrix heatmap view. */
export function summarizeSweepBands(
  snapshot: SweepSnapshot,
  peaks: readonly SweepPeak[],
  regionId: RegionId,
): BandMatrixSummary[] {
  const bands = getVisibleBands(snapshot.startFreqHz, snapshot.endFreqHz, regionId).filter(
    (b) => b.tier === 0 && b.endHz - b.startHz >= 500_000,
  );
  const maxGrassOffsetDb = estimateMaxHoldGrassOffsetDb(snapshot);
  const summaries: BandMatrixSummary[] = [];
  const sparkLen = 64;

  for (const band of bands) {
    const lo = Math.max(snapshot.startFreqHz, band.startHz);
    const hi = Math.min(snapshot.endFreqHz, band.endHz);
    if (hi <= lo) continue;

    const bStart = Math.max(0, Math.floor((lo - snapshot.startFreqHz) / snapshot.binWidthHz));
    const bEnd = Math.min(snapshot.numBins - 1, Math.ceil((hi - snapshot.startFreqHz) / snapshot.binWidthHz));
    const totalBins = bEnd - bStart + 1;
    if (totalBins <= 0) continue;

    let measuredBins = 0;
    let activeBins = 0;
    const sparkline = new Float32Array(sparkLen);
    sparkline.fill(Number.NaN);

    for (let s = 0; s < sparkLen; s++) {
      const s0 = bStart + Math.floor((s / sparkLen) * totalBins);
      const s1 = Math.max(s0 + 1, bStart + Math.floor(((s + 1) / sparkLen) * totalBins));
      let maxSnr = Number.NEGATIVE_INFINITY;
      for (let k = s0; k < s1 && k <= bEnd; k++) {
        const m = snapshot.maxDb[k];
        const a = snapshot.avgDb[k];
        const fl = snapshot.floorDb[k];
        if (Number.isFinite(m) && Number.isFinite(fl)) {
          measuredBins++;
          const snr = m - fl;
          const maxExcess = m - (fl + maxGrassOffsetDb);
          const avgExcess = Number.isFinite(a) ? a - fl : Number.NEGATIVE_INFINITY;
          if (maxExcess >= 4.5 || avgExcess >= 4.5) activeBins++;
          if (snr > maxSnr) maxSnr = snr;
        }
      }
      if (Number.isFinite(maxSnr)) sparkline[s] = Math.max(0, maxSnr);
    }

    if (measuredBins === 0) continue;

    const bandPeaks = peaks.filter((p) => p.freqHz >= lo && p.freqHz <= hi);
    const rfPeaks = bandPeaks.filter((p) => !p.isSuspectedRfi);
    let maxSnrDb = 0;
    let topFreqHz: number | null = null;
    let burstyCount = 0;
    for (const p of bandPeaks) {
      if (p.burstinessDb >= 6) burstyCount++;
      if (!p.isSuspectedRfi && p.snrDb > maxSnrDb) {
        maxSnrDb = p.snrDb;
        topFreqHz = p.freqHz;
      }
    }
    if (topFreqHz === null && bandPeaks.length > 0) {
      maxSnrDb = bandPeaks[0].snrDb;
      topFreqHz = bandPeaks[0].freqHz;
    }

    summaries.push({
      band,
      peakCount: bandPeaks.length,
      rfPeakCount: rfPeaks.length,
      burstyCount,
      maxSnrDb: +maxSnrDb.toFixed(1),
      occupancyPct: Math.min(100, Math.round((activeBins / Math.max(1, measuredBins)) * 100)),
      topFreqHz,
      sparkline,
    });
  }

  return summaries;
}

/** Exports discovered peaks as RFC-4180 CSV. */
export function serializeSweepPeaksCsv(peaks: readonly SweepPeak[]): string {
  const esc = (v: string | number | boolean | null): string => {
    const s = v === null ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = [
    'Frequency_MHz',
    'Band',
    'Peak_dB',
    'Avg_dB',
    'Floor_dB',
    'SNR_dB',
    'Burstiness_dB',
    'Est_BW_kHz',
    'Profile',
    'RFI_Tag',
    'Baseline_Delta_dB',
    'Baseline_Status',
    'Hits',
    'Passes',
  ].join(',');
  const rows = peaks.map((p) =>
    [
      (p.freqHz / 1e6).toFixed(5),
      p.bandLabel,
      p.peakDb.toFixed(1),
      p.avgDb.toFixed(1),
      p.floorDb.toFixed(1),
      p.snrDb.toFixed(1),
      p.burstinessDb.toFixed(1),
      (p.estBandwidthHz / 1000).toFixed(1),
      p.profile,
      p.rfiLabel ?? '',
      p.baselineDeltaDb !== null ? p.baselineDeltaDb.toFixed(1) : '',
      p.baselineStatus ?? '',
      p.hits,
      p.passes,
    ]
      .map(esc)
      .join(','),
  );
  return [header, ...rows].join('\n');
}

export interface SweepComparisonStats {
  overlapStartHz: number;
  overlapEndHz: number;
  overlapBins: number;
  avgFloorActiveDb: number;
  avgFloorBaselineDb: number;
  /** Negative means Active has a QUIETER noise floor than Baseline! */
  floorDeltaDb: number;
  avgPowerActiveDb: number;
  avgPowerBaselineDb: number;
  powerDeltaDb: number;
  /** Percentage of overlapping measured bins where Active avgDb < Baseline avgDb. */
  quieterBinsPct: number;
  activePeakCount: number;
  baselinePeakCount: number;
}

/**
 * Quantitatively compares an Active sweep against a Baseline sweep across their
 * overlapping frequency range (noise floor delta, average power delta, % quieter bins, peak counts).
 */
export function compareSweepSnapshots(
  active: SweepSnapshot,
  baseline: SweepSnapshot,
  minSnrDb = 8,
): SweepComparisonStats | null {
  const overlapStartHz = Math.max(active.startFreqHz, baseline.startFreqHz);
  const overlapEndHz = Math.min(active.endFreqHz, baseline.endFreqHz);
  if (overlapEndHz <= overlapStartHz + 10_000) return null;

  const b0 = Math.max(0, Math.floor((overlapStartHz - active.startFreqHz) / active.binWidthHz));
  const b1 = Math.min(
    active.numBins - 1,
    Math.ceil((overlapEndHz - active.startFreqHz) / active.binWidthHz),
  );
  if (b1 < b0) return null;

  const stride = Math.max(1, Math.floor((b1 - b0 + 1) / 8000));
  let floorSumA = 0;
  let floorSumB = 0;
  let floorN = 0;
  let avgSumA = 0;
  let avgSumB = 0;
  let avgN = 0;
  let quieterN = 0;

  for (let i = b0; i <= b1; i += stride) {
    const freqHz = active.startFreqHz + (i + 0.5) * active.binWidthHz;
    const j = Math.floor((freqHz - baseline.startFreqHz) / baseline.binWidthHz);
    if (j < 0 || j >= baseline.numBins) continue;

    const flA = active.floorDb[i];
    const flB = baseline.floorDb[j];
    if (Number.isFinite(flA) && Number.isFinite(flB)) {
      floorSumA += flA;
      floorSumB += flB;
      floorN++;
    }

    const aA = active.avgDb[i];
    const aB = baseline.avgDb[j];
    if (Number.isFinite(aA) && Number.isFinite(aB)) {
      avgSumA += aA;
      avgSumB += aB;
      avgN++;
      if (aA < aB - 0.5) quieterN++;
    }
  }

  if (floorN === 0 && avgN === 0) return null;

  const avgFloorActiveDb = floorN > 0 ? floorSumA / floorN : avgSumA / Math.max(1, avgN);
  const avgFloorBaselineDb = floorN > 0 ? floorSumB / floorN : avgSumB / Math.max(1, avgN);
  const avgPowerActiveDb = avgN > 0 ? avgSumA / avgN : avgFloorActiveDb;
  const avgPowerBaselineDb = avgN > 0 ? avgSumB / avgN : avgFloorBaselineDb;

  const activePeaks = extractSweepPeaks(active, { minSnrDb, maxPeaks: 800 });
  const basePeaks = extractSweepPeaks(baseline, { minSnrDb, maxPeaks: 800 });
  const activeInOverlap = activePeaks.filter(
    (p) => p.freqHz >= overlapStartHz && p.freqHz <= overlapEndHz,
  ).length;
  const baseInOverlap = basePeaks.filter(
    (p) => p.freqHz >= overlapStartHz && p.freqHz <= overlapEndHz,
  ).length;

  return {
    overlapStartHz,
    overlapEndHz,
    overlapBins: Math.max(floorN, avgN),
    avgFloorActiveDb,
    avgFloorBaselineDb,
    floorDeltaDb: avgFloorActiveDb - avgFloorBaselineDb,
    avgPowerActiveDb,
    avgPowerBaselineDb,
    powerDeltaDb: avgPowerActiveDb - avgPowerBaselineDb,
    quieterBinsPct: avgN > 0 ? Math.round((quieterN / avgN) * 100) : 0,
    activePeakCount: activeInOverlap,
    baselinePeakCount: baseInOverlap,
  };
}

/** Exports a SweepSnapshot + peaks as compact portable JSON (rounding dB arrays to 0.1 dB). */
export function serializeSweepSnapshotJson(
  snapshot: SweepSnapshot,
  peaks: readonly SweepPeak[],
): string {
  const roundArr = (arr: Float32Array): (number | null)[] => {
    const out: (number | null)[] = new Array(arr.length);
    for (let i = 0; i < arr.length; i++) {
      out[i] = Number.isFinite(arr[i]) ? Math.round(arr[i] * 10) / 10 : null;
    }
    return out;
  };
  return JSON.stringify({
    version: 1,
    meta: {
      id: snapshot.id,
      name: snapshot.name,
      createdAtMs: snapshot.createdAtMs,
      updatedAtMs: snapshot.updatedAtMs,
      startFreqHz: snapshot.startFreqHz,
      endFreqHz: snapshot.endFreqHz,
      binWidthHz: snapshot.binWidthHz,
      numBins: snapshot.numBins,
      sampleRateHz: snapshot.sampleRateHz,
      dwellMs: snapshot.dwellMs,
      gainTenthsDb: snapshot.gainTenthsDb,
      autoGain: snapshot.autoGain,
      regionId: snapshot.regionId,
      passesCompleted: snapshot.passesCompleted,
      hopsCompleted: snapshot.hopsCompleted,
      totalHops: snapshot.totalHops,
    },
    avgDb: roundArr(snapshot.avgDb),
    maxDb: roundArr(snapshot.maxDb),
    floorDb: roundArr(snapshot.floorDb),
    sampleCounts: Array.from(snapshot.sampleCounts),
    hitCounts: Array.from(snapshot.hitCounts),
    peaks,
  });
}

const VALID_REGION_IDS: ReadonlySet<string> = new Set([
  'uk',
  'eu',
  'us',
  'au',
  'jp',
  'global',
]);

/**
 * Parses and validates an exported WebSDR sweep JSON file back into a full `SweepSnapshot`.
 * Backwards-compatible with older v1 exports that omitted `sampleCounts` / `hitCounts`.
 */
export function deserializeSweepSnapshotJson(
  rawJson: string,
  fallbackName?: string,
): SweepSnapshot {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error('File is not valid JSON.');
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Invalid sweep file format.');
  }
  const obj = parsed as Record<string, unknown>;
  const meta = obj.meta as Record<string, unknown> | undefined;
  if (!meta || typeof meta !== 'object') {
    throw new Error('Missing sweep metadata ("meta") — is this a WebSDR sweep JSON export?');
  }

  const startFreqHz = Number(meta.startFreqHz);
  const endFreqHz = Number(meta.endFreqHz);
  const binWidthHz = Number(meta.binWidthHz);
  const avgRaw = Array.isArray(obj.avgDb) ? obj.avgDb : null;
  const maxRaw = Array.isArray(obj.maxDb) ? obj.maxDb : null;
  const floorRaw = Array.isArray(obj.floorDb) ? obj.floorDb : null;

  if (
    !Number.isFinite(startFreqHz) ||
    !Number.isFinite(endFreqHz) ||
    endFreqHz <= startFreqHz ||
    !Number.isFinite(binWidthHz) ||
    binWidthHz <= 0 ||
    (!avgRaw && !maxRaw)
  ) {
    throw new Error('Sweep JSON is missing valid frequency range or dB spectrum arrays.');
  }

  const inferredBins = Math.max(
    1,
    Number.isFinite(Number(meta.numBins))
      ? Math.round(Number(meta.numBins))
      : (avgRaw?.length ?? maxRaw?.length ?? 0),
  );
  if (inferredBins < 1 || inferredBins > 500_000) {
    throw new Error(`Unsupported sweep bin count (${inferredBins}).`);
  }

  const toFloat32 = (src: unknown[] | null, fallbackSrc?: unknown[] | null): Float32Array => {
    const out = new Float32Array(inferredBins);
    out.fill(Number.NaN);
    const chosen = src ?? fallbackSrc;
    if (!chosen) return out;
    const len = Math.min(inferredBins, chosen.length);
    for (let i = 0; i < len; i++) {
      const v = chosen[i];
      if (typeof v === 'number' && Number.isFinite(v)) {
        out[i] = v;
      }
    }
    return out;
  };

  const avgDb = toFloat32(avgRaw, maxRaw);
  const maxDb = toFloat32(maxRaw, avgRaw);
  const floorDb = toFloat32(floorRaw);

  // If floorDb was omitted or completely empty, estimate a sliding local baseline from avgDb
  let hasFloor = false;
  for (let i = 0; i < inferredBins; i++) {
    if (Number.isFinite(floorDb[i])) {
      hasFloor = true;
      break;
    }
  }
  if (!hasFloor) {
    const halfWin = 24;
    const scratch: number[] = [];
    for (let i = 0; i < inferredBins; i++) {
      if (!Number.isFinite(avgDb[i])) continue;
      scratch.length = 0;
      const lo = Math.max(0, i - halfWin);
      const hi = Math.min(inferredBins - 1, i + halfWin);
      for (let k = lo; k <= hi; k += 2) {
        if (Number.isFinite(avgDb[k])) scratch.push(avgDb[k]);
      }
      if (scratch.length > 0) {
        scratch.sort((a, b) => a - b);
        floorDb[i] = scratch[Math.floor(scratch.length * 0.3)];
      }
    }
  }

  const sampleCounts = new Uint32Array(inferredBins);
  const rawSampleCounts = Array.isArray(obj.sampleCounts) ? obj.sampleCounts : null;
  if (rawSampleCounts) {
    const len = Math.min(inferredBins, rawSampleCounts.length);
    for (let i = 0; i < len; i++) {
      const n = Number(rawSampleCounts[i]);
      sampleCounts[i] = Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
    }
  } else {
    for (let i = 0; i < inferredBins; i++) {
      if (Number.isFinite(avgDb[i]) || Number.isFinite(maxDb[i])) {
        sampleCounts[i] = 1;
      }
    }
  }

  const hitCounts = new Uint16Array(inferredBins);
  const rawHitCounts = Array.isArray(obj.hitCounts) ? obj.hitCounts : null;
  if (rawHitCounts) {
    const len = Math.min(inferredBins, rawHitCounts.length);
    for (let i = 0; i < len; i++) {
      const n = Number(rawHitCounts[i]);
      hitCounts[i] = Number.isFinite(n) && n > 0 ? Math.min(65535, Math.round(n)) : 0;
    }
  } else {
    for (let i = 0; i < inferredBins; i++) {
      if (
        Number.isFinite(maxDb[i]) &&
        Number.isFinite(floorDb[i]) &&
        maxDb[i] - floorDb[i] >= 6
      ) {
        hitCounts[i] = 1;
      }
    }
  }

  const now = Date.now();
  const cleanFallback = fallbackName?.replace(/\.json$/i, '').trim() || '';
  const rawName = typeof meta.name === 'string' ? meta.name.trim() : '';
  const name =
    rawName ||
    cleanFallback ||
    `Imported ${(startFreqHz / 1e6).toFixed(0)}–${(endFreqHz / 1e6).toFixed(0)} MHz`;

  const rawRegion = typeof meta.regionId === 'string' ? meta.regionId : 'uk';
  const regionId = (VALID_REGION_IDS.has(rawRegion) ? rawRegion : 'uk') as RegionId;

  const passesCompleted = Math.max(
    1,
    Number.isFinite(Number(meta.passesCompleted)) ? Math.round(Number(meta.passesCompleted)) : 1,
  );
  const totalHops = Math.max(
    1,
    Number.isFinite(Number(meta.totalHops)) ? Math.round(Number(meta.totalHops)) : 1,
  );
  const hopsCompleted = Math.max(
    0,
    Number.isFinite(Number(meta.hopsCompleted)) ? Math.round(Number(meta.hopsCompleted)) : totalHops,
  );

  return {
    id:
      typeof meta.id === 'string' && meta.id.trim()
        ? meta.id.trim()
        : `sweep-imp-${now}-${Math.random().toString(36).slice(2, 7)}`,
    name,
    createdAtMs: Number.isFinite(Number(meta.createdAtMs)) ? Number(meta.createdAtMs) : now,
    updatedAtMs: Number.isFinite(Number(meta.updatedAtMs)) ? Number(meta.updatedAtMs) : now,
    startFreqHz,
    endFreqHz,
    binWidthHz,
    numBins: inferredBins,
    sampleRateHz:
      Number.isFinite(Number(meta.sampleRateHz)) && Number(meta.sampleRateHz) > 0
        ? Number(meta.sampleRateHz)
        : 2_048_000,
    dwellMs:
      Number.isFinite(Number(meta.dwellMs)) && Number(meta.dwellMs) > 0
        ? Number(meta.dwellMs)
        : 150,
    gainTenthsDb: Number.isFinite(Number(meta.gainTenthsDb)) ? Number(meta.gainTenthsDb) : 297,
    autoGain: Boolean(meta.autoGain),
    regionId,
    passesCompleted,
    hopsCompleted,
    totalHops,
    avgDb,
    maxDb,
    floorDb,
    sampleCounts,
    hitCounts,
  };
}
