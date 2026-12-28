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
import { GeoLegatoPhyScanner } from '../decoders/geo/geoPhy';
import { GsmPhyScanner } from '../decoders/gsm/gsmPhy';
import { IsmOokSlicer } from '../decoders/ism/ismPhy';
import { LtePhyScanner } from '../decoders/lte/ltePhy';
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
  GeoRawFrame,
  GsmRawBurst,
  IqBurstCapture,
  IsmPulseBurst,
  LteDecoderMode,
  LteRawDetection,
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
  MonitorChannel,
  MonitorConfig,
} from '../types/sdr';
import {
  MonitorScannerEngine,
  type MonitorEvaluation,
} from '../sdr/monitorScanner';
import { AudioAgc, SpectralDenoiser, SquelchGate } from './audioPost';
import { ChannelDecimator } from './decimator';
import { defaultDemodulatorRegistry, type DemodulatorRegistry } from './demodulators/registry';
import type { Demodulator } from './demodulators/types';
import { WfmDemodulator } from './demodulators/wfm';
import { ComplexFft } from './fft';
import { BasebandIqRecorder, type IqRecordingPayload } from './iqRecorder';
import { PreTriggerIqRingBuffer } from './iqRingBuffer';
import { ComplexNco } from './nco';
import { ParallelMonitorTapBank } from './parallelMonitorBank';
import type { WorkerMonitorJump } from './protocol';
import {
  RadiometerIntegrator,
  type RadiometerConfig,
  type RadiometerSnapshot,
} from './radiometer';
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
  geoDecoderEnabled?: boolean;
  ismDecoderEnabled?: boolean;
  ismBandwidthHz?: number;
  ismThresholdDb?: number;
  dabDecoderEnabled?: boolean;
  dabSelectedSubchannel?: DabMscSelection | null;
  dmrDecoderEnabled?: boolean;
  /** Optional legacy single Tier III traffic channel frequency in Hz. */
  dmrTrafficFreqHz?: number | null;
  /** Up to 6 simultaneous in-span Tier III traffic channel frequencies in Hz (runs alongside Main VFO CC). */
  dmrTrafficFreqsHz?: number[];
  /** Up to 4 additional simultaneous in-span Tier III TSCC control channel frequencies in Hz. */
  dmrTsccFreqsHz?: number[];
  tetraDecoderEnabled?: boolean;
  mpt1327DecoderEnabled?: boolean;
  pagerDecoderEnabled?: boolean;
  pagerPocsagEnabled?: boolean;
  pagerFlexEnabled?: boolean;
  sstvDecoderEnabled?: boolean;
  lrptDecoderEnabled?: boolean;
  lrptModMode?: LrptModulationMode;
  gsmDecoderEnabled?: boolean;
  lteDecoderEnabled?: boolean;
  lteDecoderMode?: LteDecoderMode;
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
  geoFrames: GeoRawFrame[];
  gsmBursts: GsmRawBurst[];
  lteDetections: LteRawDetection[];
  ismBursts: IsmPulseBurst[];
  dmrBursts: DmrRawBurst[];
  dmrTrafficBursts: DmrRawBurst[];
  tetraBursts: TetraRawBurst[];
  mpt1327Frames: Mpt1327RawFrame[];
  pagerEvents: PagerRawEvent[];
  dabResult: DabPhyStepResult | null;
  completedRecording: IqRecordingPayload | null;
  radiometerSlice: RadiometerSnapshot | null;
  monitorUpdate: {
    evaluation: MonitorEvaluation;
    jumped?: WorkerMonitorJump;
    parallelActiveChannelIds: string[];
  } | null;
  telemetry: DspTelemetry;
}

interface VfoDecoderAccumulator {
  burstCapture: IqBurstCapture | null;
  ismBursts: IsmPulseBurst[];
  tpmsBursts: TpmsRawBurst[];
  geoFrames: GeoRawFrame[];
  gsmBursts: GsmRawBurst[];
  lteDetections: LteRawDetection[];
  aprsFrames: AprsRawFrame[];
  dmrBursts: DmrRawBurst[];
  tetraBursts: TetraRawBurst[];
  mpt1327Frames: Mpt1327RawFrame[];
  pagerEvents: PagerRawEvent[];
  lrptPhy: (LrptPhyChunkResult & { freqHz: number }) | null;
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
  private linearPowerScratch: Float32Array;
  private hasSmoothedSpectrum = false;
  private fftRing: Float32Array;
  private fftRingCount = 0;
  private radiometer: RadiometerIntegrator;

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
  private geoNco = new ComplexNco();
  private geoDecimator: ChannelDecimator;
  private geoScanner = new GeoLegatoPhyScanner();
  private ismNco = new ComplexNco();
  private ismDecimator: ChannelDecimator;
  private ismSlicer = new IsmOokSlicer();
  private dmrNco = new ComplexNco();
  private dmrDecimator: ChannelDecimator;
  private dmrScanner = new DmrPhyScanner();
  private dmrTrafficTaps = new Map<
    string,
    {
      channelKey: string;
      freqHz: number;
      offsetHz: number;
      sampleRateHz: number;
      nco: ComplexNco;
      decimator: ChannelDecimator;
      scanner: DmrPhyScanner;
    }
  >();
  private dmrTsccTaps = new Map<
    string,
    {
      channelKey: string;
      freqHz: number;
      offsetHz: number;
      sampleRateHz: number;
      nco: ComplexNco;
      decimator: ChannelDecimator;
      scanner: DmrPhyScanner;
    }
  >();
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
  private gsmNco = new ComplexNco();
  private gsmDecimator: ChannelDecimator;
  private gsmScanner = new GsmPhyScanner();
  private lteNco = new ComplexNco();
  private lteDecimator: ChannelDecimator;
  private lteScanner = new LtePhyScanner();
  private dabPhy = new DabMode1OfdmPhy();
  private iqRecorder = new BasebandIqRecorder();

