/**
 * 60-second circular tape buffer for Radio DJ mode.
 *
 * Stores raw 48 kHz Float32 PCM alongside a 50 Hz 3-band spectral envelope pyramid
 * (Low / Mid / High) for 60 fps Rekordbox-style RGB waveform rendering and fast
 * 20-second lookahead beat/BPM analysis.
 */

export const DJ_TAPE_SECONDS = 60;
export const DJ_LOOKAHEAD_SECONDS = 20;
export const DJ_GRAB_TAIL_SECONDS = DJ_TAPE_SECONDS - DJ_LOOKAHEAD_SECONDS; // 40s
export const DJ_ENVELOPE_HZ = 50; // 20 ms per visual & onset bin

export interface DjFreqStamp {
  samplePos: number;
  freqHz: number;
  mode: string;
}

export interface DjEnvelopeBin {
  peak: number;
  low: number;
  mid: number;
  high: number;
}

export class DjTapeRingBuffer {
  readonly sampleRate: number;
  readonly capacitySamples: number;
  readonly lookaheadSamples: number;
  readonly envelopeRateHz: number;
  readonly samplesPerBin: number;
  readonly capacityBins: number;

  private readonly pcm: Float32Array;
  private readonly envPeak: Float32Array;
  private readonly envLow: Float32Array;
  private readonly envMid: Float32Array;
  private readonly envHigh: Float32Array;

  private totalWritten = 0;
  private totalBinsWritten = 0;
  private binAccumCount = 0;
  private binMaxAbs = 0;
  private binSumLowSq = 0;
  private binSumMidSq = 0;
  private binSumHighSq = 0;

  // Lightweight 2-pole cascaded LP (~220 Hz bass/kick) + 1-pole HP (~3200 Hz highs)
  private lp1State = 0;
  private lp2State = 0;
  private hpLpState = 0;
  private readonly lpAlpha: number;
  private readonly hpAlpha: number;

  private frozen = false;
  private stamps: DjFreqStamp[] = [];
  private lastStampFreqHz = -1;
  private lastStampMode = '';

  constructor(sampleRate = 48_000, durationSec = DJ_TAPE_SECONDS) {
    this.sampleRate = Math.max(8_000, Math.round(sampleRate));
    this.capacitySamples = this.sampleRate * durationSec;
    this.lookaheadSamples = this.sampleRate * DJ_LOOKAHEAD_SECONDS;
    this.envelopeRateHz = DJ_ENVELOPE_HZ;
    this.samplesPerBin = Math.max(1, Math.round(this.sampleRate / this.envelopeRateHz));
    this.capacityBins = Math.ceil(this.capacitySamples / this.samplesPerBin);

    this.pcm = new Float32Array(this.capacitySamples);
    this.envPeak = new Float32Array(this.capacityBins);
    this.envLow = new Float32Array(this.capacityBins);
    this.envMid = new Float32Array(this.capacityBins);
    this.envHigh = new Float32Array(this.capacityBins);

    this.lpAlpha = 1 - Math.exp((-2 * Math.PI * 220) / this.sampleRate);
    this.hpAlpha = 1 - Math.exp((-2 * Math.PI * 3200) / this.sampleRate);
  }

  get totalSamplesWritten(): number {
    return this.totalWritten;
  }

  get oldestSampleAbs(): number {
    return Math.max(0, this.totalWritten - this.capacitySamples);
  }

  get bufferedSeconds(): number {
    return Math.min(this.capacitySamples, this.totalWritten) / this.sampleRate;
  }

  get lookaheadReadyRatio(): number {
    return Math.min(1, this.totalWritten / this.lookaheadSamples);
  }

  get isFrozen(): boolean {
    return this.frozen;
  }

  setFrozen(freeze: boolean): void {
    this.frozen = freeze;
  }

  get totalEnvelopeBins(): number {
    return this.totalBinsWritten;
  }

  get freqStamps(): readonly DjFreqStamp[] {
    return this.stamps;
  }

