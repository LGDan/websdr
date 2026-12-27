import type {
  BurstDiagnostic,
  DecodedPacket,
  DecodedProtocolKind,
  IqBurstCapture,
  LoraDecoderConfig,
  ProtocolDecoder,
} from '../types';
import { attemptDecodeLoraBurstForSf } from './loraPhy';
import { dissectLorawanPayload } from './lorawanDissector';
import { dissectMeshtasticPayload } from './meshtasticDissector';

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    if (i > 0) out += ' ';
    out += bytes[i].toString(16).padStart(2, '0').toUpperCase();
  }
  return out;
}

/**
 * Pluggable LoRa ProtocolDecoder combining multi-SF PHY demodulation
 * with Meshtastic EU868 and LoRaWAN upper-layer dissectors.
 */
export class LoraProtocolDecoder implements ProtocolDecoder<LoraDecoderConfig> {
  readonly id = 'lora';
  readonly name = 'LoRa (EU868 LoRaWAN / Meshtastic)';

  async decodeBurst(
    burst: IqBurstCapture,
    config: LoraDecoderConfig,
  ): Promise<DecodedPacket[]> {
    const { packets } = await this.decodeBurstWithDiagnostics(burst, config);
    return packets;
  }

  async decodeBurstWithDiagnostics(
    burst: IqBurstCapture,
    config: LoraDecoderConfig,
  ): Promise<{ packets: DecodedPacket[]; diagnostic: BurstDiagnostic }> {
    const packets: DecodedPacket[] = [];
    const burstDurationMs = Math.round(((burst.iq.length >> 1) / Math.max(1, burst.sampleRateHz)) * 1000);

    const stageRank: Record<BurstDiagnostic['stage'], number> = {
      short_burst: 0,
      no_preamble: 1,
      no_sfd: 2,
      bad_header: 3,
      decoded: 4,
    };

    let bestDiag: BurstDiagnostic = {
      burstId: burst.id,
      timestampMs: burst.timestampMs,
      freqHz: burst.channelFreqHz,
      sampleRateHz: burst.sampleRateHz,
      durationMs: burstDurationMs,
      peakSnrDb: burst.peakSnrDb,
      stage: 'no_preamble',
      sfTried: config.spreadingFactors[0] ?? 11,
      note: 'No spreading factor configured',
    };

    for (const sf of config.spreadingFactors) {
      const { frame, diagnostic } = attemptDecodeLoraBurstForSf(
        burst.iq,
        burst.sampleRateHz,
        sf,
        config.bandwidthHz,
      );

      if (stageRank[diagnostic.stage] >= stageRank[bestDiag.stage]) {
        bestDiag = {
          burstId: burst.id,
          timestampMs: burst.timestampMs,
          freqHz: burst.channelFreqHz,
          sampleRateHz: burst.sampleRateHz,
          durationMs: burstDurationMs,
          peakSnrDb: burst.peakSnrDb,
          stage: diagnostic.stage,
          sfTried: sf,
          note: diagnostic.note,
        };
      }

      if (!frame) continue;

      if (config.syncWordFilter !== null && frame.syncWord !== config.syncWordFilter) {
        continue;
      }

      let protocol: DecodedProtocolKind = 'lora';
      let sourceLabel = `SW 0x${frame.syncWord.toString(16).padStart(2, '0').toUpperCase()}`;
      let summary = `Raw LoRa (${frame.payload.length} bytes)`;
      let details: Record<string, string | number | boolean | null> = {
        syncWord: `0x${frame.syncWord.toString(16).padStart(2, '0').toUpperCase()}`,
        lengthBytes: frame.payload.length,
        cfoHz: Math.round(frame.cfoHz),
      };

      // Dispatch to protocol dissector by Sync Word / profile
      if (frame.syncWord === 0x2b || config.profile === 'meshtastic_eu868') {
        const mesh = await dissectMeshtasticPayload(frame.payload);
        if (mesh) {
          protocol = 'meshtastic';
          sourceLabel = mesh.sourceLabel;
          summary = mesh.summary;
          details = { ...details, ...mesh.details };
        }
      }

      if (protocol === 'lora' && (frame.syncWord === 0x34 || config.profile === 'lorawan_eu868_auto')) {
        const wan = dissectLorawanPayload(frame.payload);
        if (wan) {
          protocol = 'lorawan';
          sourceLabel = wan.sourceLabel;
          summary = wan.summary;
          details = { ...details, ...wan.details };
        }
      }

      packets.push({
        id: `pkt-${burst.timestampMs}-${Math.random().toString(36).slice(2, 7)}`,
        timestampMs: burst.timestampMs,
        freqHz: burst.channelFreqHz,
        protocol,
        sf: frame.sf,
        bandwidthHz: frame.bandwidthHz,
        codingRate: `4/${frame.codingRate + 4}`,
        syncWord: frame.syncWord,
        snrDb: Number(frame.snrDb.toFixed(1)),
        cfoHz: Math.round(frame.cfoHz),
        crcValid: frame.crcValid,
        payloadHex: bytesToHex(frame.payload),
        payloadBytes: Array.from(frame.payload),
        sourceLabel,
        summary,
        details,
        burstId: burst.id,
      });

      // Found valid packet in this burst; stop trying other SFs unless CRC failed
      if (frame.crcValid !== false) {
        break;
      }
    }

    return { packets, diagnostic: bestDiag };
  }
}
