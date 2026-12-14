/**
 * VDL Mode 2 Link & Application Layer Dissector (ICAO Doc 9776 / ARINC 631 / ARINC 618).
 *
 * Dissects CRC-verified AVLC frames into:
 *   - 24-bit ICAO Aircraft & Ground Station addresses, Air/Ground direction, Frame Type (I/S/U)
 *   - ACARS-over-VDL2 (0xFF 0xFF 0x01) -> reuses full human-readable ACARS parser
 *   - XID / GSIF Ground Station Info -> Airport ICAO code (EGLL, EGKK...), lat/lon, frequencies
 *   - ATN / ISO 8208 / CLNP / CPDLC & ADS-C -> extracts callsigns and ATC text fragments
 */

import { dissectAcarsFrame } from '../acars/acarsDissector';
import type {
  DecodedPacket,
  Vdl2LiveState,
  Vdl2RawFrame,
  Vdl2RegionPresetId,
  Vdl2SeenStation,
} from '../types';

export interface Vdl2RegionPreset {
  id: Exclude<Vdl2RegionPresetId, 'vfo'>;
  label: string;
  centerFreqHz: number;
  primaryFreqHz: number;
  channelsHz: number[];
}

export const VDL2_REGION_PRESETS: Record<
  Exclude<Vdl2RegionPresetId, 'vfo'>,
  Vdl2RegionPreset
> = {
  europe: {
    id: 'europe',
    label: 'Europe (5 ch)',
    centerFreqHz: 136_850_000,
    primaryFreqHz: 136_975_000,
    channelsHz: [136_725_000, 136_775_000, 136_825_000, 136_875_000, 136_975_000],
  },
  north_america: {
    id: 'north_america',
    label: 'North America (3 ch)',
    centerFreqHz: 136_825_000,
    primaryFreqHz: 136_975_000,
    channelsHz: [136_650_000, 136_800_000, 136_975_000],
  },
  global: {
    id: 'global',
    label: 'Global CSC (136.975)',
    centerFreqHz: 136_900_000,
    primaryFreqHz: 136_975_000,
    channelsHz: [136_975_000],
  },
};

function reverseBits(val: number, width: number): number {
  let out = 0;
  for (let i = 0; i < width; i++) {
    out = (out << 1) | ((val >>> i) & 1);
  }
  return out >>> 0;
}

export interface AvlcAddress {
  icao24: number;
  icaoHex: string;
  addrType: number; // 1 = Aircraft, 4/5 = Ground Station, 7 = Broadcast
  kind: 'aircraft' | 'ground' | 'broadcast';
  flagBit: number; // A/G on Dest (0=Ground->Air, 1=Air->Ground) or C/R on Src
}

export function decodeAvlcAddress(bytes: Uint8Array, offset: number): AvlcAddress {
  const b0 = bytes[offset];
  const b1 = bytes[offset + 1];
  const b2 = bytes[offset + 2];
  const b3 = bytes[offset + 3];

  // ICAO Doc 9776 / ISO 3309 4-octet AVLC address (each field transmitted LSB-first):
  //   b0: [addr23..21 (3b rev) | addrType (3b rev) | C/R or A/G (bit 1) | EA=0 (bit 0)]
  //   b1: [addr20..14 (7b rev) | EA=0 (bit 0)]
  //   b2: [addr13..7  (7b rev) | EA=0 (bit 0)]
  //   b3: [addr6..0   (7b rev) | EA=0/1 (bit 0)]
  const flagBit = (b0 >>> 1) & 1;
  const addrType = reverseBits((b0 >>> 2) & 0x07, 3);
  const p0 = reverseBits((b0 >>> 5) & 0x07, 3);
  const p1 = reverseBits((b1 >>> 1) & 0x7f, 7);
  const p2 = reverseBits((b2 >>> 1) & 0x7f, 7);
  const p3 = reverseBits((b3 >>> 1) & 0x7f, 7);

  const icao24 = ((p0 << 21) | (p1 << 14) | (p2 << 7) | p3) >>> 0;
  const icaoHex = icao24.toString(16).toUpperCase().padStart(6, '0');
  const kind: AvlcAddress['kind'] =
    addrType === 7 || icao24 === 0xffffff
      ? 'broadcast'
      : addrType === 4 || addrType === 5
        ? 'ground'
        : 'aircraft';

  return { icao24, icaoHex, addrType, kind, flagBit };
}

