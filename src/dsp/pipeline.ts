import { AcarsMultiChannelScanner } from '../decoders/acars/acarsPhy';
import { AdsbPhyScanner } from '../decoders/adsb/adsbPhy';
import { AprsPhyScanner } from '../decoders/aprs/aprsPhy';
import { IqBurstDetector } from '../decoders/burstDetector';
import {
  DabMode1OfdmPhy,
  type DabMscSelection,
  type DabPhyStepResult,
} from '../decoders/dab/dabOfdmPhy';
import { DmrPhyScanner } from '../decoders/dmr/dmrPhy';
import { IsmOokSlicer } from '../decoders/ism/ismPhy';
import {
  LrptOqpskDemodulator,
  type LrptModulationMode,
  type LrptPhyChunkResult,
} from '../decoders/lrpt/lrptPhy';
import { PagerPhyScanner } from '../decoders/pager/pagerPhy';
import { Mpt1327PhyScanner } from '../decoders/mpt1327/mpt1327Phy';
import { TetraPhyScanner } from '../decoders/tetra/tetraPhy';
import { TpmsPhyScanner } from '../decoders/tpms/tpmsPhy';
import { Vdl2MultiChannelScanner } from '../decoders/vdl2/vdl2Phy';
import type {
  AcarsRawFrame,
  AdsbRawFrame,
  AprsRawFrame,
  DmrRawBurst,
  IqBurstCapture,
  IsmPulseBurst,
  Mpt1327RawFrame,
  PagerRawEvent,
  TetraRawBurst,
  TpmsRawBurst,
  Vdl2RawFrame,
} from '../decoders/types';
import type {
  AudioAgcSpeed,
  DemodulationMode,
  DenoiseEngine,
  DspTelemetry,
} from '../types/sdr';
import { AudioAgc, SpectralDenoiser, SquelchGate } from './audioPost';
import { ChannelDecimator } from './decimator';
import { defaultDemodulatorRegistry, type DemodulatorRegistry } from './demodulators/registry';
import type { Demodulator } from './demodulators/types';
import { WfmDemodulator } from './demodulators/wfm';
import { ComplexFft } from './fft';
import { BasebandIqRecorder, type IqRecordingPayload } from './iqRecorder';
import { ComplexNco } from './nco';
import { RnnoiseDenoiser, type RnnoiseStateLike } from './rnnoiseDenoiser';
import {
  AdaptiveNotchFilter,
  ImpulseNoiseBlanker,
  VoiceClarityEq,
} from './voiceClarity';

export interface DspPipelineConfig {
  centerFreqHz: number;
  sampleRateHz: number;
  audioSampleRateHz: number;
  fftSize: number;
  fftSmoothing: number;
  dcRemoval: boolean;
  vfoOffsetHz: number;
  mode: DemodulationMode;
  bandwidthHz: number;
  demodPlaying: boolean;
  squelchEnabled: boolean;
  squelchDb: number;
  audioAgc: AudioAgcSpeed;
  clarityBypass: boolean;
  noiseBlankerEnabled: boolean;
  noiseBlankerThreshold: number;
  autoNotchEnabled: boolean;
  voiceEqEnabled: boolean;
  voiceEqPresenceDb: number;
  denoiseEngine: DenoiseEngine;
  denoiseStrength: number;
  denoiseMix: number;
  loraDecoderEnabled: boolean;
  loraBandwidthHz: number;
  loraBurstThresholdDb: number;
  adsbDecoderEnabled: boolean;
  adsbIncludeDf11: boolean;
  adsbMinSnrDb: number;
  acarsDecoderEnabled?: boolean;
  acarsChannelsHz?: number[];
  vdl2DecoderEnabled?: boolean;
  vdl2ChannelsHz?: number[];
  aprsDecoderEnabled?: boolean;
  tpmsDecoderEnabled?: boolean;
  ismDecoderEnabled?: boolean;
  ismBandwidthHz?: number;
  ismThresholdDb?: number;
  dabDecoderEnabled?: boolean;
  dabSelectedSubchannel?: DabMscSelection | null;
  dmrDecoderEnabled?: boolean;
  tetraDecoderEnabled?: boolean;
  mpt1327DecoderEnabled?: boolean;
  pagerDecoderEnabled?: boolean;
  pagerPocsagEnabled?: boolean;
  pagerFlexEnabled?: boolean;
  sstvDecoderEnabled?: boolean;
  lrptDecoderEnabled?: boolean;
  lrptModMode?: LrptModulationMode;
}

export interface DspProcessResult {
  spectrumDb: Float32Array | null;
  audioSamples: Float32Array | null;
  sstvAudio: { samples: Float32Array; sampleRateHz: number; freqHz: number } | null;
  lrptPhy: (LrptPhyChunkResult & { freqHz: number }) | null;
  burstCapture: IqBurstCapture | null;
  adsbFrames: AdsbRawFrame[];
  acarsFrames: AcarsRawFrame[];
  vdl2Frames: Vdl2RawFrame[];
  vdl2ActiveChannelsHz: number[];
  aprsFrames: AprsRawFrame[];
  tpmsBursts: TpmsRawBurst[];
  ismBursts: IsmPulseBurst[];
  dmrBursts: DmrRawBurst[];
  tetraBursts: TetraRawBurst[];
  mpt1327Frames: Mpt1327RawFrame[];
  pagerEvents: PagerRawEvent[];
  dabResult: DabPhyStepResult | null;
  completedRecording: IqRecordingPayload | null;
  telemetry: DspTelemetry;
}

/** Precomputed uint8 [0..255] -> float32 [-1..+1] lookup table. */
const U8_TO_F32_LUT = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  U8_TO_F32_LUT[i] = (i - 127.5) / 127.5;
}

/**
 * Core framework-agnostic DSP engine.
 * Runs inside the Dedicated DSP Web Worker (or directly in Vitest unit tests).
 */
