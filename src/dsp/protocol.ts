import type {
  AcarsRawFrame,
  AdsbRawFrame,
  IqBurstCapture,
  IsmPulseBurst,
} from '../decoders/types';
import type { DspTelemetry, RnnoiseStatus } from '../types/sdr';
import type { DspPipelineConfig } from './pipeline';

export type DspWorkerInbound =
  | { type: 'init'; config: DspPipelineConfig }
  | { type: 'config'; partial: Partial<DspPipelineConfig> }
  | { type: 'iq'; buffer: ArrayBuffer }
  | { type: 'resetNoiseProfile' }
  | { type: 'reset' };

export type DspWorkerOutbound =
  | { type: 'spectrum'; bins: Float32Array; sampleRateHz: number }
  | { type: 'audio'; samples: Float32Array; sampleRateHz: number }
  | { type: 'burst'; burst: IqBurstCapture }
  | { type: 'adsbFrames'; frames: AdsbRawFrame[] }
  | { type: 'acarsFrames'; frames: AcarsRawFrame[] }
  | { type: 'ismBursts'; bursts: IsmPulseBurst[] }
  | { type: 'telemetry'; telemetry: DspTelemetry }
  | { type: 'rnnoiseStatus'; status: RnnoiseStatus; error?: string };
