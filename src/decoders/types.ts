export type LoraSpreadFactor = 7 | 8 | 9 | 10 | 11 | 12;

export type LoraProfileId =
  | 'meshtastic_eu868'
  | 'lorawan_eu868_auto'
  | 'custom';

export interface LoraDecoderConfig {
  enabled: boolean;
  profile: LoraProfileId;
  bandwidthHz: 125_000 | 250_000;
  spreadingFactors: LoraSpreadFactor[];
  burstThresholdDb: number; // SNR above noise floor (e.g., 6..20 dB)
  syncWordFilter: number | null; // null = accept all sync words
}

/**
 * Captured complex baseband I/Q burst (oversampled at `sampleRateHz`, typically 2 * BW)
 * ready for offline/worker-thread decoding, export, or replay.
 */
export interface IqBurstCapture {
  id: string;
  timestampMs: number;
  centerFreqHz: number;
  channelFreqHz: number;
  sampleRateHz: number;
  bandwidthHz: number;
  peakSnrDb: number;
  /** Interleaved Float32 complex I/Q samples */
  iq: Float32Array;
}

export type ActiveDecoderId = 'adsb' | 'acars' | 'ism' | 'lora' | 'dab' | 'dmr';

export type DmrSyncKind =
  | 'bs_voice'
  | 'bs_data'
  | 'ms_voice'
  | 'ms_data'
  | 'direct_voice'
  | 'direct_data'
  | 'tdma1_voice'
  | 'tdma1_data'
  | 'tdma2_voice'
  | 'tdma2_data';

export type DmrDataTypeName =
  | 'PI Header'
  | 'Voice LC Header'
  | 'Terminator with LC'
  | 'CSBK'
  | 'MBC Header'
  | 'MBC Continuation'
  | 'Data Header'
  | 'Rate 1/2 Data'
  | 'Rate 3/4 Data'
  | 'Idle'
  | 'Rate 1 Data'
  | 'Reserved';

export interface DmrDecoderConfig {
  enabled: boolean;
}

export interface DmrRawBurst {
  timestampMs: number;
  freqHz: number;
  cfoHz: number;
  snrDb: number;
  corr: number;
  syncKind: DmrSyncKind;
  /** -1 for Data/Control burst, 0 for Voice A (sync), 1..5 for Voice B..F (EMB). */
  voiceBurstIndex: number;
  fixedSlot: 1 | 2 | null;
  dibits: Uint8Array;
  cachDibits: Uint8Array | null;
}

export interface DmrCallSummary {
  timeslot: 1 | 2;
  colorCode: number;
  sourceType: string;
  callType: string;
  srcId: number | null;
  dstId: number | null;
  encrypted: boolean;
  active: boolean;
  lastSeenMs: number;
}

export interface DmrLiveState {
  active: boolean;
  freqHz: number;
  snrDb: number;
  colorCode: number | null;
  syncKind: DmrSyncKind | null;
  framesDecoded: number;
  slot1: DmrCallSummary | null;
  slot2: DmrCallSummary | null;
}

export interface DabDecoderConfig {
  enabled: boolean;
  channelBlock: string;
}

export interface DabFicBlock {
  timestampMs: number;
  freqHz: number;
  snrDb: number;
  cfoHz: number;
  /** 2,304 signed soft bits (-127..+127) for one Mode I FIC block (3 FIBs). */
  softBits: Int16Array;
}

export type DabProtectionType = 'UEP' | 'EEP-A' | 'EEP-B';

export interface DabServiceInfo {
  sid: string;
  label: string;
  subChId: number | null;
  codec: 'DAB' | 'DAB+';
  bitrateKbps: number | null;
  protection: string | null;
  protectionType: DabProtectionType | null;
  protectionLevel: number | null;
  startCu: number | null;
  sizeCu: number | null;
  pty: string | null;
  /** X-PAD MOT Slideshow application type (default 12 per ETSI EN 301 234, overridden by FIG 0/13). */
  motAppType: number;
}

export interface DabSelectedSubchannel {
  sid: string;
  label: string;
  subChId: number;
  startCu: number;
  sizeCu: number;
  bitrateKbps: number;
  codec: 'DAB' | 'DAB+';
  protectionType: DabProtectionType;
  protectionLevel: number;
  motAppType: number;
}

export interface DabMscCif {
  subChId: number;
  /** `sizeCu * 64` signed soft bits (-127..+127) extracted from one 24 ms Mode I CIF. */
  softBits: Int16Array;
}

export interface DabDlPlusItem {
  contentType: number;
  label: string;
  text: string;
}

export interface DabMotSlide {
  transportId: number;
  mimeType: 'image/jpeg' | 'image/png';
  dataUrl: string;
  contentName: string | null;
  categoryTitle: string | null;
  clickThroughUrl: string | null;
  timestampMs: number;
}

export interface DabTiiTransmitter {
  mainId: number;
  subId: number;
  strengthDb: number;
  siteHint: string | null;
}

