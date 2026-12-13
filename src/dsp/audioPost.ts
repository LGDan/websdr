import type { AudioAgcSpeed } from '../types/sdr';

/**
 * Click-free audio squelch gate with hysteresis, hang hold time, and smooth linear gain ramp.
 */
export class SquelchGate {
  private enabled = true;
  private thresholdDb = -95;
  private readonly hysteresisDb = 2.5;
  private holdSamples: number;
  private rampStep: number;

  private isOpen = false;
  private holdRemaining = 0;
  private currentGain = 0;

  constructor(sampleRateHz = 48_000) {
    this.holdSamples = Math.round(sampleRateHz * 0.14); // 140 ms tail hold
    this.rampStep = 1 / Math.max(1, Math.round(sampleRateHz * 0.012)); // 12 ms soft ramp
  }

  get open(): boolean {
    return !this.enabled || this.isOpen;
  }

  configure(sampleRateHz: number, enabled: boolean, thresholdDb: number): void {
    this.enabled = enabled;
    this.thresholdDb = thresholdDb;
    this.holdSamples = Math.round(sampleRateHz * 0.14);
    this.rampStep = 1 / Math.max(1, Math.round(sampleRateHz * 0.012));
  }

  reset(): void {
    this.isOpen = false;
    this.holdRemaining = 0;
    this.currentGain = this.enabled ? 0 : 1;
  }

  processInPlace(samples: Float32Array, count: number, signalPowerDb: number): boolean {
    if (!this.enabled) {
      this.isOpen = true;
    } else if (signalPowerDb >= this.thresholdDb) {
      this.isOpen = true;
      this.holdRemaining = this.holdSamples;
    } else if (signalPowerDb < this.thresholdDb - this.hysteresisDb) {
      if (this.holdRemaining > 0) {
        this.holdRemaining = Math.max(0, this.holdRemaining - count);
      } else {
        this.isOpen = false;
      }
    }

    const target = !this.enabled || this.isOpen ? 1 : 0;
    let g = this.currentGain;
    const step = this.rampStep;

    if (g === target) {
      if (target === 0) {
        samples.fill(0, 0, count);
      }
      return this.open;
    }

    for (let i = 0; i < count; i++) {
      if (g < target) {
        g = Math.min(target, g + step);
      } else if (g > target) {
        g = Math.max(target, g - step);
      }
      samples[i] *= g;
    }
    this.currentGain = g;
    return this.open;
  }
}

/**
 * SDR Hang-AGC (Automatic Gain Control) with fast attack, speech-friendly hang time,
 * smooth exponential decay, and soft-clipping tanh safety limiter.
 */
export class AudioAgc {
  private sampleRateHz = 48_000;
  private speed: AudioAgcSpeed = 'medium';
  private attackCoeff = 0.01;
  private releaseCoeff = 0.0001;
  private hangSamples = 8640;

  private readonly targetLevel = 0.36;
  private readonly minGain = 0.05; // -26 dB
  private readonly maxGain = 25.0; // +28 dB

  private envelope = 0.08;
  private hangCounter = 0;
  private currentGain = 1.0;

  constructor(sampleRateHz = 48_000, speed: AudioAgcSpeed = 'medium') {
    this.configure(sampleRateHz, speed);
  }

  get gainDb(): number {
    return 20 * Math.log10(Math.max(1e-4, this.currentGain));
  }

  configure(sampleRateHz: number, speed: AudioAgcSpeed): void {
    this.sampleRateHz = Math.max(1, sampleRateHz);
    this.speed = speed;

    let attackSec = 0.006;
    let hangSec = 0.18;
    let releaseSec = 0.35;

    if (speed === 'fast') {
      attackSec = 0.004;
      hangSec = 0.05;
      releaseSec = 0.1;
    } else if (speed === 'slow') {
      attackSec = 0.01;
      hangSec = 0.45;
      releaseSec = 0.85;
    }

    this.attackCoeff = 1 - Math.exp(-1 / (attackSec * this.sampleRateHz));
    this.releaseCoeff = 1 - Math.exp(-1 / (releaseSec * this.sampleRateHz));
    this.hangSamples = Math.round(hangSec * this.sampleRateHz);
  }

  reset(): void {
    this.envelope = 0.08;
    this.hangCounter = 0;
    this.currentGain = 1.0;
  }

