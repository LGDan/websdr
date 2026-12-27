/**
 * TPMS (Tire Pressure Monitoring System) OEM Protocol Dissector & Session Tracker.
 *
 * Strictly CRC-8 / checksum-verified decoders for major automotive TPMS families:
 *   1. Schrader EG53MA4 / BMW / Mercedes / VW / Vauxhall (FSK, CRC-8 poly 0x07)
 *   2. Toyota / Pacific PMV-107J / C210 (FSK Diff-Manchester, CRC-8 poly 0x07 init 0x80)
 *   3. Ford / Continental / VDO / Volvo / Land Rover (FSK Manchester, 8-bit sum checksum)
 *   4. Renault / Dacia / Nissan (FSK Manchester, CRC-8 poly 0x07, 0.75 kPa/LSB)
 *   5. Schrader G4 / GM / Vauxhall / Jeep (OOK Manchester, CRC-8 poly 0x07)
 */

import type {
  DecodedPacket,
  TpmsLiveState,
  TpmsRawBurst,
  TpmsSeenSensor,
} from '../types';

export interface TpmsRegionalFreq {
  label: string;
  freqHz: number;
}

export const TPMS_REGIONAL_FREQS: readonly TpmsRegionalFreq[] = [
  { label: 'EU / UK 433.92 MHz', freqHz: 433_920_000 },
  { label: 'US / JP 315.00 MHz', freqHz: 315_000_000 },
];

export function computeCrc8(bytes: Uint8Array, len: number, poly = 0x07, init = 0x00): number {
  let crc = init & 0xff;
  for (let i = 0; i < len; i++) {
    crc ^= bytes[i];
    for (let b = 0; b < 8; b++) {
      crc = crc & 0x80 ? ((crc << 1) ^ poly) & 0xff : (crc << 1) & 0xff;
    }
  }
  return crc;
}

function readBytesAtBitOffset(bits: Uint8Array, bitOff: number, numBytes: number): Uint8Array | null {
  if (bitOff < 0 || bitOff + numBytes * 8 > bits.length) return null;
  const out = new Uint8Array(numBytes);
  for (let b = 0; b < numBytes; b++) {
    let v = 0;
    const base = bitOff + b * 8;
    for (let k = 0; k < 8; k++) v = (v << 1) | (bits[base + k] & 1);
    out[b] = v;
  }
  return out;
}

function findSyncPattern(bits: Uint8Array, pattern: number, width: number, startFrom = 0): number[] {
  const matches: number[] = [];
  const mask = (1 << width) - 1;
  let win = 0;
  for (let i = 0; i < bits.length; i++) {
    win = ((win << 1) | (bits[i] & 1)) & mask;
    if (i >= width - 1 && i - width + 1 >= startFrom && win === (pattern & mask)) {
      matches.push(i + 1); // Bit offset immediately after sync pattern
    }
  }
  return matches;
}

function plausibleTire(pressureKpa: number, tempC: number): boolean {
  return pressureKpa >= 40 && pressureKpa <= 700 && tempC >= -35 && tempC <= 115;
}

function hexId(bytes: Uint8Array, start: number, count: number): string {
  let s = '';
  for (let i = 0; i < count; i++) s += bytes[start + i].toString(16).toUpperCase().padStart(2, '0');
  return s;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0').toUpperCase()).join(' ');
}

export interface TpmsDecodedMeasurement {
  protocol: string;
  sensorId: string;
  pressureKpa: number;
  pressurePsi: number;
  tempC: number;
  batteryLow: boolean | null;
  fastLeak: boolean | null;
  moving: boolean | null;
  payload: Uint8Array;
}