export class DspPipeline {
  private readonly registry: DemodulatorRegistry;
  private config: DspPipelineConfig;

  private fft: ComplexFft;
  private rawSpectrumDb: Float32Array;
  private smoothedSpectrumDb: Float32Array;
  private hasSmoothedSpectrum = false;
  private fftRing: Float32Array;
  private fftRingCount = 0;

  private nco = new ComplexNco();
  private decimator: ChannelDecimator;
  private demodulator: Demodulator;

  // Voice clarity & audio post-processing stages
  private noiseBlanker = new ImpulseNoiseBlanker();
  private autoNotch = new AdaptiveNotchFilter();
  private voiceEq: VoiceClarityEq;
  private squelch: SquelchGate;
  private audioAgc: AudioAgc;
  private denoiser = new SpectralDenoiser();
  private rnnoise = new RnnoiseDenoiser();

  // Dedicated LoRa / ADS-B protocol decoder taps (independent of audio demod)
  private decoderNco = new ComplexNco();
  private decoderDecimator: ChannelDecimator;
  private burstDetector = new IqBurstDetector();
  private decoderShiftedIq = new Float32Array(0);
  private decoderBasebandIq = new Float32Array(0);
  private adsbScanner = new AdsbPhyScanner();
  private acarsScanner = new AcarsMultiChannelScanner();
  private vdl2Scanner = new Vdl2MultiChannelScanner();
  private aprsNco = new ComplexNco();
  private aprsDecimator: ChannelDecimator;
  private aprsScanner = new AprsPhyScanner();
  private tpmsNco = new ComplexNco();
  private tpmsDecimator: ChannelDecimator;
  private tpmsScanner = new TpmsPhyScanner();
  private ismNco = new ComplexNco();
  private ismDecimator: ChannelDecimator;
  private ismSlicer = new IsmOokSlicer();
  private dmrNco = new ComplexNco();
  private dmrDecimator: ChannelDecimator;
  private dmrScanner = new DmrPhyScanner();
  private tetraNco = new ComplexNco();
  private tetraDecimator: ChannelDecimator;
  private tetraScanner = new TetraPhyScanner();
  private mpt1327Nco = new ComplexNco();
  private mpt1327Decimator: ChannelDecimator;
  private mpt1327Scanner = new Mpt1327PhyScanner();
  private pagerNco = new ComplexNco();
  private pagerDecimator: ChannelDecimator;
  private pagerScanner = new PagerPhyScanner();
  private lrptNco = new ComplexNco();
  private lrptDecimator: ChannelDecimator;
  private lrptDemod = new LrptOqpskDemodulator();
  private dabPhy = new DabMode1OfdmPhy();
  private iqRecorder = new BasebandIqRecorder();

  // Reusable scratch buffers to keep GC pressure near zero
  private f32Iq = new Float32Array(0);
  private shiftedIq = new Float32Array(0);
  private basebandIq = new Float32Array(0);
  private audioScratch = new Float32Array(8192);

  // DC offset removal IIR state
  private dcI = 0;
  private dcQ = 0;

  // Telemetry state
  private smoothedSignalPowerDb = -120;
  private hasPowerSample = false;
  private squelchOpen = false;
  private droppedBuffers = 0;

  constructor(
    initialConfig: DspPipelineConfig,
    registry: DemodulatorRegistry = defaultDemodulatorRegistry,
  ) {
    this.registry = registry;
    this.config = { ...initialConfig };

    this.fft = new ComplexFft(this.config.fftSize);
    this.rawSpectrumDb = new Float32Array(this.config.fftSize);
    this.smoothedSpectrumDb = new Float32Array(this.config.fftSize);
    this.fftRing = new Float32Array(this.config.fftSize * 2);

    this.demodulator = this.registry.create(this.config.mode);
    const targetDemodRate = this.demodulator.getPreferredInputRateHz(this.config.audioSampleRateHz);
    this.decimator = new ChannelDecimator(
      this.config.sampleRateHz,
      targetDemodRate,
      this.config.bandwidthHz,
    );

    this.voiceEq = new VoiceClarityEq(this.config.audioSampleRateHz);
    this.squelch = new SquelchGate(this.config.audioSampleRateHz);
    this.audioAgc = new AudioAgc(this.config.audioSampleRateHz, this.config.audioAgc);
    this.decoderDecimator = new ChannelDecimator(
      this.config.sampleRateHz,
      this.config.loraBandwidthHz * 2,
      this.config.loraBandwidthHz,
    );
    this.aprsDecimator = new ChannelDecimator(this.config.sampleRateHz, 32_000, 12_500);
    this.tpmsDecimator = new ChannelDecimator(this.config.sampleRateHz, 256_000, 140_000);
    this.ismDecimator = new ChannelDecimator(this.config.sampleRateHz, 256_000, 120_000);
    this.dmrDecimator = new ChannelDecimator(this.config.sampleRateHz, 48_000, 12_500);
    this.tetraDecimator = new ChannelDecimator(this.config.sampleRateHz, 72_000, 26_000);
    this.mpt1327Decimator = new ChannelDecimator(this.config.sampleRateHz, 32_000, 12_500);
    this.pagerDecimator = new ChannelDecimator(this.config.sampleRateHz, 32_000, 16_000);
    this.lrptDecimator = new ChannelDecimator(this.config.sampleRateHz, 256_000, 145_000);

    this.reconfigureChannelizer();
    this.reconfigureAudioPost();
    this.reconfigureDecoderTap();
  }

