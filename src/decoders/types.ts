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

export type ActiveDecoderId = 'adsb' | 'acars' | 'vdl2' | 'aprs' | 'tpms' | 'geo' | 'ism' | 'lora' | 'dab' | 'dmr' | 'tetra' | 'mpt1327' | 'pager' | 'sstv' | 'lrpt' | 'gsm' | 'lte' | 'tempest';

export interface AprsDecoderConfig {
  enabled: boolean;
}

export interface AprsRawFrame {
  timestampMs: number;
  freqHz: number;
  snrDb: number;
  cfoHz: number;
  /** CRC-16 verified raw AX.25 frame bytes (excluding 0x7E flags and trailing 2-byte FCS). */
  ax25Bytes: Uint8Array;
}

export interface AprsSeenStation {
  callsign: string;
  symbolName: string;
  symbolCode: string;
  kind: 'position' | 'weather' | 'message' | 'status' | 'telemetry' | 'beacon';
  lat: number | null;
  lon: number | null;
  speedKt: number | null;
  courseDeg: number | null;
  altitudeFt: number | null;
  weatherSummary: string | null;
  lastPath: string;
  lastSummary: string;
  packetsCount: number;
  lastSeenMs: number;
}

export interface AprsMessageEntry {
  id: string;
  timestampMs: number;
  from: string;
  to: string;
  text: string;
  msgNo: string | null;
}

export interface AprsLiveState {
  packetsDecoded: number;
  positionCount: number;
  weatherCount: number;
  messageCount: number;
  stations: AprsSeenStation[];
  recentMessages: AprsMessageEntry[];
}

export interface TpmsDecoderConfig {
  enabled: boolean;
  unit: 'psi' | 'bar';
  includeUnknown: boolean;
}

export interface TpmsRawBurst {
  timestampMs: number;
  freqHz: number;
  snrDb: number;
  cfoHz: number;
  modulation: 'FSK' | 'OOK';
  baudHz: number;
  /** Decoded bit streams (Manchester, Diff-Manchester, and inverted variants) for OEM dissectors. */
  bitStreams: Uint8Array[];
}

export interface TpmsSeenSensor {
  sensorId: string; // Hex ID e.g. "1A2B3C4D"
  protocol: string; // e.g. "Schrader FSK", "Toyota/Pacific", "Ford/Continental"
  modulation: 'FSK' | 'OOK';
  pressureKpa: number | null;
  pressurePsi: number | null;
  tempC: number | null;
  batteryLow: boolean | null;
  fastLeak: boolean | null;
  moving: boolean | null;
  snrDb: number;
  hits: number;
  lastSeenMs: number;
}

export interface TpmsLiveState {
  burstsSeen: number;
  packetsDecoded: number;
  sensors: TpmsSeenSensor[];
}

export interface Mpt1327DecoderConfig {
  enabled: boolean;
}

export interface Mpt1327RawFrame {
  timestampMs: number;
  freqHz: number;
  snrDb: number;
  cfoHz: number;
  isTrafficChannel: boolean;
  sysId: number | null;
  ccscValid: boolean;
  /** 48-bit payloads (as 6-byte big-endian Uint8Array) of each BCH-verified codeword following sync. */
  codewords: Uint8Array[];
  bchCorrected: number;
  bchFailed: number;
}

export interface Mpt1327Grant {
  channel: number;
  prefix: number;
  ident1: number;
  ident2: number | null;
  isGroup: boolean;
  lastSeenMs: number;
}

export interface Mpt1327AdjacentSite {
  sysId: number;
  channel: number;
  adjSite: number;
  kind: string;
  lastSeenMs: number;
}

export interface Mpt1327SeenIdent {
  key: string; // e.g. "020-7282"
  prefix: number;
  ident: number;
  hits: number;
  lastActivity: string;
  lastSeenMs: number;
}

export interface Mpt1327LiveState {
  locked: boolean;
  freqHz: number;
  snrDb: number;
  cfoHz: number;
  sysId: number | null;
  alohaLabel: string | null;
  alohaWaitTime: number | null;
  alohaFrameLen: number | null;
  ccscCount: number;
  codewordsDecoded: number;
  grantsCount: number;
  bcastCount: number;
  bchCorrected: number;
  bchFailed: number;
  grants: Mpt1327Grant[];
  adjacentSites: Mpt1327AdjacentSite[];
  seenIdents: Mpt1327SeenIdent[];
}

export type Vdl2RegionPresetId = 'europe' | 'north_america' | 'global' | 'vfo';

export interface Vdl2DecoderConfig {
  enabled: boolean;
  region: Vdl2RegionPresetId;
  channelsHz: number[];
}

