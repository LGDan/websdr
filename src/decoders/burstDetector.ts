import type { IqBurstCapture } from './types';

/**
 * Lightweight baseband complex IQ burst energy detector with pre-trigger ring buffer.
 *
 * Watches channel baseband power against a slow noise floor estimate. When energy rises
 * by `thresholdDb`, captures the 60 ms pre-trigger preamble + active burst + 60 ms tail
 * and emits a clean Float32Array IqBurstCapture for the Decoder Web Worker.
 */
export class IqBurstDetector {
  private sampleRateHz = 256_000;
  private bandwidthHz = 125_000;
  private thresholdDb = 7;
  private enabled = false;

  private preBuf = new Float32Array(0);
  private preWrite = 0;
  private preFilled = 0;

  private recording = false;
  private recordedChunks: Float32Array[] = [];
  private recordedSamples = 0;
  private tailRemaining = 0;
  private peakSnrDb = 0;

  private noiseFloorDb = -85;
  private hasNoiseInit = false;

  configure(
    enabled: boolean,
    sampleRateHz: number,
    bandwidthHz: number,
    thresholdDb: number,
  ): void {
    const rateChanged = Math.abs(sampleRateHz - this.sampleRateHz) > 100;
    this.enabled = enabled;
    this.sampleRateHz = Math.max(10_000, sampleRateHz);
    this.bandwidthHz = bandwidthHz;
    this.thresholdDb = Math.max(3, Math.min(24, thresholdDb));

    if (rateChanged || this.preBuf.length === 0) {
      const preSamples = Math.round(this.sampleRateHz * 0.06); // 60 ms pre-trigger
      this.preBuf = new Float32Array(preSamples * 2);
      this.reset();
    } else if (!enabled) {
      this.reset();
    }
  }

  reset(): void {
    this.preWrite = 0;
    this.preFilled = 0;
    this.recording = false;
    this.recordedChunks = [];
    this.recordedSamples = 0;
    this.tailRemaining = 0;
    this.peakSnrDb = 0;
    this.hasNoiseInit = false;
  }

  /**
   * Feeds decimated channel baseband IQ. Returns a completed IqBurstCapture when a burst ends.
   */
  feed(
    iq: Float32Array,
    numComplexSamples: number,
    centerFreqHz: number,
    channelFreqHz: number,
  ): IqBurstCapture | null {
    if (!this.enabled || numComplexSamples <= 0) return null;

    // Measure chunk average power in dBFS
    let powerSum = 0;
    for (let i = 0; i < numComplexSamples; i++) {
      const re = iq[i * 2];
      const im = iq[i * 2 + 1];
      powerSum += re * re + im * im;
    }
    const powerDb = 10 * Math.log10(powerSum / numComplexSamples + 1e-14);

    if (!this.hasNoiseInit) {
      this.noiseFloorDb = powerDb;
      this.hasNoiseInit = true;
    } else if (!this.recording) {
      if (powerDb < this.noiseFloorDb) {
        this.noiseFloorDb = 0.85 * this.noiseFloorDb + 0.15 * powerDb;
      } else if (powerDb < this.noiseFloorDb + this.thresholdDb * 0.6) {
        this.noiseFloorDb = 0.992 * this.noiseFloorDb + 0.008 * powerDb;
      }
    }

    const snrDb = powerDb - this.noiseFloorDb;
    const preCapacity = this.preBuf.length >> 1;
    const maxBurstSamples = Math.round(this.sampleRateHz * 2.8);
    const minBurstSamples = Math.round(this.sampleRateHz * 0.018);
    const tailSamples = Math.round(this.sampleRateHz * 0.06);

    if (!this.recording) {
      if (snrDb >= this.thresholdDb) {
        // Trigger! Snapshot pre-trigger ring buffer first so preamble start isn't lost
        this.recording = true;
        this.recordedChunks = [];
        this.recordedSamples = 0;
        this.tailRemaining = tailSamples;
        this.peakSnrDb = snrDb;

        if (this.preFilled > 0) {
          const preSlice = this.drainPreBuffer();
          this.recordedChunks.push(preSlice);
          this.recordedSamples += preSlice.length >> 1;
        }
        const chunkCopy = iq.slice(0, numComplexSamples * 2);
        this.recordedChunks.push(chunkCopy);
        this.recordedSamples += numComplexSamples;
      } else {
        // Push into pre-trigger circular ring buffer
        for (let i = 0; i < numComplexSamples; i++) {
          this.preBuf[this.preWrite * 2] = iq[i * 2];
          this.preBuf[this.preWrite * 2 + 1] = iq[i * 2 + 1];
          this.preWrite++;
          if (this.preWrite >= preCapacity) this.preWrite = 0;
        }
        this.preFilled = Math.min(preCapacity, this.preFilled + numComplexSamples);
      }
      return null;
    }

    // Currently recording active burst
    const chunkCopy = iq.slice(0, numComplexSamples * 2);
    this.recordedChunks.push(chunkCopy);
    this.recordedSamples += numComplexSamples;
    if (snrDb > this.peakSnrDb) this.peakSnrDb = snrDb;

    if (snrDb >= Math.max(2.5, this.thresholdDb - 3.0)) {
      this.tailRemaining = tailSamples;
    } else {
      this.tailRemaining -= numComplexSamples;
    }

    if (this.tailRemaining <= 0 || this.recordedSamples >= maxBurstSamples) {
      const total = this.recordedSamples;
      const merged = new Float32Array(total * 2);
      let offset = 0;
      for (const c of this.recordedChunks) {
        merged.set(c, offset);
        offset += c.length;
      }

      const peakSnr = this.peakSnrDb;
      this.recording = false;
      this.recordedChunks = [];
      this.recordedSamples = 0;
      this.preFilled = 0;
      this.preWrite = 0;

      if (total < minBurstSamples) {
        return null;
      }

      return {
        id: `burst-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        timestampMs: Date.now(),
        centerFreqHz,
        channelFreqHz,
        sampleRateHz: this.sampleRateHz,
        bandwidthHz: this.bandwidthHz,
        peakSnrDb: Number(peakSnr.toFixed(1)),
        iq: merged,
      };
    }

    return null;
  }

  private drainPreBuffer(): Float32Array {
    const cap = this.preBuf.length >> 1;
    const count = this.preFilled;
    const out = new Float32Array(count * 2);
    const start = (this.preWrite - count + cap) % cap;
    for (let i = 0; i < count; i++) {
      const idx = (start + i) % cap;
      out[i * 2] = this.preBuf[idx * 2];
      out[i * 2 + 1] = this.preBuf[idx * 2 + 1];
    }
    return out;
  }
}
