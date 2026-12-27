/**
 * Pure-TypeScript SSTV Demodulator & Synthesizer.
 *
 * Uses a linear-phase analytic baseband FM discriminator centered at 1750 Hz
 * for sample-accurate instantaneous frequency measurement (1100–2300 Hz),
 * automatic 8-bit VIS header detection with even-parity check, per-line sync
 * edge PLL tracking (automatic slant stabilization), and RGBA scanline rendering.
 */

import {
  SSTV_MODES,
  encodeVis8,
  lookupSstvModeByVis,
  type SstvModeId,
  type SstvModeSpec,
} from './sstvModes';

export interface SstvRowEvent {
  imageId: string;
  timestampMs: number;
  freqHz: number;
  modeId: SstvModeId;
  modeName: string;
  width: number;
  height: number;
  /** Starting image row index (0..height-1). */
  rowIndex: number;
  /** Number of rows contained in `rgba` (1 for Martin/Scottie/Robot, 2 for PD). */
  rowCount: 1 | 2;
  /** Packed RGBA bytes (`width * rowCount * 4`). */
  rgba: Uint8ClampedArray;
  /** True when the final row of the image has been decoded. */
  complete: boolean;
}

export interface SstvStatusSnapshot {
  state: 'idle' | 'vis' | 'receiving';
  modeId: SstvModeId | null;
  modeName: string | null;
  lineIndex: number;
  totalLines: number;
  width: number;
  height: number;
  toneHz: number;
  signalPresent: boolean;
  imagesDecoded: number;
}

function clampByte(v: number): number {
  if (v <= 0) return 0;
  if (v >= 255) return 255;
  return Math.round(v);
}

function freqToByte(freqHz: number): number {
  return clampByte(((freqHz - 1500) / 800) * 255);
}

function yCrCbToRgba(
  y: number,
  cr: number,
  cb: number,
  out: Uint8ClampedArray,
  off: number,
): void {
  const dr = cr - 128;
  const db = cb - 128;
  out[off] = clampByte(y + 1.402 * dr);
  out[off + 1] = clampByte(y - 0.344136 * db - 0.714136 * dr);
  out[off + 2] = clampByte(y + 1.772 * db);
  out[off + 3] = 255;
}

/**
 * Analytic FM discriminator centered at 1750 Hz with linear-phase Hann-windowed FIR LPF.
 * Produces instantaneous frequency (Hz) and envelope amplitude per audio sample.
 */
class AnalyticToneDiscriminator {
  private readonly taps: Float32Array;
  private readonly numTaps: number;
  private readonly bufRe: Float32Array;
  private readonly bufIm: Float32Array;
  private bufIdx = 0;
  private ncoPhase = 0;
  private readonly ncoStep: number;
  private prevRe = 1;
  private prevIm = 0;
  private readonly fmScale: number;

  constructor(sampleRateHz: number) {
    // Choose odd tap count giving ~2 ms total length (1 ms group delay)
    let n = Math.max(15, Math.round(sampleRateHz * 0.0021));
    if ((n & 1) === 0) n++;
    this.numTaps = n;
    this.taps = new Float32Array(n);
    const half = (n - 1) / 2;
    const fc = 950 / sampleRateHz; // pass 1750 ± 950 Hz (800..2700 Hz), reject -1750 Hz image
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const x = i - half;
      const sinc = x === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * x) / (Math.PI * x);
      const win = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
      this.taps[i] = sinc * win;
      sum += this.taps[i];
    }
    for (let i = 0; i < n; i++) this.taps[i] /= sum;

    this.bufRe = new Float32Array(n);
    this.bufIm = new Float32Array(n);
    this.ncoStep = (2 * Math.PI * 1750) / sampleRateHz;
    this.fmScale = sampleRateHz / (2 * Math.PI);
  }

  reset(): void {
    this.bufRe.fill(0);
    this.bufIm.fill(0);
    this.bufIdx = 0;
    this.ncoPhase = 0;
    this.prevRe = 1;
    this.prevIm = 0;
  }

  /** Returns instantaneous frequency in Hz and updates `outMag[0]` with analytic envelope. */
  processSample(x: number, outMag: Float32Array): number {
    const c = Math.cos(this.ncoPhase);
    const s = Math.sin(this.ncoPhase);
    this.ncoPhase += this.ncoStep;
    if (this.ncoPhase >= 2 * Math.PI) this.ncoPhase -= 2 * Math.PI;

    // Mix down by 1750 Hz: x * exp(-j*phase)
    this.bufRe[this.bufIdx] = x * c;
    this.bufIm[this.bufIdx] = -x * s;

    let re = 0;
    let im = 0;
    let idx = this.bufIdx;
    const n = this.numTaps;
    const taps = this.taps;
    for (let k = 0; k < n; k++) {
      const h = taps[k];
      re += this.bufRe[idx] * h;
      im += this.bufIm[idx] * h;
      idx--;
      if (idx < 0) idx = n - 1;
    }

    this.bufIdx++;
    if (this.bufIdx >= n) this.bufIdx = 0;

    // Conjugate multiply z[n] * conj(z[n-1])
    const dot = re * this.prevRe + im * this.prevIm;
    const cross = im * this.prevRe - re * this.prevIm;
    this.prevRe = re;
    this.prevIm = im;

    const mag = Math.hypot(re, im);
    outMag[0] = mag;

    const deltaHz = this.fmScale * Math.atan2(cross, dot);
    const f = 1750 + deltaHz;
    return f < 700 ? 700 : f > 2800 ? 2800 : f;
  }
}

