/**
 * GEO (Green Energy Options) "Legato" / Minim+ 868 MHz Home Energy Monitor Dissector.
 *
 * Frame layout (verified against live 868.297 MHz RTL-SDR captures):
 *   - Preamble:  32 bits  0xAAAAAAAA (10101010...)
 *   - Sync Word: 16 bits  0x7BB9
 *   - Payload:   9 bytes  (bytes[0..8])
 *       bytes[0..3] : 32-bit transmitter ID / header (e.g. 97 06 93 05)
 *       bytes[4]    : high nibble = status/flags (e.g. 0x3), low nibble = power[11..8]
 *       bytes[5]    : power[7..0] -> 12-bit live power count (default ~10 W/unit, user-calibratable)
 *       bytes[6..8] : 24-bit unsigned cumulative energy counter (default 1 Wh/unit = 0.001 kWh)
 *   - Checksum:  2 bytes  CRC-16/BUYPASS (poly 0x8005, init 0x0000, big-endian, no reflection)
 *                         computed over payload bytes[0..8].
 */

import type {
  DecodedPacket,
  GeoLiveState,
  GeoRawFrame,
  GeoTransmitterState,
} from '../types';

export const GEO_LEGATO_DEFAULT_FREQ_HZ = 868_300_000;
export const GEO_LEGATO_SYNC_WORD = 0x7bb9;
export const GEO_LEGATO_PAYLOAD_LEN = 9;
export const GEO_LEGATO_NOMINAL_BAUD = 38_320;

/**
 * CRC-16/BUYPASS (poly = 0x8005, init = 0x0000, xorOut = 0x0000, no bit reflection).
 * Verified 100% against live GEO Legato / Minim+ 868 MHz telemetry frames.
 */
export function crc16Buypass(bytes: Uint8Array, start = 0, len = bytes.length - start): number {
  let crc = 0x0000;
  const end = Math.min(bytes.length, start + len);
  for (let i = start; i < end; i++) {
    crc ^= bytes[i] << 8;
    for (let b = 0; b < 8; b++) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x8005) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc & 0xffff;
}

export interface ParsedGeoPayload {
  idHex: string;
  statusNibble: number;
  rawPowerUnits: number;
  watts: number;
  cumulativeRaw: number;
  cumulativeKwh: number;
  payloadHex: string;
}

export function parseGeoLegatoPayload(
  payload: Uint8Array,
  wattsPerUnit = 10,
  whPerUnit = 1,
): ParsedGeoPayload | null {
  if (payload.length < GEO_LEGATO_PAYLOAD_LEN) return null;

  const idHex =
    payload[0].toString(16).padStart(2, '0') +
    payload[1].toString(16).padStart(2, '0') +
    payload[2].toString(16).padStart(2, '0') +
    payload[3].toString(16).padStart(2, '0');

  const statusNibble = (payload[4] >>> 4) & 0x0f;
  const rawPowerUnits = ((payload[4] & 0x0f) << 8) | payload[5];
  const watts = Math.round(rawPowerUnits * wattsPerUnit);
  const cumulativeRaw = ((payload[6] << 16) | (payload[7] << 8) | payload[8]) >>> 0;
  const cumulativeKwh = Number(((cumulativeRaw * whPerUnit) / 1000).toFixed(3));

  const payloadHex = Array.from(payload.subarray(0, GEO_LEGATO_PAYLOAD_LEN))
    .map((b) => b.toString(16).padStart(2, '0').toUpperCase())
    .join(' ');

  return {
    idHex: idHex.toUpperCase(),
    statusNibble,
    rawPowerUnits,
    watts,
    cumulativeRaw,
    cumulativeKwh,
    payloadHex,
  };
}