  updateConfig(partial: Partial<DspPipelineConfig>): void {
    const prev = this.config;
    this.config = { ...prev, ...partial };

    if (this.config.fftSize !== prev.fftSize) {
      this.fft = new ComplexFft(this.config.fftSize);
      this.rawSpectrumDb = new Float32Array(this.config.fftSize);
      this.smoothedSpectrumDb = new Float32Array(this.config.fftSize);
      this.fftRing = new Float32Array(this.config.fftSize * 2);
      this.fftRingCount = 0;
      this.hasSmoothedSpectrum = false;
    }

    const modeChanged = this.config.mode !== prev.mode;
    if (modeChanged) {
      this.demodulator = this.registry.create(this.config.mode);
      this.audioAgc.reset();
      this.denoiser.resetNoiseProfile();
    }

    if (this.config.demodPlaying && !prev.demodPlaying) {
      // Fresh demod start: clear stale delay lines so resume is click-free
      this.demodulator.reset();
      this.noiseBlanker.reset();
      this.autoNotch.reset();
      this.voiceEq.reset();
      this.squelch.reset();
      this.audioAgc.reset();
      this.denoiser.reset();
      this.rnnoise.reset();
      this.hasPowerSample = false;
    }

    const prevTunedHz = prev.centerFreqHz + prev.vfoOffsetHz;
    const nextTunedHz = this.config.centerFreqHz + this.config.vfoOffsetHz;
    if (
      !modeChanged &&
      this.demodulator instanceof WfmDemodulator &&
      Math.abs(nextTunedHz - prevTunedHz) > 25_000
    ) {
      this.demodulator.resetRds();
    }

    if (
      modeChanged ||
      this.config.sampleRateHz !== prev.sampleRateHz ||
      this.config.audioSampleRateHz !== prev.audioSampleRateHz ||
      this.config.bandwidthHz !== prev.bandwidthHz ||
      this.config.vfoOffsetHz !== prev.vfoOffsetHz
    ) {
      this.reconfigureChannelizer();
      if (Math.abs(this.config.vfoOffsetHz - prev.vfoOffsetHz) > 5_000) {
        this.denoiser.resetNoiseProfile();
        this.autoNotch.reset();
      }
    }

    if (
      this.config.audioSampleRateHz !== prev.audioSampleRateHz ||
      this.config.squelchEnabled !== prev.squelchEnabled ||
      this.config.squelchDb !== prev.squelchDb ||
      this.config.audioAgc !== prev.audioAgc ||
      this.config.clarityBypass !== prev.clarityBypass ||
      this.config.noiseBlankerEnabled !== prev.noiseBlankerEnabled ||
      this.config.noiseBlankerThreshold !== prev.noiseBlankerThreshold ||
      this.config.autoNotchEnabled !== prev.autoNotchEnabled ||
      this.config.voiceEqEnabled !== prev.voiceEqEnabled ||
      this.config.voiceEqPresenceDb !== prev.voiceEqPresenceDb ||
      this.config.denoiseEngine !== prev.denoiseEngine ||
      this.config.denoiseStrength !== prev.denoiseStrength ||
      this.config.denoiseMix !== prev.denoiseMix
    ) {
      this.reconfigureAudioPost();
    }

    if (
      this.config.centerFreqHz !== prev.centerFreqHz ||
      this.config.sampleRateHz !== prev.sampleRateHz ||
      this.config.vfoOffsetHz !== prev.vfoOffsetHz ||
      this.config.loraDecoderEnabled !== prev.loraDecoderEnabled ||
      this.config.loraBandwidthHz !== prev.loraBandwidthHz ||
      this.config.loraBurstThresholdDb !== prev.loraBurstThresholdDb ||
      this.config.adsbDecoderEnabled !== prev.adsbDecoderEnabled ||
      this.config.adsbIncludeDf11 !== prev.adsbIncludeDf11 ||
      this.config.adsbMinSnrDb !== prev.adsbMinSnrDb ||
      this.config.acarsDecoderEnabled !== prev.acarsDecoderEnabled ||
      this.config.acarsChannelsHz !== prev.acarsChannelsHz ||
      this.config.vdl2DecoderEnabled !== prev.vdl2DecoderEnabled ||
      this.config.vdl2ChannelsHz !== prev.vdl2ChannelsHz ||
      this.config.aprsDecoderEnabled !== prev.aprsDecoderEnabled ||
      this.config.tpmsDecoderEnabled !== prev.tpmsDecoderEnabled ||
      this.config.ismDecoderEnabled !== prev.ismDecoderEnabled ||
      this.config.ismBandwidthHz !== prev.ismBandwidthHz ||
      this.config.ismThresholdDb !== prev.ismThresholdDb ||
      this.config.dabDecoderEnabled !== prev.dabDecoderEnabled ||
      this.config.dabSelectedSubchannel !== prev.dabSelectedSubchannel ||
      this.config.dmrDecoderEnabled !== prev.dmrDecoderEnabled ||
      this.config.tetraDecoderEnabled !== prev.tetraDecoderEnabled ||
      this.config.mpt1327DecoderEnabled !== prev.mpt1327DecoderEnabled ||
      this.config.pagerDecoderEnabled !== prev.pagerDecoderEnabled ||
      this.config.pagerPocsagEnabled !== prev.pagerPocsagEnabled ||
      this.config.pagerFlexEnabled !== prev.pagerFlexEnabled ||
      this.config.lrptDecoderEnabled !== prev.lrptDecoderEnabled ||
      this.config.lrptModMode !== prev.lrptModMode
    ) {
      if (
        this.config.centerFreqHz !== prev.centerFreqHz ||
        this.config.sampleRateHz !== prev.sampleRateHz ||
        this.config.dabDecoderEnabled !== prev.dabDecoderEnabled
      ) {
        this.dabPhy.reset();
      }
      if (this.config.dmrDecoderEnabled !== prev.dmrDecoderEnabled) {
        this.dmrScanner.reset();
      }
      if (
        this.config.tetraDecoderEnabled !== prev.tetraDecoderEnabled ||
        Math.abs(nextTunedHz - prevTunedHz) > 5_000
      ) {
        this.tetraScanner.reset();
      }
      if (
        this.config.mpt1327DecoderEnabled !== prev.mpt1327DecoderEnabled ||
        Math.abs(nextTunedHz - prevTunedHz) > 5_000
      ) {
        this.mpt1327Scanner.reset();
      }
      if (
        this.config.aprsDecoderEnabled !== prev.aprsDecoderEnabled ||
        Math.abs(nextTunedHz - prevTunedHz) > 5_000
      ) {
        this.aprsScanner.reset();
      }
      if (this.config.tpmsDecoderEnabled !== prev.tpmsDecoderEnabled) {
        this.tpmsScanner.reset();
      }
      if (this.config.pagerDecoderEnabled !== prev.pagerDecoderEnabled) {
        this.pagerScanner.reset();
      }
      if (
        this.config.lrptDecoderEnabled !== prev.lrptDecoderEnabled ||
        this.config.lrptModMode !== prev.lrptModMode
      ) {
        this.lrptDemod.reset();
      }
      this.dabPhy.setSelectedSubchannel(this.config.dabSelectedSubchannel ?? null);
      this.reconfigureDecoderTap();
    }
  }

