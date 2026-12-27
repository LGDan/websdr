export interface RadiometerConfig {
  enabled: boolean;
  /** Target integration window in seconds (0 = continuous until manually reset). */
  integrationSec: number;
  /** Apply 2nd-order polynomial baseline flattening to outer passband wings when no reference is set (or on top of reference). */
  polyFlatten: boolean;
  /** Assumed receiver system temperature (K) used to estimate ΔT_A = T_sys * (P/P_ref - 1). */
  tSysKelvin: number;
}

export interface RadiometerSnapshot {
  /** Calibrated spectrum in ΔdB (0 dB = baseline noise floor). */
  calibratedDb: Float32Array;
  /** Raw uncalibrated linear-averaged spectrum in dBFS. */
  rawIntegratedDb: Float32Array;
  /** Most recent single FFT frame in dBFS (for faint live noise overlay). */
  instantDb: Float32Array;
  /** Captured reference baseline in dBFS (null if none captured). */
  referenceDb: Float32Array | null;
  /** Number of FFT frames integrated in the current window. */
  framesIntegrated: number;
  /** Elapsed wall-clock seconds in the current integration window. */
  elapsedSec: number;
  /** Calibrated continuum broadband power (ΔdB across central 70% of passband). */
  continuumDb: number;
  /** Estimated continuum antenna temperature delta (Kelvin). */
  continuumKelvin: number;
  /** Empirical RMS noise floor standard deviation across the outer wings (dB). */
  noiseRmsDb: number;
  hasReference: boolean;
  sampleRateHz: number;
  centerFreqHz: number;
  /** True when this snapshot marks completion of a full fixed integration slice (for 2D drift-scan). */
  sliceComplete: boolean;
}

/**
 * Fit a 4th-order polynomial y(u) = c0 + c1*u + c2*u^2 + c3*u^3 + c4*u^4 (u in [-1, 1])
 * to the outer passband wings (excluding extreme edges and the central spectral-line window)
 * via exact 5x5 Gaussian elimination. Removes both parabolic and cosine-shaped R820T2 IF rolloff.
 */
export function fitOuterWingsQuadratic(
  valuesDb: Float32Array,
  outBaseline: Float32Array,
  edgeSkipFrac = 0.03,
  wingEndFrac = 0.22,
): void {
  const n = valuesDb.length;
  if (n < 24) {
    outBaseline.fill(0);
    return;
  }

  const iStartLeft = Math.floor(n * edgeSkipFrac);
  const iEndLeft = Math.floor(n * wingEndFrac);
  const iStartRight = Math.ceil(n * (1 - wingEndFrac));
  const iEndRight = Math.ceil(n * (1 - edgeSkipFrac));

  const deg = 4;
  const dim = deg + 1;
  const s = new Float64Array(deg * 2 + 1);
  const y = new Float64Array(dim);

  const addPoint = (idx: number) => {
    const u = (idx / (n - 1)) * 2 - 1;
    const val = valuesDb[idx];
    if (!Number.isFinite(val)) return;
    let p = 1;
    for (let k = 0; k <= deg * 2; k++) {
      s[k] += p;
      if (k < dim) y[k] += p * val;
      p *= u;
    }
  };

  for (let i = iStartLeft; i < iEndLeft; i++) addPoint(i);
  for (let i = iStartRight; i < iEndRight; i++) addPoint(i);

  if (s[0] < 10) {
    outBaseline.fill(0);
    return;
  }

  // Build augmented normal-equation matrix [A | y] with tiny Tikhonov ridge for numerical stability
  const a: number[][] = Array.from({ length: dim }, (_, r) => {
    const row = new Array<number>(dim + 1);
    for (let c = 0; c < dim; c++) {
      row[c] = s[r + c] + (r === c && r > 0 ? 1e-6 : 0);
    }
    row[dim] = y[r];
    return row;
  });

  for (let col = 0; col < dim; col++) {
    let pivot = col;
    for (let r = col + 1; r < dim; r++) {
      if (Math.abs(a[r][col]) > Math.abs(a[pivot][col])) pivot = r;
    }
    if (Math.abs(a[pivot][col]) < 1e-12) {
      outBaseline.fill(y[0] / s[0]);
      return;
    }
    if (pivot !== col) {
      const tmp = a[col];
      a[col] = a[pivot];
      a[pivot] = tmp;
    }
    const diag = a[col][col];
    for (let k = col; k <= dim; k++) a[col][k] /= diag;
    for (let r = 0; r < dim; r++) {
      if (r === col) continue;
      const factor = a[r][col];
      for (let k = col; k <= dim; k++) a[r][k] -= factor * a[col][k];
    }
  }

  const c0 = a[0][dim];
  const c1 = a[1][dim];
  const c2 = a[2][dim];
  const c3 = a[3][dim];
  const c4 = a[4][dim];

  for (let i = 0; i < n; i++) {
    const u = (i / (n - 1)) * 2 - 1;
    outBaseline[i] = c0 + u * (c1 + u * (c2 + u * (c3 + u * c4)));
  }
}