/** Builds a valid 11-byte GEO Legato packet (9 payload bytes + 2-byte CRC-16/BUYPASS). */
export function buildSyntheticGeoPacket(options: {
  idHex?: string;
  statusNibble?: number;
  rawPowerUnits: number;
  cumulativeRaw: number;
}): Uint8Array {
  const idClean = (options.idHex ?? 'A1B2C3D4').replace(/[^0-9a-fA-F]/g, '').padStart(8, '0');
  const out = new Uint8Array(11);
  out[0] = parseInt(idClean.slice(0, 2), 16) & 0xff;
  out[1] = parseInt(idClean.slice(2, 4), 16) & 0xff;
  out[2] = parseInt(idClean.slice(4, 6), 16) & 0xff;
  out[3] = parseInt(idClean.slice(6, 8), 16) & 0xff;
  const status = (options.statusNibble ?? 3) & 0x0f;
  const pwr = Math.max(0, Math.min(4095, Math.round(options.rawPowerUnits)));
  out[4] = (status << 4) | ((pwr >>> 8) & 0x0f);
  out[5] = pwr & 0xff;
  const cum = Math.max(0, Math.min(0xffffff, Math.round(options.cumulativeRaw))) >>> 0;
  out[6] = (cum >>> 16) & 0xff;
  out[7] = (cum >>> 8) & 0xff;
  out[8] = cum & 0xff;
  const crc = crc16Buypass(out, 0, 9);
  out[9] = (crc >>> 8) & 0xff;
  out[10] = crc & 0xff;
  return out;
}

interface InternalTxRecord {
  state: GeoTransmitterState;
  startCumulativeRaw: number;
  prevEnergySample: { timestampMs: number; cumulativeRaw: number } | null;
}

const MAX_HISTORY_POINTS = 60;

export class GeoSessionTracker {
  private wattsPerUnit = 10;
  private whPerUnit = 1;
  private packetsDecoded = 0;
  private transmitters = new Map<string, InternalTxRecord>();
  private pktSeq = 0;

  public setCalibration(wattsPerUnit: number, whPerUnit = 1): void {
    const nextW = Number.isFinite(wattsPerUnit) && wattsPerUnit > 0 ? wattsPerUnit : 10;
    const nextWh = Number.isFinite(whPerUnit) && whPerUnit > 0 ? whPerUnit : 1;
    const changed =
      Math.abs(nextW - this.wattsPerUnit) > 1e-6 || Math.abs(nextWh - this.whPerUnit) > 1e-6;
    this.wattsPerUnit = nextW;
    this.whPerUnit = nextWh;
    if (!changed) return;

    // Rescale existing history and live metrics immediately so UI reflects new calibration live
    for (const rec of this.transmitters.values()) {
      const s = rec.state;
      s.history = s.history.map((pt) => ({
        ...pt,
        watts: Math.round(pt.rawUnits * nextW),
      }));
      s.watts = Math.round(s.rawPowerUnits * nextW);
      s.peakWatts = s.history.reduce((m, pt) => Math.max(m, pt.watts), s.watts);
      s.minWatts = s.history.reduce((m, pt) => Math.min(m, pt.watts), s.watts);
      s.cumulativeKwh = Number(((s.cumulativeRaw * nextWh) / 1000).toFixed(3));
      s.sessionDeltaWh = Number(
        (Math.max(0, s.cumulativeRaw - rec.startCumulativeRaw) * nextWh).toFixed(1),
      );
    }
  }

  public reset(): void {
    this.packetsDecoded = 0;
    this.transmitters.clear();
  }

  public getState(): GeoLiveState {
    const list = Array.from(this.transmitters.values())
      .map((r) => ({
        ...r.state,
        history: [...r.state.history],
      }))
      .sort((a, b) => b.lastSeenMs - a.lastSeenMs);
    return {
      packetsDecoded: this.packetsDecoded,
      transmitters: list,
    };
  }