  attachRnnoiseState(state: RnnoiseStateLike): void {
    this.rnnoise.attachState(state);
    this.reconfigureAudioPost();
  }

  resetNoiseProfile(): void {
    this.denoiser.resetNoiseProfile();
  }

  resetRds(): void {
    if (this.demodulator instanceof WfmDemodulator) {
      this.demodulator.resetRds();
    }
  }

  reset(): void {
    this.dcI = 0;
    this.dcQ = 0;
    this.fftRingCount = 0;
    this.hasSmoothedSpectrum = false;
    this.hasPowerSample = false;
    this.smoothedSignalPowerDb = -120;
    this.nco.reset();
    this.decimator.reset();
    this.demodulator.reset();
    this.noiseBlanker.reset();
    this.autoNotch.reset();
    this.voiceEq.reset();
    this.squelch.reset();
    this.audioAgc.reset();
    this.denoiser.reset();
    this.rnnoise.reset();
    this.decoderNco.reset();
    this.decoderDecimator.reset();
    this.burstDetector.reset();
    this.adsbScanner.reset();
    this.acarsScanner.reset();
    this.vdl2Scanner.reset();
    this.aprsNco.reset();
    this.aprsDecimator.reset();
    this.aprsScanner.reset();
    this.tpmsNco.reset();
    this.tpmsDecimator.reset();
    this.tpmsScanner.reset();
    this.ismNco.reset();
    this.ismDecimator.reset();
    this.ismSlicer.reset();
    this.dmrNco.reset();
    this.dmrDecimator.reset();
    this.dmrScanner.reset();
    this.tetraNco.reset();
    this.tetraDecimator.reset();
    this.tetraScanner.reset();
    this.mpt1327Nco.reset();
    this.mpt1327Decimator.reset();
    this.mpt1327Scanner.reset();
    this.pagerNco.reset();
    this.pagerDecimator.reset();
    this.pagerScanner.reset();
    this.lrptNco.reset();
    this.lrptDecimator.reset();
    this.lrptDemod.reset();
    this.dabPhy.reset();
    this.iqRecorder.reset();
  }

  startIqRecording(maxDurationSec = 5): void {
    this.iqRecorder.start({
      centerFreqHz: this.config.centerFreqHz,
      vfoOffsetHz: this.config.vfoOffsetHz,
      inputSampleRateHz: this.config.sampleRateHz,
      maxDurationSec,
    });
  }

  stopIqRecording(): IqRecordingPayload | null {
    return this.iqRecorder.stop();
  }

  get iqRecordingStatus(): {
    recording: boolean;
    elapsedSec: number;
    maxDurationSec: number;
    sampleRateHz: number;
  } {
    return {
      recording: this.iqRecorder.isRecording,
      elapsedSec: this.iqRecorder.elapsedSec,
      maxDurationSec: this.iqRecorder.maxDurationSec,
      sampleRateHz: this.iqRecorder.sampleRateHz,
    };
  }

  recordDroppedBuffer(): void {
    this.droppedBuffers++;
  }

  private reconfigureChannelizer(): void {
    const meta = this.demodulator.meta;
    // Shift passband center for single-sideband modes so symmetric LPF isolates USB or LSB
    let mixerOffsetHz = this.config.vfoOffsetHz;
    if (meta.sideband === 'upper') {
      mixerOffsetHz += this.config.bandwidthHz * 0.5;
    } else if (meta.sideband === 'lower') {
      mixerOffsetHz -= this.config.bandwidthHz * 0.5;
    }

    this.nco.configure(mixerOffsetHz, this.config.sampleRateHz);

    const preferredRate = this.demodulator.getPreferredInputRateHz(this.config.audioSampleRateHz);
    const actualDecimRate = this.decimator.configure(
      this.config.sampleRateHz,
      preferredRate,
      this.config.bandwidthHz,
    );
    this.demodulator.configure(actualDecimRate, this.config.bandwidthHz, this.config.audioSampleRateHz);
  }

  private reconfigureAudioPost(): void {
    const active = !this.config.clarityBypass;
    this.noiseBlanker.configure(
      active && this.config.noiseBlankerEnabled,
      this.config.noiseBlankerThreshold,
    );
    this.autoNotch.configure(active && this.config.autoNotchEnabled);
    this.voiceEq.configure(
      this.config.audioSampleRateHz,
      active && this.config.voiceEqEnabled,
      this.config.voiceEqPresenceDb,
    );
    this.denoiser.configure(
      active && this.config.denoiseEngine === 'mmse',
      this.config.denoiseStrength,
      this.config.denoiseMix,
    );
    this.rnnoise.configure(
      active && this.config.denoiseEngine === 'rnnoise',
      this.config.denoiseMix,
    );
    this.squelch.configure(
      this.config.audioSampleRateHz,
      this.config.squelchEnabled,
      this.config.squelchDb,
    );
    this.audioAgc.configure(this.config.audioSampleRateHz, this.config.audioAgc);
  }

