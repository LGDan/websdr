import type {
  AcarsRawFrame,
  AdsbRawFrame,
  AprsRawFrame,
  DabFicBlock,
  DabMscCif,
  DabTiiTransmitter,
  DmrRawBurst,
  GeoRawFrame,
  GsmRawBurst,
  IqBurstCapture,
  IsmPulseBurst,
  LteRawDetection,
  Mpt1327RawFrame,
  PagerRawEvent,
  TetraRawBurst,
  TpmsRawBurst,
  Vdl2RawFrame,
} from '../decoders/types';
import type {
  DemodulationMode,
  DspTelemetry,
  MonitorChannel,
  MonitorConfig,
  RnnoiseStatus,
} from '../types/sdr';
import type { MonitorEvaluation } from '../sdr/monitorScanner';
import type { IqRecordingPayload } from './iqRecorder';
import type { DspPipelineConfig } from './pipeline';
import type { TempestConfig, TempestRasterFrame } from '../decoders/tempest/tempestEngine';
import type { RadiometerConfig, RadiometerSnapshot } from './radiometer';

export interface WorkerMonitorJump {
  vfoOffsetHz: number;
  mode: DemodulationMode;
  bandwidthHz: number;
  replayedMs: number;
}

export type DspWorkerInbound =
  | { type: 'init'; config: DspPipelineConfig }
  | { type: 'config'; partial: Partial<DspPipelineConfig> }
  | { type: 'iq'; buffer: ArrayBuffer }
  | {
      type: 'setMonitor';
      channels: MonitorChannel[];
      config: MonitorConfig;
      viewStartNorm: number;
      viewEndNorm: number;
    }
  | { type: 'resetMonitor' }
  | { type: 'startIqRecord'; maxDurationSec?: number; purpose?: 'download' | 'analyze' }
  | { type: 'stopIqRecord' }
  | { type: 'setRadiometer'; partial: Partial<RadiometerConfig> }
  | { type: 'captureRadiometerRef' }
  | { type: 'clearRadiometerRef' }
  | { type: 'resetRadiometer' }
  | { type: 'setTempest'; partial: Partial<TempestConfig> }
  | { type: 'resetTempest' }
  | { type: 'resetNoiseProfile' }
  | { type: 'resetRds' }
  | { type: 'reset' };

export type DspWorkerOutbound =
  | { type: 'spectrum'; bins: Float32Array; sampleRateHz: number }
  | { type: 'audio'; samples: Float32Array; sampleRateHz: number }
  | { type: 'burst'; burst: IqBurstCapture }
  | { type: 'adsbFrames'; frames: AdsbRawFrame[] }
  | { type: 'acarsFrames'; frames: AcarsRawFrame[] }
  | { type: 'vdl2Frames'; frames: Vdl2RawFrame[]; activeChannelsHz: number[] }
  | { type: 'aprsFrames'; frames: AprsRawFrame[] }
  | { type: 'tpmsBursts'; bursts: TpmsRawBurst[] }
  | { type: 'geoFrames'; frames: GeoRawFrame[] }
  | { type: 'gsmBursts'; bursts: GsmRawBurst[] }
  | { type: 'lteDetections'; detections: LteRawDetection[] }
  | { type: 'ismBursts'; bursts: IsmPulseBurst[] }
  | { type: 'dmrBursts'; bursts: DmrRawBurst[] }
  | { type: 'dmrTrafficBursts'; bursts: DmrRawBurst[] }
  | { type: 'tetraBursts'; bursts: TetraRawBurst[] }
  | { type: 'mpt1327Frames'; frames: Mpt1327RawFrame[] }
  | { type: 'pagerEvents'; events: PagerRawEvent[] }
  | { type: 'sstvAudio'; samples: Float32Array; sampleRateHz: number; freqHz: number }
  | {
      type: 'lrptSoftBits';
      softBits: Int8Array;
      snrDb: number;
      cfoHz: number;
      locked: boolean;
      constellation: Float32Array;
      freqHz: number;
    }
  | {
      type: 'dabFic';
      blocks: DabFicBlock[];
      mscCifs: DabMscCif[];
      tiiTransmitters: DabTiiTransmitter[];
      freqHz: number;
      synced: boolean;
      snrDb: number;
      cfoHz: number;
    }
  | {
      type: 'iqRecordingStatus';
      recording: boolean;
      elapsedSec: number;
      maxDurationSec: number;
      sampleRateHz: number;
    }
  | { type: 'iqRecordingReady'; recording: IqRecordingPayload; purpose: 'download' | 'analyze' }
  | { type: 'telemetry'; telemetry: DspTelemetry }
  | { type: 'radiometer'; snapshot: RadiometerSnapshot }
  | { type: 'tempestFrame'; frame: TempestRasterFrame }
  | {
      type: 'monitorUpdate';
      evaluation: MonitorEvaluation;
      jumped?: WorkerMonitorJump;
      parallelActiveChannelIds?: string[];
    }
  | { type: 'rnnoiseStatus'; status: RnnoiseStatus; error?: string };
