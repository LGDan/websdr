import type { Faad2WasmModule } from '@ecliptia/faad2-wasm';
import type { MPEGDecoder } from 'mpg123-decoder';
import type { DabAudioStatus, DabSelectedSubchannel } from '../types';
import { DabMscSubchannelDecoder } from './dabMscDecoder';
import { DabPadDlsDecoder } from './dabPadDls';
import { DabPlusSuperframeDecoder } from './dabPlusSuperframe';

const FAAD2_SAMPLE_RATES: Record<number, number> = {
  1: 8_000,
  2: 16_000,
  3: 22_050,
  4: 32_000,
  5: 44_100,
  6: 48_000,
  7: 64_000,
  8: 88_200,
  9: 96_000,
};

const FAAD2_INPUT_PAD = 64;

let sharedFaad2Promise: Promise<Faad2WasmModule> | null = null;

async function loadFaad2Wasm(): Promise<Faad2WasmModule> {
  if (!sharedFaad2Promise) {
    sharedFaad2Promise = (async () => {
      const [{ default: Faad2ModuleFactory }, { default: wasmUrl }] = await Promise.all([
        import('@ecliptia/faad2-wasm'),
        import('@ecliptia/faad2-wasm/faad2_wasm.wasm?url'),
      ]);
      return Faad2ModuleFactory({
        locateFile: (path: string) => (path.endsWith('.wasm') ? wasmUrl : path),
      });
    })().catch((err) => {
      sharedFaad2Promise = null;
      throw err;
    });
  }
  return sharedFaad2Promise;
}

/**
 * Clean stateful linear resampler (stereo) to convert 32 kHz / 24 kHz DAB audio to 48 kHz
 * for gapless playback on the 48 kHz Web Audio AudioContext.
 */
class StereoLinearResampler {
  private frac = 0;
  private prevL = 0;
  private prevR = 0;
  private hasPrev = false;

  reset(): void {
    this.frac = 0;
    this.prevL = 0;
    this.prevR = 0;
    this.hasPrev = false;
  }

  resample(
    inL: Float32Array,
    inR: Float32Array,
    inRate: number,
    outRate: number,
  ): { left: Float32Array; right: Float32Array } {
    if (inRate === outRate || inL.length === 0) {
      return { left: inL, right: inR };
    }

    const step = inRate / outRate;
    const estOut = Math.ceil((inL.length + 2) / step);
    const outL = new Float32Array(estOut);
    const outR = new Float32Array(estOut);
    let outIdx = 0;

    let pos = this.frac;
    const n = inL.length;

    while (pos < n) {
      const i0 = Math.floor(pos);
      const a = pos - i0;
      let l0: number;
      let r0: number;
      if (i0 < 0) {
        l0 = this.hasPrev ? this.prevL : inL[0];
        r0 = this.hasPrev ? this.prevR : inR[0];
      } else {
        l0 = inL[i0];
        r0 = inR[i0];
      }
      const i1 = i0 + 1;
      if (i1 >= n) break;
      const l1 = inL[i1];
      const r1 = inR[i1];

      if (outIdx < estOut) {
        outL[outIdx] = l0 + (l1 - l0) * a;
        outR[outIdx] = r0 + (r1 - r0) * a;
        outIdx++;
      }
      pos += step;
    }

    this.frac = pos - n;
    this.prevL = inL[n - 1];
    this.prevR = inR[n - 1];
    this.hasPrev = true;

    return {
      left: outL.subarray(0, outIdx),
      right: outR.subarray(0, outIdx),
    };
  }
}

export interface DabDecodedAudioChunk {
  left: Float32Array;
  right: Float32Array;
  sampleRateHz: number;
}

/**
 * Full DAB / DAB+ Audio Decoding Session running inside the Decoder Worker:
 *   MSC CIF Soft Bits -> 16-frame Time Deinterleaver -> EEP/UEP Viterbi -> PRBS ->
 *     - DAB+:  5-frame Superframe -> FireCode -> RS(120,110) -> FAAD2 960-sample HE-AACv2 WASM + DSE PAD/DLS
 *     - DAB:   MPEG-1/2 Layer II (`mpg123-decoder` WASM) + MP2 trailing PAD/DLS
 *   -> Stereo 48 kHz Float32 PCM chunks + live status & DLS metadata.
 */