  // In-worker Auto-Monitor + 160 ms Pre-Trigger Raw IQ Ring Buffer ("time-machine" rewind)
  private monitorEngine = new MonitorScannerEngine();
  private monitorChannels: MonitorChannel[] = [];
  private monitorConfig: MonitorConfig = {
    enabled: false,
    mode: 'channels',
    thresholdDb: -55,
    hangTimeMs: 1200,
    syncModeAndBandwidth: true,
    peakExcludeDc: true,
    peakIgnoredFreqsHz: [],
  };
  private monitorViewStartNorm = 0;
  private monitorViewEndNorm = 1;
  private monitorSliceDb: Float32Array;
  private monitorMaxDb: Float32Array;
  private preTriggerRing: PreTriggerIqRingBuffer;
  private replayF32 = new Float32Array(0);
  private parallelBank = new ParallelMonitorTapBank();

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
    this.linearPowerScratch = new Float32Array(this.config.fftSize);
    this.radiometer = new RadiometerIntegrator(this.config.fftSize);
    this.monitorSliceDb = new Float32Array(this.config.fftSize);
    this.monitorMaxDb = new Float32Array(this.config.fftSize);
    this.fftRing = new Float32Array(this.config.fftSize * 2);
    this.preTriggerRing = new PreTriggerIqRingBuffer(this.config.sampleRateHz, 160);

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
    this.geoDecimator = new ChannelDecimator(this.config.sampleRateHz, 512_000, 240_000);
    this.ismDecimator = new ChannelDecimator(this.config.sampleRateHz, 256_000, 120_000);
    this.dmrDecimator = new ChannelDecimator(this.config.sampleRateHz, 48_000, 12_500);
    this.tetraDecimator = new ChannelDecimator(this.config.sampleRateHz, 72_000, 26_000);
    this.mpt1327Decimator = new ChannelDecimator(this.config.sampleRateHz, 32_000, 12_500);
    this.pagerDecimator = new ChannelDecimator(this.config.sampleRateHz, 32_000, 16_000);
    this.lrptDecimator = new ChannelDecimator(this.config.sampleRateHz, 256_000, 145_000);
    this.gsmDecimator = new ChannelDecimator(this.config.sampleRateHz, 512_000, 220_000);
    this.lteDecimator = new ChannelDecimator(this.config.sampleRateHz, 256_000, 200_000);

