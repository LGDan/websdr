/**
 * Modular Classical SDR Voice Clarity DSP Blocks:
 *  - ImpulseNoiseBlanker: Pre-FIR complex IQ impulse spike suppressor (ignition/static crashes)
 *  - AdaptiveNotchFilter: Normalized LMS adaptive line canceller (heterodynes/whistles/hum)
 *  - VoiceClarityEq: 4th-order 300–3000 Hz speech bandpass + 2.2 kHz consonant presence boost
 */

/**
 * Pre-decimation complex IQ impulse noise blanker.
 * Catches sharp microsecond spikes before narrow channel FIR filters smear them into pops.
 */
export class ImpulseNoiseBlanker {
  private enabled = false;
  private thresholdFactor = 12; // spike power ratio above running average
  private avgPower = 0.01;
  private blankRemaining = 0;
  private lastCleanI = 0;
  private lastCleanQ = 0;

  configure(enabled: boolean, thresholdFactor: number): void {
    this.enabled = enabled;
    this.thresholdFactor = Math.max(3, Math.min(30, thresholdFactor));
  }

  reset(): void {
    this.avgPower = 0.01;
    this.blankRemaining = 0;
    this.lastCleanI = 0;
    this.lastCleanQ = 0;
  }

  processInPlace(iqInterleaved: Float32Array, numComplexSamples: number): void {
    if (!this.enabled) return;

    let avg = this.avgPower;
    let blankLeft = this.blankRemaining;
    let cleanI = this.lastCleanI;
    let cleanQ = this.lastCleanQ;
    const factor = this.thresholdFactor;
    const alpha = 0.002;

    for (let n = 0; n < numComplexSamples; n++) {
      const idx = n * 2;
      const i = iqInterleaved[idx];
      const q = iqInterleaved[idx + 1];
      const p = i * i + q * q;

      if (p > avg * factor && avg > 1e-7) {
        // Trigger short 3-sample blanking window
        blankLeft = 3;
      }

      if (blankLeft > 0) {
        iqInterleaved[idx] = cleanI;
        iqInterleaved[idx + 1] = cleanQ;
        blankLeft--;
      } else {
        cleanI = i;
        cleanQ = q;
        avg += alpha * (p - avg);
      }
    }

    this.avgPower = avg;
    this.blankRemaining = blankLeft;
    this.lastCleanI = cleanI;
    this.lastCleanQ = cleanQ;
  }
}

/**
 * Normalized LMS (NLMS) Adaptive Auto-Notch Filter.
 *
 * Uses a decorrelation delay D (~24 samples @ 48 kHz) so broadband speech/noise is
 * uncorrelated while periodic tonal interference (heterodynes, carrier beats, whistles)
 * is predicted and subtracted out cleanly.
 */
export class AdaptiveNotchFilter {
  private readonly numTaps = 32;
  private readonly delayLen = 24;
  private readonly ringLen: number;
  private readonly ring: Float32Array;
  private readonly weights: Float32Array;
  private writeIdx = 0;
  private enabled = false;

  // Step size & gentle weight leakage for numerical stability on silence
  private readonly mu = 0.06;
  private readonly leak = 0.9999;

  constructor() {
    this.ringLen = this.numTaps + this.delayLen + 4;
    this.ring = new Float32Array(this.ringLen);
    this.weights = new Float32Array(this.numTaps);
  }

  configure(enabled: boolean): void {
    const wasEnabled = this.enabled;
    this.enabled = enabled;
    if (enabled && !wasEnabled) {
      this.reset();
    }
  }

  reset(): void {
    this.ring.fill(0);
    this.weights.fill(0);
    this.writeIdx = 0;
  }

  processInPlace(samples: Float32Array, count: number): void {
    if (!this.enabled) return;

    const ring = this.ring;
    const rLen = this.ringLen;
    const w = this.weights;
    const taps = this.numTaps;
    const delay = this.delayLen;
    const mu = this.mu;
    const leak = this.leak;
    let wPos = this.writeIdx;

    for (let n = 0; n < count; n++) {
      const x = samples[n];
      ring[wPos] = x;

      // Predict periodic/tonal component from delayed history
      let pred = 0;
      let energy = 1e-4;
      let idx = wPos - delay;
      if (idx < 0) idx += rLen;

      for (let k = 0; k < taps; k++) {
        const ref = ring[idx];
        pred += w[k] * ref;
        energy += ref * ref;
        idx--;
        if (idx < 0) idx = rLen - 1;
      }

      const err = x - pred;
      samples[n] = err;

      // Update adaptive weights (NLMS with leakage)
      const step = (mu * err) / energy;
      idx = wPos - delay;
      if (idx < 0) idx += rLen;
      for (let k = 0; k < taps; k++) {
        w[k] = leak * w[k] + step * ring[idx];
        idx--;
        if (idx < 0) idx = rLen - 1;
      }

      wPos++;
      if (wPos >= rLen) wPos = 0;
    }

    this.writeIdx = wPos;
  }
}