export class DabAudioSession {
  private selection: DabSelectedSubchannel | null = null;
  private mscDecoder: DabMscSubchannelDecoder | null = null;
  private dabPlusFramer: DabPlusSuperframeDecoder | null = null;
  private padDecoder = new DabPadDlsDecoder();
  private resampler = new StereoLinearResampler();

  // FAAD2 WASM state (DAB+)
  private faadMod: Faad2WasmModule | null = null;
  private faadHandle = 0;
  private faadInPtr = 0;
  private faadInCap = 0;
  private faadAscKey = '';
  private faadLoading = false;

  // mpg123 WASM state (classic DAB MP2)
  private mpgDecoder: MPEGDecoder | null = null;
  private mpgLoading = false;
  private mp2SyncCount = 0;

  // Output sample rate (always matches Web Audio AudioContext, typically 48 kHz)
  private targetSampleRateHz = 48_000;

  // Live telemetry
  private status: DabAudioStatus = this.emptyStatus();

  private emptyStatus(): DabAudioStatus {
    return {
      playingSid: null,
      label: null,
      codec: null,
      codecDetail: null,
      bitrateKbps: null,
      sampleRateHz: null,
      channels: null,
      audioLocked: false,
      rsCorrected: 0,
      rsUncorrected: 0,
      dlsText: null,
      error: null,
    };
  }

  getStatus(): DabAudioStatus {
    return { ...this.status };
  }

  setTargetSampleRate(sampleRateHz: number): void {
    if (sampleRateHz > 0 && sampleRateHz !== this.targetSampleRateHz) {
      this.targetSampleRateHz = sampleRateHz;
      this.resampler.reset();
    }
  }

  async selectSubchannel(selection: DabSelectedSubchannel | null): Promise<void> {
    this.releaseCodecHandles();
    this.padDecoder.reset();
    this.resampler.reset();
    this.mp2SyncCount = 0;

    if (!selection) {
      this.selection = null;
      this.mscDecoder = null;
      this.dabPlusFramer = null;
      this.status = this.emptyStatus();
      return;
    }

    this.selection = { ...selection };
    this.mscDecoder = new DabMscSubchannelDecoder(
      selection.sizeCu,
      selection.bitrateKbps,
      selection.protectionType,
      selection.protectionLevel,
    );
    this.dabPlusFramer =
      selection.codec === 'DAB+' ? new DabPlusSuperframeDecoder(selection.bitrateKbps) : null;

    this.status = {
      playingSid: selection.sid,
      label: selection.label,
      codec: selection.codec,
      codecDetail: selection.codec === 'DAB+' ? 'Syncing DAB+ superframe…' : 'Syncing MP2 stream…',
      bitrateKbps: selection.bitrateKbps,
      sampleRateHz: null,
      channels: null,
      audioLocked: false,
      rsCorrected: 0,
      rsUncorrected: 0,
      dlsText: null,
      error: null,
    };

    try {
      if (selection.codec === 'DAB+') {
        await this.ensureFaad2Loaded();
      } else {
        await this.ensureMpg123Loaded();
      }
    } catch (err) {
      this.status.error = err instanceof Error ? err.message : String(err);
    }
  }

  dispose(): void {
    this.releaseCodecHandles();
    if (this.faadMod && this.faadInPtr) {
      this.faadMod._free(this.faadInPtr);
      this.faadInPtr = 0;
      this.faadInCap = 0;
    }
  }

  private releaseCodecHandles(): void {
    if (this.faadMod && this.faadHandle) {
      this.faadMod._destroy_decoder(this.faadHandle);
      this.faadHandle = 0;
      this.faadAscKey = '';
    }
    if (this.mpgDecoder) {
      try {
        this.mpgDecoder.free();
      } catch {
        // ignore cleanup error
      }
      this.mpgDecoder = null;
    }
  }

