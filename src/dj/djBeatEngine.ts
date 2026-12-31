/**
 * Real-time Lookahead Beat, Onset & BPM Detection Engine for Radio DJ mode.
 *
 * Operates on the 50 Hz 3-band spectral envelope of the +20s lookahead buffer
 * (or any captured clip) using spectral-flux onset detection + autocorrelation
 * comb filtering across 65..180 BPM with octave-error resistance.
 */

import { DJ_ENVELOPE_HZ, type DjTapeRingBuffer } from './djRingBuffer';

export interface DjBeatAnalysis {
  /** Detected tempo in beats per minute (65..180). */
  bpm: number;
  /** Confidence in [0, 1] — high (>0.35) on rhythmic music, low on speech/noise. */
  confidence: number;
  /** Absolute sample position of a detected beat anchor (for beat-grid projection). */
  anchorSampleAbs: number;
  /** Absolute sample positions of strong detected onset transients in the analyzed window. */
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
 * Computes positive spectral-flux onset strength from 3-band envelope arrays
 * (weighted toward bass kick + mid snare attacks).
 */
export function computeOnsetFlux(
  low: Float32Array,
  mid: Float32Array,
  high: Float32Array,
): Float32Array {
  const n = low.length;
  const flux = new Float32Array(n);
  if (n < 3) return flux;

  for (let i = 1; i < n; i++) {
    const dLow = Math.max(0, low[i] - low[i - 1]);
    const dMid = Math.max(0, mid[i] - mid[i - 1]);
    const dHigh = Math.max(0, high[i] - high[i - 1]);
    // Emphasize kick/bass + snare transients
    flux[i] = dLow * 2.2 + dMid * 1.15 + dHigh * 0.45;
  }

  // Subtract moving local average (~0.4s window) to isolate crisp percussive attacks
  const halfWin = 10;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - halfWin);
    const b = Math.min(n - 1, i + halfWin);
    let sum = 0;
    for (let j = a; j <= b; j++) sum += flux[j];
    const mean = sum / (b - a + 1);
    out[i] = Math.max(0, flux[i] - mean * 1.15);
  }
  return out;
}

/** Peak-picks strong onset bin indices from a flux curve. */
export function pickOnsetBins(flux: Float32Array, minGapBins = 5): number[] {
  const n = flux.length;
  if (n < 5) return [];

  let sum = 0;
  let maxVal = 0;
  for (let i = 0; i < n; i++) {
    sum += flux[i];
    if (flux[i] > maxVal) maxVal = flux[i];
  }
  if (maxVal < 0.004) return [];
  const mean = sum / n;
  const thresh = Math.max(mean * 2.2, maxVal * 0.22);

  const peaks: number[] = [];
  let lastPeak = -minGapBins;
  for (let i = 1; i < n - 1; i++) {
    const v = flux[i];
    if (v >= thresh && v >= flux[i - 1] && v > flux[i + 1]) {
      if (i - lastPeak >= minGapBins) {
        peaks.push(i);
        lastPeak = i;
      } else if (peaks.length > 0 && v > flux[peaks[peaks.length - 1]]) {
        peaks[peaks.length - 1] = i;
        lastPeak = i;
      }
    }
  }
  return peaks;
}

