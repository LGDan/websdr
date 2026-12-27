import { designLowPassFir } from './decimator';

/**
 * Real-valued low-pass filtered fractional resampler.
 *
 * Converts arbitrary intermediate rates (e.g., 256 kHz or 64 kHz from 2.048 MSPS RTL-SDR)
 * smoothly to the exact Web Audio output sample rate (e.g., 48,000 Hz) with zero pitch error
 * and continuous phase across chunk boundaries.
 */
export class RealAudioResampler {
  private readonly taps: Float32Array;
  private readonly history: Float32Array;
  private histPos = 0;
  private phase = 0;
  private ratio = 1; // inputRate / outputRate
  private lastFiltered = 0;
  private prevFiltered = 0;
  private hasSample = false;

  constructor(inputRateHz: number, outputRateHz: number, audioCutoffHz?: number) {
    this.ratio = Math.max(0.1, inputRateHz / Math.max(1, outputRateHz));
    const nyquistCutoff = 0.44 / Math.max(1, this.ratio);
    const desiredCutoff = audioCutoffHz
      ? Math.min(nyquistCutoff, audioCutoffHz / Math.max(1, inputRateHz))
      : nyquistCutoff;
    const numTaps = this.ratio > 1.05 ? Math.min(63, Math.max(21, Math.round(this.ratio * 8) | 1)) : 15;
    this.taps = designLowPassFir(Math.max(0.005, desiredCutoff), numTaps);
    this.history = new Float32Array(this.taps.length);
  }

  reset(): void {
    this.history.fill(0);
    this.histPos = 0;
    this.phase = 0;
    this.lastFiltered = 0;
    this.prevFiltered = 0;
    this.hasSample = false;
  }

  /**
   * Filters and resamples `numIn` samples from `input` into `output`.
   * Returns number of output samples written.
   */
  process(input: Float32Array, numIn: number, output: Float32Array): number {
    const taps = this.taps;
    const nTaps = taps.length;
    const hist = this.history;
    const ratio = this.ratio;
    let pos = this.histPos;
    let outIdx = 0;

    for (let n = 0; n < numIn; n++) {
      hist[pos] = input[n];

      // Compute anti-aliased filtered sample
      let acc = 0;
      let idx = pos;
      for (let k = 0; k < nTaps; k++) {
        acc += hist[idx] * taps[k];
        idx--;
        if (idx < 0) idx = nTaps - 1;
      }

      pos++;
      if (pos >= nTaps) pos = 0;

      if (!this.hasSample) {
        this.prevFiltered = acc;
        this.lastFiltered = acc;
        this.hasSample = true;
        continue;
      }

      this.prevFiltered = this.lastFiltered;
      this.lastFiltered = acc;

      // Advance fractional phase and emit linearly interpolated output samples
      this.phase -= 1;
      while (this.phase <= 0 && outIdx < output.length) {
        const frac = 1 + this.phase; // in [0, 1]
        output[outIdx++] = this.prevFiltered + (this.lastFiltered - this.prevFiltered) * frac;
        this.phase += ratio;
      }
    }

    this.histPos = pos;
    return outIdx;
  }
}

/**
 * Simple first-order IIR DC-blocking / high-pass filter.
 * y[n] = alpha * (y[n-1] + x[n] - x[n-1])
 */
export class DcBlocker {
  private readonly alpha: number;
  private prevX = 0;
  private prevY = 0;

  constructor(cutoffHz: number, sampleRateHz: number) {
    const rc = 1 / (2 * Math.PI * Math.max(1, cutoffHz));
    const dt = 1 / Math.max(1, sampleRateHz);
    this.alpha = rc / (rc + dt);
  }

  reset(): void {
    this.prevX = 0;
    this.prevY = 0;
  }

  processSample(x: number): number {
    const y = this.alpha * (this.prevY + x - this.prevX);
    this.prevX = x;
    this.prevY = y;
    return y;
  }

  processInPlace(buf: Float32Array, count: number): void {
    const a = this.alpha;
    let px = this.prevX;
    let py = this.prevY;
    for (let i = 0; i < count; i++) {
      const x = buf[i];
      const y = a * (py + x - px);
      buf[i] = y;
      px = x;
      py = y;
    }
    this.prevX = px;
    this.prevY = py;
  }
}

/**
 * Single-pole IIR low-pass filter (used for FM de-emphasis & smoothing).
 */
export class OnePoleLowPass {
  private readonly alpha: number;
  private y = 0;

  constructor(timeConstantSec: number, sampleRateHz: number) {
    const dt = 1 / Math.max(1, sampleRateHz);
    this.alpha = dt / (Math.max(1e-7, timeConstantSec) + dt);
  }

  reset(): void {
    this.y = 0;
  }

  processInPlace(buf: Float32Array, count: number): void {
    const a = this.alpha;
    let y = this.y;
    for (let i = 0; i < count; i++) {
      y += a * (buf[i] - y);
      buf[i] = y;
    }
    this.y = y;
  }
}
