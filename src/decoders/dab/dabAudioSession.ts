import type { FdkAacWasmModule } from '@axonkit/audio-codecs-js/wasm/fdk-aac.js';
import type { MPEGDecoder } from 'mpg123-decoder';
import type { DabAudioStatus, DabSelectedSubchannel } from '../types';
import { DabMscSubchannelDecoder } from './dabMscDecoder';
import { DabPadDlsDecoder } from './dabPadDls';
import { DabPlusSuperframeDecoder } from './dabPlusSuperframe';

const FDK_TT_MP4_RAW = 0; // Raw MPEG-4 Access Units configured via AudioSpecificConfig
const FDK_PCM_CAPACITY_SAMPLES = 8_192; // Up to 4,096 stereo frames (Int16)

let sharedFdkPromise: Promise<FdkAacWasmModule> | null = null;

async function loadFdkAacWasm(): Promise<FdkAacWasmModule> {
  if (!sharedFdkPromise) {
    sharedFdkPromise = (async () => {
      const [{ default: createFdkAacModule }, { default: wasmUrl }] = await Promise.all([
        import('@axonkit/audio-codecs-js/wasm/fdk-aac.js'),
        import('@axonkit/audio-codecs-js/wasm/fdk-aac.wasm?url'),
      ]);
      return createFdkAacModule({
        locateFile: (path: string) => (path.endsWith('.wasm') ? wasmUrl : path),
      });
    })().catch((err) => {
      sharedFdkPromise = null;
      throw err;
    });
  }
  return sharedFdkPromise;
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
 *     - DAB+:  5-frame Superframe -> RS(120,110) -> FireCode -> Fraunhofer FDK-AAC WASM
 *              (960-sample AAC-LC / HE-AAC v1 SBR / HE-AAC v2 SBR+PS) + DSE PAD/DLS
 *     - DAB:   MPEG-1/2 Layer II (`mpg123-decoder` WASM) + MP2 trailing PAD/DLS
 *   -> Stereo 48 kHz Float32 PCM chunks + live status & DLS metadata.
 */
export class DabAudioSession {
  private selection: DabSelectedSubchannel | null = null;
  private mscDecoder: DabMscSubchannelDecoder | null = null;
  private dabPlusFramer: DabPlusSuperframeDecoder | null = null;
  private padDecoder = new DabPadDlsDecoder();
  private resampler = new StereoLinearResampler();

  // Fraunhofer FDK-AAC WASM state (DAB+)
  private fdkMod: FdkAacWasmModule | null = null;
  private fdkOpen = false;
  private fdkInPtr = 0;
  private fdkInCap = 0;
  private fdkPcmPtr = 0;
  private fdkPcmSizePtr = 0;
  private fdkChPtr = 0;
  private fdkSrPtr = 0;
  private fdkAscKey = '';
  private fdkLoading = false;

  // mpg123 WASM state (classic DAB MP2)
  private mpgDecoder: MPEGDecoder | null = null;
  private mpgLoading = false;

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
      dlPlusItems: [],
      dlPlusItemRunning: false,
      motSlide: null,
      motSlideCount: 0,
      error: null,
    };
  }

  getStatus(): DabAudioStatus {
    return {
      ...this.status,
      dlPlusItems: [...this.status.dlPlusItems],
    };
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

    if (!selection) {
      this.selection = null;
      this.mscDecoder = null;
      this.dabPlusFramer = null;
      this.status = this.emptyStatus();
      return;
    }

    this.selection = { ...selection };
    this.padDecoder.setMotAppType(selection.motAppType || 12);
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
      dlPlusItems: [],
      dlPlusItemRunning: false,
      motSlide: null,
      motSlideCount: 0,
      error: null,
    };

    try {
      if (selection.codec === 'DAB+') {
        await this.ensureFdkAacLoaded();
      } else {
        await this.ensureMpg123Loaded();
      }
    } catch (err) {
      this.status.error = err instanceof Error ? err.message : String(err);
    }
  }

  dispose(): void {
    this.releaseCodecHandles();
    if (this.fdkMod) {
      if (this.fdkInPtr) this.fdkMod._free(this.fdkInPtr);
      if (this.fdkPcmPtr) this.fdkMod._free(this.fdkPcmPtr);
      if (this.fdkPcmSizePtr) this.fdkMod._free(this.fdkPcmSizePtr);
      if (this.fdkChPtr) this.fdkMod._free(this.fdkChPtr);
      if (this.fdkSrPtr) this.fdkMod._free(this.fdkSrPtr);
      this.fdkInPtr = 0;
      this.fdkInCap = 0;
      this.fdkPcmPtr = 0;
      this.fdkPcmSizePtr = 0;
      this.fdkChPtr = 0;
      this.fdkSrPtr = 0;
    }
  }

  private releaseCodecHandles(): void {
    if (this.fdkMod && this.fdkOpen) {
      try {
        this.fdkMod._decoder_close();
      } catch {
        // ignore
      }
      this.fdkOpen = false;
      this.fdkAscKey = '';
    }
    if (this.mpgDecoder) {
      try {
        this.mpgDecoder.free();
      } catch {
        // ignore
      }
      this.mpgDecoder = null;
    }
  }

  private async ensureFdkAacLoaded(): Promise<void> {
    if (this.fdkMod || this.fdkLoading) return;
    this.fdkLoading = true;
    try {
      const mod = await loadFdkAacWasm();
      this.fdkMod = mod;
      this.fdkPcmPtr = mod._malloc(FDK_PCM_CAPACITY_SAMPLES * 2);
      this.fdkPcmSizePtr = mod._malloc(4);
      this.fdkChPtr = mod._malloc(4);
      this.fdkSrPtr = mod._malloc(4);
    } finally {
      this.fdkLoading = false;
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

  private ensureFdkInputBuf(requiredBytes: number): number {
    if (!this.fdkMod) return 0;
    if (this.fdkInPtr && requiredBytes <= this.fdkInCap) {
      return this.fdkInPtr;
    }
    const nextCap = Math.max(requiredBytes, Math.max(4096, this.fdkInCap * 2));
    const ptr = this.fdkMod._malloc(nextCap);
    if (!ptr) throw new Error('FDK-AAC WASM malloc failed');
    if (this.fdkInPtr) this.fdkMod._free(this.fdkInPtr);
    this.fdkInPtr = ptr;
    this.fdkInCap = nextCap;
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

    try {
      if (this.selection.codec === 'DAB+') {
        return this.processDabPlusLogicalFrame(logicalFrame);
      }
      return this.processClassicMp2LogicalFrame(logicalFrame);
    } catch (err) {
      this.status.error = err instanceof Error ? err.message : String(err);
      return [];
    }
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

    // Extract live DLS text, DL Plus tags, and MOT Slideshow album art from PAD chunks
    for (const pad of sf.padChunks) {
      const upd = this.padDecoder.process(pad.xpad, pad.fpad, true);
      if (upd.labelUpdated) {
        this.status.dlsText = upd.label || null;
        this.status.dlPlusItems = upd.dlPlusItems;
        this.status.dlPlusItemRunning = upd.dlPlusItemRunning;
      }
      if (upd.slide) {
        this.status.motSlide = upd.slide;
        this.status.motSlideCount++;
      }
    }

    const mod = this.fdkMod;
    if (!mod) return [];

    // Re-initialize FDK-AAC decoder when AudioSpecificConfig changes (or first superframe)
    if (!this.fdkOpen || this.fdkAscKey !== sf.format.ascKey) {
      if (this.fdkOpen) {
        mod._decoder_close();
        this.fdkOpen = false;
      }
      const initRc = mod._decoder_init(FDK_TT_MP4_RAW);
      if (initRc !== 0) {
        this.status.error = `FDK-AAC init failed (code ${initRc})`;
        return [];
      }
      const asc = sf.format.audioSpecificConfig;
      const ascPtr = this.ensureFdkInputBuf(asc.length);
      mod.HEAPU8.set(asc, ascPtr);
      const cfgRc = mod._decoder_set_config(ascPtr, asc.length);
      if (cfgRc !== 0) {
        mod._decoder_close();
        this.status.error = `FDK-AAC config failed (code ${cfgRc})`;
        return [];
      }
      this.fdkOpen = true;
      this.fdkAscKey = sf.format.ascKey;
      this.status.error = null;
      this.resampler.reset();
    }

    const chunks: DabDecodedAudioChunk[] = [];
    for (const au of sf.accessUnits) {
      const inPtr = this.ensureFdkInputBuf(au.length);
      mod.HEAPU8.set(au, inPtr);
      mod.HEAP32[this.fdkPcmSizePtr >> 2] = 0;
      mod.HEAP32[this.fdkChPtr >> 2] = 0;
      mod.HEAP32[this.fdkSrPtr >> 2] = 0;

      const rc = mod._decoder_decode(
        inPtr,
        au.length,
        this.fdkPcmPtr,
        this.fdkPcmSizePtr,
        this.fdkChPtr,
        this.fdkSrPtr,
      );
      if (rc !== 0) continue;

      const totalSamples = mod.HEAP32[this.fdkPcmSizePtr >> 2];
      const numCh = mod.HEAP32[this.fdkChPtr >> 2];
      const decodedRate = mod.HEAP32[this.fdkSrPtr >> 2] || sf.format.sampleRateHz;
      if (totalSamples <= 0 || numCh <= 0) continue;

      const numFrames = Math.floor(totalSamples / numCh);
      const pcmI16 = new Int16Array(mod.HEAP16.buffer, this.fdkPcmPtr, totalSamples);
      const scale = 1 / 32768;

      const left = new Float32Array(numFrames);
      const right = new Float32Array(numFrames);
      if (numCh >= 2) {
        for (let i = 0; i < numFrames; i++) {
          left[i] = pcmI16[i * numCh] * scale;
          right[i] = pcmI16[i * numCh + 1] * scale;
        }
      } else {
        for (let i = 0; i < numFrames; i++) {
          const s = pcmI16[i] * scale;
          left[i] = s;
          right[i] = s;
        }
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
      const lsf = (frame[1] & 0x08) === 0;
      const bitrateKbps = this.selection?.bitrateKbps ?? 128;
      if (!lsf) {
        const scfCrcLen = bitrateKbps < 56 ? 2 : 4;
        const bodyEnd = frame.length - 2 - scfCrcLen;
        if (bodyEnd > 4) {
          const xpadRegion = frame.subarray(4, bodyEnd);
          const fpad = frame.subarray(frame.length - 2, frame.length);
          const upd = this.padDecoder.process(xpadRegion, fpad, false);
          if (upd.labelUpdated) {
            this.status.dlsText = upd.label || null;
            this.status.dlPlusItems = upd.dlPlusItems;
            this.status.dlPlusItemRunning = upd.dlPlusItemRunning;
          }
          if (upd.slide) {
            this.status.motSlide = upd.slide;
            this.status.motSlideCount++;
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
