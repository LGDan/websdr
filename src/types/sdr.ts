import type { RdsSnapshot } from '../dsp/rds/rdsParser';

export type { RdsSnapshot };

export type DemodulationMode = 'AM' | 'NFM' | 'WFM' | 'LSB' | 'USB';

export type AudioAgcSpeed = 'off' | 'fast' | 'medium' | 'slow';

export type DenoiseEngine = 'off' | 'mmse' | 'rnnoise';

export type RnnoiseStatus = 'idle' | 'loading' | 'ready' | 'error';

export type DirectSamplingMode = 0 | 1 | 2; // 0 = Off, 1 = I-ADC, 2 = Q-ADC (Blog V3 HF)

export type ColormapName = 'classic' | 'viridis' | 'magma' | 'turbo' | 'grayscale';

export type SourceKind = 'webusb' | 'synthetic' | 'webrtc';

export interface DeviceInfo {
  source: SourceKind;
  name: string;
  manufacturer?: string;
  serialNumber?: string;
  tunerName: string;
  gainsTenthsDb: readonly number[];
  minFreqHz: number;
  maxFreqHz: number;
  supportsDirectSampling: boolean;
  supportsBiasTee: boolean;
}

export interface RadioConfig {
  centerFreqHz: number;
  vfoOffsetHz: number;
  sampleRateHz: number;
  gainTenthsDb: number;
  autoGain: boolean;
  ppmCorrection: number;
  directSampling: DirectSamplingMode;
  biasTee: boolean;
  dcRemoval: boolean;
  mode: DemodulationMode;
  bandwidthHz: number;
  demodPlaying: boolean;
  squelchEnabled: boolean;
  squelchDb: number;
  audioAgc: AudioAgcSpeed;
  clarityBypass: boolean;
  noiseBlankerEnabled: boolean;
  noiseBlankerThreshold: number; // power ratio 4..24
  autoNotchEnabled: boolean;
  voiceEqEnabled: boolean;
  voiceEqPresenceDb: number; // 0..8 dB at 2.2 kHz
  denoiseEngine: DenoiseEngine;
  denoiseStrength: number; // 0.0 to 1.0 (MMSE-LSA)
  denoiseMix: number; // 0.0 (dry) to 1.0 (wet)
  volume: number;
  muted: boolean;
}

export interface DisplayConfig {
  fftSize: number;
  fftSmoothing: number; // 0.0 (none) to 0.95 (heavy)
  minDb: number;
  maxDb: number;
  colormap: ColormapName;
  zoom: number; // 1x to 32x
  panNormalized: number; // -0.5 to 0.5 relative to full bandwidth
  waterfallSpeed: number; // 1 to 4 (rows per frame divisor)
  showPeakHold: boolean;
  showRfiMarkers: boolean;
  showBandPlan: boolean;
  showLabels: boolean;
}

export interface DemodulatorMetadata {
  id: DemodulationMode;
  label: string;
  description: string;
  defaultBandwidthHz: number;
  minBandwidthHz: number;
  maxBandwidthHz: number;
  /**
   * 'symmetric': passband is [-bw/2, +bw/2] around VFO
   * 'upper': passband is [0, +bw] above VFO (USB)
   * 'lower': passband is [-bw, 0] below VFO (LSB)
   */
  sideband: 'symmetric' | 'upper' | 'lower';
  implemented: boolean;
}

export interface DspTelemetry {
  signalPowerDb: number;
  squelchOpen: boolean;
  agcGainDb: number;
  voiceActivity: number; // 0..1 from RNNoise VAD
  demodPlaying: boolean;
  droppedBuffers: number;
  sampleRateHz: number;
  audioSampleRateHz: number;
  samplesPerSecond: number;
  demodMode: DemodulationMode;
  demodImplemented: boolean;
  rds?: RdsSnapshot | null;
}

export interface MonitorChannel {
  id: string;
  label: string;
  freqHz: number;
  mode: DemodulationMode;
  bandwidthHz: number;
  enabled: boolean;
}

export type MonitorMode = 'channels' | 'peak';

export interface MonitorConfig {
  enabled: boolean;
  mode?: MonitorMode;
  thresholdDb: number;
  hangTimeMs: number;
  syncModeAndBandwidth: boolean;
  /** In 'peak' mode, ignore ±3 kHz around centerFreqHz to avoid locking onto the RTL-SDR DC spike. */
  peakExcludeDc?: boolean;
  /** Frequencies temporarily skipped / locked out in 'peak' mode. */
  peakIgnoredFreqsHz?: number[];
  /** When true (in Pinned Channels mode), run parallel NCO + decoder taps on all enabled in-span channels simultaneously. */
  parallelDecode?: boolean;
}

export const STANDARD_SAMPLE_RATES = [
  250_000,
  1_024_000,
  1_536_000,
  1_800_000,
  2_000_000,
  2_048_000,
  2_400_000,
  2_560_000,
] as const;

export const STANDARD_FFT_SIZES = [1024, 2048, 4096, 8192] as const;