export class SstvDecoder {
  private sampleRateHz: number;
  private samplesPerMs: number;
  private disc: AnalyticToneDiscriminator;
  private readonly magScratch = new Float32Array(1);

  // Absolute sample counter & circular history of instantaneous frequency
  private sampleIndex = 0;
  private readonly histSize: number;
  private readonly freqHist: Float32Array;
  private readonly envHist: Float32Array;
  private smoothedEnv = 0;
  private smoothedToneHz = 1500;

  // VIS detection state
  private visState: 'search' | 'leader' | 'collect_vis' = 'search';
  private leaderCount = 0;
  private breakCount = 0;
  private transCount = 0;
  private startEdgeSample = 0;
  private startEdgeLatched = false;

  // Active image reception state
  private rxActive = false;
  private rxMode: SstvModeSpec | null = null;
  private rxImageId = '';
  private rxFreqHz = 0;
  private rxScanLine = 0;
  private rxLineStartSample = 0;
  private slantMsPerLine = 0;
  private autoSyncEnabled = true;
  private imagesDecoded = 0;

  // Robot 36 chroma pairing buffers (even line = Cr, odd line = Cb)
  private robot36PrevCr: Uint8Array | null = null;
  private robot36LastCb: Uint8Array | null = null;

  constructor(sampleRateHz = 12_000) {
    this.sampleRateHz = sampleRateHz;
    this.samplesPerMs = sampleRateHz / 1000;
    this.disc = new AnalyticToneDiscriminator(sampleRateHz);
    // Keep 2.0 seconds of instantaneous frequency history (~24k samples at 12 kHz)
    this.histSize = Math.max(16384, Math.ceil(sampleRateHz * 2.0));
    this.freqHist = new Float32Array(this.histSize);
    this.envHist = new Float32Array(this.histSize);
  }

  configure(options: {
    sampleRateHz?: number;
    slantMsPerLine?: number;
    autoSync?: boolean;
  }): void {
    if (
      options.sampleRateHz !== undefined &&
      Math.abs(options.sampleRateHz - this.sampleRateHz) > 1
    ) {
      this.sampleRateHz = options.sampleRateHz;
      this.samplesPerMs = this.sampleRateHz / 1000;
      this.disc = new AnalyticToneDiscriminator(this.sampleRateHz);
      this.reset();
    }
    if (options.slantMsPerLine !== undefined) {
      this.slantMsPerLine = Math.max(-5, Math.min(5, options.slantMsPerLine));
    }
    if (options.autoSync !== undefined) {
      this.autoSyncEnabled = options.autoSync;
    }
  }

  reset(): void {
    this.disc.reset();
    this.sampleIndex = 0;
    this.freqHist.fill(1500);
    this.envHist.fill(0);
    this.smoothedEnv = 0;
    this.smoothedToneHz = 1500;
    this.visState = 'search';
    this.leaderCount = 0;
    this.breakCount = 0;
    this.transCount = 0;
    this.startEdgeSample = 0;
    this.startEdgeLatched = false;
    this.rxActive = false;
    this.rxMode = null;
    this.rxScanLine = 0;
    this.robot36PrevCr = null;
    this.robot36LastCb = null;
  }

