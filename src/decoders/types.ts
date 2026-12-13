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

export type DecodedProtocolKind = 'meshtastic' | 'lorawan' | 'lora';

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
  sf: LoraSpreadFactor;
  bandwidthHz: number;
  codingRate: string; // e.g., "4/5"
  syncWord: number;
  snrDb: number;
  cfoHz: number;
  crcValid: boolean | null; // null when header indicates no CRC
  payloadHex: string;
  payloadBytes: number[];
  sourceLabel: string; // DevAddr or Meshtastic Node ID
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