export function encodeAvlcAddress(
  icao24: number,
  addrType: number,
  flagBit: number,
  eaLast = 0,
): Uint8Array {
  const p0 = reverseBits((icao24 >>> 21) & 0x07, 3);
  const pType = reverseBits(addrType & 0x07, 3);
  const p1 = reverseBits((icao24 >>> 14) & 0x7f, 7);
  const p2 = reverseBits((icao24 >>> 7) & 0x7f, 7);
  const p3 = reverseBits(icao24 & 0x7f, 7);

  return new Uint8Array([
    ((p0 << 5) | (pType << 2) | ((flagBit & 1) << 1)) & 0xff,
    (p1 << 1) & 0xfe,
    (p2 << 1) & 0xfe,
    ((p3 << 1) | (eaLast & 1)) & 0xff,
  ]);
}

function bytesToHex(bytes: Uint8Array, maxLen = 40): string {
  const slice = bytes.length > maxLen ? bytes.subarray(0, maxLen) : bytes;
  return Array.from(slice, (b) => b.toString(16).padStart(2, '0').toUpperCase()).join(' ');
}

function asciiPrintable(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) {
    const c = bytes[i] & 0x7f;
    if (c >= 32 && c <= 126) s += String.fromCharCode(c);
  }
  return s.trim();
}

function extractReadableRuns(bytes: Uint8Array): string[] {
  const runs: string[] = [];
  let cur = '';
  for (let i = 0; i < bytes.length; i++) {
    const c = bytes[i];
    if (c >= 32 && c <= 126) {
      cur += String.fromCharCode(c);
    } else {
      if (cur.trim().length >= 4) runs.push(cur.trim());
      cur = '';
    }
  }
  if (cur.trim().length >= 4) runs.push(cur.trim());
  return runs;
}

interface XidInfo {
  airportCode: string | null;
  nearestAirport: string | null;
  groundLocation: string | null;
  summary: string;
}

function dissectXidPayload(payload: Uint8Array): XidInfo {
  let airportCode: string | null = null;
  let nearestAirport: string | null = null;
  let groundLocation: string | null = null;

  // Format ID (0x82) followed by Group blocks: [groupId (1B), groupLen (2B BE), params...]
  let pos = payload.length > 0 && payload[0] === 0x82 ? 1 : 0;
  while (pos + 3 <= payload.length) {
    const groupId = payload[pos];
    const groupLen = (payload[pos + 1] << 8) | payload[pos + 2];
    pos += 3;
    const groupEnd = Math.min(payload.length, pos + groupLen);
    if (groupId === 0x80 || groupId === 0xf0) {
      let p = pos;
      while (p + 2 <= groupEnd) {
        const paramId = payload[p];
        const paramLen = payload[p + 1];
        p += 2;
        if (p + paramLen > groupEnd) break;
        const val = payload.subarray(p, p + paramLen);
        if (groupId === 0xf0) {
          if (paramId === 0x84 && paramLen >= 4) {
            const code = asciiPrintable(val.subarray(0, 4));
            if (/^[A-Z0-9]{4}$/.test(code)) airportCode = code;
          } else if (paramId === 0x83 && paramLen >= 4) {
            const code = asciiPrintable(val.subarray(0, 4));
            if (/^[A-Z0-9]{4}$/.test(code)) nearestAirport = code;
          } else if (paramId === 0x04 && paramLen >= 4 && !airportCode) {
            const code = asciiPrintable(val.subarray(0, 4));
            if (/^[A-Z0-9]{4}$/.test(code)) airportCode = code;
          } else if (paramId === 0x86 && paramLen >= 3) {
            // 12-bit signed lat + 12-bit signed lon in 0.1 degree units (ICAO Doc 9776)
            const latRaw = (val[0] << 4) | (val[1] >>> 4);
            const lonRaw = ((val[1] & 0x0f) << 8) | val[2];
            const lat = (latRaw & 0x800 ? latRaw - 0x1000 : latRaw) * 0.1;
            const lon = (lonRaw & 0x800 ? lonRaw - 0x1000 : lonRaw) * 0.1;
            if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
              groundLocation = `${lat.toFixed(1)}°, ${lon.toFixed(1)}°`;
            }
          }
        }
        p += paramLen;
      }
    }
    pos = groupEnd;
  }

  const parts: string[] = ['XID'];
  if (airportCode) parts.push(`Airport ${airportCode}`);
  else if (nearestAirport) parts.push(`Near ${nearestAirport}`);
  if (groundLocation) parts.push(groundLocation);
  return {
    airportCode,
    nearestAirport,
    groundLocation,
    summary: parts.join(' · '),
  };
}