  private async ensureFaad2Loaded(): Promise<void> {
    if (this.faadMod || this.faadLoading) return;
    this.faadLoading = true;
    try {
      this.faadMod = await loadFaad2Wasm();
    } finally {
      this.faadLoading = false;
    }
  }

  private async ensureMpg123Loaded(): Promise<void> {
    if (this.mpgDecoder || this.mpgLoading) return;
    this.mpgLoading = true;
    try {
      const { MPEGDecoder } = await import('mpg123-decoder');
      const dec = new MPEGDecoder();
      await dec.ready;
      this.mpgDecoder = dec;
    } finally {
      this.mpgLoading = false;
    }
  }

  private ensureFaad2InputBuf(requiredBytes: number): number {
    if (!this.faadMod) return 0;
    if (this.faadInPtr && requiredBytes <= this.faadInCap) {
      return this.faadInPtr;
    }
    const nextCap = Math.max(requiredBytes, Math.max(4096, this.faadInCap * 2));
    const ptr = this.faadMod._malloc(nextCap);
    if (!ptr) throw new Error('FAAD2 WASM malloc failed');
    if (this.faadInPtr) this.faadMod._free(this.faadInPtr);
    this.faadInPtr = ptr;
    this.faadInCap = nextCap;
    return ptr;
  }

  /**
   * Feeds one 24 ms MSC CIF soft-bit slice (`sizeCu * 64` Int16 values) for the selected subchannel.
   * Returns zero or more decoded stereo PCM chunks (resampled to `targetSampleRateHz`).
   */
  processMscCif(subChId: number, softBits: Int16Array): DabDecodedAudioChunk[] {
    if (!this.selection || !this.mscDecoder || subChId !== this.selection.subChId) {
      return [];
    }

    const logicalFrame = this.mscDecoder.processCif(softBits);
    if (!logicalFrame) return [];

    if (this.selection.codec === 'DAB+') {
      return this.processDabPlusLogicalFrame(logicalFrame);
    }
    return this.processClassicMp2LogicalFrame(logicalFrame);
  }

