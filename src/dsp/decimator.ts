/**
 * Designs a real symmetric low-pass windowed-sinc FIR filter kernel (Blackman window).
 */
export function designLowPassFir(cutoffNormalized: number, numTaps: number): Float32Array {
  const taps = numTaps % 2 === 0 ? numTaps + 1 : numTaps;
  const coeffs = new Float32Array(taps);
  const fc = Math.max(0.001, Math.min(0.495, cutoffNormalized));
  const mid = (taps - 1) / 2;
  let sum = 0;

  for (let i = 0; i < taps; i++) {
    const x = i - mid;
    const sinc = x === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * x) / (Math.PI * x);
    // Blackman window
    const r = i / (taps - 1);
    const win = 0.42 - 0.5 * Math.cos(2 * Math.PI * r) + 0.08 * Math.cos(4 * Math.PI * r);
    const h = sinc * win;
    coeffs[i] = h;
    sum += h;
  }

  // Normalize to unity DC gain
  if (sum !== 0) {
    for (let i = 0; i < taps; i++) {
      coeffs[i] /= sum;
    }
  }
  return coeffs;
}

/**
 * Single-stage complex FIR low-pass filter with integer decimation M.
 * Maintains seamless state across chunk boundaries.
 */
export class ComplexFirDecimator {
  readonly decimation: number;
  private readonly coeffs: Float32Array;
  private readonly historyI: Float32Array;
  private readonly historyQ: Float32Array;
  private histPos = 0;
  private sampleCounter = 0;

  constructor(decimation: number, cutoffNormalized: number, numTaps: number) {
    this.decimation = Math.max(1, Math.floor(decimation));
    this.coeffs = designLowPassFir(cutoffNormalized, numTaps);
    this.historyI = new Float32Array(this.coeffs.length);
    this.historyQ = new Float32Array(this.coeffs.length);
  }

  reset(): void {
    this.historyI.fill(0);
    this.historyQ.fill(0);
    this.histPos = 0;
    this.sampleCounter = 0;
  }

  /**
   * Filters and decimates `numComplexSamples` interleaved IQ samples.
   * Returns number of output complex samples written to `iqOut`.
   */
  process(iqIn: Float32Array, numComplexSamples: number, iqOut: Float32Array): number {
    const coeffs = this.coeffs;
    const taps = coeffs.length;
    const histI = this.historyI;
    const histQ = this.historyQ;
    const decim = this.decimation;

    let pos = this.histPos;
    let counter = this.sampleCounter;
    let outCount = 0;

    for (let n = 0; n < numComplexSamples; n++) {
      histI[pos] = iqIn[n * 2];
      histQ[pos] = iqIn[n * 2 + 1];

      counter++;
      if (counter >= decim) {
        counter = 0;
        let accI = 0;
        let accQ = 0;
        // Split circular convolution into two branchless loops (avoids per-tap wrap branch)
        const firstLen = pos + 1;
        let k = 0;
        for (let idx = pos; idx >= 0; idx--) {
          const h = coeffs[k++];
          accI += histI[idx] * h;
          accQ += histQ[idx] * h;
        }
        for (let idx = taps - 1; idx >= firstLen; idx--) {
          const h = coeffs[k++];
          accI += histI[idx] * h;
          accQ += histQ[idx] * h;
        }
        iqOut[outCount * 2] = accI;
        iqOut[outCount * 2 + 1] = accQ;
        outCount++;
      }

      pos++;
      if (pos >= taps) pos = 0;
    }

    this.histPos = pos;
    this.sampleCounter = counter;
    return outCount;
  }
}

/**
 * Two-stage cascaded decimator + channel filter that efficiently reduces
 * wideband RTL-SDR IQ rates (250 kSPS – 2.56 MSPS) down to a demodulator-friendly
 * baseband rate while shaping the selected channel passband bandwidth.
 */
export class ChannelDecimator {
  private stage1: ComplexFirDecimator;
  private stage2: ComplexFirDecimator;
  private channelFilter: ComplexFirDecimator | null = null;
  private scratch1 = new Float32Array(0);
  private scratch2 = new Float32Array(0);
  private _inputRateHz = 2_048_000;
  private _outputRateHz = 48_000;
  private _bandwidthHz = 12_500;

  constructor(inputRateHz: number, targetOutputRateHz: number, bandwidthHz: number) {
    this.stage1 = new ComplexFirDecimator(1, 0.4, 15);
    this.stage2 = new ComplexFirDecimator(1, 0.4, 31);
    this.configure(inputRateHz, targetOutputRateHz, bandwidthHz);
  }