/** Attempts all verified OEM TPMS dissectors across all demodulated bitstreams of a burst. */
export function dissectTpmsBurst(burst: TpmsRawBurst): TpmsDecodedMeasurement | null {
  for (const bits of burst.bitStreams) {
    if (burst.modulation === 'FSK') {
      // 1. Schrader EG53MA4 FSK (10 bytes after 0xF5 sync header, CRC-8 poly 0x07)
      //    [0xF5, flags, id3, id2, id1, id0, p(2.5kPa), t(+50C), status, crc8]
      for (const pos of findSyncPattern(bits, 0x55f5, 16)) {
        const b = readBytesAtBitOffset(bits, pos - 8, 10);
        if (!b) continue;
        if (computeCrc8(b, 9, 0x07, 0x00) === b[9]) {
          const pressureKpa = Number((b[6] * 2.5).toFixed(1));
          const tempC = b[7] - 50;
          if (plausibleTire(pressureKpa, tempC)) {
            return {
              protocol: 'Schrader EG53MA4',
              sensorId: hexId(b, 2, 4),
              pressureKpa,
              pressurePsi: Number((pressureKpa * 0.145038).toFixed(1)),
              tempC,
              batteryLow: (b[1] & 0x04) !== 0,
              fastLeak: (b[8] & 0x02) !== 0,
              moving: (b[1] & 0x20) !== 0,
              payload: b,
            };
          }
        }
      }

      // 2. Toyota / Pacific PMV-107J / C210 (9 bytes after 0xA9 sync, Diff-Manchester, CRC-8 poly 0x07 init 0x80)
      //    [id3, id2, id1, id0, status, pRaw, tempRaw, flags, crc8]
      for (const pos of findSyncPattern(bits, 0x55a9, 16)) {
        const b = readBytesAtBitOffset(bits, pos, 9);
        if (!b) continue;
        if (computeCrc8(b, 8, 0x07, 0x80) === b[8]) {
          const pRaw = ((b[4] & 0x01) << 8) | b[5];
          const pressurePsi = Number(((pRaw - 40) * 0.25).toFixed(1));
          const pressureKpa = Number((pressurePsi * 6.89476).toFixed(1));
          const tempC = b[6] - 40;
          if (plausibleTire(pressureKpa, tempC)) {
            return {
              protocol: 'Toyota / Pacific',
              sensorId: hexId(b, 0, 4),
              pressureKpa,
              pressurePsi,
              tempC,
              batteryLow: (b[4] & 0x80) !== 0,
              fastLeak: (b[4] & 0x04) !== 0,
              moving: (b[7] & 0x10) !== 0,
              payload: b,
            };
          }
        }
      }

      // 3. Ford / Continental / VDO (8 bytes after 0x5556 sync, 8-bit additive checksum)
      //    [id3, id2, id1, id0, pRaw(0.25 PSI), temp(+56C), flags, sum8]
      for (const pos of findSyncPattern(bits, 0x5556, 16)) {
        const b = readBytesAtBitOffset(bits, pos, 8);
        if (!b) continue;
        let sum = 0;
        for (let i = 0; i < 7; i++) sum = (sum + b[i]) & 0xff;
        if (sum === b[7] && (b[0] | b[1] | b[2] | b[3]) !== 0) {
          const pressurePsi = Number((b[4] * 0.25).toFixed(1));
          const pressureKpa = Number((pressurePsi * 6.89476).toFixed(1));
          const tempC = b[5] - 56;
          if (plausibleTire(pressureKpa, tempC)) {
            return {
              protocol: 'Ford / Continental',
              sensorId: hexId(b, 0, 4),
              pressureKpa,
              pressurePsi,
              tempC,
              batteryLow: (b[6] & 0x80) !== 0,
              fastLeak: (b[6] & 0x20) !== 0,
              moving: (b[6] & 0x44) !== 0,
              payload: b,
            };
          }
        }
      }

      // 4. Renault / Dacia / Nissan (9 bytes after 0x55A5 sync, CRC-8 poly 0x07, 0.75 kPa/LSB)
      //    [flags, id2, id1, id0, pHi, pLo, temp(+30C), aux, crc8]
      for (const pos of findSyncPattern(bits, 0x55a5, 16)) {
        const b = readBytesAtBitOffset(bits, pos, 9);
        if (!b) continue;
        if (computeCrc8(b, 8, 0x07, 0x00) === b[8]) {
          const pRaw = ((b[4] & 0x03) << 8) | b[5];
          const pressureKpa = Number((pRaw * 0.75).toFixed(1));
          const tempC = b[6] - 30;
          if (plausibleTire(pressureKpa, tempC)) {
            return {
              protocol: 'Renault / Nissan',
              sensorId: hexId(b, 1, 3),
              pressureKpa,
              pressurePsi: Number((pressureKpa * 0.145038).toFixed(1)),
              tempC,
              batteryLow: (b[0] & 0x08) !== 0,
              fastLeak: (b[0] & 0x04) !== 0,
              moving: (b[0] & 0x40) !== 0,
              payload: b,
            };
          }
        }
      }
    } else {
      // 5. Schrader OOK G4 / GM / Vauxhall / Jeep (8 bytes after 0x55F0 sync, CRC-8 poly 0x07)
      //    [0xF0, flags, id2, id1, id0, p(2.5kPa), t(+50C), crc8]
      for (const pos of findSyncPattern(bits, 0x55f0, 16)) {
        const b = readBytesAtBitOffset(bits, pos - 8, 8);
        if (!b) continue;
        if (computeCrc8(b, 7, 0x07, 0x00) === b[7]) {
          const pressureKpa = Number((b[5] * 2.5).toFixed(1));
          const tempC = b[6] - 50;
          if (plausibleTire(pressureKpa, tempC)) {
            return {
              protocol: 'Schrader OOK',
              sensorId: hexId(b, 2, 3),
              pressureKpa,
              pressurePsi: Number((pressureKpa * 0.145038).toFixed(1)),
              tempC,
              batteryLow: (b[1] & 0x04) !== 0,
              fastLeak: (b[1] & 0x02) !== 0,
              moving: (b[1] & 0x10) !== 0,
              payload: b,
            };
          }
        }
      }
    }
  }

  return null;
}