  private reconfigureDecoderTap(): void {
    this.decoderNco.configure(this.config.vfoOffsetHz, this.config.sampleRateHz);
    const targetRate = this.config.loraBandwidthHz * 2;
    const actualRate = this.decoderDecimator.configure(
      this.config.sampleRateHz,
      targetRate,
      this.config.loraBandwidthHz * 1.15,
    );
    this.burstDetector.configure(
      this.config.loraDecoderEnabled,
      actualRate,
      this.config.loraBandwidthHz,
      this.config.loraBurstThresholdDb,
    );
    this.adsbScanner.configure(
      this.config.sampleRateHz,
      this.config.adsbIncludeDf11,
      this.config.adsbMinSnrDb,
    );
    if (this.config.acarsDecoderEnabled) {
      const channels =
        this.config.acarsChannelsHz && this.config.acarsChannelsHz.length > 0
          ? this.config.acarsChannelsHz
          : [this.config.centerFreqHz + this.config.vfoOffsetHz];
      this.acarsScanner.configure(this.config.centerFreqHz, this.config.sampleRateHz, channels);
    }
    if (this.config.vdl2DecoderEnabled) {
      const vChannels =
        this.config.vdl2ChannelsHz && this.config.vdl2ChannelsHz.length > 0
          ? this.config.vdl2ChannelsHz
          : [this.config.centerFreqHz + this.config.vfoOffsetHz];
      this.vdl2Scanner.configure(this.config.centerFreqHz, this.config.sampleRateHz, vChannels);
    }
    this.aprsNco.configure(this.config.vfoOffsetHz, this.config.sampleRateHz);
    const aprsRate = this.aprsDecimator.configure(this.config.sampleRateHz, 32_000, 12_500);
    this.aprsScanner.configure(aprsRate);
    this.tpmsNco.configure(this.config.vfoOffsetHz, this.config.sampleRateHz);
    const tpmsRate = this.tpmsDecimator.configure(this.config.sampleRateHz, 256_000, 140_000);
    this.tpmsScanner.configure(tpmsRate);
    this.ismNco.configure(this.config.vfoOffsetHz, this.config.sampleRateHz);
    const ismBw = Math.max(10_000, Math.min(200_000, this.config.ismBandwidthHz ?? 120_000));
    const ismRate = this.ismDecimator.configure(this.config.sampleRateHz, 256_000, ismBw);
    this.ismSlicer.configure(
      Boolean(this.config.ismDecoderEnabled),
      ismRate,
      this.config.ismThresholdDb ?? 9,
    );
    this.dmrNco.configure(this.config.vfoOffsetHz, this.config.sampleRateHz);
    const dmrRate = this.dmrDecimator.configure(this.config.sampleRateHz, 48_000, 12_500);
    this.dmrScanner.configure(dmrRate);
    this.tetraNco.configure(this.config.vfoOffsetHz, this.config.sampleRateHz);
    const tetraRate = this.tetraDecimator.configure(this.config.sampleRateHz, 72_000, 26_000);
    this.tetraScanner.configure(tetraRate);
    this.mpt1327Nco.configure(this.config.vfoOffsetHz, this.config.sampleRateHz);
    const mptRate = this.mpt1327Decimator.configure(this.config.sampleRateHz, 32_000, 12_500);
    this.mpt1327Scanner.configure(mptRate);
    this.pagerNco.configure(this.config.vfoOffsetHz, this.config.sampleRateHz);
    const pagerRate = this.pagerDecimator.configure(this.config.sampleRateHz, 32_000, 16_000);
    this.pagerScanner.configure(
      pagerRate,
      this.config.pagerPocsagEnabled !== false,
      this.config.pagerFlexEnabled !== false,
    );

    // Meteor-M2-4 LRPT 72 ksps OQPSK/QPSK tap: ~256 kHz baseband, 145 kHz channel bandwidth
    this.lrptNco.configure(this.config.vfoOffsetHz, this.config.sampleRateHz);
    const lrptRate = this.lrptDecimator.configure(this.config.sampleRateHz, 256_000, 145_000);
    this.lrptDemod.configure(lrptRate, this.config.lrptModMode ?? 'oqpsk');
  }