/**
 * Centered boxcar spectral bin smoothing (reduces per-bin thermal noise by ~sqrt(width)).
 */
export function boxcarSmoothSpectrum(values: Float32Array, width: number): Float32Array {
  const w = Math.max(1, Math.round(width));
  if (w <= 1 || values.length < 3) return values;
  const n = values.length;
  const out = new Float32Array(n);
  const halfLeft = Math.floor(w / 2);
  const halfRight = w - 1 - halfLeft;

  // Prefix sums for O(N) smoothing regardless of bin width
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    prefix[i + 1] = prefix[i] + values[i];
  }
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - halfLeft);
    const b = Math.min(n - 1, i + halfRight);
    out[i] = (prefix[b + 1] - prefix[a]) / (b - a + 1);
  }
  return out;
}

/**
 * High-precision (Float64) linear-power spectral radiometer & bandpass calibrator.
 * Runs inside the DSP Web Worker on every non-overlapping FFT block (100% duty cycle).
 */
export class RadiometerIntegrator {
  private fftSize: number;
  private config: RadiometerConfig = {
    enabled: false,
    integrationSec: 15,
    polyFlatten: false,
    tSysKelvin: 80,
  };

  private accumPower: Float64Array;
  private latestLinear: Float32Array;
  private referencePower: Float64Array | null = null;
  private polyScratch: Float32Array;

  private frames = 0;
  private windowStartMs = 0;
  private lastSampleRateHz = 2_048_000;
  private lastCenterFreqHz = 1_420_406_000;

  constructor(fftSize: number) {
    this.fftSize = fftSize;
    this.accumPower = new Float64Array(fftSize);
    this.latestLinear = new Float32Array(fftSize);
    this.polyScratch = new Float32Array(fftSize);
  }

  get isEnabled(): boolean {
    return this.config.enabled;
  }

  get frameCount(): number {
    return this.frames;
  }

  get hasReference(): boolean {
    return this.referencePower !== null;
  }

  configure(partial: Partial<RadiometerConfig>): void {
    const wasEnabled = this.config.enabled;
    this.config = { ...this.config, ...partial };
    if (!wasEnabled && this.config.enabled) {
      this.resetIntegration(performance.now());
    }
  }

  resize(fftSize: number): void {
    if (fftSize === this.fftSize) return;
    this.fftSize = fftSize;
    this.accumPower = new Float64Array(fftSize);
    this.latestLinear = new Float32Array(fftSize);
    this.polyScratch = new Float32Array(fftSize);
    this.referencePower = null;
    this.frames = 0;
    this.windowStartMs = 0;
  }

  resetIntegration(nowMs: number = performance.now()): void {
    this.accumPower.fill(0);
    this.frames = 0;
    this.windowStartMs = nowMs;
  }

  resetAll(): void {
    this.resetIntegration(0);
    this.referencePower = null;
    this.latestLinear.fill(0);
  }

  /**
   * Capture the current integrated linear-power spectrum as the receiver bandpass reference
   * (e.g. cold sky, 50 Ω terminator, or frequency-switched off-line baseline).
   */
  captureReference(): boolean {
    if (this.frames <= 0) return false;
    const invN = 1 / this.frames;
    const ref = new Float64Array(this.fftSize);
    for (let i = 0; i < this.fftSize; i++) {
      ref[i] = Math.max(1e-14, this.accumPower[i] * invN);
    }
    this.referencePower = ref;
    return true;
  }

  clearReference(): void {
    this.referencePower = null;
  }

  /**
   * Accumulate one FFT frame of FFT-shifted linear power bins (|X_k|^2).
   */
  accumulateFrame(
    linearPower: Float32Array,
    sampleRateHz: number,
    centerFreqHz: number,
    nowMs: number,
  ): void {
    if (!this.config.enabled) return;
    if (linearPower.length !== this.fftSize) {
      this.resize(linearPower.length);
    }
    if (this.frames === 0 || this.windowStartMs === 0) {
      this.windowStartMs = nowMs;
    }
    this.lastSampleRateHz = sampleRateHz;
    this.lastCenterFreqHz = centerFreqHz;

    const acc = this.accumPower;
    for (let i = 0; i < this.fftSize; i++) {
      const p = linearPower[i];
      acc[i] += p;
      this.latestLinear[i] = p;
    }
    this.frames += 1;
  }

  /**
   * Check whether a fixed-duration integration slice has reached its target elapsed time.
   */
  isSliceReady(nowMs: number): boolean {
    if (!this.config.enabled || this.frames <= 0 || this.config.integrationSec <= 0) {
      return false;
    }
    return (nowMs - this.windowStartMs) / 1000 >= this.config.integrationSec;
  }

