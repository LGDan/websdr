import { ChannelDecimator } from './decimator';
import { ComplexNco } from './nco';

export interface IqRecordingPayload {
  tunedFreqHz: number;
  centerFreqHz: number;
  sampleRateHz: number;
  bandwidthHz: number;
  timestampMs: number;
  durationSec: number;
  /** Interleaved Int16 stereo I/Q samples (I = Left, Q = Right). */
  samplesI16: Int16Array;
}

const TARGET_RECORD_RATE_HZ = 256_000;
const RECORD_PASSBAND_HZ = 200_000;
const DEFAULT_MAX_DURATION_SEC = 5;

/**
 * Channelized baseband I/Q recorder running inside the DSP Web Worker.
 * Decimates around the current VFO frequency to ~256 kSPS (200 kHz passband)
 * and stores compact Int16 interleaved I/Q samples (1 MB/s) for WAV export.
 */
export class BasebandIqRecorder {
  private nco = new ComplexNco();
  private decimator = new ChannelDecimator(1_024_000, TARGET_RECORD_RATE_HZ, RECORD_PASSBAND_HZ);
  private shiftedScratch = new Float32Array(0);
  private basebandScratch = new Float32Array(0);

  private active = false;
  private tunedFreqHz = 0;
  private centerFreqHz = 0;
  private outRateHz = TARGET_RECORD_RATE_HZ;
  private bandwidthHz = RECORD_PASSBAND_HZ;
  private startedAtMs = 0;
  private maxComplexSamples = 0;
  private capturedComplex = 0;
  private buffer = new Int16Array(0);

  get isRecording(): boolean {
    return this.active;
  }

  get sampleRateHz(): number {
    return this.outRateHz;
  }

  get elapsedSec(): number {
    return this.outRateHz > 0 ? this.capturedComplex / this.outRateHz : 0;
  }

  get maxDurationSec(): number {
    return this.outRateHz > 0 ? this.maxComplexSamples / this.outRateHz : DEFAULT_MAX_DURATION_SEC;
  }

  start(options: {
    centerFreqHz: number;
    vfoOffsetHz: number;
    inputSampleRateHz: number;
    maxDurationSec?: number;
  }): void {
    const maxSec = Math.max(0.5, Math.min(15, options.maxDurationSec ?? DEFAULT_MAX_DURATION_SEC));
    this.centerFreqHz = options.centerFreqHz;
    this.tunedFreqHz = Math.round(options.centerFreqHz + options.vfoOffsetHz);

    this.nco.reset();
    this.nco.configure(options.vfoOffsetHz, options.inputSampleRateHz);

    const targetRate = Math.min(options.inputSampleRateHz, TARGET_RECORD_RATE_HZ);
    const bw = Math.min(RECORD_PASSBAND_HZ, targetRate * 0.8);
    this.outRateHz = this.decimator.configure(options.inputSampleRateHz, targetRate, bw);
    this.bandwidthHz = Math.round(bw);

    this.maxComplexSamples = Math.max(1, Math.round(this.outRateHz * maxSec));
    this.buffer = new Int16Array(this.maxComplexSamples * 2);
    this.capturedComplex = 0;
    this.startedAtMs = Date.now();
    this.active = true;
  }

  /**
   * Feeds wideband F32 IQ samples while recording.
   * Returns a completed `IqRecordingPayload` automatically when maxDurationSec is reached.
   */
  feed(f32Iq: Float32Array, numComplex: number): IqRecordingPayload | null {
    if (!this.active || numComplex === 0) return null;

    if (this.shiftedScratch.length < numComplex * 2) {
      this.shiftedScratch = new Float32Array(numComplex * 2);
      this.basebandScratch = new Float32Array(numComplex * 2);
    }

    this.nco.mix(f32Iq, numComplex, this.shiftedScratch);
    const decCount = this.decimator.process(this.shiftedScratch, numComplex, this.basebandScratch);
    if (decCount === 0) return null;

    const remaining = this.maxComplexSamples - this.capturedComplex;
    const toWrite = Math.min(decCount, remaining);
    const bb = this.basebandScratch;
    const dst = this.buffer;
    let dstIdx = this.capturedComplex * 2;

    for (let i = 0; i < toWrite * 2; i++) {
      const clamped = Math.max(-1, Math.min(1, bb[i]));
      dst[dstIdx++] = Math.round(clamped * 32767);
    }

    this.capturedComplex += toWrite;
    if (this.capturedComplex >= this.maxComplexSamples) {
      return this.stop();
    }
    return null;
  }