export interface Vdl2RawFrame {
  timestampMs: number;
  freqHz: number;
  snrDb: number;
  cfoHz: number;
  rsCorrectedBytes: number;
  /** CRC-verified raw AVLC frame bytes (excluding opening/closing 0x7E flags and trailing 2-byte FCS). */
  avlcBytes: Uint8Array;
}

export interface Vdl2SeenStation {
  icaoHex: string;
  kind: 'aircraft' | 'ground';
  label: string | null; // Flight/Reg or Airport ICAO code (e.g. EGLL)
  lastSummary: string;
  framesCount: number;
  lastSeenMs: number;
}

export interface Vdl2LiveState {
  framesDecoded: number;
  acarsFrames: number;
  cpdlcFrames: number;
  xidFrames: number;
  rsCorrectedBytes: number;
  activeChannelsHz: number[];
  stations: Vdl2SeenStation[];
}

export interface TetraDecoderConfig {
  enabled: boolean;
}

export type TetraBurstKind = 'SB' | 'NDB1' | 'NDB2';

export interface TetraRawBurst {
  timestampMs: number;
  freqHz: number;
  cfoHz: number;
  snrDb: number;
  kind: TetraBurstKind;
  syncErrors: number;
  /** 510 quantized soft bits (-127..+127; negative => bit 0, positive => bit 1). */
  softBits: Int8Array;
}

export type TetraSlotUsageKind = 'idle' | 'control' | 'traffic' | 'encrypted';

export interface TetraSlotState {
  timeslot: 1 | 2 | 3 | 4;
  usage: TetraSlotUsageKind;
  usageMarker: number | null;
  label: string;
  ssi: number | null;
  encrypted: boolean;
  lastSeenMs: number;
}

export interface TetraNeighbourCell {
  freqHz: number;
  carrier: number;
  locationArea: number | null;
  colorCode: number | null;
  lastSeenMs: number;
}

export interface TetraSdsMessage {
  id: string;
  timestampMs: number;
  srcSsi: number | null;
  dstSsi: number | null;
  protocol: string;
  text: string;
  gps: { lat: number; lon: number } | null;
}

export interface TetraSeenEntity {
  ssi: number;
  kind: 'SSI' | 'GSSI' | 'Broadcast';
  encrypted: boolean;
  hits: number;
  lastActivity: string;
  lastSeenMs: number;
}

export interface TetraLiveState {
  locked: boolean;
  freqHz: number;
  snrDb: number;
  cfoHz: number;
  mcc: number | null;
  mnc: number | null;
  countryName: string | null;
  networkHint: string | null;
  colorCode: number | null;
  locationArea: number | null;
  sysCode: number | null;
  mainCarrierFreqHz: number | null;
  duplexSpacingMhz: number | null;
  airEncryption: boolean | null;
  voiceService: boolean | null;
  sndcpService: boolean | null;
  sharingMode: string | null;
  frameNum: number | null;
  multiframeNum: number | null;
  timeslotNum: number | null;
  hyperframeNum: number | null;
  bschDecoded: number;
  sysinfoDecoded: number;
  macDecoded: number;
  crcFailed: number;
  slots: [TetraSlotState, TetraSlotState, TetraSlotState, TetraSlotState];
  neighbours: TetraNeighbourCell[];
  seenEntities: TetraSeenEntity[];
  sdsMessages: TetraSdsMessage[];
}

export interface SstvDecoderConfig {
  enabled: boolean;
  autoSync: boolean;
  slantMsPerLine: number;
}

export interface LrptDecoderConfig {
  enabled: boolean;
  modMode: 'oqpsk' | 'qpsk';
  compositeMode: 'rgb122' | 'ch1' | 'ch2' | 'ch3' | 'ir';
}

export interface LrptLiveState {
  locked: boolean;
  snrDb: number;
  cfoHz: number;
  caduFrames: number;
  rsCorrected: number;
  rsFailed: number;
  packetsDecoded: number;
  stripsDecoded: number;
  activeApids: number[];
  onboardTime: string | null;
  constellation: Float32Array;
}

export interface PagerDecoderConfig {
  enabled: boolean;
  pocsagEnabled: boolean;
  flexEnabled: boolean;
}