  /**
   * Build a calibrated snapshot of the current integration buffer.
   * If `completeSlice` is true, marks `sliceComplete: true` and resets the accumulator for the next slice.
   */
  buildSnapshot(nowMs: number, completeSlice = false): RadiometerSnapshot | null {
    if (this.frames <= 0) return null;

    const n = this.fftSize;
    const invN = 1 / this.frames;
    const floor = 1e-14;

    const rawIntegratedDb = new Float32Array(n);
    const instantDb = new Float32Array(n);
    const calibratedDb = new Float32Array(n);
    let referenceDb: Float32Array | null = null;

    const ref = this.referencePower;
    if (ref) {
      referenceDb = new Float32Array(n);
    }

    let continuumObsSum = 0;
    let continuumRefSum = 0;
    let continuumCount = 0;
    const cStart = Math.floor(n * 0.15);
    const cEnd = Math.ceil(n * 0.85);

    for (let i = 0; i < n; i++) {
      const meanP = Math.max(floor, this.accumPower[i] * invN);
      const rawDb = 10 * Math.log10(meanP);
      rawIntegratedDb[i] = rawDb;
      instantDb[i] = 10 * Math.log10(Math.max(floor, this.latestLinear[i]));

      if (ref && referenceDb) {
        const refP = ref[i];
        referenceDb[i] = 10 * Math.log10(refP);
        calibratedDb[i] = 10 * Math.log10(meanP / refP);
        if (i >= cStart && i < cEnd) {
          continuumObsSum += meanP;
          continuumRefSum += refP;
          continuumCount += 1;
        }
      } else {
        calibratedDb[i] = rawDb;
        if (i >= cStart && i < cEnd) {
          continuumObsSum += meanP;
          continuumCount += 1;
        }
      }
    }

    // Remove residual 2-bin DC spike at center bin by linear interpolation of immediate neighbors
    const dcBin = n >> 1;
    if (dcBin > 2 && dcBin < n - 2) {
      const interp = 0.5 * (calibratedDb[dcBin - 2] + calibratedDb[dcBin + 2]);
      calibratedDb[dcBin - 1] = 0.5 * (calibratedDb[dcBin - 2] + interp);
      calibratedDb[dcBin] = interp;
      calibratedDb[dcBin + 1] = 0.5 * (interp + calibratedDb[dcBin + 2]);
    }

    if (this.config.polyFlatten) {
      fitOuterWingsQuadratic(calibratedDb, this.polyScratch);
      for (let i = 0; i < n; i++) {
        calibratedDb[i] -= this.polyScratch[i];
      }
    } else if (!ref) {
      // Zero-reference the uncalibrated view to the outer wing mean so ΔdB stays near 0 dB
      let wingSum = 0;
      let wingCount = 0;
      const w1Start = Math.floor(n * 0.05);
      const w1End = Math.floor(n * 0.2);
      const w2Start = Math.ceil(n * 0.8);
      const w2End = Math.ceil(n * 0.95);
      for (let i = w1Start; i < w1End; i++) {
        wingSum += calibratedDb[i];
        wingCount += 1;
      }
      for (let i = w2Start; i < w2End; i++) {
        wingSum += calibratedDb[i];
        wingCount += 1;
      }
      const offset = wingCount > 0 ? wingSum / wingCount : 0;
      for (let i = 0; i < n; i++) {
        calibratedDb[i] -= offset;
      }
    }

    // Compute empirical RMS noise std-dev across the outer passband wings
    let wingMean = 0;
    let wingCount = 0;
    const w1a = Math.floor(n * 0.06);
    const w1b = Math.floor(n * 0.2);
    const w2a = Math.ceil(n * 0.8);
    const w2b = Math.ceil(n * 0.94);
    for (let i = w1a; i < w1b; i++) {
      wingMean += calibratedDb[i];
      wingCount += 1;
    }
    for (let i = w2a; i < w2b; i++) {
      wingMean += calibratedDb[i];
      wingCount += 1;
    }
    wingMean = wingCount > 0 ? wingMean / wingCount : 0;
    let wingVar = 0;
    for (let i = w1a; i < w1b; i++) {
      const d = calibratedDb[i] - wingMean;
      wingVar += d * d;
    }
    for (let i = w2a; i < w2b; i++) {
      const d = calibratedDb[i] - wingMean;
      wingVar += d * d;
    }
    const noiseRmsDb = wingCount > 1 ? Math.sqrt(wingVar / (wingCount - 1)) : 0;

    const continuumDb =
      ref && continuumRefSum > 0
        ? 10 * Math.log10(continuumObsSum / continuumRefSum)
        : continuumCount > 0
          ? 10 * Math.log10(Math.max(floor, continuumObsSum / continuumCount))
          : 0;
    const continuumRatio = ref && continuumRefSum > 0 ? continuumObsSum / continuumRefSum - 1 : 0;
    const continuumKelvin = continuumRatio * this.config.tSysKelvin;

    const elapsedSec = Math.max(0, (nowMs - this.windowStartMs) / 1000);
    const framesIntegrated = this.frames;

    if (completeSlice) {
      this.resetIntegration(nowMs);
    }

    return {
      calibratedDb,
      rawIntegratedDb,
      instantDb,
      referenceDb,
      framesIntegrated,
      elapsedSec,
      continuumDb,
      continuumKelvin,
      noiseRmsDb,
      hasReference: ref !== null,
      sampleRateHz: this.lastSampleRateHz,
      centerFreqHz: this.lastCenterFreqHz,
      sliceComplete: completeSlice,
    };
  }
}