/** Direct Form II Transposed 2nd-order Biquad IIR filter. */
class Biquad {
  private b0 = 1;
  private b1 = 0;
  private b2 = 0;
  private a1 = 0;
  private a2 = 0;
  private z1 = 0;
  private z2 = 0;

  setHighPass(freqHz: number, q: number, sampleRateHz: number): void {
    const w0 = (2 * Math.PI * freqHz) / Math.max(1, sampleRateHz);
    const cosW = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * q);
    const a0 = 1 + alpha;
    this.b0 = ((1 + cosW) * 0.5) / a0;
    this.b1 = -(1 + cosW) / a0;
    this.b2 = ((1 + cosW) * 0.5) / a0;
    this.a1 = (-2 * cosW) / a0;
    this.a2 = (1 - alpha) / a0;
  }

  setLowPass(freqHz: number, q: number, sampleRateHz: number): void {
    const w0 = (2 * Math.PI * freqHz) / Math.max(1, sampleRateHz);
    const cosW = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * q);
    const a0 = 1 + alpha;
    this.b0 = ((1 - cosW) * 0.5) / a0;
    this.b1 = (1 - cosW) / a0;
    this.b2 = ((1 - cosW) * 0.5) / a0;
    this.a1 = (-2 * cosW) / a0;
    this.a2 = (1 - alpha) / a0;
  }

  setPeakingEq(freqHz: number, q: number, gainDb: number, sampleRateHz: number): void {
    const a = Math.pow(10, gainDb / 40);
    const w0 = (2 * Math.PI * freqHz) / Math.max(1, sampleRateHz);
    const cosW = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * q);
    const a0 = 1 + alpha / a;
    this.b0 = (1 + alpha * a) / a0;
    this.b1 = (-2 * cosW) / a0;
    this.b2 = (1 - alpha * a) / a0;
    this.a1 = (-2 * cosW) / a0;
    this.a2 = (1 - alpha / a) / a0;
  }

  reset(): void {
    this.z1 = 0;
    this.z2 = 0;
  }

  processInPlace(buf: Float32Array, count: number): void {
    const { b0, b1, b2, a1, a2 } = this;
    let z1 = this.z1;
    let z2 = this.z2;
    for (let i = 0; i < count; i++) {
      const x = buf[i];
      const y = b0 * x + z1;
      z1 = b1 * x - a1 * y + z2;
      z2 = b2 * x - a2 * y;
      buf[i] = y;
    }
    this.z1 = z1;
    this.z2 = z2;
  }
}

/**
 * Communications Speech Clarity EQ:
 *  - 4th-order Butterworth High-Pass at 300 Hz (removes rumble & hum)
 *  - 4th-order Butterworth Low-Pass at 3000 Hz (removes out-of-band hiss)
 *  - Peaking presence boost at 2200 Hz (0 to +8 dB) for crisp consonant articulation
 */
export class VoiceClarityEq {
  private readonly hpf1 = new Biquad();
  private readonly hpf2 = new Biquad();
  private readonly lpf1 = new Biquad();
  private readonly lpf2 = new Biquad();
  private readonly presence = new Biquad();
  private enabled = false;

  constructor(sampleRateHz = 48_000) {
    this.configure(sampleRateHz, false, 4.5);
  }

  configure(sampleRateHz: number, enabled: boolean, presenceDb: number): void {
    this.enabled = enabled;
    // 4th-order Butterworth Q factors: 0.5412 and 1.3066
    this.hpf1.setHighPass(300, 0.5412, sampleRateHz);
    this.hpf2.setHighPass(300, 1.3066, sampleRateHz);
    this.lpf1.setLowPass(3000, 0.5412, sampleRateHz);
    this.lpf2.setLowPass(3000, 1.3066, sampleRateHz);
    this.presence.setPeakingEq(2200, 1.1, Math.max(0, Math.min(8, presenceDb)), sampleRateHz);
  }

  reset(): void {
    this.hpf1.reset();
    this.hpf2.reset();
    this.lpf1.reset();
    this.lpf2.reset();
    this.presence.reset();
  }

  processInPlace(samples: Float32Array, count: number): void {
    if (!this.enabled) return;
    this.hpf1.processInPlace(samples, count);
    this.hpf2.processInPlace(samples, count);
    this.lpf1.processInPlace(samples, count);
    this.lpf2.processInPlace(samples, count);
    this.presence.processInPlace(samples, count);
  }
}