export type PagerRawEvent =
  | {
      kind: 'pocsag';
      timestampMs: number;
      freqHz: number;
      cfoHz: number;
      snrDb: number;
      baud: 512 | 1200 | 2400;
      batches: Uint32Array[];
    }
  | {
      kind: 'flex';
      timestampMs: number;
      freqHz: number;
      cfoHz: number;
      snrDb: number;
      mode: '1600/2-FSK' | '1600/4-FSK' | '3200/2-FSK' | '3200/4-FSK' | '6400/4-FSK';
      fiw: {
        valid: boolean;
        cycle: number;
        frame: number;
        repeat: boolean;
        lowTraffic: boolean;
        bchErrors: number;
      };
      phaseBits: Uint8Array[];
    };

export interface PagerRecentMessage {
  id: string;
  timestampMs: number;
  protocol: 'pocsag' | 'flex';
  baudLabel: string;
  capcode: string;
  kind: 'alpha' | 'numeric' | 'tone';
  text: string;
  freqHz: number;
}

export interface PagerLiveState {
  flexSynced: boolean;
  flexMode: string | null;
  flexCycle: number | null;
  flexFrame: number | null;
  flexSnrDb: number;
  flexLastSyncMs: number;
  flexSyncCount: number;
  pocsagBatchesDecoded: number;
  messagesDecoded: number;
  recentMessages: PagerRecentMessage[];
}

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

export type DmrVoiceSlotFilter = 'off' | 'any' | 'ts1' | 'ts2';

export interface DmrDecoderConfig {
  enabled: boolean;
  /** Live unencrypted AMBE+2 voice playback slot selector. */
  voiceSlot: DmrVoiceSlotFilter;
  /** Emit CSBK / MBC control-channel signalling (TSCC ALOHA, broadcasts, grants, beacons) to Packet Console & DB. */
  logControlPackets: boolean;
}