/**
 * Estimates BPM (65..180) and beat phase bin from a 50 Hz onset flux curve
 * using lag-autocorrelation + multi-harmonic comb scoring.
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

  // Energy check
  let energy = 0;
  for (let i = 0; i < n; i++) energy += flux[i] * flux[i];
  if (energy < 1e-5) {
    return { bpm: prevBpm ?? 120, confidence: 0, phaseBin: 0 };
  }

  // Normalized autocorrelation across lags covering 65..180 BPM (plus 2x sub-harmonic lags)
  const minLag = Math.max(8, Math.floor((envRateHz * 60) / 185));
  const maxLag = Math.min(Math.floor(n * 0.48), Math.ceil((envRateHz * 60) / 62));
  if (maxLag <= minLag + 2) {
    return { bpm: prevBpm ?? 120, confidence: 0, phaseBin: 0 };
  }

  const acf = new Float32Array(maxLag + 2);
  for (let lag = minLag; lag <= maxLag; lag++) {
    let acc = 0;
    const limit = n - lag;
    for (let i = 0; i < limit; i++) {
      acc += flux[i] * flux[i + lag];
    }
    acf[lag] = acc / limit;
  }

  // Score candidate BPMs on 0.5 BPM grid using harmonic comb (1x + 0.55*2x + 0.25*0.5x)
  // with gentle Gaussian tempo prior centered at 122 BPM to prevent half/double-time jumps.
  let bestBpm = prevBpm ?? 120;
  let bestScore = 0;
  let scoreSum = 0;
  let scoreCount = 0;

  const sampleAcf = (lagF: number): number => {
    const idx = Math.floor(lagF);
    if (idx < minLag || idx + 1 > maxLag) return 0;
    const frac = lagF - idx;
    return acf[idx] * (1 - frac) + acf[idx + 1] * frac;
  };

  for (let bpm = 68; bpm <= 176; bpm += 0.5) {
    const lag = (envRateHz * 60) / bpm;
    let sc = sampleAcf(lag);
    if (lag * 2 <= maxLag) sc += 0.55 * sampleAcf(lag * 2);
    if (lag * 0.5 >= minLag) sc += 0.2 * sampleAcf(lag * 0.5);

    // Subtle perceptual prior around 120 BPM (wide sigma = 40 BPM)
    const dPrior = (bpm - 120) / 40;
    const prior = 0.82 + 0.18 * Math.exp(-0.5 * dPrior * dPrior);
    sc *= prior;

    // Gentle continuity bias toward previous locked BPM (±3 BPM) to prevent flicker
    if (prevBpm && Math.abs(bpm - prevBpm) < 3.5) {
      sc *= 1.08;
    }

    scoreSum += sc;
    scoreCount++;
    if (sc > bestScore) {
      bestScore = sc;
      bestBpm = bpm;
    }
  }

  const meanScore = scoreCount > 0 ? scoreSum / scoreCount : 0;
  const peakRatio = meanScore > 1e-9 ? bestScore / meanScore : 0;
  // Normalize confidence to [0, 1] (ratio ~1.8 is weak, ~4.5+ is rock-solid four-on-the-floor)
  const confidence = Math.max(0, Math.min(1, (peakRatio - 1.55) / 3.2));

  // Round to neat 0.1 BPM
  const periodBins = (envRateHz * 60) / bestBpm;
  const bpmRounded = Math.round(bestBpm * 10) / 10;

  // Find optimal phase offset in [0, periodBins) by summing flux along the beat comb
  let bestPhase = 0;
  let bestPhaseScore = -1;
  const phaseSteps = Math.max(12, Math.round(periodBins));
  for (let p = 0; p < phaseSteps; p++) {
    const phase = (p / phaseSteps) * periodBins;
    let acc = 0;
    let cnt = 0;
    for (let pos = phase; pos < n - 1; pos += periodBins) {
      const idx = Math.round(pos);
      acc += flux[idx] + 0.5 * (flux[Math.max(0, idx - 1)] + flux[Math.min(n - 1, idx + 1)]);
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

  // Need at least ~5s of lookahead to run a solid tempo estimate; use up to 20s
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
  const onsetBins = pickOnsetBins(flux, 6);
  const onsetsAbs = onsetBins.map((b) => (startBin + b) * ring.samplesPerBin);
  const anchorSampleAbs = Math.round((startBin + phaseBin) * ring.samplesPerBin);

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

  const lpA = 1 - Math.exp((-2 * Math.PI * 280) / sampleRate);
  const hpA = 1 - Math.exp((-2 * Math.PI * 3200) / sampleRate);
  let lp = 0;
  let hpLp = 0;

  for (let b = 0; b < numBins; b++) {
    let sLow = 0;
    let sMid = 0;
    let sHigh = 0;
    const base = b * spb;
    for (let i = 0; i < spb; i++) {
      const s = samples[base + i];
      lp += lpA * (s - lp);
      hpLp += hpA * (s - hpLp);
      const l = lp;
      const h = s - hpLp;
      const m = hpLp - lp;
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
  const onsetBins = pickOnsetBins(flux, 5);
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