export class Vdl2SessionTracker {
  private framesDecoded = 0;
  private acarsFrames = 0;
  private cpdlcFrames = 0;
  private xidFrames = 0;
  private rsCorrectedBytes = 0;
  private activeChannelsHz: number[] = [];
  private stations = new Map<string, Vdl2SeenStation>();
  private packetSeq = 0;

  public reset(): void {
    this.framesDecoded = 0;
    this.acarsFrames = 0;
    this.cpdlcFrames = 0;
    this.xidFrames = 0;
    this.rsCorrectedBytes = 0;
    this.stations.clear();
  }

  public setActiveChannels(channelsHz: number[]): void {
    this.activeChannelsHz = channelsHz.slice();
  }

  public getLiveState(): Vdl2LiveState {
    return {
      framesDecoded: this.framesDecoded,
      acarsFrames: this.acarsFrames,
      cpdlcFrames: this.cpdlcFrames,
      xidFrames: this.xidFrames,
      rsCorrectedBytes: this.rsCorrectedBytes,
      activeChannelsHz: this.activeChannelsHz.slice(),
      stations: Array.from(this.stations.values())
        .sort((a, b) => b.lastSeenMs - a.lastSeenMs)
        .slice(0, 40),
    };
  }

  private upsertStation(
    addr: AvlcAddress,
    label: string | null,
    summary: string,
    nowMs: number,
  ): void {
    if (addr.kind === 'broadcast') return;
    const prev = this.stations.get(addr.icaoHex);
    if (prev) {
      prev.framesCount++;
      prev.lastSeenMs = nowMs;
      prev.lastSummary = summary;
      if (label) prev.label = label;
    } else {
      this.stations.set(addr.icaoHex, {
        icaoHex: addr.icaoHex,
        kind: addr.kind,
        label,
        lastSummary: summary,
        framesCount: 1,
        lastSeenMs: nowMs,
      });
    }
  }

