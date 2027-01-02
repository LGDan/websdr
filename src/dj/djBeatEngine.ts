/**
 * Real-time Lookahead Beat, Onset & BPM Detection Engine for Radio DJ mode.
 *
 * Uses log-compressed 3-band spectral flux (resistant to broadcast FM loudness compression),
 * zero-mean normalized autocorrelation comb-filtering across 68..178 BPM, and Ellis-style
 * dynamic-programming beat tracking so lookahead markers land cleanly on true musical beats
 * rather than clustering on hi-hats or mid-band FM jitter.
 */

import { DJ_ENVELOPE_HZ, type DjTapeRingBuffer } from './djRingBuffer';

export interface DjBeatAnalysis {
  /** Detected tempo in beats per minute (68..178). */
  bpm: number;
  /** Confidence in [0, 1] — high (>=0.28) on rhythmic music, low on speech/noise. */
  confidence: number;
  /** Absolute sample position of a detected beat anchor (for beat-grid projection). */
  anchorSampleAbs: number;
  /** Absolute sample positions of tracked beats (when locked) or high-salience onsets. */
  onsetsAbs: number[];
}

export interface DjClipAnalysis {
  bpm: number;
  confidence: number;
  /** Suggested loop start sample index aligned to the strongest early beat transient. */
  firstBeatSample: number;
  /** Sample indices of detected rhythmic transients (for Beat Slicer). */
  transientSamples: number[];
}

/**
 * Computes log-compressed positive spectral-flux onset strength from 3-band envelopes.
 * Log compression (`log1p(24 * E)`) prevents FM radio dynamic-range compression from
 * washing out kick/snare transients against dense sustained backing tracks.
 */
export function computeOnsetFlux(
  low: Float32Array,
  mid: Float32Array,
  high: Float32Array,
): Float32Array {
  const n = low.length;
  const raw = new Float32Array(n);
  if (n < 5) return raw;

  const logScale = 24;
  let prevL = Math.log1p(low[0] * logScale);
  let prevM = Math.log1p(mid[0] * logScale);
  let prevH = Math.log1p(high[0] * logScale);

  for (let i = 1; i < n; i++) {
    const curL = Math.log1p(low[i] * logScale);
    const curM = Math.log1p(mid[i] * logScale);
    const curH = Math.log1p(high[i] * logScale);

    const dLow = Math.max(0, curL - prevL);
    const dMid = Math.max(0, curM - prevM);
    const dHigh = Math.max(0, curH - prevH);
    prevL = curL;
    prevM = curM;
    prevH = curH;

    // Emphasize low-end kick attacks + snare mid punch; keep hi-hat chatter low
    raw[i] = dLow * 2.6 + dMid * 1.0 + dHigh * 0.25;
  }

  // 3-tap light smoothing [0.2, 0.6, 0.2] to suppress single-bin FM demod spikes
  const smooth = new Float32Array(n);
  for (let i = 1; i < n - 1; i++) {
    smooth[i] = 0.2 * raw[i - 1] + 0.6 * raw[i] + 0.2 * raw[i + 1];
  }

  // Subtract moving local average (±0.48s = ±24 bins) + adaptive floor to isolate crisp beats
  const halfWin = 24;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - halfWin);
    const b = Math.min(n - 1, i + halfWin);
    let sum = 0;
    for (let j = a; j <= b; j++) sum += smooth[j];
    const mean = sum / (b - a + 1);
    out[i] = Math.max(0, smooth[i] - mean * 1.3);
  }
  return out;
}

/**
 * Peak-picks only high-salience rhythmic transients using mean + k*std adaptive thresholding
 * and a musical minimum refractory gap (default 15 bins = 300 ms ≈ 200 BPM ceiling).
 */