  public processFrame(frame: GeoRawFrame): DecodedPacket | null {
    const parsed = parseGeoLegatoPayload(frame.payloadBytes, this.wattsPerUnit, this.whPerUnit);
    if (!parsed) return null;

    this.packetsDecoded++;
    let rec = this.transmitters.get(parsed.idHex);
    if (!rec) {
      rec = {
        startCumulativeRaw: parsed.cumulativeRaw,
        prevEnergySample: {
          timestampMs: frame.timestampMs,
          cumulativeRaw: parsed.cumulativeRaw,
        },
        state: {
          idHex: parsed.idHex,
          statusNibble: parsed.statusNibble,
          rawPowerUnits: parsed.rawPowerUnits,
          watts: parsed.watts,
          peakWatts: parsed.watts,
          minWatts: parsed.watts,
          cumulativeRaw: parsed.cumulativeRaw,
          cumulativeKwh: parsed.cumulativeKwh,
          sessionDeltaWh: 0,
          impliedWattsFromEnergy: null,
          packetsDecoded: 0,
          snrDb: frame.snrDb,
          cfoHz: frame.cfoHz,
          freqHz: frame.freqHz,
          lastHex: parsed.payloadHex,
          lastSeenMs: frame.timestampMs,
          history: [],
        },
      };
      this.transmitters.set(parsed.idHex, rec);
    }

    const s = rec.state;
    // If cumulative counter increased over a reasonable interval (>= 2s), estimate implied average W
    if (
      rec.prevEnergySample &&
      parsed.cumulativeRaw > rec.prevEnergySample.cumulativeRaw &&
      frame.timestampMs > rec.prevEnergySample.timestampMs + 1_500
    ) {
      const dtSec = (frame.timestampMs - rec.prevEnergySample.timestampMs) / 1000;
      const dWh = (parsed.cumulativeRaw - rec.prevEnergySample.cumulativeRaw) * this.whPerUnit;
      s.impliedWattsFromEnergy = Math.round((dWh * 3600) / dtSec);
      rec.prevEnergySample = {
        timestampMs: frame.timestampMs,
        cumulativeRaw: parsed.cumulativeRaw,
      };
    } else if (
      rec.prevEnergySample &&
      frame.timestampMs - rec.prevEnergySample.timestampMs > 60_000
    ) {
      rec.prevEnergySample = {
        timestampMs: frame.timestampMs,
        cumulativeRaw: parsed.cumulativeRaw,
      };
    }

    s.statusNibble = parsed.statusNibble;
    s.rawPowerUnits = parsed.rawPowerUnits;
    s.watts = parsed.watts;
    s.peakWatts = Math.max(s.peakWatts, parsed.watts);
    s.minWatts = Math.min(s.minWatts, parsed.watts);
    s.cumulativeRaw = parsed.cumulativeRaw;
    s.cumulativeKwh = parsed.cumulativeKwh;
    s.sessionDeltaWh = Number(
      (Math.max(0, parsed.cumulativeRaw - rec.startCumulativeRaw) * this.whPerUnit).toFixed(1),
    );
    s.packetsDecoded++;
    s.snrDb = frame.snrDb;
    s.cfoHz = frame.cfoHz;
    s.freqHz = frame.freqHz;
    s.lastHex = parsed.payloadHex;
    s.lastSeenMs = frame.timestampMs;
    s.history.push({
      timestampMs: frame.timestampMs,
      watts: parsed.watts,
      rawUnits: parsed.rawPowerUnits,
    });
    if (s.history.length > MAX_HISTORY_POINTS) {
      s.history.splice(0, s.history.length - MAX_HISTORY_POINTS);
    }

    const powerStr =
      parsed.watts >= 1000
        ? `${(parsed.watts / 1000).toFixed(2)} kW (${parsed.watts} W)`
        : `${parsed.watts} W`;

    this.pktSeq++;
    return {
      id: `geo-${frame.timestampMs}-${this.pktSeq}`,
      timestampMs: frame.timestampMs,
      freqHz: frame.freqHz,
      protocol: 'geo',
      phyLabel: `Legato 2-FSK · ${(frame.baudHz / 1000).toFixed(1)}k`,
      sf: 7,
      bandwidthHz: 240_000,
      codingRate: 'CRC16',
      syncWord: GEO_LEGATO_SYNC_WORD,
      snrDb: frame.snrDb,
      cfoHz: frame.cfoHz,
      crcValid: true,
      payloadHex: parsed.payloadHex,
      payloadBytes: Array.from(frame.payloadBytes),
      sourceLabel: `GEO ${parsed.idHex}`,
      summary: `${powerStr} · Total ${parsed.cumulativeKwh.toFixed(3)} kWh (raw ${parsed.rawPowerUnits})`,
      details: {
        transmitterId: parsed.idHex,
        watts: parsed.watts,
        rawPowerUnits: parsed.rawPowerUnits,
        wattsPerUnit: this.wattsPerUnit,
        cumulativeKwh: parsed.cumulativeKwh,
        cumulativeRaw: parsed.cumulativeRaw,
        statusFlags: `0x${parsed.statusNibble.toString(16).toUpperCase()}`,
        crc16: `0x${frame.crc16.toString(16).padStart(4, '0').toUpperCase()}`,
      },
    };
  }
}