  public processFrame(frame: Vdl2RawFrame): DecodedPacket | null {
    const bytes = frame.avlcBytes;
    if (bytes.length < 9) return null;

    this.framesDecoded++;
    this.rsCorrectedBytes += frame.rsCorrectedBytes;

    const dst = decodeAvlcAddress(bytes, 0);
    const src = decodeAvlcAddress(bytes, 4);
    const ctrl0 = bytes[8];
    const dirTag =
      src.kind === 'ground'
        ? 'Gnd → Air'
        : dst.kind === 'ground'
          ? 'Air → Gnd'
          : dst.flagBit
            ? 'Air → Gnd'
            : 'Gnd → Air';

    // ICAO Doc 9776 AVLC uses Modulo-8 HDLC -> 1-octet control field (bytes[8]) for I, S, and U frames
    let frameType = 'U';
    const payloadOffset = 9;
    let uKind = '';

    if ((ctrl0 & 1) === 0) {
      frameType = 'I';
    } else if ((ctrl0 & 3) === 1) {
      frameType = 'S';
      const sType = (ctrl0 >>> 2) & 3;
      uKind = ['RR', 'RNR', 'REJ', 'SREJ'][sType] ?? 'S';
    } else {
      frameType = 'U';
      const uBits = ctrl0 & 0xef;
      if (uBits === 0xaf) uKind = 'XID';
      else if (uBits === 0x03) uKind = 'UI';
      else if (uBits === 0x0f) uKind = 'DM';
      else if (uBits === 0x43) uKind = 'DISC';
      else uKind = `U(0x${uBits.toString(16).toUpperCase()})`;
    }

    const payload = bytes.length > payloadOffset ? bytes.subarray(payloadOffset) : new Uint8Array(0);
    const details: Record<string, string | number | boolean | null> = {
      Direction: dirTag,
      Source: `${src.icaoHex} (${src.kind})`,
      Destination: `${dst.icaoHex} (${dst.kind})`,
      'AVLC Frame': uKind ? `${frameType} · ${uKind}` : frameType,
      'RS Corrected': frame.rsCorrectedBytes,
    };

    let summary = `${dirTag} · ${src.icaoHex} → ${dst.icaoHex} · ${uKind || frameType}`;
    let stationLabel: string | null = null;
    let sourceLabel = src.icaoHex;
    let subTag = uKind || frameType;

    // 1. XID (Ground Station Info / Handshake)
    if (frameType === 'U' && uKind === 'XID' && payload.length >= 4) {
      this.xidFrames++;
      const xid = dissectXidPayload(payload);
      subTag = 'XID';
      stationLabel = xid.airportCode ?? xid.nearestAirport;
      if (xid.airportCode) details['Airport'] = xid.airportCode;
      if (xid.nearestAirport) details['Nearest Airport'] = xid.nearestAirport;
      if (xid.groundLocation) details['Ground Pos'] = xid.groundLocation;
      summary = `${dirTag} · ${src.icaoHex}${stationLabel ? ` (${stationLabel})` : ''} · ${xid.summary}`;
    }
    // 2. ACARS-over-VDL2 inside AVLC I-frame (0xFF 0xFF 0x01 ...)
    else if (
      frameType === 'I' &&
      payload.length >= 16 &&
      payload[0] === 0xff &&
      payload[1] === 0xff &&
      (payload[2] & 0x7f) === 0x01
    ) {
      this.acarsFrames++;
      subTag = 'ACARS';
      // Strip leading 0xFF 0xFF 0x01 (SOH) and trailing BCS (2B) + optional DEL (0x7F)
      const tailTrim = (payload[payload.length - 1] & 0x7f) === 0x7f ? 3 : 2;
      const acarsBodyLen = Math.max(0, payload.length - 3 - tailTrim);
      const stripped = new Uint8Array(acarsBodyLen);
      for (let i = 0; i < acarsBodyLen; i++) {
        stripped[i] = payload[3 + i] & 0x7f;
      }
      const acarsPkt = dissectAcarsFrame({
        timestampMs: frame.timestampMs,
        freqHz: frame.freqHz,
        bytes: stripped,
        crcValid: true,
        corrected: frame.rsCorrectedBytes > 0,
        snrDb: frame.snrDb,
      });
      stationLabel =
        (typeof acarsPkt.details.Flight === 'string' && acarsPkt.details.Flight) ||
        (typeof acarsPkt.details.Registration === 'string' && acarsPkt.details.Registration) ||
        null;
      const acStation = src.kind === 'aircraft' ? src : dst;
      sourceLabel = stationLabel ? `${acStation.icaoHex} (${stationLabel})` : acStation.icaoHex;
      summary = `ACARS · ${acarsPkt.summary}`;
      for (const [k, v] of Object.entries(acarsPkt.details)) {
        if (v !== null && v !== '') details[k] = v;
      }
    }
    // 3. ATN / ISO 8208 / CLNP / CPDLC & ADS-C
    else if (frameType === 'I' && payload.length >= 6) {
      const p0 = payload[0];
      const isIso = p0 === 0x81 || p0 === 0x82 || p0 === 0x83 || (p0 & 0xf0) === 0x10;
      const runs = extractReadableRuns(payload);
      const textHint = runs.slice(0, 2).join(' · ');
      if (isIso || textHint.length > 0) {
        this.cpdlcFrames++;
        subTag = 'ATN/CPDLC';
        details['Protocol'] = p0 === 0x81 ? 'ISO 8473 CLNP / ATN' : 'ISO 8208 / ATN Data';
        if (textHint) details['Extracted Text'] = textHint;
        summary = `${dirTag} · ${src.icaoHex} → ${dst.icaoHex} · ATN/CPDLC${textHint ? `: ${textHint.slice(0, 56)}` : ` (${payload.length} B)`}`;
      }
    }

    const srcStationLabel =
      subTag === 'ACARS' ? (src.kind === 'aircraft' ? stationLabel : null) : stationLabel;
    const dstStationLabel =
      subTag === 'ACARS' ? (dst.kind === 'aircraft' ? stationLabel : null) : null;
    this.upsertStation(src, srcStationLabel, summary, frame.timestampMs);
    if (dst.kind !== 'broadcast') {
      this.upsertStation(dst, dstStationLabel, summary, frame.timestampMs);
    }

    return {
      id: `vdl2-${frame.timestampMs}-${++this.packetSeq}`,
      timestampMs: frame.timestampMs,
      freqHz: frame.freqHz,
      protocol: 'vdl2',
      phyLabel: `VDL2 · ${subTag}`,
      sf: 7,
      bandwidthHz: 25_000,
      codingRate: 'RS(255,249)',
      syncWord: 0x7e,
      snrDb: frame.snrDb,
      cfoHz: frame.cfoHz,
      crcValid: true,
      payloadHex: bytesToHex(bytes),
      payloadBytes: Array.from(bytes.subarray(0, 64)),
      sourceLabel,
      summary,
      details,
    };
  }
}

