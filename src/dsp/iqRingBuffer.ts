/**
 * Fixed-allocation rolling circular buffer for raw interleaved uint8 RTL-SDR I/Q samples.
 *
 * Used by the DSP Worker's in-worker Auto-Monitor to implement a zero-loss "time-machine"
 * pre-trigger rewind: when a new transmission triggers a VFO jump, the last ~150 ms of raw
 * wideband IQ are replayed through the newly tuned VFO channelizer and active decoders so
 * even 5–30 ms bursts (TPMS, ISM, VDL2, short APRS/LoRa) are decoded from sample 0.
 */
export class PreTriggerIqRingBuffer {
  private buf: Uint8Array;
  private writePos = 0;
  private filled = 0;
  private sampleRateHz: number;
  private readonly maxDurationMs: number;

  constructor(sampleRateHz = 2_048_000, maxDurationMs = 160) {
    this.maxDurationMs = Math.max(40, Math.min(400, maxDurationMs));
    this.sampleRateHz = Math.max(64_000, sampleRateHz);
    this.buf = new Uint8Array(this.computeCapacityBytes(this.sampleRateHz));
  }

  private computeCapacityBytes(sampleRateHz: number): number {
    // 2 bytes (I, Q) per complex sample, capped at 1.2 MB to keep memory footprint tiny
    const raw = Math.ceil((sampleRateHz * this.maxDurationMs) / 1000) * 2;
    const clamped = Math.max(4096, Math.min(1_200_000, raw));
    return clamped & ~1; // Always even (aligned to complex IQ pairs)
  }

  public configure(sampleRateHz: number): void {
    const safeRate = Math.max(64_000, sampleRateHz);
    if (Math.abs(safeRate - this.sampleRateHz) < 1) return;
    this.sampleRateHz = safeRate;
    this.buf = new Uint8Array(this.computeCapacityBytes(safeRate));
    this.clear();
  }

  public clear(): void {
    this.writePos = 0;
    this.filled = 0;
  }

  public get bufferedMs(): number {
    if (this.sampleRateHz <= 0) return 0;
    return ((this.filled >>> 1) / this.sampleRateHz) * 1000;
  }

  /** Appends one raw uint8 interleaved I/Q chunk into the circular ring (zero allocations). */
  public push(rawU8Iq: Uint8Array): void {
    const len = rawU8Iq.byteLength & ~1;
    if (len === 0) return;
    const cap = this.buf.byteLength;

    if (len >= cap) {
      // Chunk larger than entire ring -> keep the newest `cap` bytes
      this.buf.set(rawU8Iq.subarray(len - cap, len), 0);
      this.writePos = 0;
      this.filled = cap;
      return;
    }

    const firstPart = Math.min(len, cap - this.writePos);
    this.buf.set(rawU8Iq.subarray(0, firstPart), this.writePos);
    const rem = len - firstPart;
    if (rem > 0) {
      this.buf.set(rawU8Iq.subarray(firstPart, len), 0);
    }
    this.writePos = (this.writePos + len) % cap;
    this.filled = Math.min(cap, this.filled + len);
  }

  /**
   * Copies up to the latest `durationMs` of buffered raw IQ into a contiguous `Uint8Array`
   * ordered oldest -> newest (ready to replay straight into the newly tuned VFO decoders).
   */
  public extractLatest(durationMs = this.maxDurationMs): Uint8Array {
    if (this.filled === 0) return new Uint8Array(0);
    const wantBytes =
      Math.min(this.filled, Math.ceil((this.sampleRateHz * durationMs) / 1000) * 2) & ~1;
    if (wantBytes <= 0) return new Uint8Array(0);

    const cap = this.buf.byteLength;
    const out = new Uint8Array(wantBytes);
    const startPos = (this.writePos - wantBytes + cap) % cap;
    const firstPart = Math.min(wantBytes, cap - startPos);
    out.set(this.buf.subarray(startPos, startPos + firstPart), 0);
    const rem = wantBytes - firstPart;
    if (rem > 0) {
      out.set(this.buf.subarray(0, rem), firstPart);
    }
    return out;
  }
}
