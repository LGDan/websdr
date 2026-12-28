import type { RegionId } from '../data/regionProfiles';
import type { SignalDetectiveReport } from '../dsp/signalDetective';
import type { LrptCompositeMode, LrptStripEvent } from './lrpt/lrptMsuMr';
import type { SstvRowEvent, SstvStatusSnapshot } from './sstv/sstvDecoder';
import type { SstvModeId } from './sstv/sstvModes';
import type {
  AcarsRawFrame,
  AdsbAircraftState,
  AdsbRawFrame,
  AprsLiveState,
  AprsRawFrame,
  BurstDiagnostic,
  DabAudioStatus,
  DabEnsembleState,
  DabFicBlock,
  DabMscCif,
  DabSelectedSubchannel,
  DabTiiTransmitter,
  DecodedPacket,
  DmrAudioFocus,
  DmrLiveState,
  DmrRawBurst,
  DmrVoiceSlotFilter,
  GeoDecoderConfig,
  GeoLiveState,
  GeoPoint,
  GeoRawFrame,
  GsmLiveState,
  GsmRawBurst,
  IqBurstCapture,
  IsmDecoderConfig,
  IsmPulseBurst,
  LoraDecoderConfig,
  LrptLiveState,
  LteLiveState,
  LteRawDetection,
  Mpt1327LiveState,
  Mpt1327RawFrame,
  PagerLiveState,
  PagerRawEvent,
  TetraLiveState,
  TetraRawBurst,
  TpmsDecoderConfig,
  TpmsLiveState,
  TpmsRawBurst,
  Vdl2LiveState,
  Vdl2RawFrame,
} from './types';

export type DecoderWorkerInbound =
  | {
      type: 'config';
      lora: LoraDecoderConfig;
      ism?: IsmDecoderConfig;
      tpms?: TpmsDecoderConfig;
      geo?: GeoDecoderConfig;
    }
  | { type: 'setRefPos'; pos: GeoPoint | null }
  | { type: 'burst'; burst: IqBurstCapture }
  | { type: 'adsbFrames'; frames: AdsbRawFrame[] }
  | { type: 'acarsFrames'; frames: AcarsRawFrame[] }
  | { type: 'vdl2Frames'; frames: Vdl2RawFrame[]; activeChannelsHz?: number[] }
  | { type: 'aprsFrames'; frames: AprsRawFrame[] }
  | { type: 'tpmsBursts'; bursts: TpmsRawBurst[] }
  | { type: 'geoFrames'; frames: GeoRawFrame[] }
  | { type: 'gsmBursts'; bursts: GsmRawBurst[] }
  | { type: 'lteDetections'; detections: LteRawDetection[] }
  | { type: 'ismBursts'; bursts: IsmPulseBurst[] }
  | { type: 'dmrBursts'; bursts: DmrRawBurst[] }
  | { type: 'dmrTrafficBursts'; bursts: DmrRawBurst[] }
  | {
      type: 'setDmrTrafficTap';
      freqHz: number | null;
      slot: 1 | 2 | null;
      srcId?: number | null;
      dstId?: number | null;
      dstIsGroup?: boolean;
    }
  | {
      type: 'setDmrTrafficTaps';
      taps: Array<{
        channelKey: string;
        siteLabel?: string | null;
        freqHz: number;
        lpcn: number;
        slot: 1 | 2;
        srcId?: number | null;
        dstId?: number | null;
        dstIsGroup?: boolean;
      }>;
    }
  | {
      type: 'setDmrAudioFocus';
      focus: DmrAudioFocus;
    }
  | { type: 'tetraBursts'; bursts: TetraRawBurst[] }
  | { type: 'mpt1327Frames'; frames: Mpt1327RawFrame[] }
  | { type: 'pagerEvents'; events: PagerRawEvent[] }
  | { type: 'sstvAudio'; samples: Float32Array; sampleRateHz: number; freqHz: number }
  | { type: 'sstvConfig'; slantMsPerLine?: number; autoSync?: boolean }
  | { type: 'sstvForceStart'; modeId: SstvModeId; freqHz: number }
  | { type: 'sstvStop' }
  | { type: 'clearSstv' }
  | {
      type: 'lrptSoftBits';
      softBits: Int8Array;
      snrDb: number;
      cfoHz: number;
      locked: boolean;
      constellation: Float32Array;
      freqHz: number;
    }
  | { type: 'lrptSetComposite'; compositeMode: LrptCompositeMode }
  | { type: 'clearLrpt' }
  | {
      type: 'analyzeSignal';
      samplesI16: Int16Array;
      sampleRateHz: number;
      tunedFreqHz: number;
      regionId: RegionId;
    }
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
  | { type: 'setDmrLogControl'; enabled: boolean }
  | { type: 'clearDmr' }
  | { type: 'clearTetra' }
  | { type: 'clearMpt1327' }
  | { type: 'clearVdl2' }
  | { type: 'clearAprs' }
  | { type: 'clearTpms' }
  | { type: 'clearGeo' }
  | { type: 'clearGsm' }
  | { type: 'clearLte' }
  | { type: 'clearPager' }
  | { type: 'clearAdsb' }
  | {
      type: 'runLoopback';
      kind:
        | 'meshtastic'
        | 'lorawan'
        | 'adsb'
        | 'acars'
        | 'vdl2'
        | 'aprs'
        | 'tpms'
        | 'geo'
        | 'ism'
        | 'dab'
        | 'dmr'
        | 'tetra'
        | 'mpt1327'
        | 'pocsag'
        | 'flex'
        | 'sstv_pd120'
        | 'sstv_martin1'
        | 'lrpt'
        | 'gsm'
        | 'lte'
        | 'nbiot';
    };

export type DecoderWorkerOutbound =
  | { type: 'packets'; packets: DecodedPacket[]; burstId?: string; durationMs?: number }
  | { type: 'adsbAircraft'; aircraft: AdsbAircraftState[] }
  | { type: 'dmrState'; state: DmrLiveState }
  | { type: 'tetraState'; state: TetraLiveState }
  | { type: 'mpt1327State'; state: Mpt1327LiveState }
  | { type: 'vdl2State'; state: Vdl2LiveState }
  | { type: 'aprsState'; state: AprsLiveState }
  | { type: 'tpmsState'; state: TpmsLiveState }
  | { type: 'geoState'; state: GeoLiveState }
  | { type: 'gsmState'; state: GsmLiveState }
  | { type: 'lteState'; state: LteLiveState }
  | { type: 'pagerState'; state: PagerLiveState }
  | { type: 'sstvRows'; rows: SstvRowEvent[]; status: SstvStatusSnapshot }
  | { type: 'sstvStatus'; status: SstvStatusSnapshot }
  | { type: 'lrptUpdate'; state: LrptLiveState; strips: LrptStripEvent[] }
  | { type: 'signalReport'; report: SignalDetectiveReport }
  | {
      type: 'dmrAudio';
      samples: Float32Array;
      sampleRateHz: number;
      channelKey: string;
      siteLabel?: string | null;
      lpcn?: number | null;
      timeslot: 1 | 2;
      colorCode: number;
      freqHz: number;
      srcId: number | null;
      dstId: number | null;
      dstIsGroup: boolean;
      talkerAlias: string | null;
      playLive: boolean;
      fromTrafficTap?: boolean;
    }
  | { type: 'dmrCallEnded'; channelKey: string; timeslot: 1 | 2; fromTrafficTap?: boolean }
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