/**
 * Helper for unit tests & loopback: builds a complete AVLC I-frame carrying ACARS-over-VDL2.
 */
export function buildSyntheticVdl2AcarsAvlc(options: {
  srcIcao24: number;
  dstIcao24: number;
  srcIsGround?: boolean;
  acarsBodyAscii: string;
}): Uint8Array {
  const dst = encodeAvlcAddress(
    options.dstIcao24,
    options.srcIsGround ? 1 : 5,
    options.srcIsGround ? 0 : 1,
    0,
  );
  const src = encodeAvlcAddress(options.srcIcao24, options.srcIsGround ? 5 : 1, 0, 1);
  const enc = new TextEncoder();
  const body = enc.encode(options.acarsBodyAscii);
  // AVLC: 4B dst + 4B src + 1B I-frame ctrl (0x00) + 0xFF 0xFF 0x01 + body + 2B BCS + 0x7F
  const frame = new Uint8Array(9 + 3 + body.length + 3);
  frame.set(dst, 0);
  frame.set(src, 4);
  frame[8] = 0x00;
  frame[9] = 0xff;
  frame[10] = 0xff;
  frame[11] = 0x01;
  frame.set(body, 12);
  frame[12 + body.length] = 0x00;
  frame[13 + body.length] = 0x00;
  frame[14 + body.length] = 0x7f;
  return frame;
}

/**
 * Helper for unit tests & loopback: builds a Ground Station Information Frame (XID / GSIF).
 */
export function buildSyntheticVdl2XidAvlc(options: {
  groundIcao24: number;
  airportIcao: string;
}): Uint8Array {
  const dst = encodeAvlcAddress(0xffffff, 7, 0, 0); // All-call broadcast
  const src = encodeAvlcAddress(options.groundIcao24, 5, 0, 1);
  const code = new TextEncoder().encode(options.airportIcao.slice(0, 4).padEnd(4, ' '));
  // Format 0x82 + Group 0xF0 (len 6) + Param 0x84 (len 4, airport)
  const xid = new Uint8Array([0x82, 0xf0, 0x00, 0x06, 0x84, 0x04, code[0], code[1], code[2], code[3]]);
  const frame = new Uint8Array(9 + xid.length);
  frame.set(dst, 0);
  frame.set(src, 4);
  frame[8] = 0xaf; // XID U-frame
  frame.set(xid, 9);
  return frame;
}