  reset(): void {
    this.pcm.fill(0);
    this.envPeak.fill(0);
    this.envLow.fill(0);
    this.envMid.fill(0);
    this.envHigh.fill(0);
    this.totalWritten = 0;
    this.totalBinsWritten = 0;
    this.binAccumCount = 0;
    this.binMaxAbs = 0;
    this.binSumLowSq = 0;
    this.binSumMidSq = 0;
    this.binSumHighSq = 0;
    this.lp1State = 0;
    this.lp2State = 0;
    this.hpLpState = 0;
    this.stamps = [];
    this.lastStampFreqHz = -1;
    this.lastStampMode = '';
    this.frozen = false;
  }

  /** Appends live demodulated mono PCM samples into the 60s tape (no-op when frozen). */
  push(samples: Float32Array, freqHz: number, mode: string): void {
    if (this.frozen || samples.length === 0) return;

    if (
      Math.abs(freqHz - this.lastStampFreqHz) > 1_500 ||
      mode !== this.lastStampMode
    ) {
      this.lastStampFreqHz = freqHz;
      this.lastStampMode = mode;
      this.stamps.push({
        samplePos: this.totalWritten,
        freqHz,
        mode,
      });
    }

    const cap = this.capacitySamples;
    const pcm = this.pcm;
    const lpA = this.lpAlpha;
    const hpA = this.hpAlpha;
    let lp1 = this.lp1State;
    let lp2 = this.lp2State;
    let hpLp = this.hpLpState;

    let writeIdx = this.totalWritten % cap;
    let accum = this.binAccumCount;
    let maxAbs = this.binMaxAbs;
    let sumLow = this.binSumLowSq;
    let sumMid = this.binSumMidSq;
    let sumHigh = this.binSumHighSq;
    const spb = this.samplesPerBin;

    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      pcm[writeIdx] = s;
      writeIdx++;
      if (writeIdx >= cap) writeIdx = 0;

      // 3-band split: 12 dB/oct bass LP isolates kicks cleanly even on compressed FM radio
      lp1 += lpA * (s - lp1);
      lp2 += lpA * (lp1 - lp2);
      hpLp += hpA * (s - hpLp);
      const low = lp2;
      const high = s - hpLp;
      const mid = hpLp - lp2;

      const abs = s < 0 ? -s : s;
      if (abs > maxAbs) maxAbs = abs;
      sumLow += low * low;
      sumMid += mid * mid;
      sumHigh += high * high;

      accum++;
      if (accum >= spb) {
        const inv = 1 / accum;
        const binSlot = this.totalBinsWritten % this.capacityBins;
        this.envPeak[binSlot] = Math.min(1, maxAbs);
        this.envLow[binSlot] = Math.sqrt(sumLow * inv);
        this.envMid[binSlot] = Math.sqrt(sumMid * inv);
        this.envHigh[binSlot] = Math.sqrt(sumHigh * inv);
        this.totalBinsWritten++;
        accum = 0;
        maxAbs = 0;
        sumLow = 0;
        sumMid = 0;
        sumHigh = 0;
      }
    }

    this.totalWritten += samples.length;
    this.lp1State = lp1;
    this.lp2State = lp2;
    this.hpLpState = hpLp;
    this.binAccumCount = accum;
    this.binMaxAbs = maxAbs;
    this.binSumLowSq = sumLow;
    this.binSumMidSq = sumMid;
    this.binSumHighSq = sumHigh;