export interface DabAudioStatus {
  playingSid: string | null;
  label: string | null;
  codec: 'DAB' | 'DAB+' | null;
  codecDetail: string | null; // e.g., "HE-AAC v2 · 48 kHz · Stereo" or "MP2 · 48 kHz · Stereo"
  bitrateKbps: number | null;
  sampleRateHz: number | null;
  channels: number | null;
  audioLocked: boolean;
  rsCorrected: number;
  rsUncorrected: number;
  dlsText: string | null;
  dlPlusItems: DabDlPlusItem[];
  dlPlusItemRunning: boolean;
  motSlide: DabMotSlide | null;
  motSlideCount: number;
  error: string | null;
}

export interface DabEnsembleState {
  freqHz: number;
  synced: boolean;
  ensembleId: string | null;
  ensembleLabel: string | null;
  eccHex: string | null;
  dateTimeLabel: string | null;
  snrDb: number;
  cfoHz: number;
  fibCrcRatePct: number;
  tiiTransmitters: DabTiiTransmitter[];
  services: DabServiceInfo[];
}

export interface IsmDecoderConfig {
  enabled: boolean;
  bandwidthHz: number;
  thresholdDb: number;
  includeUnknown: boolean;
}

export interface IsmPulseBurst {
  timestampMs: number;
  freqHz: number;
  snrDb: number;
  /** High (carrier-on) durations in microseconds. */
  pulsesUs: Uint16Array;
  /** Low (carrier-off) gap durations in microseconds following each pulse. */
  gapsUs: Uint16Array;
}

export type AcarsRegionPresetId = 'europe' | 'north_america' | 'asia_pacific' | 'global' | 'vfo';

export interface AcarsDecoderConfig {
  enabled: boolean;
  region: AcarsRegionPresetId;
  /** Target VHF ACARS frequencies in Hz monitored simultaneously when inside the SDR span. */
  channelsHz: number[];
}

export interface AcarsRawFrame {
  timestampMs: number;
  freqHz: number;
  /** 7-bit stripped ARINC 618 bytes from Mode through ETX/ETB inclusive. */
  bytes: Uint8Array;
  crcValid: boolean;
  corrected: boolean;
  snrDb: number;
}

export interface AdsbDecoderConfig {
  enabled: boolean;
  includeDf11: boolean;
  minSnrDb: number;
}

export interface AdsbRawFrame {
  timestampMs: number;
  bytes: Uint8Array; // 14 bytes (DF17/DF18) or 7 bytes (DF11)
  snrDb: number;
}

export interface GeoPoint {
  lat: number;
  lon: number;
}

export interface AdsbTrailPoint {
  lat: number;
  lon: number;
  altitudeFt: number | null;
  ts: number;
}

export interface AdsbAircraftState {
  icao: string;
  callsign: string | null;
  category: string | null;
  altitudeFt: number | null;
  groundSpeedKt: number | null;
  headingDeg: number | null;
  verticalRateFpm: number | null;
  lat: number | null;
  lon: number | null;
  squawk: string | null;
  snrDb: number;
  messages: number;
  lastSeenMs: number;
  trail: AdsbTrailPoint[];
}

export type DecodedProtocolKind = 'meshtastic' | 'lorawan' | 'lora' | 'adsb' | 'acars' | 'ism' | 'dmr';

export interface BurstDiagnostic {
  burstId: string;
  timestampMs: number;
  freqHz: number;
  sampleRateHz: number;
  durationMs: number;
  peakSnrDb: number;
  stage: 'no_preamble' | 'no_sfd' | 'bad_header' | 'short_burst' | 'decoded';
  sfTried: LoraSpreadFactor;
  note: string;
}

export interface DecodedPacket {
  id: string;
  timestampMs: number;
  freqHz: number;
  protocol: DecodedProtocolKind;
  /** Human-readable PHY tag e.g. "SF11/250k · 4/5" or "DF17 · TC11" */
  phyLabel?: string;
  sf: LoraSpreadFactor;
  bandwidthHz: number;
  codingRate: string; // e.g., "4/5"
  syncWord: number;
  snrDb: number;
  cfoHz: number;
  crcValid: boolean | null; // null when header indicates no CRC
  payloadHex: string;
  payloadBytes: number[];
  sourceLabel: string; // DevAddr, Meshtastic Node ID, or ADS-B ICAO hex
  summary: string;
  details: Record<string, string | number | boolean | null>;
  /** Optional saved burst reference ID for export/replay */
  burstId?: string;
}

/**
 * Generic pluggable protocol decoder interface.
 * Future decoders (ADS-B, POCSAG, 433 MHz ISM, RDS) can implement this same contract.
 */
export interface ProtocolDecoder<TConfig> {
  readonly id: string;
  readonly name: string;
  decodeBurst(burst: IqBurstCapture, config: TConfig): Promise<DecodedPacket[]>;
}