export class TpmsSessionTracker {
  private burstsSeen = 0;
  private packetsDecoded = 0;
  private sensors = new Map<string, TpmsSeenSensor>();
  private packetSeq = 0;

  public reset(): void {
    this.burstsSeen = 0;
    this.packetsDecoded = 0;
    this.sensors.clear();
  }

  public getLiveState(): TpmsLiveState {
    return {
      burstsSeen: this.burstsSeen,
      packetsDecoded: this.packetsDecoded,
      sensors: Array.from(this.sensors.values())
        .sort((a, b) => b.lastSeenMs - a.lastSeenMs)
        .slice(0, 40),
    };
  }

  public processBurst(burst: TpmsRawBurst, includeUnknown = false): DecodedPacket | null {
    this.burstsSeen++;
    const decoded = dissectTpmsBurst(burst);

    if (decoded) {
      this.packetsDecoded++;
      const prev = this.sensors.get(decoded.sensorId);
      if (prev) {
        prev.hits++;
        prev.lastSeenMs = burst.timestampMs;
        prev.pressureKpa = decoded.pressureKpa;
        prev.pressurePsi = decoded.pressurePsi;
        prev.tempC = decoded.tempC;
        prev.batteryLow = decoded.batteryLow;
        prev.fastLeak = decoded.fastLeak;
        prev.moving = decoded.moving;
        prev.snrDb = burst.snrDb;
      } else {
        this.sensors.set(decoded.sensorId, {
          sensorId: decoded.sensorId,
          protocol: decoded.protocol,
          modulation: burst.modulation,
          pressureKpa: decoded.pressureKpa,
          pressurePsi: decoded.pressurePsi,
          tempC: decoded.tempC,
          batteryLow: decoded.batteryLow,
          fastLeak: decoded.fastLeak,
          moving: decoded.moving,
          snrDb: burst.snrDb,
          hits: 1,
          lastSeenMs: burst.timestampMs,
        });
      }

      const bar = (decoded.pressureKpa / 100).toFixed(2);
      const alerts: string[] = [];
      if (decoded.fastLeak) alerts.push('FAST LEAK');
      if (decoded.batteryLow) alerts.push('LOW BATT');
      if (decoded.moving) alerts.push('Moving');

      return {
        id: `tpms-${burst.timestampMs}-${++this.packetSeq}`,
        timestampMs: burst.timestampMs,
        freqHz: burst.freqHz,
        protocol: 'tpms',
        phyLabel: `TPMS ${burst.modulation} · ${decoded.protocol}`,
        sf: 7,
        bandwidthHz: 140_000,
        codingRate: 'CRC8',
        syncWord: 0x55,
        snrDb: burst.snrDb,
        cfoHz: burst.cfoHz,
        crcValid: true,
        payloadHex: bytesToHex(decoded.payload),
        payloadBytes: Array.from(decoded.payload),
        sourceLabel: `ID ${decoded.sensorId}`,
        summary: `${decoded.protocol} · ${decoded.pressurePsi.toFixed(1)} PSI (${bar} bar) · ${decoded.tempC}°C${alerts.length > 0 ? ` · ${alerts.join(', ')}` : ''}`,
        details: {
          Protocol: decoded.protocol,
          'Sensor ID': decoded.sensorId,
          Modulation: `${burst.modulation} ~${(burst.baudHz / 1000).toFixed(1)} kbps`,
          'Pressure (PSI)': `${decoded.pressurePsi.toFixed(1)} PSI`,
          'Pressure (bar)': `${bar} bar (${decoded.pressureKpa.toFixed(1)} kPa)`,
          Temperature: `${decoded.tempC} °C`,
          Battery: decoded.batteryLow === null ? '—' : decoded.batteryLow ? 'LOW' : 'OK',
          'Fast Leak': decoded.fastLeak ? 'ALERT' : 'No',
          Motion: decoded.moving === null ? '—' : decoded.moving ? 'Moving' : 'Parked',
        },
      };
    }

    if (!includeUnknown) return null;
    const best = burst.bitStreams[0];
    if (!best || best.length < 48) return null;
    const byteCount = Math.min(16, Math.floor(best.length / 8));
    const raw = readBytesAtBitOffset(best, 0, byteCount);
    if (!raw) return null;

    return {
      id: `tpms-unk-${burst.timestampMs}-${++this.packetSeq}`,
      timestampMs: burst.timestampMs,
      freqHz: burst.freqHz,
      protocol: 'tpms',
      phyLabel: `TPMS ${burst.modulation} · Unrecognized`,
      sf: 7,
      bandwidthHz: 140_000,
      codingRate: 'RAW',
      syncWord: 0,
      snrDb: burst.snrDb,
      cfoHz: burst.cfoHz,
      crcValid: null,
      payloadHex: bytesToHex(raw),
      payloadBytes: Array.from(raw),
      sourceLabel: `${burst.modulation} ${(burst.baudHz / 1000).toFixed(1)}k`,
      summary: `Unknown TPMS-like ${burst.modulation} burst (${best.length} bits): ${bytesToHex(raw)}`,
      details: {
        Modulation: `${burst.modulation} ~${(burst.baudHz / 1000).toFixed(1)} kbps`,
        'Decoded Bits': best.length,
        Note: 'Valid Manchester burst with unrecognized OEM checksum',
      },
    };
  }
}