export function pickOnsetBins(
  flux: Float32Array,
  minGapBins = 15,
  stdFactor = 1.85,
): number[] {
  const n = flux.length;
  if (n < 8) return [];

  let sum = 0;
  let maxVal = 0;
  for (let i = 0; i < n; i++) {
    sum += flux[i];
    if (flux[i] > maxVal) maxVal = flux[i];
  }
  if (maxVal < 0.015) return [];
  const mean = sum / n;
  let varSum = 0;
  for (let i = 0; i < n; i++) {
    const d = flux[i] - mean;
    varSum += d * d;
  }
  const std = Math.sqrt(varSum / n);
  const thresh = Math.max(mean + std * stdFactor, maxVal * 0.34);

  const peaks: number[] = [];
  let lastPeak = -minGapBins;
  for (let i = 1; i < n - 1; i++) {
    const v = flux[i];
    if (v >= thresh && v >= flux[i - 1] && v > flux[i + 1]) {
      if (i - lastPeak >= minGapBins) {
        peaks.push(i);
        lastPeak = i;
      } else if (peaks.length > 0 && v > flux[peaks[peaks.length - 1]]) {
        // Keep only the stronger transient within the refractory window
        peaks[peaks.length - 1] = i;
        lastPeak = i;
      }
    }
  }
  return peaks;
}

/**
 * Ellis-style Dynamic Programming beat tracker: given a locked tempo period (in bins),
 * selects one clean, musically spaced beat per period aligned to local onset peaks —
 * eliminating rapid double/triple diamond clusters on dense FM music.
 */
export function trackBeatsDp(
  flux: Float32Array,
  periodBins: number,
): number[] {
  const n = flux.length;
  const p = Math.max(12, periodBins);
  if (n < p * 2) return pickOnsetBins(flux, Math.round(p * 0.72), 1.9);

  // Normalize flux to ~[0, 1] for stable DP transition weighting
  let maxF = 0;
  for (let i = 0; i < n; i++) if (flux[i] > maxF) maxF = flux[i];
  if (maxF < 1e-4) return [];

  const normF = new Float32Array(n);
  const invMax = 1 / maxF;
  for (let i = 0; i < n; i++) normF[i] = flux[i] * invMax;

  const score = new Float32Array(n);
  const backlink = new Int32Array(n);
  backlink.fill(-1);

  const dMin = Math.max(8, Math.round(p * 0.78));
  const dMax = Math.max(dMin + 2, Math.round(p * 1.24));
  const tightness = 3.2; // Penalizes straying far from the locked BPM period

  for (let t = 0; t < n; t++) {
    let bestPrevScore = 0;
    let bestPrevIdx = -1;
    const lo = Math.max(0, t - dMax);
    const hi = t - dMin;
    for (let prev = lo; prev <= hi; prev++) {
      const ratio = (t - prev) / p;
      const logErr = Math.log(ratio);
      const cand = score[prev] - tightness * logErr * logErr;
      if (cand > bestPrevScore) {
        bestPrevScore = cand;
        bestPrevIdx = prev;
      }
    }
    score[t] = normF[t] + bestPrevScore;
    backlink[t] = bestPrevIdx;
  }

  // Pick strongest ending beat in the last ~1.5 beat periods
  let bestEnd = n - 1;
  let bestEndScore = -Infinity;
  const tailStart = Math.max(0, n - Math.round(p * 1.5));
  for (let t = tailStart; t < n; t++) {
    if (score[t] > bestEndScore) {
      bestEndScore = score[t];
      bestEnd = t;
    }
  }

  const beats: number[] = [];
  let cur = bestEnd;
  while (cur >= 0) {
    beats.push(cur);
    cur = backlink[cur];
  }
  beats.reverse();
  return beats;
}

/**
 * Estimates BPM (68..178) and beat phase bin from a 50 Hz onset flux curve
 * using zero-mean normalized autocorrelation + multi-harmonic comb scoring.
 */