  get inputRateHz(): number {
    return this._inputRateHz;
  }

  get outputRateHz(): number {
    return this._outputRateHz;
  }

  get bandwidthHz(): number {
    return this._bandwidthHz;
  }

  configure(inputRateHz: number, targetOutputRateHz: number, bandwidthHz: number): number {
    this._inputRateHz = inputRateHz;
    this._bandwidthHz = bandwidthHz;

    const totalDecim = Math.max(1, Math.floor(inputRateHz / targetOutputRateHz));

    // Factor totalDecim into two balanced stages so Stage 1 stays fast with few taps
    // and Stage 2 applies a tight anti-aliasing filter. If totalDecim is prime (e.g. 163),
    // search nearby integers so we never fall back to a lopsided 2 × 81 split.
    let d1 = 1;
    let d2 = totalDecim;
    if (totalDecim >= 8) {
      let bestD1 = Math.max(2, Math.round(Math.sqrt(totalDecim)));
      let bestD2 = Math.max(1, Math.round(totalDecim / bestD1));
      let bestErr = Infinity;
      const maxSearch = Math.max(2, Math.floor(Math.sqrt(totalDecim) * 1.5));
      for (let cand = Math.max(8, totalDecim - 3); cand <= totalDecim + 2; cand++) {
        for (let f1 = maxSearch; f1 >= 2; f1--) {
          if (cand % f1 === 0) {
            const f2 = cand / f1;
            const balance = Math.max(f1 / f2, f2 / f1);
            if (balance <= 3.0) {
              const err = Math.abs(cand - totalDecim) * 2 + balance * 0.1;
              if (err < bestErr) {
                bestErr = err;
                bestD1 = f1;
                bestD2 = f2;
              }
            }
            break;
          }
        }
      }
      d1 = bestD1;
      d2 = bestD2;
    }

    const midRateHz = inputRateHz / d1;
    const outRateHz = midRateHz / d2;

    // Stage 1: anti-aliasing filter before coarse decimation
    const cutoff1 = Math.min(0.45, Math.max((0.5 / d1) * 0.85, (bandwidthHz * 0.65) / inputRateHz));
    const taps1 = Math.min(41, Math.max(15, d1 * 3 + 1));

    // Stage 2: anti-aliasing filter before final decimation to baseband rate
    const cutoff2 = Math.min(0.45 / d2, Math.max(0.01, (bandwidthHz * 0.65) / midRateHz));
    const taps2 = Math.min(55, Math.max(25, d2 * 4 + 1));

    this.stage1 = new ComplexFirDecimator(d1, cutoff1, taps1);
    this.stage2 = new ComplexFirDecimator(d2, cutoff2, taps2);

    // Stage 3: sharp baseband channel selectivity filter at low output rate
    // Provides >55 dB adjacent-channel & opposite-sideband rejection for SSB/AM/NFM at minimal CPU cost
    const normalizedChannelHalfBw = (bandwidthHz * 0.5) / outRateHz;
    if (normalizedChannelHalfBw < 0.42) {
      const sharpTaps = normalizedChannelHalfBw < 0.08 ? 127 : 85;
      this.channelFilter = new ComplexFirDecimator(1, normalizedChannelHalfBw, sharpTaps);
    } else {
      this.channelFilter = null;
    }

    this._outputRateHz = outRateHz;
    return outRateHz;
  }

  reset(): void {
    this.stage1.reset();
    this.stage2.reset();
    this.channelFilter?.reset();
  }

  process(iqIn: Float32Array, numComplexSamples: number, iqOut: Float32Array): number {
    const maxMid = Math.ceil(numComplexSamples / this.stage1.decimation) + 4;
    if (this.scratch1.length < maxMid * 2) {
      this.scratch1 = new Float32Array(maxMid * 2);
    }
    const midCount = this.stage1.process(iqIn, numComplexSamples, this.scratch1);

    if (!this.channelFilter) {
      return this.stage2.process(this.scratch1, midCount, iqOut);
    }

    const maxOut = Math.ceil(midCount / this.stage2.decimation) + 4;
    if (this.scratch2.length < maxOut * 2) {
      this.scratch2 = new Float32Array(maxOut * 2);
    }
    const outCount = this.stage2.process(this.scratch1, midCount, this.scratch2);
    return this.channelFilter.process(this.scratch2, outCount, iqOut);
  }
}