  /** Manually starts capturing a frame immediately in the chosen mode (mid-transmission fallback). */
  forceStart(modeId: SstvModeId, freqHz: number): void {
    const mode = SSTV_MODES[modeId];
    if (!mode) return;
    this.beginImage(mode, this.sampleIndex, freqHz);
  }

  stopCurrent(): void {
    this.rxActive = false;
    this.rxMode = null;
    this.rxScanLine = 0;
    this.visState = 'search';
    this.leaderCount = 0;
  }

  getStatus(): SstvStatusSnapshot {
    return {
      state: this.rxActive ? 'receiving' : this.visState === 'collect_vis' ? 'vis' : 'idle',
      modeId: this.rxMode?.id ?? null,
      modeName: this.rxMode?.name ?? null,
      lineIndex: this.rxMode ? this.rxScanLine * this.rxMode.rowsPerScanLine : 0,
      totalLines: this.rxMode?.height ?? 0,
      width: this.rxMode?.width ?? 0,
      height: this.rxMode?.height ?? 0,
      toneHz: Math.round(this.smoothedToneHz),
      signalPresent: this.smoothedEnv > 0.008,
      imagesDecoded: this.imagesDecoded,
    };
  }

  private beginImage(mode: SstvModeSpec, line0StartSample: number, freqHz: number): void {
    this.rxActive = true;
    this.rxMode = mode;
    this.rxFreqHz = freqHz;
    this.rxScanLine = 0;
    this.rxLineStartSample = line0StartSample + mode.initialSyncMs * this.samplesPerMs;
    this.rxImageId = `sstv-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    this.robot36PrevCr = null;
    this.robot36LastCb = null;
    this.visState = 'search';
    this.leaderCount = 0;
    this.breakCount = 0;
    this.transCount = 0;
  }

  private getFreqAt(absSample: number): number {
    const idx = ((absSample % this.histSize) + this.histSize) % this.histSize;
    return this.freqHist[idx];
  }

  private meanFreq(startSample: number, endSample: number): number {
    const s0 = Math.floor(startSample);
    const s1 = Math.max(s0 + 1, Math.ceil(endSample));
    let sum = 0;
    let count = 0;
    for (let s = s0; s < s1; s++) {
      sum += this.getFreqAt(s);
      count++;
    }
    return count > 0 ? sum / count : 1500;
  }

  /**
   * Feeds a chunk of mono real audio samples (`sampleRateHz`) and returns any completed scanline rows.
   */
  processAudio(samples: Float32Array, freqHz: number): SstvRowEvent[] {
    const out: SstvRowEvent[] = [];
    const spms = this.samplesPerMs;
    const minLeaderSamples = Math.round(115 * spms);
    const maxTransSamples = Math.round(4 * spms);
    const startConfirmSamples = Math.round(19 * spms);
    const visTotalSamples = Math.round(298 * spms); // 30 start + 240 data + 28 stop

    for (let i = 0; i < samples.length; i++) {
      const f = this.disc.processSample(samples[i], this.magScratch);
      const env = this.magScratch[0];
      const idx = this.sampleIndex % this.histSize;
      this.freqHist[idx] = f;
      this.envHist[idx] = env;

      this.smoothedEnv = 0.992 * this.smoothedEnv + 0.008 * env;
      this.smoothedToneHz = 0.96 * this.smoothedToneHz + 0.04 * f;

      // 1. VIS Header Detector (active while idle so it catches new transmissions cleanly)
      if (!this.rxActive) {
        const is1900 = Math.abs(f - 1900) <= 85 && env > 0.004;
        const is1200 = Math.abs(f - 1200) <= 95 && env > 0.004;

        if (this.visState === 'search') {
          if (is1900) {
            this.leaderCount++;
            if (this.leaderCount >= minLeaderSamples) {
              this.visState = 'leader';
              this.breakCount = 0;
            }
          } else {
            this.leaderCount = Math.max(0, this.leaderCount - 3);
          }
        } else if (this.visState === 'leader') {
          if (is1900) {
            this.leaderCount++;
            this.breakCount = 0;
            this.transCount = 0;
            this.startEdgeLatched = false;
          } else if (is1200) {
            if (!this.startEdgeLatched) {
              this.startEdgeSample = this.sampleIndex;
              this.startEdgeLatched = true;
            }
            this.breakCount++;
            this.transCount = 0;
            if (this.breakCount >= startConfirmSamples) {
              // Sustained >= 19 ms at 1200 Hz -> this is the 30 ms VIS Start bit!
              this.visState = 'collect_vis';
            }
          } else if (env > 0.004 && f >= 1050 && f <= 2050 && this.transCount < maxTransSamples) {
            // Brief FIR transition ramp between 1900 Hz and 1200 Hz (~1 ms)
            if (!this.startEdgeLatched && f < 1550) {
              this.startEdgeSample = this.sampleIndex;
              this.startEdgeLatched = true;
            }
            this.transCount++;
          } else {
            // Lost leader
            this.visState = 'search';
            this.leaderCount = 0;
            this.breakCount = 0;
            this.transCount = 0;
            this.startEdgeLatched = false;
          }
        } else if (this.visState === 'collect_vis') {
          if (this.sampleIndex - this.startEdgeSample >= visTotalSamples) {
            // Decode 8 VIS bits (LSB-first) + verify stop bit & even parity
            let vis8 = 0;
            let bitConfidenceOk = true;
            for (let b = 0; b < 8; b++) {
              const bitCenter = this.startEdgeSample + (30 + b * 30 + 15) * spms;
              const avgHz = this.meanFreq(bitCenter - 8 * spms, bitCenter + 8 * spms);
              if (avgHz < 950 || avgHz > 1480) {
                bitConfidenceOk = false;
              }
              // 1100 Hz = 1, 1300 Hz = 0
              const bitVal = avgHz < 1200 ? 1 : 0;
              vis8 |= bitVal << b;
            }

            const stopCenter = this.startEdgeSample + (30 + 240 + 15) * spms;
            const stopHz = this.meanFreq(stopCenter - 7 * spms, stopCenter + 7 * spms);
            const stopOk = Math.abs(stopHz - 1200) <= 105;

            let ones = 0;
            for (let b = 0; b < 7; b++) {
              if ((vis8 >>> b) & 1) ones++;
            }
            const parityOk = ((vis8 >>> 7) & 1) === (ones & 1);
            const mode = bitConfidenceOk && stopOk && parityOk ? lookupSstvModeByVis(vis8 & 0x7f) : null;

            if (mode) {
              const line0Start = this.startEdgeSample + 300 * spms;
              this.beginImage(mode, line0Start, freqHz);
            } else {
              this.visState = 'search';
              this.leaderCount = 0;
              this.breakCount = 0;
              this.transCount = 0;
            }
          }
        }
      }

      // 2. Active Scanline Decoding
      if (this.rxActive && this.rxMode) {
        const mode = this.rxMode;
        const lineSamples = (mode.lineMs + this.slantMsPerLine) * spms;
        // Wait until line + 4 ms lookahead (for next-line sync edge fine-tracking) is buffered
        if (this.sampleIndex >= this.rxLineStartSample + lineSamples + 4 * spms) {
          const rowEv = this.decodeCurrentScanLine(mode);
          if (rowEv) out.push(rowEv);

          this.rxScanLine++;
          if (this.rxScanLine >= mode.scanLines) {
            this.imagesDecoded++;
            this.rxActive = false;
            this.rxMode = null;
            this.visState = 'search';
            this.leaderCount = 0;
          } else {
            let nextStart = this.rxLineStartSample + lineSamples;
            if (this.autoSyncEnabled) {
              const nudge = this.measureSyncNudgeSamples(mode, nextStart);
              nextStart += nudge;
            }
            this.rxLineStartSample = nextStart;
          }
        }
      }

      this.sampleIndex++;
    }

    return out;
  }

  /**
   * Fine-tracks the 1200 Hz horizontal sync falling edge within ±2.5 ms of expected line start
   * so slight sample-clock / transmitter crystal drift does not slant the image.
   */
  private measureSyncNudgeSamples(mode: SstvModeSpec, expectedNextStart: number): number {
    const spms = this.samplesPerMs;
    // Only track sync at line boundary (offset 0) for PD / Martin / Robot;
    // for Scottie (sync inside line), track the sync pulse inside the just-decoded line!
    const syncRef =
      mode.syncOffsetMs === 0
        ? expectedNextStart
        : this.rxLineStartSample + mode.syncOffsetMs * spms;

    const searchHalf = Math.round(2.5 * spms);
    const syncCheckLen = Math.max(2, Math.round(mode.syncMs * 0.55 * spms));
    const preCheckLen = Math.max(2, Math.round(1.2 * spms));

    let bestOffset = 0;
    let bestScore = 0;

    for (let d = -searchHalf; d <= searchHalf; d++) {
      const edge = Math.round(syncRef + d);
      const beforeHz = this.meanFreq(edge - preCheckLen, edge);
      const insideHz = this.meanFreq(edge + 1, edge + 1 + syncCheckLen);
      // Clean falling edge from >= 1420 Hz into 1200 ± 90 Hz sync pulse
      if (beforeHz > 1420 && Math.abs(insideHz - 1200) < 90) {
        const edgeSharpness = beforeHz - insideHz - Math.abs(insideHz - 1200) * 1.5;
        if (edgeSharpness > bestScore) {
          bestScore = edgeSharpness;
          bestOffset = d;
        }
      }
    }

    if (bestScore < 160) return 0;
    // Gentle damped PLL nudge (30%) so noise never causes jitter
    return bestOffset * 0.3;
  }

  private sampleChannel(
    lineStart: number,
    segStartMs: number,
    segDurMs: number,
    width: number,
  ): Uint8Array {
    const out = new Uint8Array(width);
    const spms = this.samplesPerMs;
    const baseSample = lineStart + segStartMs * spms;
    const pixelStep = (segDurMs * spms) / width;

    for (let x = 0; x < width; x++) {
      const s0 = baseSample + x * pixelStep;
      const s1 = s0 + pixelStep;
      const f = this.meanFreq(s0, s1);
      out[x] = freqToByte(f);
    }
    return out;
  }

  private decodeCurrentScanLine(mode: SstvModeSpec): SstvRowEvent | null {
    const start = this.rxLineStartSample;
    const w = mode.width;
    const rowIndex = this.rxScanLine * mode.rowsPerScanLine;
    const complete = this.rxScanLine + 1 >= mode.scanLines;

    if (mode.colorFormat === 'gbr') {
      const g = this.sampleChannel(start, mode.segments.startsMs[0], mode.segments.durationsMs[0], w);
      const b = this.sampleChannel(start, mode.segments.startsMs[1], mode.segments.durationsMs[1], w);
      const r = this.sampleChannel(start, mode.segments.startsMs[2], mode.segments.durationsMs[2], w);
      const rgba = new Uint8ClampedArray(w * 4);
      for (let x = 0; x < w; x++) {
        const off = x * 4;
        rgba[off] = r[x];
        rgba[off + 1] = g[x];
        rgba[off + 2] = b[x];
        rgba[off + 3] = 255;
      }
      return {
        imageId: this.rxImageId,
        timestampMs: Date.now(),
        freqHz: this.rxFreqHz,
        modeId: mode.id,
        modeName: mode.name,
        width: w,
        height: mode.height,
        rowIndex,
        rowCount: 1,
        rgba,
        complete,
      };
    }

    if (mode.colorFormat === 'pd_ycrcb') {
      const y0 = this.sampleChannel(start, mode.segments.startsMs[0], mode.segments.durationsMs[0], w);
      const cr = this.sampleChannel(start, mode.segments.startsMs[1], mode.segments.durationsMs[1], w);
      const cb = this.sampleChannel(start, mode.segments.startsMs[2], mode.segments.durationsMs[2], w);
      const y1 = this.sampleChannel(start, mode.segments.startsMs[3], mode.segments.durationsMs[3], w);
      const rgba = new Uint8ClampedArray(w * 2 * 4);
      const row1Off = w * 4;
      for (let x = 0; x < w; x++) {
        yCrCbToRgba(y0[x], cr[x], cb[x], rgba, x * 4);
        yCrCbToRgba(y1[x], cr[x], cb[x], rgba, row1Off + x * 4);
      }
      return {
        imageId: this.rxImageId,
        timestampMs: Date.now(),
        freqHz: this.rxFreqHz,
        modeId: mode.id,
        modeName: mode.name,
        width: w,
        height: mode.height,
        rowIndex,
        rowCount: 2,
        rgba,
        complete,
      };
    }

    if (mode.colorFormat === 'robot72') {
      const y = this.sampleChannel(start, mode.segments.startsMs[0], mode.segments.durationsMs[0], w);
      const cr = this.sampleChannel(start, mode.segments.startsMs[1], mode.segments.durationsMs[1], w);
      const cb = this.sampleChannel(start, mode.segments.startsMs[2], mode.segments.durationsMs[2], w);
      const rgba = new Uint8ClampedArray(w * 4);
      for (let x = 0; x < w; x++) {
        yCrCbToRgba(y[x], cr[x], cb[x], rgba, x * 4);
      }
      return {
        imageId: this.rxImageId,
        timestampMs: Date.now(),
        freqHz: this.rxFreqHz,
        modeId: mode.id,
        modeName: mode.name,
        width: w,
        height: mode.height,
        rowIndex,
        rowCount: 1,
        rgba,
        complete,
      };
    }

    // Robot 36 Color (4:2:0): even line transmits Y + Cr (separator 1500 Hz), odd line transmits Y + Cb (separator 2300 Hz)
    const y = this.sampleChannel(start, mode.segments.startsMs[0], mode.segments.durationsMs[0], w);
    const chroma = this.sampleChannel(
      start,
      mode.segments.startsMs[1],
      mode.segments.durationsMs[1],
      w,
    );
    const sepHz = this.meanFreq(
      start + 100.5 * this.samplesPerMs,
      start + 104.0 * this.samplesPerMs,
    );
    const isOddCb = sepHz > 1900;

    if (!isOddCb) {
      // Even line: store Cr; emit immediately using previous Cb (or neutral 128)
      this.robot36PrevCr = chroma;
      const rgba = new Uint8ClampedArray(w * 4);
      const cb = this.robot36LastCb;
      for (let x = 0; x < w; x++) {
        yCrCbToRgba(y[x], chroma[x], cb ? cb[x] : 128, rgba, x * 4);
      }
      return {
        imageId: this.rxImageId,
        timestampMs: Date.now(),
        freqHz: this.rxFreqHz,
        modeId: mode.id,
        modeName: mode.name,
        width: w,
        height: mode.height,
        rowIndex,
        rowCount: 1,
        rgba,
        complete,
      };
    } else {
      // Odd line: Cb arrived! Pair with previous even line's Cr
      this.robot36LastCb = chroma;
      const cr = this.robot36PrevCr;
      const rgba = new Uint8ClampedArray(w * 4);
      for (let x = 0; x < w; x++) {
        yCrCbToRgba(y[x], cr ? cr[x] : 128, chroma[x], rgba, x * 4);
      }
      return {
        imageId: this.rxImageId,
        timestampMs: Date.now(),
        freqHz: this.rxFreqHz,
        modeId: mode.id,
        modeName: mode.name,
        width: w,
        height: mode.height,
        rowIndex,
        rowCount: 1,
        rgba,
        complete,
      };
    }
  }
}

// ---------------------------------------------------------------------------
// Synthetic SSTV Test Card Audio Encoder (Loopback Self-Tests & Unit Tests)
// ---------------------------------------------------------------------------

/** Generates an RGB test card (SMPTE color bars + smooth gradient + WebSDR checkerboard). */
export function generateSstvTestCardRgb(width: number, height: number): Uint8Array {
  const rgb = new Uint8Array(width * height * 3);
  const bars: [number, number, number][] = [
    [235, 235, 235], // white
    [235, 235, 16], // yellow
    [16, 235, 235], // cyan
    [16, 235, 16], // green
    [235, 16, 235], // magenta
    [235, 16, 16], // red
    [16, 16, 235], // blue
    [20, 20, 20], // black
  ];

  for (let y = 0; y < height; y++) {
    const ny = y / height;
    for (let x = 0; x < width; x++) {
      const nx = x / width;
      let r = 0;
      let g = 0;
      let b = 0;

      if (ny < 0.62) {
        // Classic 8-column color bars
        const barIdx = Math.min(7, Math.floor(nx * 8));
        [r, g, b] = bars[barIdx];
      } else if (ny < 0.82) {
        // Smooth luma ramp + cyan/amber accent stripe
        const v = Math.round(nx * 255);
        r = v;
        g = Math.round(255 * Math.sin(nx * Math.PI));
        b = 255 - v;
      } else {
        // High-contrast alignment checkerboard + grayscale steps
        const step = Math.floor(nx * 8);
        const lum = Math.round((step / 7) * 255);
        r = lum;
        g = lum;
        b = lum;
      }

      // Draw crisp border & center crosshair so sync alignment is visually obvious
      if (
        x < 4 ||
        x >= width - 4 ||
        y < 4 ||
        y >= height - 4 ||
        (Math.abs(x - width / 2) < 2 && ny > 0.15 && ny < 0.5) ||
        (Math.abs(y - height * 0.32) < 2 && nx > 0.35 && nx < 0.65)
      ) {
        r = 255;
        g = 255;
        b = 255;
      }

      const off = (y * width + x) * 3;
      rgb[off] = r;
      rgb[off + 1] = g;
      rgb[off + 2] = b;
    }
  }
  return rgb;
}

/**
 * Encodes an RGB image (`width * height * 3`) into phase-continuous SSTV audio
 * complete with 1900 Hz leaders, 8-bit VIS header with parity, and all scanlines.
 */
export function synthesizeSstvAudio(options: {
  modeId: SstvModeId;
  rgb?: Uint8Array;
  sampleRateHz?: number;
  noiseStd?: number;
  /** Optional line limit to speed up unit tests while still encoding full VIS header. */
  maxScanLines?: number;
}): { audio: Float32Array; sampleRateHz: number; rgb: Uint8Array; mode: SstvModeSpec } {
  const mode = SSTV_MODES[options.modeId];
  const sampleRateHz = options.sampleRateHz ?? 12_000;
  const rgb = options.rgb ?? generateSstvTestCardRgb(mode.width, mode.height);
  const scanLines = Math.min(mode.scanLines, options.maxScanLines ?? mode.scanLines);

  // Estimate total duration in ms: 50 lead + 910 VIS + initialSync + scanLines * lineMs + 60 tail
  const totalMs = 50 + 910 + mode.initialSyncMs + scanLines * mode.lineMs + 60;
  const audio = new Float32Array(Math.ceil((totalMs * sampleRateHz) / 1000) + 128);
  let phase = 0;
  let samplePos = 0;
  let timeMs = 0;
  const twoPiOverFs = (2 * Math.PI) / sampleRateHz;

  const pushToneMs = (freqHz: number, durMs: number) => {
    timeMs += durMs;
    const targetSample = Math.round((timeMs * sampleRateHz) / 1000);
    while (samplePos < targetSample && samplePos < audio.length) {
      phase += twoPiOverFs * freqHz;
      if (phase >= 2 * Math.PI) phase -= 2 * Math.PI;
      audio[samplePos++] = 0.7 * Math.sin(phase);
    }
  };

  const pushPixels = (vals: Uint8Array, durMs: number) => {
    const startMs = timeMs;
    timeMs += durMs;
    const targetSample = Math.round((timeMs * sampleRateHz) / 1000);
    const w = vals.length;
    while (samplePos < targetSample && samplePos < audio.length) {
      const curMs = (samplePos * 1000) / sampleRateHz - startMs;
      const px = Math.max(0, Math.min(w - 1, Math.floor((curMs / durMs) * w)));
      const freqHz = 1500 + (vals[px] / 255) * 800;
      phase += twoPiOverFs * freqHz;
      if (phase >= 2 * Math.PI) phase -= 2 * Math.PI;
      audio[samplePos++] = 0.7 * Math.sin(phase);
    }
  };

  // Lead-in silence
  pushToneMs(0, 50);

  // VIS Preamble
  pushToneMs(1900, 300);
  pushToneMs(1200, 10);
  pushToneMs(1900, 300);
  pushToneMs(1200, 30); // VIS Start
  const vis8 = encodeVis8(mode.visCode);
  for (let b = 0; b < 8; b++) {
    pushToneMs((vis8 >>> b) & 1 ? 1100 : 1300, 30);
  }
  pushToneMs(1200, 30); // VIS Stop

  if (mode.initialSyncMs > 0) {
    pushToneMs(1200, mode.initialSyncMs);
  }

  const w = mode.width;
  const bufA = new Uint8Array(w);
  const bufB = new Uint8Array(w);
  const bufC = new Uint8Array(w);
  const bufD = new Uint8Array(w);

  const rgbToY = (r: number, g: number, b: number) =>
    clampByte(0.299 * r + 0.587 * g + 0.114 * b);
  const rgbToCr = (r: number, g: number, b: number) =>
    clampByte(128 + 0.5 * r - 0.418688 * g - 0.081312 * b);
  const rgbToCb = (r: number, g: number, b: number) =>
    clampByte(128 - 0.168736 * r - 0.331264 * g + 0.5 * b);

  for (let line = 0; line < scanLines; line++) {
    if (mode.colorFormat === 'gbr') {
      const rowOff = line * w * 3;
      for (let x = 0; x < w; x++) {
        bufC[x] = rgb[rowOff + x * 3]; // R
        bufA[x] = rgb[rowOff + x * 3 + 1]; // G
        bufB[x] = rgb[rowOff + x * 3 + 2]; // B
      }
      if (mode.syncOffsetMs === 0) {
        // Martin M1/M2
        pushToneMs(1200, mode.syncMs);
        pushToneMs(1500, 0.572);
        pushPixels(bufA, mode.segments.durationsMs[0]);
        pushToneMs(1500, 0.572);
        pushPixels(bufB, mode.segments.durationsMs[1]);
        pushToneMs(1500, 0.572);
        pushPixels(bufC, mode.segments.durationsMs[2]);
        pushToneMs(1500, 0.572);
      } else {
        // Scottie S1/S2
        pushToneMs(1500, 1.5);
        pushPixels(bufA, mode.segments.durationsMs[0]);
        pushToneMs(1500, 1.5);
        pushPixels(bufB, mode.segments.durationsMs[1]);
        pushToneMs(1200, mode.syncMs);
        pushToneMs(1500, 1.5);
        pushPixels(bufC, mode.segments.durationsMs[2]);
      }
    } else if (mode.colorFormat === 'pd_ycrcb') {
      const row0 = line * 2;
      const row1 = Math.min(mode.height - 1, row0 + 1);
      for (let x = 0; x < w; x++) {
        const o0 = (row0 * w + x) * 3;
        const o1 = (row1 * w + x) * 3;
        const r0 = rgb[o0],
          g0 = rgb[o0 + 1],
          b0 = rgb[o0 + 2];
        const r1 = rgb[o1],
          g1 = rgb[o1 + 1],
          b1 = rgb[o1 + 2];
        bufA[x] = rgbToY(r0, g0, b0);
        bufB[x] = Math.round((rgbToCr(r0, g0, b0) + rgbToCr(r1, g1, b1)) * 0.5);
        bufC[x] = Math.round((rgbToCb(r0, g0, b0) + rgbToCb(r1, g1, b1)) * 0.5);
        bufD[x] = rgbToY(r1, g1, b1);
      }
      pushToneMs(1200, mode.syncMs);
      pushToneMs(1500, 2.08);
      pushPixels(bufA, mode.segments.durationsMs[0]);
      pushPixels(bufB, mode.segments.durationsMs[1]);
      pushPixels(bufC, mode.segments.durationsMs[2]);
      pushPixels(bufD, mode.segments.durationsMs[3]);
    } else if (mode.colorFormat === 'robot72') {
      const rowOff = line * w * 3;
      for (let x = 0; x < w; x++) {
        const r = rgb[rowOff + x * 3];
        const g = rgb[rowOff + x * 3 + 1];
        const b = rgb[rowOff + x * 3 + 2];
        bufA[x] = rgbToY(r, g, b);
        bufB[x] = rgbToCr(r, g, b);
        bufC[x] = rgbToCb(r, g, b);
      }
      pushToneMs(1200, 9.0);
      pushToneMs(1500, 3.0);
      pushPixels(bufA, mode.segments.durationsMs[0]);
      pushToneMs(1500, 4.5);
      pushToneMs(1900, 1.5);
      pushPixels(bufB, mode.segments.durationsMs[1]);
      pushToneMs(2300, 4.5);
      pushToneMs(1500, 1.5);
      pushPixels(bufC, mode.segments.durationsMs[2]);
    } else {
      // Robot 36
      const rowOff = line * w * 3;
      const isOdd = (line & 1) === 1;
      for (let x = 0; x < w; x++) {
        const r = rgb[rowOff + x * 3];
        const g = rgb[rowOff + x * 3 + 1];
        const b = rgb[rowOff + x * 3 + 2];
        bufA[x] = rgbToY(r, g, b);
        bufB[x] = isOdd ? rgbToCb(r, g, b) : rgbToCr(r, g, b);
      }
      pushToneMs(1200, 9.0);
      pushToneMs(1500, 3.0);
      pushPixels(bufA, mode.segments.durationsMs[0]);
      pushToneMs(isOdd ? 2300 : 1500, 4.5);
      pushToneMs(1900, 1.5);
      pushPixels(bufB, mode.segments.durationsMs[1]);
    }
  }

  pushToneMs(1200, 20);
  pushToneMs(0, 40);

  const trimmed = audio.subarray(0, samplePos);
  if (options.noiseStd && options.noiseStd > 0) {
    let seed = 0x31415926;
    for (let i = 0; i < trimmed.length; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const u = (seed / 0xffffffff) * 2 - 1;
      trimmed[i] += u * options.noiseStd;
    }
  }

  return { audio: trimmed, sampleRateHz, rgb, mode };
}