export function estimateTempoFromFlux(
  flux: Float32Array,
  envRateHz = DJ_ENVELOPE_HZ,
  prevBpm?: number | null,
): { bpm: number; confidence: number; phaseBin: number } {
  const n = flux.length;
  if (n < envRateHz * 3) {
    return { bpm: prevBpm ?? 120, confidence: 0, phaseBin: 0 };
  }

  // Zero-mean standardization removes the compressed-FM DC floor that otherwise ruins ACF
  let mean = 0;
  for (let i = 0; i < n; i++) mean += flux[i];
  mean /= n;

  let varSum = 0;
  const z = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = flux[i] - mean;
    z[i] = v;
    varSum += v * v;
  }
  if (varSum < 1e-5) {
    return { bpm: prevBpm ?? 120, confidence: 0, phaseBin: 0 };
  }
  const invVar = n / varSum;

  // Normalized autocorrelation across lags covering 65..185 BPM (and 2x sub-harmonic lags)
  const minLag = Math.max(8, Math.floor((envRateHz * 60) / 185));
  const maxLag = Math.min(Math.floor(n * 0.52), Math.ceil((envRateHz * 60) / 60));
  if (maxLag <= minLag + 2) {
    return { bpm: prevBpm ?? 120, confidence: 0, phaseBin: 0 };
  }

  const acf = new Float32Array(maxLag + 2);
  for (let lag = minLag; lag <= maxLag; lag++) {
    let acc = 0;
    const limit = n - lag;
    for (let i = 0; i < limit; i++) {
      acc += z[i] * z[i + lag];
    }
    // Normalized Pearson-style correlation in [-1, 1]
    acf[lag] = (acc / limit) * invVar;
  }

  const sampleAcf = (lagF: number): number => {
    const idx = Math.floor(lagF);
    if (idx < minLag || idx + 1 > maxLag) return 0;
    const frac = lagF - idx;
    return acf[idx] * (1 - frac) + acf[idx + 1] * frac;
  };

  let bestBpm = prevBpm ?? 120;
  let bestScore = -Infinity;
  let bestRawCorr = 0;

  for (let bpm = 68; bpm <= 178; bpm += 0.5) {
    const lag = (envRateHz * 60) / bpm;
    const c1 = sampleAcf(lag);
    const c2 = lag * 2 <= maxLag ? sampleAcf(lag * 2) : c1 * 0.6;
    const cHalf = lag * 0.5 >= minLag ? sampleAcf(lag * 0.5) : 0;
    const cOff = lag * 1.5 <= maxLag ? sampleAcf(lag * 1.5) : 0;

    // Harmonic comb: rewards 1x & 2x periodicity, penalizes off-beat 1.5x correlation
    let rawCorr = c1 + 0.6 * Math.max(0, c2) + 0.22 * Math.max(0, cHalf) - 0.16 * Math.max(0, cOff);
    let sc = rawCorr;

    // Perceptual tempo prior centered around 120 BPM (wide sigma = 38 BPM) to avoid octave flips
    const dPrior = (bpm - 120) / 38;
    const prior = 0.8 + 0.2 * Math.exp(-0.5 * dPrior * dPrior);
    if (sc > 0) sc *= prior;

    // Gentle continuity bias toward previous locked BPM (±3 BPM) to prevent flicker
    if (prevBpm && Math.abs(bpm - prevBpm) < 3.0 && sc > 0) {
      sc *= 1.07;
    }

    if (sc > bestScore) {
      bestScore = sc;
      bestRawCorr = Math.max(0, c1) * 0.65 + Math.max(0, c2) * 0.35;
      bestBpm = bpm;
    }
  }

  // Direct periodicity confidence in [0, 1]:
  // ~0.10 = speech/noise, ~0.22 = compressed FM pop, ~0.45+ = punchy four-on-the-floor
  const confidence = Math.max(0, Math.min(1, (bestRawCorr - 0.08) / 0.38));

  const periodBins = (envRateHz * 60) / bestBpm;
  const bpmRounded = Math.round(bestBpm * 10) / 10;

  // Optimal beat phase in [0, periodBins)
  let bestPhase = 0;
  let bestPhaseScore = -1;
  const phaseSteps = Math.max(16, Math.round(periodBins * 2));
  for (let p = 0; p < phaseSteps; p++) {
    const phase = (p / phaseSteps) * periodBins;
    let acc = 0;
    let cnt = 0;
    for (let pos = phase; pos < n - 1; pos += periodBins) {
      const idx = Math.round(pos);
      acc += flux[idx] + 0.45 * (flux[Math.max(0, idx - 1)] + flux[Math.min(n - 1, idx + 1)]);
      cnt++;
    }
    const avg = cnt > 0 ? acc / cnt : 0;
    if (avg > bestPhaseScore) {
      bestPhaseScore = avg;
      bestPhase = phase;
    }
  }

  return {
    bpm: bpmRounded,
    confidence,
    phaseBin: bestPhase,
  };
}

/**
 * Analyzes the 20-second lookahead window of the live Radio DJ ring buffer
 * (from `playheadSampleAbs` forward to `totalSamplesWritten`).
 */