  processInPlace(samples: Float32Array, count: number): void {
    if (this.speed === 'off') {
      this.currentGain = 1.0;
      // Still apply gentle safety soft limiter so hot signals never harshly clip speakers
      for (let i = 0; i < count; i++) {
        samples[i] = Math.tanh(samples[i]);
      }
      return;
    }

    let env = this.envelope;
    let hang = this.hangCounter;
    const atk = this.attackCoeff;
    const rel = this.releaseCoeff;
    const hangLen = this.hangSamples;
    const target = this.targetLevel;
    const minG = this.minGain;
    const maxG = this.maxGain;
    let gain = this.currentGain;

    for (let i = 0; i < count; i++) {
      const x = samples[i];
      const mag = Math.abs(x);

      if (mag > env) {
        env += atk * (mag - env);
        hang = hangLen;
      } else if (hang > 0) {
        hang--;
      } else {
        env += rel * (mag - env);
      }

      const desiredGain = Math.max(minG, Math.min(maxG, target / Math.max(env, 1e-4)));
      // Smooth gain changes to prevent zipper noise
      gain += 0.015 * (desiredGain - gain);
      samples[i] = Math.tanh(x * gain * 1.1) / 1.1;
    }

    this.envelope = env;
    this.hangCounter = hang;
    this.currentGain = gain;
  }
}

/**
 * Low-latency real-time STFT Decision-Directed Wiener Spectral Denoiser.
 *
 * Uses 256-sample frames with 50% overlap (128-sample hop = ~2.7 ms at 48 kHz)
 * and sqrt(Hann) analysis/synthesis windows for exact Constant-Overlap-Add (COLA)
 * unity reconstruction with smooth musical-noise suppression.
 */
export class SpectralDenoiser {
  private readonly frameSize = 256;
  private readonly hopSize = 128;
  private readonly window: Float32Array;
  private readonly bitRev: Uint32Array;
  private readonly cosTable: Float32Array;
  private readonly sinTable: Float32Array;

  // Frame I/O ring & overlap-add state
  private readonly inBuf: Float32Array;
  private inFill = 0;
  private readonly olaBuf: Float32Array;
  private readonly outQueue: Float32Array;
  private outQueueRead = 0;
  private outQueueWrite = 0;
  private outQueueCount = 0;

  // FFT scratch & spectral noise estimator
  private readonly re: Float32Array;
  private readonly im: Float32Array;
  private readonly invRe: Float32Array;
  private readonly invIm: Float32Array;
  private readonly noisePsd: Float32Array;
  private readonly prevGainSq: Float32Array;
  private readonly prevGamma: Float32Array;
  private readonly gainBins: Float32Array;
  private readonly smoothedGainBins: Float32Array;

  private enabled = false;
  private strength = 0.55; // 0..1
  private initFrames = 0;

  constructor() {
    const n = this.frameSize;
    this.window = new Float32Array(n);
    this.bitRev = new Uint32Array(n);
    this.cosTable = new Float32Array(n / 2);
    this.sinTable = new Float32Array(n / 2);

    // sqrt(Hann) satisfies exact 50% overlap COLA: w(n)^2 + w(n + N/2)^2 == 1
    for (let i = 0; i < n; i++) {
      const hann = 0.5 * (1 - Math.cos((2 * Math.PI * i) / n));
      this.window[i] = Math.sqrt(Math.max(0, hann));
    }

    const bits = Math.log2(n);
    for (let i = 0; i < n; i++) {
      let r = 0;
      let v = i;
      for (let b = 0; b < bits; b++) {
        r = (r << 1) | (v & 1);
        v >>= 1;
      }
      this.bitRev[i] = r;
    }

    for (let i = 0; i < n / 2; i++) {
      const ang = (-2 * Math.PI * i) / n;
      this.cosTable[i] = Math.cos(ang);
      this.sinTable[i] = Math.sin(ang);
    }

    this.inBuf = new Float32Array(n);
    this.olaBuf = new Float32Array(n);
    this.outQueue = new Float32Array(16384);

    this.re = new Float32Array(n);
    this.im = new Float32Array(n);
    this.invRe = new Float32Array(n);
    this.invIm = new Float32Array(n);
    this.noisePsd = new Float32Array(n);
    this.prevGainSq = new Float32Array(n).fill(1);
    this.prevGamma = new Float32Array(n).fill(1);
    this.gainBins = new Float32Array(n).fill(1);
    this.smoothedGainBins = new Float32Array(n).fill(1);
  }

  configure(enabled: boolean, strength: number): void {
    const wasEnabled = this.enabled;
    this.enabled = enabled;
    this.strength = Math.max(0, Math.min(1, strength));
    if (enabled && !wasEnabled) {
      this.reset();
    }
  }

  resetNoiseProfile(): void {
    this.initFrames = 0;
    this.noisePsd.fill(0);
    this.prevGainSq.fill(1);
    this.prevGamma.fill(1);
  }

  reset(): void {
    this.inBuf.fill(0);
    this.inFill = 0;
    this.olaBuf.fill(0);
    this.outQueueRead = 0;
    this.outQueueWrite = 0;
    this.outQueueCount = 0;
    this.resetNoiseProfile();
  }