export interface DmrRawBurst {
  timestampMs: number;
  freqHz: number;
  /** Stable logical channel identifier ('cc' for Main VFO, or 'f:<quantizedHz>' for parallel/traffic taps). */
  channelKey?: string;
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

export interface DmrGpsPosition {
  lat: number;
  lon: number;
  accuracyLabel: string;
  source: 'FLCO8' | 'LRRP';
  timestampMs: number;
}

export interface DmrTextMessage {
  id: string;
  timestampMs: number;
  timeslot: 1 | 2;
  srcId: number;
  dstId: number;
  isGroup: boolean;
  text: string;
}

export interface DmrSeenRadio {
  id: number;
  talkerAlias: string | null;
  lastDstId: number | null;
  lastDstIsGroup: boolean;
  lastColorCode: number;
  lastTimeslot: 1 | 2;
  callsCount: number;
  lastSeenMs: number;
  lastGps: DmrGpsPosition | null;
  lastText: string | null;
}

export interface DmrCallSummary {
  timeslot: 1 | 2;
  colorCode: number;
  sourceType: string;
  callType: string;
  srcId: number | null;
  dstId: number | null;
  dstIsGroup: boolean;
  talkerAlias: string | null;
  gps: DmrGpsPosition | null;
  encrypted: boolean;
  active: boolean;
  lastSeenMs: number;
}

export type DmrTier3Model = 'Tiny' | 'Small' | 'Large' | 'Huge';

export interface DmrTier3Grant {
  id: string;
  timestampMs: number;
  opcode: number;
  callType: string;
  lpcn: number;
  lsn: number;
  timeslot: 1 | 2;
  srcId: number;
  dstId: number;
  dstIsGroup: boolean;
  emergency: boolean;
  ovcm: boolean;
  /** Exact downlink RF frequency in Hz when resolved via MBC Absolute Parameters (LPCN=4095) */
  txFreqHz: number | null;
  rxFreqHz: number | null;
  cleared: boolean;
}

export interface DmrTier3AdjacentSite {
  sysCodeHex: string;
  siteLabel: string;
  model: DmrTier3Model;
  netId: number;
  siteId: number;
  lpcn: number | null;
  lastSeenMs: number;
}

export interface DmrTier3LcnPlan {
  baseMhz: string;
  refLcn: string;
  stepKhz: string;
}

export interface DmrTier3ActiveTraffic {
  grantId: string;
  /** Stable channel key matching DSP tap & decoder tracker ('f:<quantizedHz>'). */
  channelKey: string;
  /** Originating Tier III site label (e.g. "S12-7") when following across multiple TSCCs. */
  siteLabel?: string | null;
  freqHz: number;
  lpcn: number;
  timeslot: 1 | 2;
  srcId: number;
  dstId: number;
  dstIsGroup: boolean;
  callType: string;
  startedAtMs: number;
  lastActivityMs: number;
  /** True when the user explicitly clicked Follow — stays locked until manually unfollowed. */
  manual?: boolean;
}

export type DmrAudioFocus =
  | { mode: 'auto' }
  | { mode: 'channel'; channelKey: string; slot?: 1 | 2; label: string }
  | { mode: 'tg'; tgId: number; label: string }
  | { mode: 'radio'; radioId: number; label: string }
  | { mode: 'private'; radioIds: number[]; label: string }
  | { mode: 'site'; siteLabel: string; label: string };

export interface DmrTier3State {
  detected: boolean;
  /** Logical channel key of the tracker that decoded this TSCC ('cc', 'tscc:<hz>', or 'f:<hz>'). */
  channelKey?: string;
  sysCodeHex: string | null;
  model: DmrTier3Model | null;
  netId: number | null;
  siteId: number | null;
  siteLabel: string | null;
  par: string | null;
  version: number | null;
  regRequired: boolean;
  activeNetwork: boolean;
  serviceFunction: string | null;
  ccFreqHz: number;
  alohaCount: number;
  bcastCount: number;
  grantCount: number;
  lastAnnouncement: string | null;
  /** True when Motorola RAS (Restricted Access to System) keyed CSBK CRCs are detected on 0-error BPTC frames. */
  rasDetected?: boolean;
  /** True when Motorola Capacity Max (FID 0x10) Tier III extensions are seen on this site. */
  capacityMax?: boolean;
  activeGrants: DmrTier3Grant[];
  adjacentSites: DmrTier3AdjacentSite[];
}

export interface DmrTransmissionRecord {
  id: string;
  startedAtMs: number;
  endedAtMs: number;
  source: 'cc' | 'traffic';
  /** Stable channel identifier ('cc', 'tscc:<hz>', or 'f:<quantizedHz>'). */
  channelKey: string;
  /** Originating Tier III site label when known (e.g. "L5-42"). */
  siteLabel?: string | null;
  freqHz: number;
  lpcn: number | null;
  timeslot: 1 | 2;
  colorCode: number;
  srcId: number | null;
  dstId: number | null;
  dstIsGroup: boolean;
  talkerAlias: string | null;
  encrypted: boolean;
  active: boolean;
  isSpeakingLive: boolean;
  clipId: string | null;
  snrDb: number;
}

export interface DmrLiveState {
  active: boolean;
  freqHz: number;
  snrDb: number;
  colorCode: number | null;
  syncKind: DmrSyncKind | null;
  framesDecoded: number;
  voiceFramesDecoded: number;
  voiceAudioActive: boolean;
  activeAudioSlot?: 1 | 2 | null;
  activeAudioSource?: 'cc' | 'traffic' | null;
  activeAudioChannelKey?: string | null;
  activeParallelCount?: number;
  slot1: DmrCallSummary | null;
  slot2: DmrCallSummary | null;
  seenRadios: DmrSeenRadio[];
  recentMessages: DmrTextMessage[];
  tier3?: DmrTier3State | null;
  /** All detected Tier III TSCC sites across Main VFO + extra TSCC taps + Parallel Monitor channels. */
  tier3Sites?: DmrTier3State[];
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

export interface GeoDecoderConfig {
  enabled: boolean;
  /** Calibration scale applied to the 12-bit live power count (default 10 W/unit). */
  wattsPerUnit: number;
  /** Energy counter scale in Wh per tick (default 1 Wh/tick = 0.001 kWh/tick). */
  whPerUnit: number;
}

export interface GeoRawFrame {
  timestampMs: number;
  freqHz: number;
  snrDb: number;
  cfoHz: number;
  baudHz: number;
  /** 9-byte CRC-16/BUYPASS verified payload immediately following the 0x7BB9 sync word. */
  payloadBytes: Uint8Array;
  /** Received 16-bit CRC value (already verified against poly 0x8005, init 0x0000). */
  crc16: number;
}

export interface GeoHistoryPoint {
  timestampMs: number;
  watts: number;
  rawUnits: number;
}

export interface GeoTransmitterState {
  idHex: string;
  statusNibble: number;
  rawPowerUnits: number;
  watts: number;
  peakWatts: number;
  minWatts: number;
  cumulativeRaw: number;
  cumulativeKwh: number;
  sessionDeltaWh: number;
  impliedWattsFromEnergy: number | null;
  packetsDecoded: number;
  snrDb: number;
  cfoHz: number;
  freqHz: number;
  lastHex: string;
  lastSeenMs: number;
  history: GeoHistoryPoint[];
}

export interface GeoLiveState {
  packetsDecoded: number;
  transmitters: GeoTransmitterState[];
}

export interface GsmDecoderConfig {
  enabled: boolean;
}

export interface GsmRawBurst {
  timestampMs: number;
  freqHz: number;
  cfoHz: number;
  ppmError: number | null;
  snrDb: number;
  kind: 'fcch' | 'sch' | 'nb';
  tsc: number | null;
  softBits: Int8Array | null;
}

export interface GsmCellInfo {
  key: string;
  freqHz: number;
  arfcn: number | null;
  band: string | null;
  bsic: number | null;
  ncc: number | null;
  bcc: number | null;
  mcc: number | null;
  mnc: number | null;
  operator: string | null;
  lac: number | null;
  cellId: number | null;
  snrDb: number;
  cfoHz: number;
  ppmError: number | null;
  hits: number;
  lastSeenMs: number;
}

export interface GsmLiveState {
  fcchLocked: boolean;
  schLocked: boolean;
  freqHz: number;
  arfcn: number | null;
  band: string | null;
  snrDb: number;
  cfoHz: number;
  ppmError: number | null;
  bsic: number | null;
  ncc: number | null;
  bcc: number | null;
  frameNumber: number | null;
  mcc: number | null;
  mnc: number | null;
  operator: string | null;
  country: string | null;
  lac: number | null;
  cellId: number | null;
  gprsSupported: boolean | null;
  neighbourArfcns: number[];
  fcchCount: number;
  schCount: number;
  bcchCount: number;
  pagingCount: number;
  seenCells: GsmCellInfo[];
}

export type LteDecoderMode = 'lte' | 'nbiot';

export interface LteDecoderConfig {
  enabled: boolean;
  mode: LteDecoderMode;
}

export interface LteRawDetection {
  timestampMs: number;
  mode: LteDecoderMode;
  freqHz: number;
  pci: number | null;
  nId1: number | null;
  nId2: number | null;
  snrDb: number;
  cfoHz: number;
  ppmError: number | null;
  pbchSoftBits: Int8Array | null;
  /** NB-IoT 80 ms combined NPBCH sub-blocks (each 200 soft bits, >= 8 blocks for 640 ms TTI). */
  npbchSubblocks?: Int8Array[] | null;
  /** NB-IoT Subframe 4 equalized soft-bit frames (304 bits for 2T or 320 bits for 1T) for SIB1-NB decoding. */
  nbSf4Frames?: Int8Array[] | null;
  /** Frame offsets relative to `npbchSubblocks[0]` (where offset 0 is the first `nf mod 8 == 0` frame). */
  nbSf4FrameOffsets?: Int16Array | null;
}

export interface LteCellInfo {
  key: string;
  mode: LteDecoderMode;
  freqHz: number;
  band: number | null;
  earfcn: number | null;
  pci: number;
  nId1: number;
  nId2: number;
  dlBandwidthMhz: number | null;
  txPorts: number | null;
  sfn: number | null;
  nbOperationMode?: string | null;
  mcc?: number | null;
  mnc?: number | null;
  operator?: string | null;
  tac?: number | null;
  cellIdentity?: number | null;
  enbId?: number | null;
  sectorId?: number | null;
  snrDb: number;
  cfoHz: number;
  ppmError: number | null;
  hits: number;
  lastSeenMs: number;
}

export interface LteLiveState {
  mode: LteDecoderMode;
  locked: boolean;
  freqHz: number;
  band: number | null;
  bandName: string | null;
  earfcn: number | null;
  pci: number | null;
  nId1: number | null;
  nId2: number | null;
  snrDb: number;
  cfoHz: number;
  ppmError: number | null;
  dlBandwidthMhz: number | null;
  dlPrbs: number | null;
  txPorts: number | null;
  sfn: number | null;
  phichDuration: string | null;
  phichNg: string | null;
  nbOperationMode: string | null;
  nbRasterOffsetKhz: number | null;
  nbSib1Sched: number | null;
  nbSiValueTag: number | null;
  nbHyperSfnLsb: number | null;
  nbAccessBarring: boolean | null;
  mcc: number | null;
  mnc: number | null;
  operator: string | null;
  country: string | null;
  tac: number | null;
  cellIdentity: number | null;
  enbId: number | null;
  sectorId: number | null;
  qRxLevMinDbm: number | null;
  syncCount: number;
  mibCount: number;
  sib1Count: number;
  seenCells: LteCellInfo[];
}

export type DecodedProtocolKind =
  | 'meshtastic'
  | 'lorawan'
  | 'lora'
  | 'adsb'
  | 'acars'
  | 'vdl2'
  | 'aprs'
  | 'tpms'
  | 'geo'
  | 'ism'
  | 'dmr'
  | 'tetra'
  | 'mpt1327'
  | 'pocsag'
  | 'flex'
  | 'sstv'
  | 'lrpt'
  | 'gsm'
  | 'lte';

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
