import type {
  AcarsRawFrame,
  AdsbAircraftState,
  AdsbRawFrame,
  BurstDiagnostic,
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
  | { type: 'clearAdsb' }
  | { type: 'runLoopback'; kind: 'meshtastic' | 'lorawan' | 'adsb' | 'acars' | 'ism' };

export type DecoderWorkerOutbound =
  | { type: 'packets'; packets: DecodedPacket[]; burstId?: string; durationMs?: number }
  | { type: 'adsbAircraft'; aircraft: AdsbAircraftState[] }
  | {
      type: 'burstEvaluated';
      burstId: string;
      decodedCount: number;
      durationMs: number;
      diagnostic: BurstDiagnostic;
    };