// ---------------------------------------------------------------------------
// Synthetic TPMS Bitstream Builders (for unit tests & in-app loopback)
// ---------------------------------------------------------------------------

function bytesToBitsWithPreamble(preambleBytes: number[], payload: Uint8Array): Uint8Array {
  const full = new Uint8Array(preambleBytes.length + payload.length);
  for (let i = 0; i < preambleBytes.length; i++) full[i] = preambleBytes[i] & 0xff;
  full.set(payload, preambleBytes.length);
  const bits = new Uint8Array(full.length * 8);
  for (let b = 0; b < full.length; b++) {
    for (let k = 0; k < 8; k++) bits[b * 8 + k] = (full[b] >>> (7 - k)) & 1;
  }
  return bits;
}

export function buildSyntheticSchraderFskBits(options: {
  sensorId32: number;
  pressureKpa: number;
  tempC: number;
  moving?: boolean;
  batteryLow?: boolean;
}): Uint8Array {
  const b = new Uint8Array(10);
  b[0] = 0xf5;
  b[1] = (options.moving ? 0x20 : 0) | (options.batteryLow ? 0x04 : 0);
  b[2] = (options.sensorId32 >>> 24) & 0xff;
  b[3] = (options.sensorId32 >>> 16) & 0xff;
  b[4] = (options.sensorId32 >>> 8) & 0xff;
  b[5] = options.sensorId32 & 0xff;
  b[6] = Math.max(0, Math.min(255, Math.round(options.pressureKpa / 2.5)));
  b[7] = Math.max(0, Math.min(255, Math.round(options.tempC + 50)));
  b[8] = 0x00;
  b[9] = computeCrc8(b, 9, 0x07, 0x00);
  return bytesToBitsWithPreamble([0x55, 0x55, 0x55], b);
}

