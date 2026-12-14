import type {
  AcarsRawFrame,
  AdsbAircraftState,
  AdsbRawFrame,
  BurstDiagnostic,
  DabAudioStatus,
  DabEnsembleState,
  DabFicBlock,
  DabMscCif,
  DabSelectedSubchannel,
  DabTiiTransmitter,
  DecodedPacket,
  DmrLiveState,
  DmrRawBurst,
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
  | { type: 'dmrBursts'; bursts: DmrRawBurst[] }
  | {
      type: 'dabFic';
      blocks: DabFicBlock[];
      mscCifs?: DabMscCif[];
      tiiTransmitters?: DabTiiTransmitter[];
      freqHz: number;
      synced: boolean;
      snrDb: number;
      cfoHz: number;
    }
  | {
      type: 'selectDabService';
      service: DabSelectedSubchannel | null;
      audioSampleRateHz?: number;
    }
  | { type: 'clearDab'; freqHz?: number }
  | { type: 'clearDmr' }
  | { type: 'clearAdsb' }
  | { type: 'runLoopback'; kind: 'meshtastic' | 'lorawan' | 'adsb' | 'acars' | 'ism' | 'dab' | 'dmr' };

export type DecoderWorkerOutbound =
  | { type: 'packets'; packets: DecodedPacket[]; burstId?: string; durationMs?: number }
  | { type: 'adsbAircraft'; aircraft: AdsbAircraftState[] }
  | { type: 'dmrState'; state: DmrLiveState }
  | { type: 'dabEnsemble'; ensemble: DabEnsembleState }
  | { type: 'dabAudio'; left: Float32Array; right: Float32Array; sampleRateHz: number }
  | { type: 'dabAudioStatus'; status: DabAudioStatus }
  | {
      type: 'burstEvaluated';
      burstId: string;
      decodedCount: number;
      durationMs: number;
      diagnostic: BurstDiagnostic;
    };