  processInPlace(samples: Float32Array, count: number): void {
    if (!this.enabled || this.strength <= 0.001) {
      return;
    }

    const n = this.frameSize;
    const hop = this.hopSize;

    for (let i = 0; i < count; i++) {
      this.inBuf[this.inFill++] = samples[i];
      if (this.inFill === n) {
        this.processFrame();
        // Shift left by hopSize (50% overlap)
        this.inBuf.copyWithin(0, hop, n);
        this.inFill = n - hop;
      }

      if (this.outQueueCount > 0) {
        samples[i] = this.outQueue[this.outQueueRead];
        this.outQueueRead = (this.outQueueRead + 1) % this.outQueue.length;
        this.outQueueCount--;
      } else {
        samples[i] = 0;
      }
    }
  }

  private processFrame(): void {
    const n = this.frameSize;
    const hop = this.hopSize;
    const win = this.window;
    const bitRev = this.bitRev;
    const re = this.re;
    const im = this.im;

    // 1. Analysis window + bit-reversed load
    for (let i = 0; i < n; i++) {
      const dst = bitRev[i];
      re[dst] = this.inBuf[i] * win[i];
      im[dst] = 0;
    }

    // 2. Forward FFT
    this.fftInPlace(re, im);

    // 3. Noise floor estimation & decision-directed Wiener spectral gain
    const noise = this.noisePsd;
    const prevGSq = this.prevGainSq;
    const prevGam = this.prevGamma;
    const gainBins = this.gainBins;
    const s = this.strength;

    const overSub = 0.5 + s * 2.8;
    const minGain = Math.pow(10, -(4 + s * 20) / 20); // -4 dB to -24 dB floor
    const ddAlpha = 0.90;

    this.initFrames++;
    for (let k = 0; k < n; k++) {
      const p = re[k] * re[k] + im[k] * im[k];

      if (this.initFrames <= 10) {
        noise[k] = noise[k] + (p - noise[k]) / this.initFrames;
      } else if (p < noise[k]) {
        // Fast downward tracking when quieter noise floor appears
        noise[k] = 0.84 * noise[k] + 0.16 * p;
      } else if (p < noise[k] * 2.8) {
        // Slow upward adaptation to changing band noise without tracking voice peaks
        noise[k] = 0.995 * noise[k] + 0.005 * p;
      }

      const gamma = p / (noise[k] + 1e-12);
      const xi = ddAlpha * prevGSq[k] * prevGam[k] + (1 - ddAlpha) * Math.max(0, gamma - 1);
      const g = Math.max(minGain, xi / (xi + overSub));

      gainBins[k] = g;
      prevGSq[k] = g * g;
      prevGam[k] = Math.min(40, gamma);
    }

    // Smooth gain across immediate neighbor bins to suppress isolated musical tones
    const smGain = this.smoothedGainBins;
    for (let k = 0; k < n; k++) {
      const km = (k - 1 + n) & (n - 1);
      const kp = (k + 1) & (n - 1);
      smGain[k] = 0.2 * gainBins[km] + 0.6 * gainBins[k] + 0.2 * gainBins[kp];
    }

    // 4. Apply spectral gain & prepare inverse FFT via conjugate trick:
    // IFFT(X) = conj(FFT(conj(X))) / N
    const invRe = this.invRe;
    const invIm = this.invIm;
    for (let k = 0; k < n; k++) {
      const dst = bitRev[k];
      const g = smGain[k];
      invRe[dst] = re[k] * g;
      invIm[dst] = -im[k] * g;
    }

    this.fftInPlace(invRe, invIm);

    // 5. Synthesis window + 50% overlap-add
    const invN = 1 / n;
    for (let i = 0; i < n; i++) {
      this.olaBuf[i] += invRe[i] * invN * win[i];
    }

    // Emit first `hop` completed samples into output queue
    const qLen = this.outQueue.length;
    for (let i = 0; i < hop; i++) {
      if (this.outQueueCount < qLen) {
        this.outQueue[this.outQueueWrite] = this.olaBuf[i];
        this.outQueueWrite = (this.outQueueWrite + 1) % qLen;
        this.outQueueCount++;
      }
    }

    // Shift OLA buffer left by hop and zero tail
    this.olaBuf.copyWithin(0, hop, n);
    this.olaBuf.fill(0, n - hop, n);
  }

  private fftInPlace(re: Float32Array, im: Float32Array): void {
    const n = this.frameSize;
    const cosTable = this.cosTable;
    const sinTable = this.sinTable;

    for (let len = 2; len <= n; len <<= 1) {
      const half = len >> 1;
      const step = n / len;
      for (let i = 0; i < n; i += len) {
        let tw = 0;
        for (let j = 0; j < half; j++) {
          const wr = cosTable[tw];
          const wi = sinTable[tw];
          tw += step;

          const u = i + j;
          const v = u + half;
          const vr = re[v];
          const vi = im[v];

          const tr = wr * vr - wi * vi;
          const ti = wr * vi + wi * vr;

          re[v] = re[u] - tr;
          im[v] = im[u] - ti;
          re[u] += tr;
          im[u] += ti;
        }
      }
    }
  }
}