export function analyzeTapeLookahead(
  ring: DjTapeRingBuffer,
  playheadSampleAbs: number,
  prevBpm?: number | null,
): DjBeatAnalysis {
  const newestBin = ring.totalEnvelopeBins;
  const playheadBin = Math.floor(playheadSampleAbs / ring.samplesPerBin);
  const lookaheadBins = Math.max(0, newestBin - playheadBin);

  const winBins = Math.min(ring.envelopeRateHz * 20, Math.max(lookaheadBins, 0));
  if (winBins < ring.envelopeRateHz * 4) {
    return {
      bpm: prevBpm ?? 120,
      confidence: 0,
      anchorSampleAbs: playheadSampleAbs,
      onsetsAbs: [],
    };
  }

  const startBin = newestBin - winBins;
  const env = ring.extractEnvelopeWindow(startBin, winBins);
  const flux = computeOnsetFlux(env.low, env.mid, env.high);
  const { bpm, confidence, phaseBin } = estimateTempoFromFlux(
    flux,
    ring.envelopeRateHz,
    prevBpm,
  );

  // When rhythmically locked, show clean DP-tracked beats (1 per beat, never clustered!);
  // on non-rhythmic speech/AM, show only sparse high-salience transients.
  const periodBins = (ring.envelopeRateHz * 60) / bpm;
  const beatBins =
    confidence >= 0.28
      ? trackBeatsDp(flux, periodBins)
      : pickOnsetBins(flux, 18, 2.2);

  const onsetsAbs = beatBins.map((b) => (startBin + b) * ring.samplesPerBin);
  const anchorSampleAbs =
    beatBins.length > 0 && confidence >= 0.28
      ? (startBin + beatBins[beatBins.length - 1]) * ring.samplesPerBin
      : Math.round((startBin + phaseBin) * ring.samplesPerBin);

  return {
    bpm,
    confidence,
    anchorSampleAbs,
    onsetsAbs,
  };
}

/**
 * Analyzes a standalone captured clip (Float32 PCM) for native BPM, downbeat start,
 * and transient markers for the Sample Editor & Beat Slicer.
 */
export function analyzeCapturedClip(
  samples: Float32Array,
  sampleRate: number,
  hintBpm?: number | null,
): DjClipAnalysis {
  const spb = Math.max(1, Math.round(sampleRate / DJ_ENVELOPE_HZ));
  const numBins = Math.floor(samples.length / spb);
  if (numBins < 8) {
    return {
      bpm: hintBpm ?? 120,
      confidence: 0,
      firstBeatSample: 0,
      transientSamples: [],
    };
  }

  const low = new Float32Array(numBins);
  const mid = new Float32Array(numBins);
  const high = new Float32Array(numBins);

  const lpA = 1 - Math.exp((-2 * Math.PI * 220) / sampleRate);
  const hpA = 1 - Math.exp((-2 * Math.PI * 3200) / sampleRate);
  let lp1 = 0;
  let lp2 = 0;
  let hpLp = 0;

  for (let b = 0; b < numBins; b++) {
    let sLow = 0;
    let sMid = 0;
    let sHigh = 0;
    const base = b * spb;
    for (let i = 0; i < spb; i++) {
      const s = samples[base + i];
      lp1 += lpA * (s - lp1);
      lp2 += lpA * (lp1 - lp2);
      hpLp += hpA * (s - hpLp);
      const l = lp2;
      const h = s - hpLp;
      const m = hpLp - lp2;
      sLow += l * l;
      sMid += m * m;
      sHigh += h * h;
    }
    const inv = 1 / spb;
    low[b] = Math.sqrt(sLow * inv);
    mid[b] = Math.sqrt(sMid * inv);
    high[b] = Math.sqrt(sHigh * inv);
  }

  const flux = computeOnsetFlux(low, mid, high);
  const { bpm, confidence, phaseBin } = estimateTempoFromFlux(flux, DJ_ENVELOPE_HZ, hintBpm);
  const onsetBins = pickOnsetBins(flux, 12, 1.75);
  const transientSamples = onsetBins.map((b) => b * spb);
  const firstBeatSample =
    transientSamples.length > 0 && transientSamples[0] < sampleRate * 1.2
      ? transientSamples[0]
      : Math.round(phaseBin * spb);

  return {
    bpm: confidence >= 0.25 ? bpm : (hintBpm ?? bpm),
    confidence,
    firstBeatSample,
    transientSamples,
  };
}
