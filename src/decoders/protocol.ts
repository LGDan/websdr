import type {
  AcarsRawFrame,
  AdsbAircraftState,
  AdsbRawFrame,
  BurstDiagnostic,
  DabEnsembleState,
  DabFicBlock,
  DecodedPacket,
  GeoPoint,
  IqBurstCapture,
  IsmDecoderConfig,
  IsmPulseBurst,
  LoraDecoderConfig,
} from './types';

export type DecoderWorkerInbound =
  | { type: 'config'; lora: LoraDecoderConfig; ism?: IsmDecoderConfig }
  | { type: 'setRefPos'; pos: GeoPoint | null }
  | { type: 'burst'; burst: IqBurstCapture }
  | { type: 'adsbFrames'; frames: AdsbRawFrame[] }
  | { type: 'acarsFrames'; frames: AcarsRawFrame[] }
  | { type: 'ismBursts'; bursts: IsmPulseBurst[] }
  | {
      type: 'dabFic';
      blocks: DabFicBlock[];
      freqHz: number;
      synced: boolean;
      snrDb: number;
      cfoHz: number;
    }
  | { type: 'clearDab'; freqHz?: number }
  | { type: 'clearAdsb' }
  | { type: 'runLoopback'; kind: 'meshtastic' | 'lorawan' | 'adsb' | 'acars' | 'ism' | 'dab' };

export type DecoderWorkerOutbound =
  | { type: 'packets'; packets: DecodedPacket[]; burstId?: string; durationMs?: number }
  | { type: 'adsbAircraft'; aircraft: AdsbAircraftState[] }
  | { type: 'dabEnsemble'; ensemble: DabEnsembleState }
  | {
      type: 'burstEvaluated';
      burstId: string;
      decodedCount: number;
      durationMs: number;
      diagnostic: BurstDiagnostic;
    };