  private processDabPlusLogicalFrame(frame: Uint8Array): DabDecodedAudioChunk[] {
    if (!this.dabPlusFramer) return [];
    const sf = this.dabPlusFramer.pushLogicalFrame(frame);
    if (!sf) return [];

    this.status.rsCorrected += sf.rsCorrectedBytes;
    this.status.rsUncorrected += sf.rsUncorrectableBlocks;
    this.status.codecDetail = sf.format.codecDetail;
    this.status.sampleRateHz = sf.format.sampleRateHz;
    this.status.channels = sf.format.channels;

    // Extract live DLS text from PAD chunks embedded in this superframe's AUs
    for (const pad of sf.padChunks) {
      const updated = this.padDecoder.process(pad.xpad, pad.fpad, true);
      if (updated !== null) {
        this.status.dlsText = updated || null;
      }
    }

    if (!this.faadMod) return [];

    // Re-initialize FAAD2 decoder handle if AudioSpecificConfig changed (or first superframe)
    if (!this.faadHandle || this.faadAscKey !== sf.format.ascKey) {
      if (this.faadHandle) {
        this.faadMod._destroy_decoder(this.faadHandle);
        this.faadHandle = 0;
      }
      const asc = sf.format.audioSpecificConfig;
      const ascPtr = this.ensureFaad2InputBuf(asc.length);
      this.faadMod.HEAPU8.set(asc, ascPtr);
      const handle = this.faadMod._create_decoder(ascPtr, asc.length);
      if (!handle) {
        this.status.error = 'FAAD2 failed to initialize DAB+ 960-sample ASC';
        return [];
      }
      this.faadHandle = handle;
      this.faadAscKey = sf.format.ascKey;
      this.status.error = null;
      this.resampler.reset();
    }

    const chunks: DabDecodedAudioChunk[] = [];
    for (const au of sf.accessUnits) {
      const inPtr = this.ensureFaad2InputBuf(au.length + FAAD2_INPUT_PAD);
      this.faadMod.HEAPU8.set(au, inPtr);
      this.faadMod.HEAPU8.fill(0, inPtr + au.length, inPtr + au.length + FAAD2_INPUT_PAD);

      const packed = this.faadMod._decode_frame_handle(
        this.faadHandle,
        inPtr,
        au.length,
        0,
        0,
      );
      if (packed <= 0) continue;

      const outPtr = this.faadMod._get_last_decoded_ptr();
      if (!outPtr) continue;

      const srIdx = (packed >>> 28) & 0xf;
      const numCh = (packed >>> 24) & 0xf;
      const totalSamples = packed & 0xffffff;
      if (numCh === 0 || totalSamples === 0) continue;

      const decodedRate = FAAD2_SAMPLE_RATES[srIdx] || sf.format.sampleRateHz;
      const numFrames = Math.floor(totalSamples / numCh);
      const raw = new Float32Array(this.faadMod.HEAPU8.buffer, outPtr, totalSamples);

      const left = new Float32Array(numFrames);
      const right = new Float32Array(numFrames);
      if (numCh >= 2) {
        for (let i = 0; i < numFrames; i++) {
          left[i] = raw[i * numCh];
          right[i] = raw[i * numCh + 1];
        }
      } else {
        left.set(raw.subarray(0, numFrames));
        right.set(raw.subarray(0, numFrames));
      }

      const resampled = this.resampler.resample(left, right, decodedRate, this.targetSampleRateHz);
      if (resampled.left.length > 0) {
        this.status.audioLocked = true;
        chunks.push({
          left: resampled.left.slice(),
          right: resampled.right.slice(),
          sampleRateHz: this.targetSampleRateHz,
        });
      }
    }

    return chunks;
  }

  private processClassicMp2LogicalFrame(frame: Uint8Array): DabDecodedAudioChunk[] {
    if (!this.mpgDecoder || frame.length < 8) return [];

    // Check classic DAB MPEG Layer II sync word (0xFFFx) & extract trailing PAD/DLS
    const hasSync = frame[0] === 0xff && (frame[1] & 0xf0) === 0xf0;
    if (hasSync) {
      this.mp2SyncCount++;
      const lsf = (frame[1] & 0x08) === 0;
      const bitrateKbps = this.selection?.bitrateKbps ?? 128;
      if (!lsf) {
        const scfCrcLen = bitrateKbps < 56 ? 2 : 4;
        const bodyEnd = frame.length - 2 - scfCrcLen;
        if (bodyEnd > 4) {
          const xpadRegion = frame.subarray(4, bodyEnd);
          const fpad = frame.subarray(frame.length - 2, frame.length);
          const updated = this.padDecoder.process(xpadRegion, fpad, false);
          if (updated !== null) {
            this.status.dlsText = updated || null;
          }
        }
      }
    }

    const decoded = this.mpgDecoder.decode(frame);
    if (decoded.samplesDecoded <= 0 || decoded.channelData.length === 0) {
      return [];
    }

    const numCh = decoded.channelData.length;
    const rawL = decoded.channelData[0];
    const rawR = numCh >= 2 ? decoded.channelData[1] : rawL;
    const sr = decoded.sampleRate || 48_000;

    this.status.audioLocked = true;
    this.status.sampleRateHz = sr;
    this.status.channels = numCh;
    const chLabel = numCh >= 2 ? 'Stereo' : 'Mono';
    this.status.codecDetail = `MP2 · ${sr / 1000} kHz · ${chLabel}`;
    this.status.error = null;
    void this.mp2SyncCount;

    const resampled = this.resampler.resample(rawL, rawR, sr, this.targetSampleRateHz);
    if (resampled.left.length === 0) return [];

    return [
      {
        left: resampled.left.slice(),
        right: resampled.right.slice(),
        sampleRateHz: this.targetSampleRateHz,
      },
    ];
  }
}