  /**
   * Processes one chunk of raw interleaved uint8 I/Q bytes from an IQSource.
   */
  processU8Chunk(rawU8Iq: Uint8Array, samplesPerSecond = 0): DspProcessResult {
    const numComplex = rawU8Iq.byteLength >> 1;
    if (numComplex === 0) {
      return {
        spectrumDb: null,
        audioSamples: null,
        sstvAudio: null,
        lrptPhy: null,
        burstCapture: null,
        adsbFrames: [],
        acarsFrames: [],
        vdl2Frames: [],
        vdl2ActiveChannelsHz: [],
        aprsFrames: [],
        tpmsBursts: [],
        ismBursts: [],
        dmrBursts: [],
        tetraBursts: [],
        mpt1327Frames: [],
        pagerEvents: [],
        dabResult: null,
        completedRecording: null,
        telemetry: this.buildTelemetry(samplesPerSecond),
      };
    }

    if (this.f32Iq.length < numComplex * 2) {
      this.f32Iq = new Float32Array(numComplex * 2);
      this.shiftedIq = new Float32Array(numComplex * 2);
    }

    // 1. Convert U8 -> normalized F32 IQ + optional single-pole IIR DC removal
    const f32 = this.f32Iq;
    if (this.config.dcRemoval) {
      let dcI = this.dcI;
      let dcQ = this.dcQ;
      const alpha = 0.0015;
      for (let n = 0; n < numComplex; n++) {
        const idx = n * 2;
        const i = U8_TO_F32_LUT[rawU8Iq[idx]];
        const q = U8_TO_F32_LUT[rawU8Iq[idx + 1]];
        dcI += alpha * (i - dcI);
        dcQ += alpha * (q - dcQ);
        f32[idx] = i - dcI;
        f32[idx + 1] = q - dcQ;
      }
      this.dcI = dcI;
      this.dcQ = dcQ;
    } else {
      for (let n = 0; n < numComplex; n++) {
        const idx = n * 2;
        f32[idx] = U8_TO_F32_LUT[rawU8Iq[idx]];
        f32[idx + 1] = U8_TO_F32_LUT[rawU8Iq[idx + 1]];
      }
    }

    // 2. Spectrum / Waterfall FFT Branch (always active while streaming)
    const spectrumDb = this.computeSpectrum(f32, numComplex);

    // 3. VFO Channelizer + Demodulator + Voice Clarity + Audio Post-Processing Branch
    let audioSamples: Float32Array | null = null;
    let sstvAudio: { samples: Float32Array; sampleRateHz: number; freqHz: number } | null = null;
    if (this.config.demodPlaying || this.config.sstvDecoderEnabled) {
      this.nco.mix(f32, numComplex, this.shiftedIq);
      // Optional pre-FIR complex IQ impulse noise blanker (leaves waterfall spectrum untouched)
      this.noiseBlanker.processInPlace(this.shiftedIq, numComplex);

      if (this.basebandIq.length < numComplex * 2) {
        this.basebandIq = new Float32Array(numComplex * 2);
      }
      const decimatedCount = this.decimator.process(this.shiftedIq, numComplex, this.basebandIq);

      if (decimatedCount > 0) {
        // Measure in-band channel signal power (dBFS) for S-meter & squelch
        let powerSum = 0;
        const bb = this.basebandIq;
        for (let i = 0; i < decimatedCount; i++) {
          const re = bb[i * 2];
          const im = bb[i * 2 + 1];
          powerSum += re * re + im * im;
        }
        const instPowerDb = 10 * Math.log10(powerSum / decimatedCount + 1e-14);
        if (!this.hasPowerSample) {
          this.smoothedSignalPowerDb = instPowerDb;
          this.hasPowerSample = true;
        } else {
          this.smoothedSignalPowerDb = 0.75 * this.smoothedSignalPowerDb + 0.25 * instPowerDb;
        }

        const maxAudioOut = Math.max(decimatedCount + 64, 4096);
        if (this.audioScratch.length < maxAudioOut) {
          this.audioScratch = new Float32Array(maxAudioOut);
        }

        const produced = this.demodulator.process(bb, decimatedCount, this.audioScratch);
        if (produced > 0) {
          // Tap clean pre-Voice-Clarity demodulated audio for SSTV (~12 kHz boxcar decimation)
          if (this.config.sstvDecoderEnabled) {
            const dec = Math.max(1, Math.round(this.config.audioSampleRateHz / 12_000));
            const outCount = Math.floor(produced / dec);
            if (outCount > 0) {
              const sstvBuf = new Float32Array(outCount);
              const invDec = 1 / dec;
              for (let i = 0; i < outCount; i++) {
                let sum = 0;
                const base = i * dec;
                for (let k = 0; k < dec; k++) sum += this.audioScratch[base + k];
                sstvBuf[i] = sum * invDec;
              }
              sstvAudio = {
                samples: sstvBuf,
                sampleRateHz: this.config.audioSampleRateHz / dec,
                freqHz: this.config.centerFreqHz + this.config.vfoOffsetHz,
              };
            }
          }

          if (this.config.demodPlaying) {
            // Voice Clarity & Post-Processing Order:
            //   a) NLMS Auto-Notch (strips heterodyne whistles / carrier beats)
            //   b) Voice Clarity EQ (300–3000 Hz steep bandpass + 2.2 kHz presence boost)
            //   c) MMSE-LSA Spectral Denoise (when selected — runs pre-AGC for stationary noise PSD)
            //   d) Hang-AGC + safety soft limiter (levels speech into RNNoise's ideal operating range)
            //   e) RNNoise AI Neural Denoiser (when selected — runs post-AGC at optimal speech level)
            //   f) Soft-ramped Squelch Gate (mutes cleanly below threshold with hysteresis)
            this.autoNotch.processInPlace(this.audioScratch, produced);
            this.voiceEq.processInPlace(this.audioScratch, produced);
            this.denoiser.processInPlace(this.audioScratch, produced);
            this.audioAgc.processInPlace(this.audioScratch, produced);
            this.rnnoise.processInPlace(this.audioScratch, produced);
            this.squelchOpen = this.squelch.processInPlace(
              this.audioScratch,
              produced,
              this.smoothedSignalPowerDb,
            );

            audioSamples = new Float32Array(produced);
            audioSamples.set(this.audioScratch.subarray(0, produced));
          } else {
            this.squelchOpen = false;
          }
        }
      }
    } else {
      this.squelchOpen = false;
    }

    // 4. Dedicated Digital Protocol Burst Tap (LoRa 868 MHz — independent of audio playback)
    let burstCapture: IqBurstCapture | null = null;
    if (this.config.loraDecoderEnabled) {
      if (this.decoderShiftedIq.length < numComplex * 2) {
        this.decoderShiftedIq = new Float32Array(numComplex * 2);
        this.decoderBasebandIq = new Float32Array(numComplex * 2);
      }
      this.decoderNco.mix(f32, numComplex, this.decoderShiftedIq);
      const decCount = this.decoderDecimator.process(
        this.decoderShiftedIq,
        numComplex,
        this.decoderBasebandIq,
      );
      if (decCount > 0) {
        burstCapture = this.burstDetector.feed(
          this.decoderBasebandIq,
          decCount,
          this.config.centerFreqHz,
          this.config.centerFreqHz + this.config.vfoOffsetHz,
        );
      }
    }

    // 5. Real-time 1090 MHz ADS-B / Mode S PPM Scanner (runs directly on raw uint8 IQ LUT)
    const adsbFrames = this.config.adsbDecoderEnabled
      ? this.adsbScanner.processU8Iq(rawU8Iq)
      : [];

    // 6. Multi-channel VHF ACARS 2400 bps AM-MSK Scanner
    const acarsFrames = this.config.acarsDecoderEnabled
      ? this.acarsScanner.processF32Iq(f32, numComplex)
      : [];

    // 6b. Multi-channel VHF VDL Mode 2 31.5 kbps D8PSK Scanner
    const vdl2Frames = this.config.vdl2DecoderEnabled
      ? this.vdl2Scanner.processIq(f32, numComplex)
      : [];
    const vdl2ActiveChannelsHz = this.config.vdl2DecoderEnabled
      ? this.vdl2Scanner.getActiveChannelsHz()
      : [];

    // 7. 433/868 MHz ISM OOK Pulse Slicer (~256 kSPS, 120 kHz passband)
    let ismBursts: IsmPulseBurst[] = [];
    if (this.config.ismDecoderEnabled) {
      if (this.decoderShiftedIq.length < numComplex * 2) {
        this.decoderShiftedIq = new Float32Array(numComplex * 2);
        this.decoderBasebandIq = new Float32Array(numComplex * 2);
      }
      this.ismNco.mix(f32, numComplex, this.decoderShiftedIq);
      const ismCount = this.ismDecimator.process(
        this.decoderShiftedIq,
        numComplex,
        this.decoderBasebandIq,
      );
      if (ismCount > 0) {
        ismBursts = this.ismSlicer.processBasebandIq(
          this.decoderBasebandIq,
          ismCount,
          this.config.centerFreqHz + this.config.vfoOffsetHz,
        );
      }
    }

    // 8. DMR 4-FSK 4800 sym/s (9600 bps) 12.5 kHz VFO channel scanner
    let dmrBursts: DmrRawBurst[] = [];
    if (this.config.dmrDecoderEnabled) {
      if (this.decoderShiftedIq.length < numComplex * 2) {
        this.decoderShiftedIq = new Float32Array(numComplex * 2);
        this.decoderBasebandIq = new Float32Array(numComplex * 2);
      }
      this.dmrNco.mix(f32, numComplex, this.decoderShiftedIq);
      const dmrCount = this.dmrDecimator.process(
        this.decoderShiftedIq,
        numComplex,
        this.decoderBasebandIq,
      );
      if (dmrCount > 0) {
        dmrBursts = this.dmrScanner.processBasebandIq(
          this.decoderBasebandIq,
          dmrCount,
          this.config.centerFreqHz + this.config.vfoOffsetHz,
        );
      }
    }

    // 8b. TETRA (18 ksps pi/4-DQPSK) VFO scanner
    let tetraBursts: TetraRawBurst[] = [];
    if (this.config.tetraDecoderEnabled) {
      if (this.decoderShiftedIq.length < numComplex * 2) {
        this.decoderShiftedIq = new Float32Array(numComplex * 2);
        this.decoderBasebandIq = new Float32Array(numComplex * 2);
      }
      this.tetraNco.mix(f32, numComplex, this.decoderShiftedIq);
      const tetraCount = this.tetraDecimator.process(
        this.decoderShiftedIq,
        numComplex,
        this.decoderBasebandIq,
      );
      if (tetraCount > 0) {
        tetraBursts = this.tetraScanner.processBasebandIq(
          this.decoderBasebandIq,
          tetraCount,
          this.config.centerFreqHz + this.config.vfoOffsetHz,
        );
      }
    }

    // 8c. MPT-1327 (1200 bps FFSK analog trunking control channel) VFO scanner
    let mpt1327Frames: Mpt1327RawFrame[] = [];
    if (this.config.mpt1327DecoderEnabled) {
      if (this.decoderShiftedIq.length < numComplex * 2) {
        this.decoderShiftedIq = new Float32Array(numComplex * 2);
        this.decoderBasebandIq = new Float32Array(numComplex * 2);
      }
      this.mpt1327Nco.mix(f32, numComplex, this.decoderShiftedIq);
      const mptCount = this.mpt1327Decimator.process(
        this.decoderShiftedIq,
        numComplex,
        this.decoderBasebandIq,
      );
      if (mptCount > 0) {
        mpt1327Frames = this.mpt1327Scanner.processBasebandIq(
          this.decoderBasebandIq,
          mptCount,
          this.config.centerFreqHz + this.config.vfoOffsetHz,
        );
      }
    }

    // 8d. APRS (1200 bps Bell 202 AFSK / AX.25) VFO scanner
    let aprsFrames: AprsRawFrame[] = [];
    if (this.config.aprsDecoderEnabled) {
      if (this.decoderShiftedIq.length < numComplex * 2) {
        this.decoderShiftedIq = new Float32Array(numComplex * 2);
        this.decoderBasebandIq = new Float32Array(numComplex * 2);
      }
      this.aprsNco.mix(f32, numComplex, this.decoderShiftedIq);
      const aprsCount = this.aprsDecimator.process(
        this.decoderShiftedIq,
        numComplex,
        this.decoderBasebandIq,
      );
      if (aprsCount > 0) {
        aprsFrames = this.aprsScanner.processBasebandIq(
          this.decoderBasebandIq,
          aprsCount,
          this.config.centerFreqHz + this.config.vfoOffsetHz,
        );
      }
    }

    // 8e. TPMS (433.92 / 315 MHz FSK + OOK Manchester tire sensor burst detector)
    let tpmsBursts: TpmsRawBurst[] = [];
    if (this.config.tpmsDecoderEnabled) {
      if (this.decoderShiftedIq.length < numComplex * 2) {
        this.decoderShiftedIq = new Float32Array(numComplex * 2);
        this.decoderBasebandIq = new Float32Array(numComplex * 2);
      }
      this.tpmsNco.mix(f32, numComplex, this.decoderShiftedIq);
      const tpmsCount = this.tpmsDecimator.process(
        this.decoderShiftedIq,
        numComplex,
        this.decoderBasebandIq,
      );
      if (tpmsCount > 0) {
        tpmsBursts = this.tpmsScanner.processBasebandIq(
          this.decoderBasebandIq,
          tpmsCount,
          this.config.centerFreqHz + this.config.vfoOffsetHz,
        );
      }
    }

    // 9. Pager (POCSAG 512/1200/2400 + Motorola FLEX 1600/3200/6400) VFO scanner
    let pagerEvents: PagerRawEvent[] = [];
    if (this.config.pagerDecoderEnabled) {
      if (this.decoderShiftedIq.length < numComplex * 2) {
        this.decoderShiftedIq = new Float32Array(numComplex * 2);
        this.decoderBasebandIq = new Float32Array(numComplex * 2);
      }
      this.pagerNco.mix(f32, numComplex, this.decoderShiftedIq);
      const pagerCount = this.pagerDecimator.process(
        this.decoderShiftedIq,
        numComplex,
        this.decoderBasebandIq,
      );
      if (pagerCount > 0) {
        pagerEvents = this.pagerScanner.processBasebandIq(
          this.decoderBasebandIq,
          pagerCount,
          this.config.centerFreqHz + this.config.vfoOffsetHz,
        );
      }
    }

    // 10. DAB Mode I OFDM PHY (runs natively at 2.048 MSPS)
    const dabResult =
      this.config.dabDecoderEnabled && Math.abs(this.config.sampleRateHz - 2_048_000) <= 50_000
        ? this.dabPhy.processU8Iq(rawU8Iq, this.config.centerFreqHz)
        : null;

    // 11. Meteor-M2-4 LRPT 72 ksps OQPSK / QPSK PHY
    let lrptPhy: (LrptPhyChunkResult & { freqHz: number }) | null = null;
    if (this.config.lrptDecoderEnabled) {
      if (this.decoderShiftedIq.length < numComplex * 2) {
        this.decoderShiftedIq = new Float32Array(numComplex * 2);
        this.decoderBasebandIq = new Float32Array(numComplex * 2);
      }
      this.lrptNco.mix(f32, numComplex, this.decoderShiftedIq);
      const lrptCount = this.lrptDecimator.process(
        this.decoderShiftedIq,
        numComplex,
        this.decoderBasebandIq,
      );
      if (lrptCount > 0) {
        const res = this.lrptDemod.processBasebandIq(this.decoderBasebandIq, lrptCount);
        lrptPhy = {
          ...res,
          freqHz: this.config.centerFreqHz + this.config.vfoOffsetHz,
        };
      }
    }

    // 12. Optional on-demand VFO Baseband I/Q WAV recorder
    const completedRecording = this.iqRecorder.feed(f32, numComplex);

    return {
      spectrumDb,
      audioSamples,
      sstvAudio,
      lrptPhy,
      burstCapture,
      adsbFrames,
      acarsFrames,
      vdl2Frames,
      vdl2ActiveChannelsHz,
      aprsFrames,
      tpmsBursts,
      ismBursts,
      dmrBursts,
      tetraBursts,
      mpt1327Frames,
      pagerEvents,
      dabResult,
      completedRecording,
      telemetry: this.buildTelemetry(samplesPerSecond),
    };
  }

