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
  DmrVoiceSlotFilter,
  GeoPoint,
  IqBurstCapture,
  IsmDecoderConfig,
  IsmPulseBurst,
  LoraDecoderConfig,
  PagerLiveState,
  PagerRawEvent,
} from './types';

export type DecoderWorkerInbound =
  | { type: 'config'; lora: LoraDecoderConfig; ism?: IsmDecoderConfig }
  | { type: 'setRefPos'; pos: GeoPoint | null }
  | { type: 'burst'; burst: IqBurstCapture }
  | { type: 'adsbFrames'; frames: AdsbRawFrame[] }
  | { type: 'acarsFrames'; frames: AcarsRawFrame[] }
  | { type: 'ismBursts'; bursts: IsmPulseBurst[] }
  | { type: 'dmrBursts'; bursts: DmrRawBurst[] }
  | { type: 'pagerEvents'; events: PagerRawEvent[] }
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
  | {
      type: 'setDmrVoice';
      voiceSlot: DmrVoiceSlotFilter;
      recordEnabled?: boolean;
      audioSampleRateHz?: number;
    }
  | { type: 'clearDmr' }
  | { type: 'clearPager' }
  | { type: 'clearAdsb' }
  | {
      type: 'runLoopback';
      kind: 'meshtastic' | 'lorawan' | 'adsb' | 'acars' | 'ism' | 'dab' | 'dmr' | 'pocsag' | 'flex';
    };

export type DecoderWorkerOutbound =
  | { type: 'packets'; packets: DecodedPacket[]; burstId?: string; durationMs?: number }
  | { type: 'adsbAircraft'; aircraft: AdsbAircraftState[] }
  | { type: 'dmrState'; state: DmrLiveState }
  | { type: 'pagerState'; state: PagerLiveState }
  | {
      type: 'dmrAudio';
      samples: Float32Array;
      sampleRateHz: number;
      timeslot: 1 | 2;
      colorCode: number;
      freqHz: number;
      srcId: number | null;
      dstId: number | null;
      dstIsGroup: boolean;
      talkerAlias: string | null;
      playLive: boolean;
    }
  | { type: 'dmrCallEnded'; timeslot: 1 | 2 }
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