    // Prune expired frequency stamps
    const oldest = this.oldestSampleAbs;
    if (this.stamps.length > 2) {
      let drop = 0;
      while (drop < this.stamps.length - 1 && this.stamps[drop + 1].samplePos < oldest) {
        drop++;
      }
      if (drop > 0) this.stamps.splice(0, drop);
    }
  }

  /** Reads a contiguous mono slice [startSampleAbs, endSampleAbs) clamped to valid buffer bounds. */
  extractSlice(startSampleAbs: number, endSampleAbs: number): Float32Array {
    const oldest = this.oldestSampleAbs;
    const newest = this.totalWritten;
    const s0 = Math.max(oldest, Math.min(newest, Math.floor(startSampleAbs)));
    const s1 = Math.max(s0, Math.min(newest, Math.floor(endSampleAbs)));
    const len = s1 - s0;
    if (len <= 0) return new Float32Array(0);

    const out = new Float32Array(len);
    const cap = this.capacitySamples;
    const startIdx = s0 % cap;
    const firstPart = Math.min(len, cap - startIdx);
    out.set(this.pcm.subarray(startIdx, startIdx + firstPart), 0);
    if (firstPart < len) {
      out.set(this.pcm.subarray(0, len - firstPart), firstPart);
    }
    return out;
  }

  /** Reads `count` samples starting at `startSampleAbs`, zero-filling any out-of-range edges. */
  readChunkZeroPadded(startSampleAbs: number, count: number): Float32Array {
    const out = new Float32Array(count);
    const oldest = this.oldestSampleAbs;
    const newest = this.totalWritten;
    const s0 = Math.floor(startSampleAbs);
    const s1 = s0 + count;
    const validStart = Math.max(oldest, s0);
    const validEnd = Math.min(newest, s1);
    if (validEnd <= validStart) return out;

    const dstOffset = validStart - s0;
    const validLen = validEnd - validStart;
    const cap = this.capacitySamples;
    const ringStart = validStart % cap;
    const firstPart = Math.min(validLen, cap - ringStart);
    out.set(this.pcm.subarray(ringStart, ringStart + firstPart), dstOffset);
    if (firstPart < validLen) {
      out.set(this.pcm.subarray(0, validLen - firstPart), dstOffset + firstPart);
    }
    return out;
  }

  /** Returns the envelope bin at absolute bin index `binAbs` (or zeros if out of range). */
  getEnvelopeBin(binAbs: number, out?: DjEnvelopeBin): DjEnvelopeBin {
    const oldestBin = Math.max(0, this.totalBinsWritten - this.capacityBins);
    const res = out ?? { peak: 0, low: 0, mid: 0, high: 0 };
    if (binAbs < oldestBin || binAbs >= this.totalBinsWritten) {
      res.peak = 0;
      res.low = 0;
      res.mid = 0;
      res.high = 0;
      return res;
    }
    const idx = binAbs % this.capacityBins;
    res.peak = this.envPeak[idx];
    res.low = this.envLow[idx];
    res.mid = this.envMid[idx];
    res.high = this.envHigh[idx];
    return res;
  }

  /** Extracts contiguous low/mid/high envelope arrays for `[startBinAbs, startBinAbs + count)`. */
  extractEnvelopeWindow(
    startBinAbs: number,
    count: number,
  ): { low: Float32Array; mid: Float32Array; high: Float32Array; peak: Float32Array } {
    const low = new Float32Array(count);
    const mid = new Float32Array(count);
    const high = new Float32Array(count);
    const peak = new Float32Array(count);
    const oldestBin = Math.max(0, this.totalBinsWritten - this.capacityBins);
    const newestBin = this.totalBinsWritten;
    const cap = this.capacityBins;

    for (let i = 0; i < count; i++) {
      const b = startBinAbs + i;
      if (b < oldestBin || b >= newestBin) continue;
      const idx = b % cap;
      low[i] = this.envLow[idx];
      mid[i] = this.envMid[idx];
      high[i] = this.envHigh[idx];
      peak[i] = this.envPeak[idx];
    }
    return { low, mid, high, peak };
  }

  /** Finds the frequency/mode active at a given absolute sample position. */
  getStationAt(samplePos: number): { freqHz: number; mode: string } | null {
    if (this.stamps.length === 0) return null;
    let found = this.stamps[0];
    for (let i = 0; i < this.stamps.length; i++) {
      if (this.stamps[i].samplePos <= samplePos) found = this.stamps[i];
      else break;
    }
    return { freqHz: found.freqHz, mode: found.mode };
  }
}