  private computeSpectrum(f32: Float32Array, numComplex: number): Float32Array | null {
    const fftSize = this.fft.size;

    if (numComplex >= fftSize) {
      const startSample = numComplex - fftSize;
      this.fft.computePowerSpectrumDb(f32, startSample, this.rawSpectrumDb);
      this.fftRingCount = 0;
    } else {
      const spaceLeft = fftSize - this.fftRingCount;
      const toCopy = Math.min(spaceLeft, numComplex);
      this.fftRing.set(f32.subarray(0, toCopy * 2), this.fftRingCount * 2);
      this.fftRingCount += toCopy;
      if (this.fftRingCount < fftSize) {
        return null;
      }
      this.fft.computePowerSpectrumDb(this.fftRing, 0, this.rawSpectrumDb);
      this.fftRingCount = 0;
    }

    const alpha = Math.max(0, Math.min(0.96, this.config.fftSmoothing));
    const oneMinus = 1 - alpha;
    const raw = this.rawSpectrumDb;
    const smoothed = this.smoothedSpectrumDb;

    if (!this.hasSmoothedSpectrum) {
      smoothed.set(raw);
      this.hasSmoothedSpectrum = true;
    } else {
      for (let i = 0; i < fftSize; i++) {
        smoothed[i] = alpha * smoothed[i] + oneMinus * raw[i];
      }
    }

    return new Float32Array(smoothed);
  }

  private buildTelemetry(samplesPerSecond: number): DspTelemetry {
    return {
      signalPowerDb: this.smoothedSignalPowerDb,
      squelchOpen: this.squelchOpen,
      agcGainDb: this.audioAgc.gainDb,
      voiceActivity: this.rnnoise.voiceActivity,
      demodPlaying: this.config.demodPlaying,
      droppedBuffers: this.droppedBuffers,
      sampleRateHz: this.config.sampleRateHz,
      audioSampleRateHz: this.config.audioSampleRateHz,
      samplesPerSecond,
      demodMode: this.config.mode,
      demodImplemented: this.demodulator.meta.implemented,
      rds:
        this.config.demodPlaying && this.demodulator instanceof WfmDemodulator
          ? this.demodulator.getRdsSnapshot()
          : null,
    };
  }
}