    this.reconfigureChannelizer();
    this.reconfigureAudioPost();
    this.reconfigureDecoderTap();
    this.reconfigureParallelBank();
  }

  updateConfig(partial: Partial<DspPipelineConfig>): void {
    const prev = this.config;
    this.config = { ...prev, ...partial };

    if (this.config.fftSize !== prev.fftSize) {
      this.fft = new ComplexFft(this.config.fftSize);
      this.rawSpectrumDb = new Float32Array(this.config.fftSize);
      this.smoothedSpectrumDb = new Float32Array(this.config.fftSize);
      this.linearPowerScratch = new Float32Array(this.config.fftSize);
      this.radiometer.resize(this.config.fftSize);
      this.monitorSliceDb = new Float32Array(this.config.fftSize);
      this.monitorMaxDb = new Float32Array(this.config.fftSize);
      this.fftRing = new Float32Array(this.config.fftSize * 2);
      this.fftRingCount = 0;
      this.hasSmoothedSpectrum = false;
    }

    if (
      this.config.sampleRateHz !== prev.sampleRateHz ||
      this.config.centerFreqHz !== prev.centerFreqHz
    ) {
      this.preTriggerRing.configure(this.config.sampleRateHz);
      this.preTriggerRing.clear();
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
      this.config.geoDecoderEnabled !== prev.geoDecoderEnabled ||
      this.config.ismDecoderEnabled !== prev.ismDecoderEnabled ||
      this.config.ismBandwidthHz !== prev.ismBandwidthHz ||
      this.config.ismThresholdDb !== prev.ismThresholdDb ||
      this.config.dabDecoderEnabled !== prev.dabDecoderEnabled ||
      this.config.dabSelectedSubchannel !== prev.dabSelectedSubchannel ||
      this.config.dmrDecoderEnabled !== prev.dmrDecoderEnabled ||
      this.config.dmrTrafficFreqHz !== prev.dmrTrafficFreqHz ||
      this.config.dmrTrafficFreqsHz !== prev.dmrTrafficFreqsHz ||
      this.config.dmrTsccFreqsHz !== prev.dmrTsccFreqsHz ||
      this.config.tetraDecoderEnabled !== prev.tetraDecoderEnabled ||
      this.config.mpt1327DecoderEnabled !== prev.mpt1327DecoderEnabled ||
      this.config.pagerDecoderEnabled !== prev.pagerDecoderEnabled ||
      this.config.pagerPocsagEnabled !== prev.pagerPocsagEnabled ||
      this.config.pagerFlexEnabled !== prev.pagerFlexEnabled ||
      this.config.lrptDecoderEnabled !== prev.lrptDecoderEnabled ||
      this.config.lrptModMode !== prev.lrptModMode ||
      this.config.gsmDecoderEnabled !== prev.gsmDecoderEnabled ||
      this.config.lteDecoderEnabled !== prev.lteDecoderEnabled ||
      this.config.lteDecoderMode !== prev.lteDecoderMode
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
        if (!this.config.dmrDecoderEnabled) {
          this.dmrTrafficTaps.clear();
          this.dmrTsccTaps.clear();
        }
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
      if (this.config.geoDecoderEnabled !== prev.geoDecoderEnabled) {
        this.geoScanner.reset();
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
      if (
        this.config.gsmDecoderEnabled !== prev.gsmDecoderEnabled ||
        Math.abs(nextTunedHz - prevTunedHz) > 40_000
      ) {
        this.gsmScanner.reset();
      }
      if (
        this.config.lteDecoderEnabled !== prev.lteDecoderEnabled ||
        this.config.lteDecoderMode !== prev.lteDecoderMode ||
        Math.abs(nextTunedHz - prevTunedHz) > 50_000
      ) {
        this.lteScanner.reset();
      }
      this.dabPhy.setSelectedSubchannel(this.config.dabSelectedSubchannel ?? null);
      this.reconfigureDecoderTap();
      this.reconfigureParallelBank();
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
    this.geoNco.reset();
    this.geoDecimator.reset();
    this.geoScanner.reset();
    this.ismNco.reset();
    this.ismDecimator.reset();
    this.ismSlicer.reset();
    this.dmrNco.reset();
    this.dmrDecimator.reset();
    this.dmrScanner.reset();
    for (const tap of this.dmrTrafficTaps.values()) {
      tap.nco.reset();
      tap.decimator.reset();
      tap.scanner.reset();
    }
    for (const tap of this.dmrTsccTaps.values()) {
      tap.nco.reset();
      tap.decimator.reset();
      tap.scanner.reset();
    }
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
    this.gsmNco.reset();
    this.gsmDecimator.reset();
    this.gsmScanner.reset();
    this.lteNco.reset();
    this.lteDecimator.reset();
    this.lteScanner.reset();
    this.dabPhy.reset();
    this.iqRecorder.reset();
    this.monitorEngine.reset();
    this.preTriggerRing.clear();
    this.parallelBank.reset();
    this.radiometer.resetIntegration();
  }

  public configureRadiometer(partial: Partial<RadiometerConfig>): void {
    this.radiometer.configure(partial);
  }

  public captureRadiometerReference(): boolean {
    return this.radiometer.captureReference();
  }

  public clearRadiometerReference(): void {
    this.radiometer.clearReference();
  }

  public resetRadiometer(nowMs: number = performance.now()): void {
    this.radiometer.resetIntegration(nowMs);
  }

  public getRadiometerSnapshot(nowMs: number = performance.now()): RadiometerSnapshot | null {
    return this.radiometer.buildSnapshot(nowMs, false);
  }

  get isRadiometerEnabled(): boolean {
    return this.radiometer.isEnabled;
  }

  public setMonitorState(
    channels: MonitorChannel[],
    config: MonitorConfig,
    viewStartNorm: number,
    viewEndNorm: number,
  ): void {
    this.monitorChannels = channels;
    this.monitorConfig = config;
    this.monitorViewStartNorm = viewStartNorm;
    this.monitorViewEndNorm = viewEndNorm;
    if (!config.enabled) {
      this.preTriggerRing.clear();
    }
    this.reconfigureParallelBank();
  }

  private reconfigureParallelBank(): void {
    const parallelEnabled =
      (this.monitorConfig.mode ?? 'channels') === 'channels' &&
      Boolean(this.monitorConfig.parallelDecode);
    this.parallelBank.configure(
      parallelEnabled,
      this.config.centerFreqHz,
      this.config.sampleRateHz,
      this.monitorChannels,
      {
        loraEnabled: this.config.loraDecoderEnabled,
        loraBandwidthHz: this.config.loraBandwidthHz,
        loraBurstThresholdDb: this.config.loraBurstThresholdDb,
        ismEnabled: Boolean(this.config.ismDecoderEnabled),
        ismBandwidthHz: this.config.ismBandwidthHz ?? 120_000,
        ismThresholdDb: this.config.ismThresholdDb ?? 9,
        tpmsEnabled: Boolean(this.config.tpmsDecoderEnabled),
        geoEnabled: Boolean(this.config.geoDecoderEnabled),
        aprsEnabled: Boolean(this.config.aprsDecoderEnabled),
        dmrEnabled: Boolean(this.config.dmrDecoderEnabled),
        tetraEnabled: Boolean(this.config.tetraDecoderEnabled),
        mpt1327Enabled: Boolean(this.config.mpt1327DecoderEnabled),
        pagerEnabled: Boolean(this.config.pagerDecoderEnabled),
        pagerPocsagEnabled: this.config.pagerPocsagEnabled !== false,
        pagerFlexEnabled: this.config.pagerFlexEnabled !== false,
      },
    );
  }

  public resetMonitor(): void {
    this.monitorEngine.reset();
  }

  private hasAnyVfoProtocolDecoderEnabled(): boolean {
    const c = this.config;
    return Boolean(
      c.loraDecoderEnabled ||
        c.ismDecoderEnabled ||
        c.tpmsDecoderEnabled ||
        c.geoDecoderEnabled ||
        c.aprsDecoderEnabled ||
        c.dmrDecoderEnabled ||
        c.tetraDecoderEnabled ||
        c.mpt1327DecoderEnabled ||
        c.pagerDecoderEnabled ||
        c.lrptDecoderEnabled ||
        c.gsmDecoderEnabled ||
        (c.lteDecoderEnabled && c.lteDecoderMode === 'nbiot'),
    );
  }

  private resetVfoProtocolDecoders(): void {
    this.decoderNco.reset();
    this.decoderDecimator.reset();
    this.burstDetector.reset();
    this.ismNco.reset();
    this.ismDecimator.reset();
    this.ismSlicer.reset();
    this.tpmsNco.reset();
    this.tpmsDecimator.reset();
    this.tpmsScanner.reset();
    this.geoNco.reset();
    this.geoDecimator.reset();
    this.geoScanner.reset();
    this.aprsNco.reset();
    this.aprsDecimator.reset();
    this.aprsScanner.reset();
    this.dmrNco.reset();
    this.dmrDecimator.reset();
    this.dmrScanner.reset();
    for (const tap of this.dmrTrafficTaps.values()) {
      tap.nco.reset();
      tap.decimator.reset();
      tap.scanner.reset();
    }
    for (const tap of this.dmrTsccTaps.values()) {
      tap.nco.reset();
      tap.decimator.reset();
      tap.scanner.reset();
    }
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
    this.gsmNco.reset();
    this.gsmDecimator.reset();
    this.gsmScanner.reset();
    this.lteNco.reset();
    this.lteDecimator.reset();
    this.lteScanner.reset();
  }

  /**
   * Computes an unsmoothed max-hold FFT across up to 4 slices inside the current IQ chunk
   * so short 2–15 ms digital bursts anywhere inside the chunk are caught immediately.
   */
  private computeMonitorMaxSpectrum(f32: Float32Array, numComplex: number): Float32Array {
    const fftSize = this.fft.size;
    if (numComplex < fftSize * 2) {
      return this.rawSpectrumDb;
    }
    const numSlices = Math.min(4, Math.floor(numComplex / fftSize));
    const stride = Math.floor((numComplex - fftSize) / Math.max(1, numSlices - 1));
    const maxDb = this.monitorMaxDb;
    const sliceDb = this.monitorSliceDb;
    maxDb.fill(-Infinity);
    for (let s = 0; s < numSlices; s++) {
      const start = s * stride;
      this.fft.computePowerSpectrumDb(f32, start, sliceDb);
      for (let i = 0; i < fftSize; i++) {
        if (sliceDb[i] > maxDb[i]) maxDb[i] = sliceDb[i];
      }
    }
    return maxDb;
  }

  /** Runs all VFO-centered protocol decoders on `f32` (used for both pre-trigger rewind and live chunks). */
  private runVfoProtocolDecoders(
    f32: Float32Array,
    numComplex: number,
    acc: VfoDecoderAccumulator,
    skipParallelHandled = false,
    nowMs = Date.now(),
  ): void {
    const tunedHz = this.config.centerFreqHz + this.config.vfoOffsetHz;
    if (this.decoderShiftedIq.length < numComplex * 2) {
      this.decoderShiftedIq = new Float32Array(numComplex * 2);
      this.decoderBasebandIq = new Float32Array(numComplex * 2);
    }

    if (!skipParallelHandled) {
      if (this.config.loraDecoderEnabled) {
        this.decoderNco.mix(f32, numComplex, this.decoderShiftedIq);
        const decCount = this.decoderDecimator.process(
          this.decoderShiftedIq,
          numComplex,
          this.decoderBasebandIq,
        );
        if (decCount > 0) {
          const cap = this.burstDetector.feed(
            this.decoderBasebandIq,
            decCount,
            this.config.centerFreqHz,
            tunedHz,
          );
          if (cap) acc.burstCapture = cap;
        }
      }

      if (this.config.ismDecoderEnabled) {
        this.ismNco.mix(f32, numComplex, this.decoderShiftedIq);
        const ismCount = this.ismDecimator.process(
          this.decoderShiftedIq,
          numComplex,
          this.decoderBasebandIq,
        );
        if (ismCount > 0) {
          const rx = this.ismSlicer.processBasebandIq(this.decoderBasebandIq, ismCount, tunedHz);
          for (const b of rx) acc.ismBursts.push(b);
        }
      }

      if (this.config.dmrDecoderEnabled) {
        this.dmrNco.mix(f32, numComplex, this.decoderShiftedIq);
        const dmrCount = this.dmrDecimator.process(
          this.decoderShiftedIq,
          numComplex,
          this.decoderBasebandIq,
        );
        if (dmrCount > 0) {
          const rx = this.dmrScanner.processBasebandIq(this.decoderBasebandIq, dmrCount, tunedHz);
          for (const b of rx) {
            b.channelKey = 'cc';
            acc.dmrBursts.push(b);
          }
        }
      }

      if (this.config.tetraDecoderEnabled) {
        this.tetraNco.mix(f32, numComplex, this.decoderShiftedIq);
        const tetraCount = this.tetraDecimator.process(
          this.decoderShiftedIq,
          numComplex,
          this.decoderBasebandIq,
        );
        if (tetraCount > 0) {
          const rx = this.tetraScanner.processBasebandIq(
            this.decoderBasebandIq,
            tetraCount,
            tunedHz,
          );
          for (const b of rx) acc.tetraBursts.push(b);
        }
      }

      if (this.config.mpt1327DecoderEnabled) {
        this.mpt1327Nco.mix(f32, numComplex, this.decoderShiftedIq);
        const mptCount = this.mpt1327Decimator.process(
          this.decoderShiftedIq,
          numComplex,
          this.decoderBasebandIq,
        );
        if (mptCount > 0) {
          const rx = this.mpt1327Scanner.processBasebandIq(
            this.decoderBasebandIq,
            mptCount,
            tunedHz,
          );
          for (const f of rx) acc.mpt1327Frames.push(f);
        }
      }

      if (this.config.aprsDecoderEnabled) {
        this.aprsNco.mix(f32, numComplex, this.decoderShiftedIq);
        const aprsCount = this.aprsDecimator.process(
          this.decoderShiftedIq,
          numComplex,
          this.decoderBasebandIq,
        );
        if (aprsCount > 0) {
          const rx = this.aprsScanner.processBasebandIq(
            this.decoderBasebandIq,
            aprsCount,
            tunedHz,
          );
          for (const f of rx) acc.aprsFrames.push(f);
        }
      }

      if (this.config.tpmsDecoderEnabled) {
        this.tpmsNco.mix(f32, numComplex, this.decoderShiftedIq);
        const tpmsCount = this.tpmsDecimator.process(
          this.decoderShiftedIq,
          numComplex,
          this.decoderBasebandIq,
        );
        if (tpmsCount > 0) {
          const rx = this.tpmsScanner.processBasebandIq(
            this.decoderBasebandIq,
            tpmsCount,
            tunedHz,
          );
          for (const b of rx) acc.tpmsBursts.push(b);
        }
      }

      if (this.config.geoDecoderEnabled) {
        this.geoNco.mix(f32, numComplex, this.decoderShiftedIq);
        const geoCount = this.geoDecimator.process(
          this.decoderShiftedIq,
          numComplex,
          this.decoderBasebandIq,
        );
        if (geoCount > 0) {
          const rx = this.geoScanner.processBasebandIq(
            this.decoderBasebandIq,
            geoCount,
            tunedHz,
          );
          for (const fr of rx) acc.geoFrames.push(fr);
        }
      }

      if (this.config.pagerDecoderEnabled) {
        this.pagerNco.mix(f32, numComplex, this.decoderShiftedIq);
        const pagerCount = this.pagerDecimator.process(
          this.decoderShiftedIq,
          numComplex,
          this.decoderBasebandIq,
        );
        if (pagerCount > 0) {
          const rx = this.pagerScanner.processBasebandIq(
            this.decoderBasebandIq,
            pagerCount,
            tunedHz,
          );
          for (const e of rx) acc.pagerEvents.push(e);
        }
      }
    }

    if (this.config.lrptDecoderEnabled) {
      this.lrptNco.mix(f32, numComplex, this.decoderShiftedIq);
      const lrptCount = this.lrptDecimator.process(
        this.decoderShiftedIq,
        numComplex,
        this.decoderBasebandIq,
      );
      if (lrptCount > 0) {
        const res = this.lrptDemod.processBasebandIq(this.decoderBasebandIq, lrptCount);
        acc.lrptPhy = { ...res, freqHz: tunedHz };
      }
    }

    if (this.config.gsmDecoderEnabled) {
      this.gsmNco.mix(f32, numComplex, this.decoderShiftedIq);
      const gsmCount = this.gsmDecimator.process(
        this.decoderShiftedIq,
        numComplex,
        this.decoderBasebandIq,
      );
      if (gsmCount > 0) {
        const rx = this.gsmScanner.processBasebandIq(
          this.decoderBasebandIq,
          gsmCount,
          tunedHz,
        );
        for (const b of rx) acc.gsmBursts.push(b);
      }
    }

    if (
      this.config.lteDecoderEnabled &&
      this.config.lteDecoderMode === 'nbiot' &&
      !this.lteScanner.isCoolingDown(nowMs)
    ) {
      this.lteNco.mix(f32, numComplex, this.decoderShiftedIq);
      const lteCount = this.lteDecimator.process(
        this.decoderShiftedIq,
        numComplex,
        this.decoderBasebandIq,
      );
      if (lteCount > 0) {
        const rx = this.lteScanner.processIq(this.decoderBasebandIq, lteCount, tunedHz, nowMs);
        for (const d of rx) acc.lteDetections.push(d);
      }
    }
  }

  /** Replays up to 150 ms of buffered pre-trigger raw IQ through VFO decoders after a monitor jump. */
  private replayPreTriggerIq(acc: VfoDecoderAccumulator, skipParallelHandled = false): number {
    const raw = this.preTriggerRing.extractLatest(150);
    const totalComplex = raw.byteLength >>> 1;
    if (totalComplex === 0) return 0;

    const sliceComplex = 16_384;
    if (this.replayF32.length < sliceComplex * 2) {
      this.replayF32 = new Float32Array(sliceComplex * 2);
    }
    const dcI = this.config.dcRemoval ? this.dcI : 0;
    const dcQ = this.config.dcRemoval ? this.dcQ : 0;

    for (let off = 0; off < totalComplex; off += sliceComplex) {
      const cnt = Math.min(sliceComplex, totalComplex - off);
      const f32 = this.replayF32;
      const byteBase = off * 2;
      for (let n = 0; n < cnt; n++) {
        const idx = n * 2;
        f32[idx] = U8_TO_F32_LUT[raw[byteBase + idx]] - dcI;
        f32[idx + 1] = U8_TO_F32_LUT[raw[byteBase + idx + 1]] - dcQ;
      }
      this.runVfoProtocolDecoders(f32, cnt, acc, skipParallelHandled);
    }

    return Number(((totalComplex / this.config.sampleRateHz) * 1000).toFixed(1));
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
    this.geoNco.configure(this.config.vfoOffsetHz, this.config.sampleRateHz);
    const geoRate = this.geoDecimator.configure(this.config.sampleRateHz, 512_000, 240_000);
    this.geoScanner.configure(geoRate);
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

    // Reconcile persistent multi-channel DMR traffic taps (up to 6 simultaneous in-span LCNs!)
    const desiredTrafficFreqs: number[] = [];
    if (Array.isArray(this.config.dmrTrafficFreqsHz) && this.config.dmrTrafficFreqsHz.length > 0) {
      for (const f of this.config.dmrTrafficFreqsHz) {
        if (Number.isFinite(f) && f > 0) desiredTrafficFreqs.push(f);
        if (desiredTrafficFreqs.length >= 6) break;
      }
    } else if (
      this.config.dmrTrafficFreqHz !== null &&
      this.config.dmrTrafficFreqHz !== undefined &&
      this.config.dmrTrafficFreqHz > 0
    ) {
      desiredTrafficFreqs.push(this.config.dmrTrafficFreqHz);
    }

    const activeKeys = new Set<string>();
    const halfSpan = this.config.sampleRateHz * 0.46;
    for (const freqHz of desiredTrafficFreqs) {
      if (Math.abs(freqHz - this.config.centerFreqHz) > halfSpan) continue;
      const channelKey = `f:${Math.round(freqHz / 500) * 500}`;
      if (activeKeys.has(channelKey)) continue;
      activeKeys.add(channelKey);
      let tap = this.dmrTrafficTaps.get(channelKey);
      const tOff = freqHz - this.config.centerFreqHz;
      if (!tap) {
        const decimator = new ChannelDecimator(this.config.sampleRateHz, 48_000, 12_500);
        const tRate = decimator.configure(this.config.sampleRateHz, 48_000, 12_500);
        const nco = new ComplexNco();
        nco.configure(tOff, this.config.sampleRateHz);
        const scanner = new DmrPhyScanner(tRate);
        tap = {
          channelKey,
          freqHz,
          offsetHz: tOff,
          sampleRateHz: this.config.sampleRateHz,
          nco,
          decimator,
          scanner,
        };
        this.dmrTrafficTaps.set(channelKey, tap);
      } else if (
        Math.abs(tap.offsetHz - tOff) > 10 ||
        tap.sampleRateHz !== this.config.sampleRateHz
      ) {
        // Only reconfigure an existing tap if SDR center freq or sample rate changed;
        // adding/removing sibling LCNs leaves active taps completely uninterrupted!
        tap.freqHz = freqHz;
        tap.offsetHz = tOff;
        tap.sampleRateHz = this.config.sampleRateHz;
        tap.nco.configure(tOff, this.config.sampleRateHz);
        const tRate = tap.decimator.configure(this.config.sampleRateHz, 48_000, 12_500);
        tap.scanner.configure(tRate);
      }
    }
    for (const existingKey of Array.from(this.dmrTrafficTaps.keys())) {
      if (!activeKeys.has(existingKey)) {
        this.dmrTrafficTaps.delete(existingKey);
      }
    }

    // Reconcile persistent extra Tier III TSCC Control Channel taps (up to 4 simultaneous extra TSCCs!)
    const desiredTsccFreqs = Array.isArray(this.config.dmrTsccFreqsHz)
      ? this.config.dmrTsccFreqsHz.filter((f) => Number.isFinite(f) && f > 0).slice(0, 4)
      : [];
    const activeTsccKeys = new Set<string>();
    const mainTunedHz = this.config.centerFreqHz + this.config.vfoOffsetHz;
    for (const freqHz of desiredTsccFreqs) {
      if (Math.abs(freqHz - this.config.centerFreqHz) > halfSpan) continue;
      if (Math.abs(freqHz - mainTunedHz) <= 3_500) continue; // Already decoded by Main VFO
      const channelKey = `tscc:${Math.round(freqHz / 500) * 500}`;
      if (activeTsccKeys.has(channelKey)) continue;
      activeTsccKeys.add(channelKey);
      let tap = this.dmrTsccTaps.get(channelKey);
      const tOff = freqHz - this.config.centerFreqHz;
      if (!tap) {
        const decimator = new ChannelDecimator(this.config.sampleRateHz, 48_000, 12_500);
        const tRate = decimator.configure(this.config.sampleRateHz, 48_000, 12_500);
        const nco = new ComplexNco();
        nco.configure(tOff, this.config.sampleRateHz);
        const scanner = new DmrPhyScanner(tRate);
        tap = {
          channelKey,
          freqHz,
          offsetHz: tOff,
          sampleRateHz: this.config.sampleRateHz,
          nco,
          decimator,
          scanner,
        };
        this.dmrTsccTaps.set(channelKey, tap);
      } else if (
        Math.abs(tap.offsetHz - tOff) > 10 ||
        tap.sampleRateHz !== this.config.sampleRateHz
      ) {
        tap.freqHz = freqHz;
        tap.offsetHz = tOff;
        tap.sampleRateHz = this.config.sampleRateHz;
        tap.nco.configure(tOff, this.config.sampleRateHz);
        const tRate = tap.decimator.configure(this.config.sampleRateHz, 48_000, 12_500);
        tap.scanner.configure(tRate);
      }
    }
    for (const existingKey of Array.from(this.dmrTsccTaps.keys())) {
      if (!activeTsccKeys.has(existingKey)) {
        this.dmrTsccTaps.delete(existingKey);
      }
    }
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

    // 2G GSM-900/1800 ARFCN tap: ~512 kHz baseband, 220 kHz channel bandwidth
    this.gsmNco.configure(this.config.vfoOffsetHz, this.config.sampleRateHz);
    const gsmRate = this.gsmDecimator.configure(this.config.sampleRateHz, 512_000, 220_000);
    this.gsmScanner.configure(gsmRate);

    // 4G LTE (wideband 2.048 MSPS) / NB-IoT (VFO ~256 kHz; 220 kHz skips redundant Stage 3 FIR since OFDM FFT isolates subcarriers)
    const lteMode = this.config.lteDecoderMode ?? 'lte';
    this.lteNco.configure(this.config.vfoOffsetHz, this.config.sampleRateHz);
    const lteNbRate = this.lteDecimator.configure(this.config.sampleRateHz, 256_000, 220_000);
    this.lteScanner.configure(
      lteMode === 'nbiot' ? lteNbRate : this.config.sampleRateHz,
      lteMode,
    );
  }

  /**
   * Processes one chunk of raw interleaved uint8 I/Q bytes from an IQSource.
   */
  processU8Chunk(rawU8Iq: Uint8Array, samplesPerSecond = 0, nowMs = Date.now()): DspProcessResult {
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
        geoFrames: [],
        gsmBursts: [],
        lteDetections: [],
        ismBursts: [],
        dmrBursts: [],
        dmrTrafficBursts: [],
        tetraBursts: [],
        mpt1327Frames: [],
        pagerEvents: [],
        dabResult: null,
        completedRecording: null,
        radiometerSlice: null,
        monitorUpdate: null,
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

    // 2a. Full-duty-cycle Linear-Power Radiometer Integration (Radio Astronomy mode)
    let radiometerSlice: RadiometerSnapshot | null = null;
    if (this.radiometer.isEnabled) {
      const fftSize = this.fft.size;
      const numBlocks = Math.floor(numComplex / fftSize);
      for (let b = 0; b < numBlocks; b++) {
        this.fft.computePowerSpectrumDb(
          f32,
          b * fftSize,
          this.monitorSliceDb,
          this.linearPowerScratch,
        );
        this.radiometer.accumulateFrame(
          this.linearPowerScratch,
          this.config.sampleRateHz,
          this.config.centerFreqHz,
          nowMs,
        );
      }
      if (this.radiometer.isSliceReady(nowMs)) {
        radiometerSlice = this.radiometer.buildSnapshot(nowMs, true);
      }
    }

    // 2b. In-Worker Auto-Monitor (runs BEFORE VFO Audio & Decoders -> zero Main Thread round-trip!)
    //     When a new channel or peak triggers, re-tune synchronously and replay up to 150 ms of
    //     buffered pre-trigger raw IQ into active VFO decoders so bursts are caught from sample 0!
    const vfoAcc: VfoDecoderAccumulator = {
      burstCapture: null,
      ismBursts: [],
      tpmsBursts: [],
      geoFrames: [],
      gsmBursts: [],
      lteDetections: [],
      aprsFrames: [],
      dmrBursts: [],
      tetraBursts: [],
      mpt1327Frames: [],
      pagerEvents: [],
      lrptPhy: null,
    };
    let monitorUpdate: {
      evaluation: MonitorEvaluation;
      jumped?: WorkerMonitorJump;
      parallelActiveChannelIds: string[];
    } | null = null;
    const monitorActive =
      this.monitorChannels.length > 0 || this.monitorConfig.mode === 'peak';
    if (spectrumDb && monitorActive) {
      const monitorBins = this.monitorConfig.enabled
        ? this.computeMonitorMaxSpectrum(f32, numComplex)
        : this.rawSpectrumDb;
      const evalRes = this.monitorEngine.evaluate(
        monitorBins,
        this.config.centerFreqHz,
        this.config.sampleRateHz,
        nowMs,
        this.monitorChannels,
        this.monitorConfig,
        {
          viewStartNorm: this.monitorViewStartNorm,
          viewEndNorm: this.monitorViewEndNorm,
          vfoBandwidthHz: this.config.bandwidthHz,
        },
      );

      let jumped: WorkerMonitorJump | undefined;
      if (evalRes.jumpToChannel) {
        const target = evalRes.jumpToChannel;
        const maxOff = Math.round(this.config.sampleRateHz * 0.48);
        const nextOffset = Math.max(
          -maxOff,
          Math.min(maxOff, Math.round(target.freqHz - this.config.centerFreqHz)),
        );
        const nextMode = this.monitorConfig.syncModeAndBandwidth ? target.mode : this.config.mode;
        const nextBw = this.monitorConfig.syncModeAndBandwidth
          ? target.bandwidthHz
          : this.config.bandwidthHz;
        const modeChanged = nextMode !== this.config.mode;
        this.config.vfoOffsetHz = nextOffset;
        this.config.mode = nextMode;
        this.config.bandwidthHz = nextBw;
        if (modeChanged) {
          this.demodulator = this.registry.create(nextMode);
          this.audioAgc.reset();
          this.denoiser.resetNoiseProfile();
        }
        this.reconfigureChannelizer();
        this.reconfigureDecoderTap();
        this.resetVfoProtocolDecoders();
        const ownedByParallel = this.parallelBank.hasTapNear(
          this.config.centerFreqHz + nextOffset,
          6_000,
        );
        const shouldReplay =
          this.hasAnyVfoProtocolDecoderEnabled() &&
          (!ownedByParallel || Boolean(this.config.lrptDecoderEnabled));
        const replayedMs = shouldReplay ? this.replayPreTriggerIq(vfoAcc, ownedByParallel) : 0;
        jumped = { vfoOffsetHz: nextOffset, mode: nextMode, bandwidthHz: nextBw, replayedMs };
      } else if (evalRes.jumpToFreqHz !== null) {
        const maxOff = Math.round(this.config.sampleRateHz * 0.48);
        const nextOffset = Math.max(
          -maxOff,
          Math.min(maxOff, Math.round(evalRes.jumpToFreqHz - this.config.centerFreqHz)),
        );
        this.config.vfoOffsetHz = nextOffset;
        this.reconfigureChannelizer();
        this.reconfigureDecoderTap();
        this.resetVfoProtocolDecoders();
        const ownedByParallel = this.parallelBank.hasTapNear(
          this.config.centerFreqHz + nextOffset,
          6_000,
        );
        const shouldReplay =
          this.hasAnyVfoProtocolDecoderEnabled() &&
          (!ownedByParallel || Boolean(this.config.lrptDecoderEnabled));
        const replayedMs = shouldReplay ? this.replayPreTriggerIq(vfoAcc, ownedByParallel) : 0;
        jumped = {
          vfoOffsetHz: nextOffset,
          mode: this.config.mode,
          bandwidthHz: this.config.bandwidthHz,
          replayedMs,
        };
      }

      monitorUpdate = {
        evaluation: evalRes,
        jumped,
        parallelActiveChannelIds: this.parallelBank.getActiveChannelIds(),
      };
    }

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

    // 4a. Option B — Parallel Multi-Channel Pinned Monitor Taps (simultaneous continuous decode)
    if (this.parallelBank.activeCount > 0) {
      this.parallelBank.processF32Iq(f32, numComplex, vfoAcc);
    }

    // 4b. VFO-Centered Protocol Decoders (LoRa, ISM, DMR, TETRA, MPT-1327, APRS, TPMS, Pager, LRPT)
    //     Skip parallel-handled protocols when Main VFO sits on a parallel-owned channel (zero duplicates)
    if (this.hasAnyVfoProtocolDecoderEnabled()) {
      const mainVfoOwnedByParallel = this.parallelBank.hasTapNear(
        this.config.centerFreqHz + this.config.vfoOffsetHz,
        6_000,
      );
      if (!mainVfoOwnedByParallel || this.config.lrptDecoderEnabled) {
        this.runVfoProtocolDecoders(f32, numComplex, vfoAcc, mainVfoOwnedByParallel, nowMs);
      }
    }

    // 5. Wideband / Multi-Channel PHYs (independent of single VFO position)
    const adsbFrames = this.config.adsbDecoderEnabled
      ? this.adsbScanner.processU8Iq(rawU8Iq)
      : [];
    const acarsFrames = this.config.acarsDecoderEnabled
      ? this.acarsScanner.processF32Iq(f32, numComplex)
      : [];
    const vdl2Frames = this.config.vdl2DecoderEnabled
      ? this.vdl2Scanner.processIq(f32, numComplex)
      : [];
    const vdl2ActiveChannelsHz = this.config.vdl2DecoderEnabled
      ? this.vdl2Scanner.getActiveChannelsHz()
      : [];
    const dabResult =
      this.config.dabDecoderEnabled && Math.abs(this.config.sampleRateHz - 2_048_000) <= 50_000
        ? this.dabPhy.processU8Iq(rawU8Iq, this.config.centerFreqHz)
        : null;
    if (
      this.config.lteDecoderEnabled &&
      (this.config.lteDecoderMode ?? 'lte') === 'lte' &&
      this.config.sampleRateHz >= 1_900_000 &&
      !this.lteScanner.isCoolingDown(nowMs)
    ) {
      const lteRx = this.lteScanner.processIq(f32, numComplex, this.config.centerFreqHz, nowMs);
      for (const d of lteRx) vfoAcc.lteDetections.push(d);
    }

    // 5a-extra. Simultaneous Extra Tier III TSCC Control Channel Taps (routed into dmrBursts with 'tscc:<hz>' keys)
    if (this.config.dmrDecoderEnabled && this.dmrTsccTaps.size > 0) {
      if (this.decoderShiftedIq.length < numComplex * 2) {
        this.decoderShiftedIq = new Float32Array(numComplex * 2);
      }
      if (this.decoderBasebandIq.length < numComplex * 2) {
        this.decoderBasebandIq = new Float32Array(numComplex * 2);
      }
      const halfSpan = this.config.sampleRateHz * 0.46;
      for (const tap of this.dmrTsccTaps.values()) {
        if (Math.abs(tap.freqHz - this.config.centerFreqHz) > halfSpan) continue;
        if (this.parallelBank.hasTapNear(tap.freqHz, 3_500)) continue; // Avoid duplicating a parallel monitor tap
        tap.nco.mix(f32, numComplex, this.decoderShiftedIq);
        const cCount = tap.decimator.process(
          this.decoderShiftedIq,
          numComplex,
          this.decoderBasebandIq,
        );
        if (cCount > 0) {
          const rx = tap.scanner.processBasebandIq(this.decoderBasebandIq, cCount, tap.freqHz);
          for (const b of rx) {
            b.channelKey = tap.channelKey;
            vfoAcc.dmrBursts.push(b);
          }
        }
      }
    }

    // 5b. Simultaneous Multi-Channel DMR Tier III Traffic Tap Bank (up to 6 parallel LCNs alongside CC!)
    const dmrTrafficBursts: DmrRawBurst[] = [];
    if (this.config.dmrDecoderEnabled && this.dmrTrafficTaps.size > 0) {
      if (this.decoderShiftedIq.length < numComplex * 2) {
        this.decoderShiftedIq = new Float32Array(numComplex * 2);
      }
      if (this.decoderBasebandIq.length < numComplex * 2) {
        this.decoderBasebandIq = new Float32Array(numComplex * 2);
      }
      const halfSpan = this.config.sampleRateHz * 0.46;
      for (const tap of this.dmrTrafficTaps.values()) {
        if (Math.abs(tap.freqHz - this.config.centerFreqHz) > halfSpan) continue;
        tap.nco.mix(f32, numComplex, this.decoderShiftedIq);
        const tCount = tap.decimator.process(
          this.decoderShiftedIq,
          numComplex,
          this.decoderBasebandIq,
        );
        if (tCount > 0) {
          const rx = tap.scanner.processBasebandIq(this.decoderBasebandIq, tCount, tap.freqHz);
          for (const b of rx) {
            b.channelKey = tap.channelKey;
            dmrTrafficBursts.push(b);
          }
        }
      }
    }

    // 6. Maintain 160 ms rolling pre-trigger raw IQ buffer when Monitor + VFO decoder are active
    if (this.monitorConfig.enabled && this.hasAnyVfoProtocolDecoderEnabled()) {
      this.preTriggerRing.push(rawU8Iq);
    }

    // 7. Optional on-demand VFO Baseband I/Q WAV recorder
    const completedRecording = this.iqRecorder.feed(f32, numComplex);

    return {
      spectrumDb,
      audioSamples,
      sstvAudio,
      lrptPhy: vfoAcc.lrptPhy,
      burstCapture: vfoAcc.burstCapture,
      adsbFrames,
      acarsFrames,
      vdl2Frames,
      vdl2ActiveChannelsHz,
      aprsFrames: vfoAcc.aprsFrames,
      tpmsBursts: vfoAcc.tpmsBursts,
      geoFrames: vfoAcc.geoFrames,
      gsmBursts: vfoAcc.gsmBursts,
      lteDetections: vfoAcc.lteDetections,
      ismBursts: vfoAcc.ismBursts,
      dmrBursts: vfoAcc.dmrBursts,
      dmrTrafficBursts,
      tetraBursts: vfoAcc.tetraBursts,
      mpt1327Frames: vfoAcc.mpt1327Frames,
      pagerEvents: vfoAcc.pagerEvents,
      dabResult,
      completedRecording,
      radiometerSlice,
      monitorUpdate,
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
