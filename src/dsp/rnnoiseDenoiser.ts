/**
 * Minimal interface matching @shiguredo/rnnoise-wasm's DenoiseState.
 * Allows dependency injection in unit tests while lazy-loading WASM in the DSP worker.
 */
export interface RnnoiseStateLike {
  readonly frameSize: number;
  processFrame(frame: Float32Array): number;
  destroy(): void;
}

const PCM16_SCALE = 32767;
const INV_PCM16_SCALE = 1 / PCM16_SCALE;

/**
 * Real-time 48 kHz RNNoise neural speech denoiser wrapper.
 *
 * Handles:
 *  - Arbitrary input chunk sizes buffered into RNNoise's exact 480-sample (10 ms) frames
 *  - Float32 [-1, +1] <-> 16-bit PCM [-32767, +32767] scaling required by RNNoise
 *  - Wet / Dry blending aligned to RNNoise's 1-frame (10 ms) internal STFT overlap delay
 *  - Smoothed Voice Activity Detection (VAD) probability (0..1)
 */
export class RnnoiseDenoiser {
  private state: RnnoiseStateLike | null = null;
  private frameSize = 480;
  private inBuf = new Float32Array(480);
  private inFill = 0;
  private workFrame = new Float32Array(480);
  private prevDryFrame = new Float32Array(480);
  private outQueue = new Float32Array(16384);
  private outRead = 0;
  private outWrite = 0;
  private outCount = 0;

  private enabled = false;
  private wetMix = 0.9;
  private smoothedVad = 0;

  get isReady(): boolean {
    return this.state !== null;
  }

  get voiceActivity(): number {
    return this.enabled && this.state !== null ? this.smoothedVad : 0;
  }

  attachState(state: RnnoiseStateLike): void {
    this.disposeState();
    this.state = state;
    this.frameSize = state.frameSize;
    this.inBuf = new Float32Array(this.frameSize);
    this.workFrame = new Float32Array(this.frameSize);
    this.prevDryFrame = new Float32Array(this.frameSize);
    this.reset();
  }

  configure(enabled: boolean, wetMix: number): void {
    const wasEnabled = this.enabled;
    this.enabled = enabled;
    this.wetMix = Math.max(0, Math.min(1, wetMix));
    if (enabled && !wasEnabled) {
      this.reset();
    }
    if (!enabled) {
      this.smoothedVad = 0;
    }
  }

  reset(): void {
    this.inBuf.fill(0);
    this.inFill = 0;
    this.prevDryFrame.fill(0);
    this.outRead = 0;
    this.outWrite = 0;
    this.outCount = 0;
    this.smoothedVad = 0;
  }

  disposeState(): void {
    if (this.state) {
      try {
        this.state.destroy();
      } catch {
        // Ignore teardown errors
      }
      this.state = null;
    }
  }

  processInPlace(samples: Float32Array, count: number): void {
    if (!this.enabled || !this.state || this.wetMix <= 0.001) {
      return;
    }

    const frameSize = this.frameSize;
    const wet = this.wetMix;
    const dry = 1 - wet;
    const qLen = this.outQueue.length;

    for (let i = 0; i < count; i++) {
      this.inBuf[this.inFill++] = samples[i];

      if (this.inFill === frameSize) {
        // Scale normalized [-1, 1] -> 16-bit PCM [-32767, +32767] for RNNoise
        for (let k = 0; k < frameSize; k++) {
          const clamped = Math.max(-1, Math.min(1, this.inBuf[k]));
          this.workFrame[k] = clamped * PCM16_SCALE;
        }

        const frameVad = this.state.processFrame(this.workFrame);
        this.smoothedVad = 0.65 * this.smoothedVad + 0.35 * Math.max(0, Math.min(1, frameVad));

        // Convert back to [-1, 1] and blend with 1-frame-aligned dry audio
        for (let k = 0; k < frameSize; k++) {
          const wetSample = this.workFrame[k] * INV_PCM16_SCALE;
          const mixed = wet * wetSample + dry * this.prevDryFrame[k];
          if (this.outCount < qLen) {
            this.outQueue[this.outWrite] = mixed;
            this.outWrite = (this.outWrite + 1) % qLen;
            this.outCount++;
          }
        }

        this.prevDryFrame.set(this.inBuf);
        this.inFill = 0;
      }

      if (this.outCount > 0) {
        samples[i] = this.outQueue[this.outRead];
        this.outRead = (this.outRead + 1) % qLen;
        this.outCount--;
      } else {
        // Initial 10 ms priming latency
        samples[i] = 0;
      }
    }
  }
}