export function buildSyntheticToyotaTpmsBits(options: {
  sensorId32: number;
  pressurePsi: number;
  tempC: number;
  fastLeak?: boolean;
}): Uint8Array {
  const b = new Uint8Array(9);
  const pRaw = Math.max(0, Math.min(511, Math.round(options.pressurePsi / 0.25 + 40)));
  b[0] = (options.sensorId32 >>> 24) & 0xff;
  b[1] = (options.sensorId32 >>> 16) & 0xff;
  b[2] = (options.sensorId32 >>> 8) & 0xff;
  b[3] = options.sensorId32 & 0xff;
  b[4] = ((pRaw >>> 8) & 1) | (options.fastLeak ? 0x04 : 0);
  b[5] = pRaw & 0xff;
  b[6] = Math.max(0, Math.min(255, Math.round(options.tempC + 40)));
  b[7] = 0x10; // Moving
  b[8] = computeCrc8(b, 8, 0x07, 0x80);
  return bytesToBitsWithPreamble([0x55, 0x55, 0x55, 0xa9], b);
}

export function buildSyntheticFordTpmsBits(options: {
  sensorId32: number;
  pressurePsi: number;
  tempC: number;
}): Uint8Array {
  const b = new Uint8Array(8);
  b[0] = (options.sensorId32 >>> 24) & 0xff;
  b[1] = (options.sensorId32 >>> 16) & 0xff;
  b[2] = (options.sensorId32 >>> 8) & 0xff;
  b[3] = options.sensorId32 & 0xff;
  b[4] = Math.max(0, Math.min(255, Math.round(options.pressurePsi / 0.25)));
  b[5] = Math.max(0, Math.min(255, Math.round(options.tempC + 56)));
  b[6] = 0x44; // Moving
  let sum = 0;
  for (let i = 0; i < 7; i++) sum = (sum + b[i]) & 0xff;
  b[7] = sum;
  return bytesToBitsWithPreamble([0x55, 0x55, 0x55, 0x56], b);
}

export function buildSyntheticSchraderOokBits(options: {
  sensorId24: number;
  pressureKpa: number;
  tempC: number;
}): Uint8Array {
  const b = new Uint8Array(8);
  b[0] = 0xf0;
  b[1] = 0x10; // Moving
  b[2] = (options.sensorId24 >>> 16) & 0xff;
  b[3] = (options.sensorId24 >>> 8) & 0xff;
  b[4] = options.sensorId24 & 0xff;
  b[5] = Math.max(0, Math.min(255, Math.round(options.pressureKpa / 2.5)));
  b[6] = Math.max(0, Math.min(255, Math.round(options.tempC + 50)));
  b[7] = computeCrc8(b, 7, 0x07, 0x00);
  return bytesToBitsWithPreamble([0x55, 0x55, 0x55], b);
}