  stop(): IqRecordingPayload | null {
    if (!this.active) return null;
    this.active = false;
    const count = this.capturedComplex;
    if (count === 0) {
      this.buffer = new Int16Array(0);
      return null;
    }

    const samplesI16 = this.buffer.slice(0, count * 2);
    this.buffer = new Int16Array(0);
    this.capturedComplex = 0;

    return {
      tunedFreqHz: this.tunedFreqHz,
      centerFreqHz: this.centerFreqHz,
      sampleRateHz: Math.round(this.outRateHz),
      bandwidthHz: this.bandwidthHz,
      timestampMs: this.startedAtMs,
      durationSec: Number((count / this.outRateHz).toFixed(3)),
      samplesI16,
    };
  }

  reset(): void {
    this.active = false;
    this.capturedComplex = 0;
    this.buffer = new Int16Array(0);
    this.nco.reset();
    this.decimator.reset();
  }
}

function writeAscii(view: DataView, offset: number, str: string): void {
  for (let i = 0; i < str.length; i++) {
    view.setUint8(offset + i, str.charCodeAt(i) & 0xff);
  }
}

/**
 * Encodes an `IqRecordingPayload` into a standard RIFF 16-bit Stereo PCM WAV file
 * (Channel 1 = I, Channel 2 = Q) with a standard LIST/INFO metadata comment chunk.
 * Directly readable by rtl_433, Inspectrum, URH, SDR++, Audacity, and Node.js.
 */
export function encodeIqWav(rec: IqRecordingPayload): ArrayBuffer {
  const numChannels = 2;
  const bitsPerSample = 16;
  const blockAlign = (numChannels * bitsPerSample) >> 3; // 4 bytes per complex sample
  const byteRate = rec.sampleRateHz * blockAlign;
  const dataBytes = rec.samplesI16.byteLength;

  // Build standard LIST/INFO/ICMT metadata chunk (even-byte padded)
  const commentStr = `WebSDR IQ freq=${rec.tunedFreqHz}Hz center=${rec.centerFreqHz}Hz sr=${rec.sampleRateHz}Hz bw=${rec.bandwidthHz}Hz\0`;
  const icmtLen = commentStr.length;
  const icmtPaddedLen = icmtLen + (icmtLen & 1);
  const listPayloadLen = 4 + 8 + icmtPaddedLen; // 'INFO' + 'ICMT' header + comment
  const listChunkTotal = 8 + listPayloadLen;

  const headerSize = 44;
  const totalBytes = headerSize + dataBytes + listChunkTotal;
  const buf = new ArrayBuffer(totalBytes);
  const view = new DataView(buf);

  // RIFF header
  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, totalBytes - 8, true);
  writeAscii(view, 8, 'WAVE');

  // fmt chunk
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // AudioFormat = 1 (PCM)
  view.setUint16(22, numChannels, true);
  view.setUint32(24, rec.sampleRateHz, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);

  // data chunk
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataBytes, true);
  new Uint8Array(buf, 44, dataBytes).set(
    new Uint8Array(rec.samplesI16.buffer, rec.samplesI16.byteOffset, dataBytes),
  );

  // LIST/INFO metadata chunk
  const listOff = 44 + dataBytes;
  writeAscii(view, listOff, 'LIST');
  view.setUint32(listOff + 4, listPayloadLen, true);
  writeAscii(view, listOff + 8, 'INFO');
  writeAscii(view, listOff + 12, 'ICMT');
  view.setUint32(listOff + 16, icmtLen, true);
  writeAscii(view, listOff + 20, commentStr);

  return buf;
}
