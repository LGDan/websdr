/**
 * DMR (ETSI TS 102 361) FEC, Protocol Dissector, AMBE+2 Voice, Talker Alias, SMS & GPS Engine.
 *
 * Implements:
 *  - Golay(20,8) maximum-likelihood Slot Type FEC (Color Code 0..15 + Data Type 0..15)
 *  - QR(16,7,6) maximum-likelihood Embedded Signalling (EMB) FEC (Color Code + PI + LCSS)
 *  - BPTC(196,96) deinterleaver + iterative Hamming(15,11) / shortened Hamming(13,9) FEC
 *  - Embedded Link Control (4×32-bit deinterleaver + column parity + mod-31 checksum)
 *  - Talker Alias (FLCO 4..7: 7-bit ISO, 8-bit ISO, UTF-8, UTF-16BE)
 *  - ETSI Embedded GPS Info (FLCO 8: 25-bit lon, 24-bit lat, accuracy)
 *  - Multi-block Rate 1/2 Data (dt = 7) reassembly -> SMS text & Motorola LRRP GPS
 *  - Live unencrypted AMBE+2 (3600x2450) voice synthesis per timeslot
 *  - Stateful `DmrSessionTracker` producing deduplicated packets, live TS1/TS2 state,
 *    seen radio directory, recent SMS list, and upsampled voice PCM audio
 */

import type {
  DecodedPacket,
  DmrCallSummary,
  DmrDataTypeName,
  DmrGpsPosition,
  DmrLiveState,
  DmrRawBurst,
  DmrSeenRadio,
  DmrSyncKind,
  DmrTextMessage,
  DmrTier3AdjacentSite,
  DmrTier3Grant,
  DmrTier3Model,
  DmrTier3State,
  DmrVoiceSlotFilter,
} from '../types';
import { Ambe3600x2450Decoder } from './ambe3600x2450';

// ---------------------------------------------------------------------------
// 1. Golay(20,8) FEC for Slot Type (ETSI TS 102 361-1 Annex B.3.1:
//    shortened extended Golay(24,12) poly 0xC75 + overall even parity, corrects <= 3 bits)
// ---------------------------------------------------------------------------

const GOLAY_23_12_POLY = 0xc75;
const GOLAY_20_8_TABLE = new Uint32Array(256);

export function encodeGolay20_8(data8: number): number {
  const info = data8 & 0xff;
  let reg = info << 11;
  for (let bit = 22; bit >= 11; bit--) {
    if ((reg >>> bit) & 1) {
      reg ^= GOLAY_23_12_POLY << (bit - 11);
    }
  }
  const rem11 = reg & 0x7ff;
  const cw23 = (info << 11) | rem11;
  let pc = 0;
  for (let v = cw23; v !== 0; v &= v - 1) pc++;
  const parity12 = (rem11 << 1) | (pc & 1);
  return ((info << 12) | parity12) >>> 0;
}

for (let d = 0; d < 256; d++) {
  GOLAY_20_8_TABLE[d] = encodeGolay20_8(d);
}

function popcount20(x: number): number {
  let v = x >>> 0;
  let c = 0;
  while (v) {
    v &= v - 1;
    c++;
  }
  return c;
}

export function decodeGolay20_8(word20: number): {
  data8: number;
  errors: number;
  valid: boolean;
} {
  const rx = word20 & 0xfffff;
  let bestData = 0;
  let bestErr = 99;
  for (let d = 0; d < 256; d++) {
    const err = popcount20(rx ^ GOLAY_20_8_TABLE[d]);
    if (err < bestErr) {
      bestErr = err;
      bestData = d;
      if (err === 0) break;
    }
  }
  return { data8: bestData, errors: bestErr, valid: bestErr <= 3 };
}

// ---------------------------------------------------------------------------
// 2. QR(16,7,6) FEC for EMB (QR(15,7) poly 0x139 + overall even parity, corrects <= 2 bits)
// ---------------------------------------------------------------------------

const QR_15_7_POLY = 0x139;
const QR_16_7_TABLE = new Uint16Array(128);

export function encodeQr16_7(data7: number): number {
  let reg = (data7 & 0x7f) << 8;
  for (let bit = 14; bit >= 8; bit--) {
    if ((reg >>> bit) & 1) {
      reg ^= QR_15_7_POLY << (bit - 8);
    }
  }
  const cw15 = ((data7 & 0x7f) << 8) | (reg & 0xff);
  const parity = popcount20(cw15) & 1;
  return ((cw15 << 1) | parity) & 0xffff;
}

for (let d = 0; d < 128; d++) {
  QR_16_7_TABLE[d] = encodeQr16_7(d);
}

export function decodeQr16_7(word16: number): {
  data7: number;
  errors: number;
  valid: boolean;
} {
  const rx = word16 & 0xffff;
  let bestData = 0;
  let bestErr = 99;
  for (let d = 0; d < 128; d++) {
    const err = popcount20(rx ^ QR_16_7_TABLE[d]);
    if (err < bestErr) {
      bestErr = err;
      bestData = d;
      if (err === 0) break;
    }
  }
  return { data7: bestData, errors: bestErr, valid: bestErr <= 2 };
}

// ---------------------------------------------------------------------------
// 3. BPTC(196,96) Block Product Turbo Code (ETSI TS 102 361-1 B.1.1)
// ---------------------------------------------------------------------------

const HAMMING_15_11_SYN_TO_BIT = new Int8Array(16).fill(-1);
function hamming15_11Syndrome(row: Uint8Array, offset: number): number {
  const d = (i: number) => row[offset + i];
  const s0 = d(0) ^ d(1) ^ d(2) ^ d(3) ^ d(5) ^ d(7) ^ d(8) ^ d(11);
  const s1 = d(1) ^ d(2) ^ d(3) ^ d(4) ^ d(6) ^ d(8) ^ d(9) ^ d(12);
  const s2 = d(2) ^ d(3) ^ d(4) ^ d(5) ^ d(7) ^ d(9) ^ d(10) ^ d(13);
  const s3 = d(0) ^ d(1) ^ d(2) ^ d(4) ^ d(6) ^ d(7) ^ d(10) ^ d(14);
  return (s0 << 3) | (s1 << 2) | (s2 << 1) | s3;
}
{
  const tmp = new Uint8Array(15);
  for (let bit = 0; bit < 15; bit++) {
    tmp.fill(0);
    tmp[bit] = 1;
    HAMMING_15_11_SYN_TO_BIT[hamming15_11Syndrome(tmp, 0)] = bit;
  }
}

// Hamming(13,9) = shortened Hamming(15,11) (d0=d1=0, c0..c8 map to d2..d10 per ETSI TS 102 361-1 B.3.5)
const HAMMING_13_9_SYN_TO_ROW = new Int8Array(16).fill(-1);
function hamming13_9Syndrome(col: Uint8Array): number {
  const c = (i: number) => col[i];
  const s0 = c(0) ^ c(1) ^ c(3) ^ c(5) ^ c(6) ^ c(9);
  const s1 = c(0) ^ c(1) ^ c(2) ^ c(4) ^ c(6) ^ c(7) ^ c(10);
  const s2 = c(0) ^ c(1) ^ c(2) ^ c(3) ^ c(5) ^ c(7) ^ c(8) ^ c(11);
  const s3 = c(0) ^ c(2) ^ c(4) ^ c(5) ^ c(8) ^ c(12);
  return (s0 << 3) | (s1 << 2) | (s2 << 1) | s3;
}
{
  const tmp = new Uint8Array(13);
  for (let bit = 0; bit < 13; bit++) {
    tmp.fill(0);
    tmp[bit] = 1;
    HAMMING_13_9_SYN_TO_ROW[hamming13_9Syndrome(tmp)] = bit;
  }
}

/** Encodes 12 info bytes (96 bits) into 196 interleaved BPTC(196,96) bits. */
export function encodeBptc196_96(infoBytes12: Uint8Array): Uint8Array {
  const info96 = new Uint8Array(96);
  for (let i = 0; i < 12; i++) {
    const b = infoBytes12[i] ?? 0;
    for (let k = 0; k < 8; k++) {
      info96[i * 8 + k] = (b >>> (7 - k)) & 1;
    }
  }

  const mat = new Uint8Array(196);
  for (let i = 0; i < 8; i++) mat[4 + i] = info96[i];
  let src = 8;
  for (let r = 1; r < 9; r++) {
    const base = 1 + r * 15;
    for (let c = 0; c < 11; c++) mat[base + c] = info96[src++];
  }

  for (let r = 0; r < 9; r++) {
    const base = 1 + r * 15;
    const d = (i: number) => mat[base + i];
    mat[base + 11] = d(0) ^ d(1) ^ d(2) ^ d(3) ^ d(5) ^ d(7) ^ d(8);
    mat[base + 12] = d(1) ^ d(2) ^ d(3) ^ d(4) ^ d(6) ^ d(8) ^ d(9);
    mat[base + 13] = d(2) ^ d(3) ^ d(4) ^ d(5) ^ d(7) ^ d(9) ^ d(10);
    mat[base + 14] = d(0) ^ d(1) ^ d(2) ^ d(4) ^ d(6) ^ d(7) ^ d(10);
  }

  for (let c = 0; c < 15; c++) {
    const col = (r: number) => mat[1 + r * 15 + c];
    mat[1 + 9 * 15 + c] = col(0) ^ col(1) ^ col(3) ^ col(5) ^ col(6);
    mat[1 + 10 * 15 + c] = col(0) ^ col(1) ^ col(2) ^ col(4) ^ col(6) ^ col(7);
    mat[1 + 11 * 15 + c] = col(0) ^ col(1) ^ col(2) ^ col(3) ^ col(5) ^ col(7) ^ col(8);
    mat[1 + 12 * 15 + c] = col(0) ^ col(2) ^ col(4) ^ col(5) ^ col(8);
  }

  const tx = new Uint8Array(196);
  for (let i = 0; i < 196; i++) {
    tx[(i * 181) % 196] = mat[i];
  }
  return tx;
}

/** Decodes 196 received BPTC bits into 12 info bytes with iterative row/column FEC. */
export function decodeBptc196_96(rx196: Uint8Array): {
  bytes: Uint8Array;
  uncorrectedErrors: number;
} {
  const mat = new Uint8Array(196);
  for (let i = 0; i < 196; i++) {
    mat[i] = rx196[(i * 181) % 196] & 1;
  }

  const colBuf = new Uint8Array(13);
  for (let iter = 0; iter < 3; iter++) {
    let fixed = 0;
    for (let r = 0; r < 9; r++) {
      const base = 1 + r * 15;
      const syn = hamming15_11Syndrome(mat, base);
      if (syn !== 0) {
        const pos = HAMMING_15_11_SYN_TO_BIT[syn];
        if (pos >= 0) {
          mat[base + pos] ^= 1;
          fixed++;
        }
      }
    }
    for (let c = 0; c < 15; c++) {
      for (let r = 0; r < 13; r++) colBuf[r] = mat[1 + r * 15 + c];
      const syn = hamming13_9Syndrome(colBuf);
      if (syn !== 0) {
        const pos = HAMMING_13_9_SYN_TO_ROW[syn];
        if (pos >= 0) {
          mat[1 + pos * 15 + c] ^= 1;
          fixed++;
        }
      }
    }
    if (fixed === 0) break;
  }

  let uncorrectedErrors = 0;
  for (let r = 0; r < 9; r++) {
    if (hamming15_11Syndrome(mat, 1 + r * 15) !== 0) uncorrectedErrors++;
  }
  for (let c = 0; c < 15; c++) {
    for (let r = 0; r < 13; r++) colBuf[r] = mat[1 + r * 15 + c];
    if (hamming13_9Syndrome(colBuf) !== 0) uncorrectedErrors++;
  }

  const info96 = new Uint8Array(96);
  for (let i = 0; i < 8; i++) info96[i] = mat[4 + i];
  let dst = 8;
  for (let r = 1; r < 9; r++) {
    const base = 1 + r * 15;
    for (let c = 0; c < 11; c++) info96[dst++] = mat[base + c];
  }

  const bytes = new Uint8Array(12);
  for (let i = 0; i < 12; i++) {
    let v = 0;
    for (let k = 0; k < 8; k++) v = (v << 1) | info96[i * 8 + k];
    bytes[i] = v;
  }

  return { bytes, uncorrectedErrors };
}

// ---------------------------------------------------------------------------
// 4. Talker Alias (FLCO 4..7), ETSI GPS (FLCO 8), and SMS / LRRP Data Parsers
// ---------------------------------------------------------------------------

const GPS_ERR_LABELS = [
  '< 2 m',
  '< 20 m',
  '< 200 m',
  '< 2 km',
  '< 20 km',
  '< 200 km',
  '> 200 km',
  'Unknown',
] as const;

/** Decodes ETSI TS 102 361-2 Section 7.1.1.8 FLCO 8 Embedded GPS LC (9 bytes). */
export function decodeFlco8Gps(bytes9: Uint8Array, timestampMs = Date.now()): DmrGpsPosition | null {
  if ((bytes9[0] & 0x3f) !== 8) return null;
  const errCode = (bytes9[2] >>> 1) & 0x07;
  // 25-bit signed longitude (bit 0 of byte 2 + bytes 3..5)
  let rawLon = ((bytes9[2] & 0x01) << 24) | (bytes9[3] << 16) | (bytes9[4] << 8) | bytes9[5];
  if (rawLon & 0x1000000) rawLon -= 0x2000000;
  // 24-bit signed latitude (bytes 6..8)
  let rawLat = (bytes9[6] << 16) | (bytes9[7] << 8) | bytes9[8];
  if (rawLat & 0x800000) rawLat -= 0x1000000;

  const lon = (rawLon * 360) / 33_554_432;
  const lat = (rawLat * 180) / 16_777_216;
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    return null;
  }
  if (Math.abs(lat) < 0.0001 && Math.abs(lon) < 0.0001) return null;

  return {
    lat: Number(lat.toFixed(5)),
    lon: Number(lon.toFixed(5)),
    accuracyLabel: GPS_ERR_LABELS[errCode] ?? 'Unknown',
    source: 'FLCO8',
    timestampMs,
  };
}

/**
 * Decodes reassembled DMR Talker Alias payload (ETSI TS 102 361-2 7.1.1.7).
 * format: 0 = 7-bit ISO, 1 = 8-bit ISO-8859-1, 2 = UTF-8, 3 = UTF-16BE.
 */
export function decodeTalkerAliasBytes(
  format: number,
  charLen: number,
  headerBit0: number,
  payloadBytes: Uint8Array,
): string | null {
  if (charLen <= 0 || charLen > 31) return null;

  let text = '';
  if (format === 0) {
    // 7-bit packed MSB-first starting with headerBit0
    const bits: number[] = [headerBit0 & 1];
    for (let i = 0; i < payloadBytes.length; i++) {
      const b = payloadBytes[i];
      for (let k = 7; k >= 0; k--) bits.push((b >>> k) & 1);
    }
    for (let c = 0; c < charLen; c++) {
      const off = c * 7;
      if (off + 7 > bits.length) break;
      let code = 0;
      for (let k = 0; k < 7; k++) code = (code << 1) | bits[off + k];
      if (code === 0) break;
      if (code >= 0x20 && code <= 0x7e) text += String.fromCharCode(code);
    }
  } else if (format === 3) {
    // UTF-16BE
    const maxChars = Math.min(charLen, Math.floor(payloadBytes.length / 2));
    for (let c = 0; c < maxChars; c++) {
      const code = (payloadBytes[c * 2] << 8) | payloadBytes[c * 2 + 1];
      if (code === 0) break;
      if (code >= 0x20) text += String.fromCharCode(code);
    }
  } else {
    // 8-bit ISO-8859-1 (format 1) or UTF-8 (format 2)
    const slice = payloadBytes.subarray(0, Math.min(charLen, payloadBytes.length));
    let end = slice.indexOf(0);
    if (end < 0) end = slice.length;
    const validSlice = slice.subarray(0, end);
    if (format === 2 && typeof TextDecoder !== 'undefined') {
      try {
        text = new TextDecoder('utf-8', { fatal: false }).decode(validSlice);
      } catch {
        text = '';
      }
    } else {
      for (let i = 0; i < validSlice.length; i++) {
        const b = validSlice[i];
        if (b >= 0x20 && b <= 0xfe) text += String.fromCharCode(b);
      }
    }
  }

  const cleaned = text.replace(/[\x00-\x1f\x7f]/g, '').trim();
  return cleaned.length > 0 ? cleaned : null;
}

/**
 * Inspects a reassembled DMR Rate 1/2 multi-block data payload (after stripping IP/UDP headers
 * if present) for Motorola LRRP GPS coordinates or readable SMS text (UTF-16LE/BE or UTF-8/ASCII).
 */
export function extractSmsOrLrrpFromDataPayload(
  rawPayload: Uint8Array,
  timestampMs = Date.now(),
): { smsText: string | null; gps: DmrGpsPosition | null } {
  if (rawPayload.length < 4) return { smsText: null, gps: null };

  // Strip IPv4 (20B) + UDP (8B) header if packet starts with IPv4 header (0x45 .. proto=17)
  let payload = rawPayload;
  let udpDstPort = 0;
  if (
    rawPayload.length >= 28 &&
    (rawPayload[0] & 0xf0) === 0x40 &&
    rawPayload[9] === 17
  ) {
    const ihl = (rawPayload[0] & 0x0f) * 4;
    if (ihl >= 20 && rawPayload.length > ihl + 8) {
      udpDstPort = (rawPayload[ihl + 2] << 8) | rawPayload[ihl + 3];
      payload = rawPayload.subarray(ihl + 8);
    }
  }

  // 1. Check for Motorola LRRP 2D Point (UDP port 4001 or LRRP response 0x07/0x0D containing tag 0x66)
  let gps: DmrGpsPosition | null = null;
  if (udpDstPort === 4001 || payload[0] === 0x07 || payload[0] === 0x0d) {
    for (let i = 1; i + 8 < payload.length; i++) {
      if (payload[i] === 0x66) {
        const dv = new DataView(payload.buffer, payload.byteOffset + i + 1, 8);
        const rawLat = dv.getInt32(0, false);
        const rawLon = dv.getInt32(4, false);
        const lat = (rawLat * 180) / 4_294_967_296;
        const lon = (rawLon * 360) / 4_294_967_296;
        if (
          Math.abs(lat) <= 90 &&
          Math.abs(lon) <= 180 &&
          (Math.abs(lat) > 0.01 || Math.abs(lon) > 0.01)
        ) {
          gps = {
            lat: Number(lat.toFixed(5)),
            lon: Number(lon.toFixed(5)),
            accuracyLabel: 'LRRP',
            source: 'LRRP',
            timestampMs,
          };
          break;
        }
      }
    }
  }

  // 2. Try UTF-16LE / UTF-16BE Motorola TMS / Hytera SMS (very common in DMR SMS)
  const extractUtf16 = (bytes: Uint8Array, littleEndian: boolean): string | null => {
    let best = '';
    for (let startOff = 0; startOff <= 1; startOff++) {
      let cur = '';
      for (let i = startOff; i + 1 < bytes.length; i += 2) {
        const ch = littleEndian
          ? bytes[i] | (bytes[i + 1] << 8)
          : (bytes[i] << 8) | bytes[i + 1];
        if ((ch >= 0x20 && ch <= 0x7e) || ch === 0x0a) {
          cur += String.fromCharCode(ch);
        } else {
          if (cur.trim().length > best.length) best = cur.trim();
          cur = '';
        }
      }
      if (cur.trim().length > best.length) best = cur.trim();
    }
    return best.length >= 3 ? best : null;
  };

  // Detect if payload looks UTF-16 (many alternating 0x00 bytes)
  let zeroCount = 0;
  for (let i = 0; i < payload.length; i++) {
    if (payload[i] === 0) zeroCount++;
  }
  let smsText: string | null = null;
  if (zeroCount >= Math.max(3, Math.floor(payload.length * 0.25))) {
    const le = extractUtf16(payload, true);
    const be = extractUtf16(payload, false);
    smsText = (le?.length ?? 0) >= (be?.length ?? 0) ? le : be;
  }

  // 3. Fallback: longest printable ASCII/UTF-8 run (for standard DMR Short Data / Hytera 8-bit)
  if (!smsText && !gps) {
    let best = '';
    let cur = '';
    for (let i = 0; i < payload.length; i++) {
      const b = payload[i];
      if ((b >= 0x20 && b <= 0x7e) || b === 0x0a) {
        cur += String.fromCharCode(b);
      } else {
        if (cur.trim().length > best.length) best = cur.trim();
        cur = '';
      }
    }
    if (cur.trim().length > best.length) best = cur.trim();
    if (best.length >= 4) smsText = best;
  }

  return { smsText, gps };
}

// ---------------------------------------------------------------------------
// 5. CRC-CCITT (16-bit) & Embedded LC helpers
// ---------------------------------------------------------------------------

export function computeDmrCrcCcitt(bytes: Uint8Array, length: number, mask16: number): number {
  let crc = 0x0000;
  for (let i = 0; i < length; i++) {
    crc ^= bytes[i] << 8;
    for (let bit = 0; bit < 8; bit++) {
      if (crc & 0x8000) crc = ((crc << 1) ^ 0x1021) & 0xffff;
      else crc = (crc << 1) & 0xffff;
    }
  }
  // ETSI TS 102 361-1 Annex B.3.7: final bitwise inversion (^ 0xFFFF) before applying PDU CRC mask
  return (crc ^ 0xffff ^ mask16) & 0xffff;
}

const DATA_TYPE_NAMES: readonly DmrDataTypeName[] = [
  'PI Header',
  'Voice LC Header',
  'Terminator with LC',
  'CSBK',
  'MBC Header',
  'MBC Continuation',
  'Data Header',
  'Rate 1/2 Data',
  'Rate 3/4 Data',
  'Idle',
  'Rate 1 Data',
  'Reserved',
  'Reserved',
  'Reserved',
  'Reserved',
  'Reserved',
];

const CSBK_OPCODES: Record<number, string> = {
  0x04: 'Unit-to-Unit Voice Request',
  0x05: 'Unit-to-Unit Voice Answer',
  0x07: 'Channel Timing',
  0x19: 'C_ALOHA (Site Beacon)',
  0x1c: 'C_AHOY (Service Poll)',
  0x20: 'C_ACKD (Outbound Ack)',
  0x21: 'C_ACKU (Inbound Ack)',
  0x24: 'Radio Check / Service',
  0x26: 'C_NACKD (Negative Ack)',
  0x27: 'Acknowledge Response',
  0x28: 'C_BCAST (Broadcast)',
  0x29: 'C_RAND (Random Access)',
  0x2a: 'Protect / Channel Grant',
  0x2e: 'P_CLEAR (Channel Release)',
  0x2f: 'P_PROTECT (Channel Protect)',
  0x30: 'PV_GRANT (Private Voice)',
  0x31: 'TV_GRANT (Group Voice)',
  0x32: 'BTV_GRANT (Broadcast Voice)',
  0x33: 'PD_GRANT (Private Data)',
  0x34: 'TD_GRANT (Group Data)',
  0x35: 'PV_GRANT_MI (Duplex Private Voice)',
  0x36: 'PD_GRANT_MI (Duplex Private Data)',
  0x38: 'BS Outbound Activation',
  0x39: 'C_MOVE (Move Control Ch)',
  0x3d: 'Preamble',
  0x3e: 'Cap+ Rest Channel',
};

const TIER3_GRANT_OPCODES = new Set<number>([0x30, 0x31, 0x32, 0x33, 0x34, 0x35, 0x36]);

const TIER3_BCAST_ANN_TYPES: Record<number, string> = {
  0: 'Announce-WD (TSCC Channel)',
  1: 'Call Timer Parameters',
  2: 'Vote Now Advice',
  3: 'Local Time Broadcast',
  4: 'Mass Registration',
  5: 'Channel Frequency Map',
  6: 'Adjacent Site Info',
  7: 'General Site Parameters',
};

const TIER3_SERVICE_FUNCTIONS = [
  'All Services',
  'Payload Only',
  'Registration Only',
  'No Service',
] as const;

const TIER3_PAR_LABELS = ['Reserved', 'Cat A', 'Cat B', 'Cat A+B'] as const;

export interface ParsedTier3SysCode {
  raw16: number;
  hex: string;
  model: DmrTier3Model;
  modelPrefix: 'T' | 'S' | 'L' | 'H';
  netId: number;
  siteId: number;
  par: string;
  siteLabel: string;
}

/**
 * Decodes an ETSI TS 102 361-4 16-bit DMR Tier III System Identity Code (`C_SYScode`).
 * Bits 15..14 = MODEL (Tiny/Small/Large/Huge), Bits 13..2 = NET + SITE, Bits 1..0 = PAR.
 */
export function parseDmrTier3SysCode(sysCode16: number): ParsedTier3SysCode {
  const raw16 = sysCode16 & 0xffff;
  const modelBits = (raw16 >>> 14) & 0x03;
  const parBits = raw16 & 0x03;

  let model: DmrTier3Model;
  let modelPrefix: 'T' | 'S' | 'L' | 'H';
  let netId: number;
  let siteId: number;

  if (modelBits === 0) {
    model = 'Tiny';
    modelPrefix = 'T';
    netId = (raw16 >>> 5) & 0x1ff; // 9 bits
    siteId = (raw16 >>> 2) & 0x07; // 3 bits
  } else if (modelBits === 1) {
    model = 'Small';
    modelPrefix = 'S';
    netId = (raw16 >>> 7) & 0x7f; // 7 bits
    siteId = (raw16 >>> 2) & 0x1f; // 5 bits
  } else if (modelBits === 2) {
    model = 'Large';
    modelPrefix = 'L';
    netId = (raw16 >>> 10) & 0x0f; // 4 bits
    siteId = (raw16 >>> 2) & 0xff; // 8 bits
  } else {
    model = 'Huge';
    modelPrefix = 'H';
    netId = (raw16 >>> 12) & 0x03; // 2 bits
    siteId = (raw16 >>> 2) & 0x3ff; // 10 bits
  }

  return {
    raw16,
    hex: `0x${raw16.toString(16).toUpperCase().padStart(4, '0')}`,
    model,
    modelPrefix,
    netId,
    siteId,
    par: TIER3_PAR_LABELS[parBits],
    siteLabel: `${modelPrefix}${netId}-${siteId}`,
  };
}

/**
 * Reads an unsigned big-endian bitfield from a byte array (MSB-first bit index 0).
 */
function readBitsU32(bytes: Uint8Array, bitStart: number, bitLen: number): number {
  let out = 0;
  for (let i = 0; i < bitLen; i++) {
    const pos = bitStart + i;
    const bit = (bytes[pos >>> 3] >>> (7 - (pos & 7))) & 1;
    out = (out << 1) | bit;
  }
  return out >>> 0;
}

/**
 * Decodes ETSI TS 102 361-4 Clause 7.1.1.2 `CG_AP` / `BC_AP` Absolute Frequency MBC Continuation block.
 * Each frequency uses 10-bit MHz integer + 13-bit 125 Hz fractional step (valid 30–1000 MHz).
 */
export function parseDmrTier3MbcAbsFreq(contBytes: Uint8Array): {
  colorCode: number;
  lpcn: number;
  txFreqHz: number | null;
  rxFreqHz: number | null;
} {
  // MBC Continuation (80 payload bits): bit0=LB, bit1=res, bits 2..5=CC, bits 6..17=LPCN(12),
  // bits 18..27=TX_Int(10), bits 28..40=TX_Step(13), bits 41..50=RX_Int(10), bits 51..63=RX_Step(13)
  const colorCode = readBitsU32(contBytes, 2, 4);
  const lpcn = readBitsU32(contBytes, 6, 12);
  const txInt = readBitsU32(contBytes, 18, 10);
  const txStep = readBitsU32(contBytes, 28, 13);
  const rxInt = readBitsU32(contBytes, 41, 10);
  const rxStep = readBitsU32(contBytes, 51, 13);

  const txFreqHz =
    txInt >= 30 && txInt <= 1000 && txStep < 8000 ? txInt * 1_000_000 + txStep * 125 : null;
  const rxFreqHz =
    rxInt >= 30 && rxInt <= 1000 && rxStep < 8000 ? rxInt * 1_000_000 + rxStep * 125 : null;

  return { colorCode, lpcn, txFreqHz, rxFreqHz };
}

const DATA_SAP_NAMES: Record<number, string> = {
  0: 'UDT',
  2: 'TCP/IP',
  3: 'UDP/IP',
  4: 'IP Data',
  5: 'ARP',
  9: 'Proprietary',
  10: 'Short Data (SMS)',
};

export interface ParsedFullLc {
  flco: number;
  callKind: 'group' | 'private' | 'other';
  callLabel: string;
  fid: number;
  encrypted: boolean;
  emergency: boolean;
  broadcast: boolean;
  dstId: number;
  srcId: number;
}

export function parseFullLc(bytes9: Uint8Array): ParsedFullLc {
  const flco = bytes9[0] & 0x3f;
  const fid = bytes9[1];
  const opts = bytes9[2];
  const emergency = ((opts >>> 7) & 1) === 1;
  const encrypted = ((opts >>> 6) & 1) === 1;
  const broadcast = ((opts >>> 3) & 1) === 1;
  const dstId = (bytes9[3] << 16) | (bytes9[4] << 8) | bytes9[5];
  const srcId = (bytes9[6] << 16) | (bytes9[7] << 8) | bytes9[8];

  let callKind: 'group' | 'private' | 'other' = 'other';
  let callLabel = `LC FLCO=${flco}`;
  if (flco === 0) {
    callKind = 'group';
    callLabel = 'Group Voice';
  } else if (flco === 3) {
    callKind = 'private';
    callLabel = 'Private Call';
  } else if (flco === 4) {
    callLabel = 'Talker Alias Header';
  } else if (flco >= 5 && flco <= 7) {
    callLabel = `Talker Alias Block ${flco - 4}`;
  } else if (flco === 8) {
    callLabel = 'GPS Info';
  }

  return {
    flco,
    callKind,
    callLabel,
    fid,
    encrypted,
    emergency,
    broadcast,
    dstId,
    srcId,
  };
}

/** Decodes 128-bit Embedded Link Control collected across Voice bursts B, C, D, E. */
export function decodeEmbeddedLc128(bits128: Uint8Array): {
  lc: ParsedFullLc;
  bytes9: Uint8Array;
  parityErrors: number;
  checksumOk: boolean;
} {
  const grid = new Uint8Array(128);
  for (let i = 0; i < 128; i++) {
    const r = i & 7;
    const c = i >>> 3;
    grid[r * 16 + c] = bits128[i] & 1;
  }

  let parityErrors = 0;
  for (let c = 0; c < 16; c++) {
    let p = 0;
    for (let r = 0; r < 8; r++) p ^= grid[r * 16 + c];
    if (p !== 0) parityErrors++;
  }

  const lcBits = new Uint8Array(72);
  let pos = 0;
  let rxChecksum = 0;
  for (let r = 0; r < 7; r++) {
    const nInfo = r < 2 ? 11 : 10;
    for (let c = 0; c < nInfo; c++) {
      lcBits[pos++] = grid[r * 16 + c];
    }
    if (r >= 2) {
      rxChecksum = (rxChecksum << 1) | grid[r * 16 + 10];
    }
  }

  const bytes9 = new Uint8Array(9);
  let byteSum = 0;
  for (let i = 0; i < 9; i++) {
    let v = 0;
    for (let k = 0; k < 8; k++) v = (v << 1) | lcBits[i * 8 + k];
    bytes9[i] = v;
    byteSum += v;
  }

  const calcChecksum = byteSum % 31;
  return {
    lc: parseFullLc(bytes9),
    bytes9,
    parityErrors,
    checksumOk: calcChecksum === rxChecksum,
  };
}

/**
 * Decodes the 7-bit TACT field from the 24-bit BS CACH burst (ETSI TS 102 361-1 Clause 7.1.3, Table 7.2)
 * using Hamming(7,4,3) single-bit error correction.
 *
 * Bit interleaving positions inside the 24-bit CACH:
 *   TACT[0] (AT)    = bits[0]
 *   TACT[1] (TC)    = bits[4]   (0 => next burst is TS1, 1 => next burst is TS2)
 *   TACT[2] (LCSS1) = bits[8]
 *   TACT[3] (LCSS0) = bits[12]
 *   TACT[4] (H2)    = bits[14]
 *   TACT[5] (H1)    = bits[18]
 *   TACT[6] (H0)    = bits[22]
 */
function decodeCachTimeslot(cachDibits: Uint8Array | null): 1 | 2 | null {
  if (!cachDibits || cachDibits.length < 12) return null;
  const bits = new Uint8Array(24);
  for (let i = 0; i < 12; i++) {
    bits[i * 2] = (cachDibits[i] >>> 1) & 1;
    bits[i * 2 + 1] = cachDibits[i] & 1;
  }
  const at = bits[0];
  let tc = bits[4];
  const ls1 = bits[8];
  const ls0 = bits[12];
  const h2 = bits[14];
  const h1 = bits[18];
  const h0 = bits[22];

  // Standard ETSI Hamming(7,4) parity checks:
  // H2 = AT ^ TC ^ LCSS1, H1 = TC ^ LCSS1 ^ LCSS0, H0 = AT ^ TC ^ LCSS0
  const s0 = at ^ tc ^ ls1 ^ h2;
  const s1 = tc ^ ls1 ^ ls0 ^ h1;
  const s2 = at ^ tc ^ ls0 ^ h0;
  const syn = (s0 << 2) | (s1 << 1) | s2;

  // Syndrome 0b111 corresponds to a single-bit error specifically in TC!
  if (syn === 0b111) {
    tc ^= 1;
  }
  // Every 3-bit syndrome 0..7 maps uniquely to either 0 errors or a 1-bit error in one of the 7 TACT bits.
  return tc === 0 ? 1 : 2;
}

/** Helper for loopback / unit tests: builds a valid 132-dibit DMR Data/Control burst. */
export function buildDmrDataBurstDibits(options: {
  syncHex: string;
  colorCode: number;
  dataType: number;
  infoBytes12: Uint8Array;
}): Uint8Array {
  const stWord20 = encodeGolay20_8(((options.colorCode & 0xf) << 4) | (options.dataType & 0xf));
  const payload196 = encodeBptc196_96(options.infoBytes12);
  const syncHi = Number.parseInt(options.syncHex.slice(0, 6), 16);
  const syncLo = Number.parseInt(options.syncHex.slice(6, 12), 16);

  const bits264 = new Uint8Array(264);
  for (let i = 0; i < 98; i++) bits264[i] = payload196[i];
  for (let i = 0; i < 10; i++) bits264[98 + i] = (stWord20 >>> (19 - i)) & 1;
  for (let i = 0; i < 24; i++) bits264[108 + i] = (syncHi >>> (23 - i)) & 1;
  for (let i = 0; i < 24; i++) bits264[132 + i] = (syncLo >>> (23 - i)) & 1;
  for (let i = 0; i < 10; i++) bits264[156 + i] = (stWord20 >>> (9 - i)) & 1;
  for (let i = 0; i < 98; i++) bits264[166 + i] = payload196[98 + i];

  const dibits = new Uint8Array(132);
  for (let k = 0; k < 132; k++) {
    dibits[k] = (bits264[k * 2] << 1) | bits264[k * 2 + 1];
  }
  return dibits;
}

function syncKindLabel(kind: DmrSyncKind): string {
  if (kind.startsWith('bs_')) return 'BS';
  if (kind.startsWith('ms_')) return 'MS';
  if (kind.startsWith('direct_')) return 'Direct';
  if (kind.startsWith('tdma1_')) return 'DCDM TS1';
  return 'DCDM TS2';
}

interface EmbAccumulator {
  bits: Uint8Array;
  fragsMask: number;
  colorCode: number;
  piEncrypted: boolean;
}

interface TalkerAliasAcc {
  format: number;
  charLen: number;
  headerBit0: number;
  bytes: Uint8Array;
  receivedMask: number; // bit 0=hdr(FLCO4), bit 1=blk1(FLCO5), bit 2=blk2(FLCO6), bit 3=blk3(FLCO7)
}

interface PendingDataSession {
  srcId: number;
  dstId: number;
  isGroup: boolean;
  sap: number;
  confirmed: boolean;
  blocksExpected: number;
  padOctets: number;
  colorCode: number;
  chunks: Uint8Array[];
  startedAtMs: number;
}

export interface DmrBurstProcessResult {
  packet: DecodedPacket | null;
  audioPcm: Float32Array | null;
  timeslot: 1 | 2;
  callEnded?: boolean;
  audioMeta?: {
    timeslot: 1 | 2;
    colorCode: number;
    freqHz: number;
    srcId: number | null;
    dstId: number | null;
    dstIsGroup: boolean;
    talkerAlias: string | null;
  };
}

/**
 * Stateful ETSI TS 102 361 DMR session tracker with live AMBE+2 voice decoding,
 * Talker Alias, GPS (FLCO 8 + LRRP), multi-block SMS reassembly, and Radio Directory.
 */
export class DmrSessionTracker {
  private burstCounter = 0;
  private framesDecoded = 0;
  private voiceFramesDecoded = 0;
  private lastVoiceAudioMs = 0;
  private lastColorCode: number | null = null;
  private lastFreqHz = 0;
  private lastSnrDb = 0;
  private lastSyncKind: DmrSyncKind | null = null;
  private lastSeenMs = 0;

  private slots: Record<1 | 2, DmrCallSummary | null> = { 1: null, 2: null };
  private ambe: Record<1 | 2, Ambe3600x2450Decoder> = {
    1: new Ambe3600x2450Decoder(),
    2: new Ambe3600x2450Decoder(),
  };
  private embAcc: Record<1 | 2, EmbAccumulator> = {
    1: { bits: new Uint8Array(128), fragsMask: 0, colorCode: 0, piEncrypted: false },
    2: { bits: new Uint8Array(128), fragsMask: 0, colorCode: 0, piEncrypted: false },
  };
  private aliasAcc: Record<1 | 2, TalkerAliasAcc> = {
    1: { format: 0, charLen: 0, headerBit0: 0, bytes: new Uint8Array(27), receivedMask: 0 },
    2: { format: 0, charLen: 0, headerBit0: 0, bytes: new Uint8Array(27), receivedMask: 0 },
  };
  private pendingData: Record<1 | 2, PendingDataSession | null> = { 1: null, 2: null };
  private pendingMbc: Record<
    1 | 2,
    {
      headerBytes: Uint8Array;
      opcode: number;
      fid: number;
      cc: number;
      timestampMs: number;
      freqHz: number;
      snrDb: number;
      cfoHz: number;
      syncKind: DmrSyncKind;
      crcOk: boolean;
    } | null
  > = { 1: null, 2: null };
  private seenRadiosMap = new Map<number, DmrSeenRadio>();
  private recentMessages: DmrTextMessage[] = [];

  // ETSI TS 102 361-4 Tier III Trunking state
  private tier3Detected = false;
  private tier3SysCode: ParsedTier3SysCode | null = null;
  private tier3Version: number | null = null;
  private tier3RegRequired = false;
  private tier3ActiveNetwork = false;
  private tier3ServiceFunction: string | null = null;
  private tier3CcFreqHz = 0;
  private tier3AlohaCount = 0;
  private tier3BcastCount = 0;
  private tier3GrantCount = 0;
  private tier3LastAnnouncement: string | null = null;
  private tier3RasDetected = false;
  private tier3RasHits = 0;
  private tier3CapacityMax = false;
  private tier3Grants: DmrTier3Grant[] = [];
  private tier3AdjacentSites = new Map<string, DmrTier3AdjacentSite>();
  private tier3LastAlohaLogMs = new Map<string, number>();
  private tier3LastBcastLogMs = new Map<number, number>();
  private tier3LastGrantLogKey = '';
  private tier3LastGrantLogMs = 0;

  private lastVoicePacketKey: Record<1 | 2, string> = { 1: '', 2: '' };
  private lastVoicePacketMs: Record<1 | 2, number> = { 1: 0, 2: 0 };

  reset(): void {
    this.burstCounter = 0;
    this.framesDecoded = 0;
    this.voiceFramesDecoded = 0;
    this.lastVoiceAudioMs = 0;
    this.lastColorCode = null;
    this.lastFreqHz = 0;
    this.lastSnrDb = 0;
    this.lastSyncKind = null;
    this.lastSeenMs = 0;
    this.slots = { 1: null, 2: null };
    this.ambe[1].reset();
    this.ambe[2].reset();
    this.embAcc = {
      1: { bits: new Uint8Array(128), fragsMask: 0, colorCode: 0, piEncrypted: false },
      2: { bits: new Uint8Array(128), fragsMask: 0, colorCode: 0, piEncrypted: false },
    };
    this.aliasAcc = {
      1: { format: 0, charLen: 0, headerBit0: 0, bytes: new Uint8Array(27), receivedMask: 0 },
      2: { format: 0, charLen: 0, headerBit0: 0, bytes: new Uint8Array(27), receivedMask: 0 },
    };
    this.pendingData = { 1: null, 2: null };
    this.pendingMbc = { 1: null, 2: null };
    this.seenRadiosMap.clear();
    this.recentMessages = [];
    this.tier3Detected = false;
    this.tier3SysCode = null;
    this.tier3Version = null;
    this.tier3RegRequired = false;
    this.tier3ActiveNetwork = false;
    this.tier3ServiceFunction = null;
    this.tier3CcFreqHz = 0;
    this.tier3AlohaCount = 0;
    this.tier3BcastCount = 0;
    this.tier3GrantCount = 0;
    this.tier3LastAnnouncement = null;
    this.tier3RasDetected = false;
    this.tier3RasHits = 0;
    this.tier3CapacityMax = false;
    this.tier3Grants = [];
    this.tier3AdjacentSites.clear();
    this.tier3LastAlohaLogMs.clear();
    this.tier3LastBcastLogMs.clear();
    this.tier3LastGrantLogKey = '';
    this.tier3LastGrantLogMs = 0;
    this.lastVoicePacketKey = { 1: '', 2: '' };
    this.lastVoicePacketMs = { 1: 0, 2: 0 };
  }

  getLiveState(): DmrLiveState {
    const now = Date.now();
    const seenRadios = Array.from(this.seenRadiosMap.values())
      .sort((a, b) => b.lastSeenMs - a.lastSeenMs)
      .slice(0, 24)
      .map((r) => ({ ...r }));

    const tier3: DmrTier3State | null = this.tier3Detected
      ? {
          detected: true,
          sysCodeHex: this.tier3SysCode?.hex ?? null,
          model: this.tier3SysCode?.model ?? null,
          netId: this.tier3SysCode?.netId ?? null,
          siteId: this.tier3SysCode?.siteId ?? null,
          siteLabel: this.tier3SysCode?.siteLabel ?? null,
          par: this.tier3SysCode?.par ?? null,
          version: this.tier3Version,
          regRequired: this.tier3RegRequired,
          activeNetwork: this.tier3ActiveNetwork,
          serviceFunction: this.tier3ServiceFunction,
          ccFreqHz: this.tier3CcFreqHz || this.lastFreqHz,
          alohaCount: this.tier3AlohaCount,
          bcastCount: this.tier3BcastCount,
          grantCount: this.tier3GrantCount,
          lastAnnouncement: this.tier3LastAnnouncement,
          rasDetected: this.tier3RasDetected,
          capacityMax: this.tier3CapacityMax,
          activeGrants: this.tier3Grants.slice(0, 16).map((g) => ({ ...g })),
          adjacentSites: Array.from(this.tier3AdjacentSites.values())
            .sort((a, b) => b.lastSeenMs - a.lastSeenMs)
            .slice(0, 8)
            .map((s) => ({ ...s })),
        }
      : null;

    return {
      active: this.lastSeenMs > 0 && now - this.lastSeenMs < 4_000,
      freqHz: this.lastFreqHz,
      snrDb: this.lastSnrDb,
      colorCode: this.lastColorCode,
      syncKind: this.lastSyncKind,
      framesDecoded: this.framesDecoded,
      voiceFramesDecoded: this.voiceFramesDecoded,
      voiceAudioActive: this.lastVoiceAudioMs > 0 && now - this.lastVoiceAudioMs < 1_200,
      slot1: this.slots[1]
        ? {
            ...this.slots[1],
            active:
              this.slots[1].active &&
              this.slots[1].lastSeenMs > 0 &&
              now - this.slots[1].lastSeenMs < 1_800,
          }
        : null,
      slot2: this.slots[2]
        ? {
            ...this.slots[2],
            active:
              this.slots[2].active &&
              this.slots[2].lastSeenMs > 0 &&
              now - this.slots[2].lastSeenMs < 1_800,
          }
        : null,
      seenRadios,
      recentMessages: this.recentMessages.slice(0, 15).map((m) => ({ ...m })),
      tier3,
    };
  }

  private upsertSeenRadio(
    radioId: number,
    slot: 1 | 2,
    cc: number,
    timestampMs: number,
    opts?: {
      dstId?: number | null;
      dstIsGroup?: boolean;
      talkerAlias?: string | null;
      gps?: DmrGpsPosition | null;
      text?: string | null;
      incrementCalls?: boolean;
    },
  ): void {
    if (radioId <= 0) return;
    const prev = this.seenRadiosMap.get(radioId);
    const next: DmrSeenRadio = {
      id: radioId,
      talkerAlias: opts?.talkerAlias ?? prev?.talkerAlias ?? null,
      lastDstId: opts?.dstId !== undefined ? opts.dstId : prev?.lastDstId ?? null,
      lastDstIsGroup:
        opts?.dstIsGroup !== undefined ? opts.dstIsGroup : prev?.lastDstIsGroup ?? false,
      lastColorCode: cc,
      lastTimeslot: slot,
      callsCount: (prev?.callsCount ?? 0) + (opts?.incrementCalls ? 1 : 0),
      lastSeenMs: timestampMs,
      lastGps: opts?.gps ?? prev?.lastGps ?? null,
      lastText: opts?.text ?? prev?.lastText ?? null,
    };
    this.seenRadiosMap.set(radioId, next);
    if (this.seenRadiosMap.size > 60) {
      let oldestId = -1;
      let oldestTs = Infinity;
      for (const [id, r] of this.seenRadiosMap) {
        if (r.lastSeenMs < oldestTs) {
          oldestTs = r.lastSeenMs;
          oldestId = id;
        }
      }
      if (oldestId >= 0) this.seenRadiosMap.delete(oldestId);
    }
  }

  /**
   * Processes one 132-dibit DMR burst, optionally synthesizing unencrypted AMBE+2 voice
   * PCM at `audioSampleRateHz` when `voiceSlot` matches the burst's timeslot.
   */
  processBurstWithVoice(
    burst: DmrRawBurst,
    voiceSlot: DmrVoiceSlotFilter = 'off',
    audioSampleRateHz = 48_000,
    logControlPackets = true,
  ): DmrBurstProcessResult {
    this.burstCounter++;
    // If the user retuned the VFO away from a previously locked TSCC (>5 kHz jump), clear stale TSCC lock
    if (
      this.tier3Detected &&
      this.tier3CcFreqHz > 0 &&
      burst.freqHz > 0 &&
      Math.abs(burst.freqHz - this.tier3CcFreqHz) > 5_000
    ) {
      this.tier3Detected = false;
      this.tier3SysCode = null;
      this.tier3CcFreqHz = 0;
      this.tier3AlohaCount = 0;
      this.tier3BcastCount = 0;
      this.tier3GrantCount = 0;
      this.tier3RasDetected = false;
      this.tier3RasHits = 0;
      this.tier3CapacityMax = false;
      this.tier3Grants = [];
      this.tier3AdjacentSites.clear();
    }
    this.lastFreqHz = burst.freqHz;
    this.lastSnrDb = burst.snrDb;
    this.lastSyncKind = burst.syncKind;
    this.lastSeenMs = burst.timestampMs;

    const slot: 1 | 2 = burst.fixedSlot ?? decodeCachTimeslot(burst.cachDibits) ?? 1;
    let audioPcm: Float32Array | null = null;

    const shouldPlaySlot =
      voiceSlot === 'any' ||
      (voiceSlot === 'ts1' && slot === 1) ||
      (voiceSlot === 'ts2' && slot === 2);

    // 1. Voice Superframe Burst A (Voice Sync) -> decode AMBE+2 & start fresh EMB LC accumulator
    if (burst.voiceBurstIndex === 0) {
      this.framesDecoded++;
      this.embAcc[slot].fragsMask = 0;
      const existing = this.slots[slot];
      if (existing) {
        existing.active = true;
        existing.lastSeenMs = burst.timestampMs;
      } else {
        this.slots[slot] = {
          timeslot: slot,
          colorCode: this.lastColorCode ?? 0,
          sourceType: syncKindLabel(burst.syncKind),
          callType: 'Voice',
          srcId: null,
          dstId: null,
          dstIsGroup: false,
          talkerAlias: null,
          gps: null,
          encrypted: false,
          active: true,
          lastSeenMs: burst.timestampMs,
        };
      }

      if (shouldPlaySlot && !this.slots[slot]?.encrypted) {
        const res = this.ambe[slot].decodeDmrVoiceBurst(burst.dibits, audioSampleRateHz);
        this.voiceFramesDecoded += res.validFrames;
        if (res.validFrames > 0) {
          audioPcm = res.pcm;
          this.lastVoiceAudioMs = burst.timestampMs;
        }
      }
      const sInfo = this.slots[slot];
      return {
        packet: null,
        audioPcm,
        timeslot: slot,
        audioMeta: audioPcm
          ? {
              timeslot: slot,
              colorCode: sInfo?.colorCode ?? this.lastColorCode ?? 0,
              freqHz: burst.freqHz,
              srcId: sInfo?.srcId ?? null,
              dstId: sInfo?.dstId ?? null,
              dstIsGroup: sInfo?.dstIsGroup ?? false,
              talkerAlias: sInfo?.talkerAlias ?? null,
            }
          : undefined,
      };
    }

    // 2. Voice Superframe Bursts B..F (Embedded Signalling + Embedded LC + AMBE+2 Voice)
    if (burst.voiceBurstIndex >= 1 && burst.voiceBurstIndex <= 5) {
      let emb16 = 0;
      for (let k = 0; k < 4; k++) emb16 = (emb16 << 2) | (burst.dibits[54 + k] & 3);
      for (let k = 0; k < 4; k++) emb16 = (emb16 << 2) | (burst.dibits[74 + k] & 3);

      const qr = decodeQr16_7(emb16);
      let piEnc = this.slots[slot]?.encrypted ?? false;
      let packet: DecodedPacket | null = null;

      if (qr.valid && qr.errors <= 1) {
        const cc = (qr.data7 >>> 3) & 0xf;
        const embPi = ((qr.data7 >>> 2) & 1) === 1;
        const lcss = qr.data7 & 0x3;
        // Reject noisy 1-bit QR false matches whose color code disagrees with an established slot CC
        const knownCc = this.slots[slot]?.colorCode ?? this.lastColorCode;
        const ccConsistent = knownCc === null || cc === knownCc || qr.errors === 0;
        if (ccConsistent) {
          this.framesDecoded++;
          this.lastColorCode = cc;
          if (this.slots[slot]) {
            this.slots[slot]!.colorCode = cc;
            // Only latch encryption from EMB when QR(16,7) decoded cleanly with 0 bit errors
            if (embPi && qr.errors === 0) {
              piEnc = true;
              this.slots[slot]!.encrypted = true;
            }
          }

          const acc = this.embAcc[slot];
          acc.colorCode = cc;
          acc.piEncrypted = piEnc;

          if (burst.voiceBurstIndex >= 1 && burst.voiceBurstIndex <= 4 && lcss !== 0) {
            const fragIdx = burst.voiceBurstIndex - 1;
            const bitOff = fragIdx * 32;
            for (let k = 0; k < 16; k++) {
              const d = burst.dibits[58 + k] & 3;
              acc.bits[bitOff + k * 2] = (d >>> 1) & 1;
              acc.bits[bitOff + k * 2 + 1] = d & 1;
            }
            acc.fragsMask |= 1 << fragIdx;

            if (acc.fragsMask === 0b1111) {
              acc.fragsMask = 0;
              const res = decodeEmbeddedLc128(acc.bits);
              if (res.checksumOk && res.parityErrors <= 2) {
                packet = this.handleEmbeddedOrFullLc(
                  burst,
                  slot,
                  cc,
                  res.lc,
                  piEnc,
                  res.bytes9,
                  'Voice',
                );
              }
            }
          }
        }
      }

      if (shouldPlaySlot && !piEnc && !this.slots[slot]?.encrypted) {
        const res = this.ambe[slot].decodeDmrVoiceBurst(burst.dibits, audioSampleRateHz);
        this.voiceFramesDecoded += res.validFrames;
        if (res.validFrames > 0) {
          audioPcm = res.pcm;
          this.lastVoiceAudioMs = burst.timestampMs;
        }
      }

      const sInfo = this.slots[slot];
      return {
        packet,
        audioPcm,
        timeslot: slot,
        audioMeta: audioPcm
          ? {
              timeslot: slot,
              colorCode: sInfo?.colorCode ?? this.lastColorCode ?? 0,
              freqHz: burst.freqHz,
              srcId: sInfo?.srcId ?? null,
              dstId: sInfo?.dstId ?? null,
              dstIsGroup: sInfo?.dstIsGroup ?? false,
              talkerAlias: sInfo?.talkerAlias ?? null,
            }
          : undefined,
      };
    }

    // 3. Data / Control Burst (BS Data, MS Data, Direct Data, TDMA1/2 Data)
    const bits264 = new Uint8Array(264);
    for (let k = 0; k < 132; k++) {
      const d = burst.dibits[k] & 3;
      bits264[k * 2] = (d >>> 1) & 1;
      bits264[k * 2 + 1] = d & 1;
    }

    let st20 = 0;
    for (let i = 0; i < 10; i++) st20 = (st20 << 1) | bits264[98 + i];
    for (let i = 0; i < 10; i++) st20 = (st20 << 1) | bits264[156 + i];

    const golay = decodeGolay20_8(st20);
    if (!golay.valid) return { packet: null, audioPcm: null, timeslot: slot };

    this.framesDecoded++;
    const cc = (golay.data8 >>> 4) & 0xf;
    const dt = golay.data8 & 0xf;
    const dtName: DmrDataTypeName = DATA_TYPE_NAMES[dt] ?? 'Reserved';
    this.lastColorCode = cc;

    if (dt === 9) {
      // Idle filler
      return { packet: null, audioPcm: null, timeslot: slot };
    }

    const rx196 = new Uint8Array(196);
    for (let i = 0; i < 98; i++) rx196[i] = bits264[i];
    for (let i = 0; i < 98; i++) rx196[98 + i] = bits264[166 + i];

    const bptc = decodeBptc196_96(rx196);
    if (bptc.uncorrectedErrors > 3) return { packet: null, audioPcm: null, timeslot: slot };

    // Voice LC Header (dt = 1) or Terminator with LC (dt = 2)
    if (dt === 1 || dt === 2) {
      this.ambe[slot].reset();
      if (dt === 1) {
        this.aliasAcc[slot].receivedMask = 0;
      }
      const lc = parseFullLc(bptc.bytes.subarray(0, 9));
      const stage = dt === 1 ? 'Voice Header' : 'Terminator';
      return {
        packet: this.handleEmbeddedOrFullLc(burst, slot, cc, lc, lc.encrypted, bptc.bytes, stage),
        audioPcm: null,
        timeslot: slot,
        callEnded: dt === 2,
      };
    }

    // CSBK (dt = 3) — Tier II & ETSI TS 102 361-4 Tier III / Motorola Capacity Max Trunking
    if (dt === 3) {
      const rxCrc = (bptc.bytes[10] << 8) | bptc.bytes[11];
      const calcEtsi = computeDmrCrcCcitt(bptc.bytes, 10, 0xa5a5);
      const calcCapPlus = computeDmrCrcCcitt(bptc.bytes, 10, 0x5a5a);
      const opcode = bptc.bytes[0] & 0x3f;
      const fid = bptc.bytes[1];
      const isCapPlusBeacon = opcode === 0x3e && fid === 0x10;
      const isCapMaxAloha = opcode === 0x19 && fid === 0x10;
      const crcOk = rxCrc === calcEtsi || (isCapPlusBeacon && rxCrc === calcCapPlus);
      // 0 residual row+column BPTC(196,96) errors (< 1e-15 false positive rate) enables automatic
      // Motorola RAS (Restricted Access to System) handling where CSBK CRC is keyed with a secret RAS key.
      const bptcZeroError = bptc.uncorrectedErrors === 0;
      const highQualityRas = bptcZeroError && burst.corr >= 0.96;
      if (isCapMaxAloha && highQualityRas) {
        this.tier3CapacityMax = true;
      }
      if (!crcOk && highQualityRas && (fid === 0x00 || isCapMaxAloha)) {
        if (opcode === 0x19 || opcode === 0x28 || TIER3_GRANT_OPCODES.has(opcode)) {
          this.tier3RasHits++;
          if (this.tier3RasHits >= 2) this.tier3RasDetected = true;
        }
      }
      const acceptRas =
        !crcOk &&
        highQualityRas &&
        (this.tier3RasDetected || opcode === 0x19 || opcode === 0x28);

      if (fid === 0x00 || isCapMaxAloha) {
        const t3Res = this.handleTier3Csbk(
          burst,
          slot,
          cc,
          dtName,
          opcode,
          bptc.bytes,
          crcOk,
          null,
          acceptRas,
          fid,
        );
        if (t3Res !== undefined) {
          return { packet: logControlPackets ? t3Res : null, audioPcm: null, timeslot: slot };
        }
      }

      // Drop noise-corrupted generic CSBKs (bad CRC + residual BPTC FEC errors) so fringe signals
      // don't spam CRC-FAIL packets or pollute Seen Radios with bogus IDs.
      if (!crcOk && bptc.uncorrectedErrors > 0) {
        return { packet: null, audioPcm: null, timeslot: slot };
      }

      const opName =
        CSBK_OPCODES[opcode] ?? `CSBK 0x${opcode.toString(16).toUpperCase().padStart(2, '0')}`;
      const dstId = (bptc.bytes[4] << 16) | (bptc.bytes[5] << 8) | bptc.bytes[6];
      const srcId = (bptc.bytes[7] << 16) | (bptc.bytes[8] << 8) | bptc.bytes[9];

      const capRestCh = isCapPlusBeacon ? bptc.bytes[2] & 0x0f : null;
      const summary = isCapPlusBeacon
        ? `TS${slot} CC${cc} Motorola Cap+ Beacon · Rest Ch LSN ${capRestCh}`
        : `TS${slot} CC${cc} ${opName} · ${srcId} → ${dstId}`;
      const sourceLabel = isCapPlusBeacon ? `Cap+ LSN ${capRestCh}` : `${srcId} → ${dstId}`;

      if (!isCapPlusBeacon) {
        this.upsertSeenRadio(srcId, slot, cc, burst.timestampMs, { dstId, dstIsGroup: false });
      }
      this.slots[slot] = {
        timeslot: slot,
        colorCode: cc,
        sourceType: syncKindLabel(burst.syncKind),
        callType: isCapPlusBeacon ? `Cap+ Rest Ch ${capRestCh}` : opName,
        srcId: isCapPlusBeacon ? null : srcId,
        dstId: isCapPlusBeacon ? capRestCh : dstId,
        dstIsGroup: false,
        talkerAlias: !isCapPlusBeacon ? this.seenRadiosMap.get(srcId)?.talkerAlias ?? null : null,
        gps: !isCapPlusBeacon ? this.seenRadiosMap.get(srcId)?.lastGps ?? null : null,
        encrypted: false,
        active: false,
        lastSeenMs: burst.timestampMs,
      };

      if (!logControlPackets) {
        return { packet: null, audioPcm: null, timeslot: slot };
      }

      return {
        packet: {
          id: `dmr-${burst.timestampMs}-${this.burstCounter}`,
          timestampMs: burst.timestampMs,
          protocol: 'dmr',
          freqHz: burst.freqHz,
          phyLabel: `TS${slot} · CC${cc} · ${syncKindLabel(burst.syncKind)}`,
          sf: 7,
          bandwidthHz: 12_500,
          codingRate: 'BPTC',
          syncWord: cc,
          snrDb: burst.snrDb,
          cfoHz: burst.cfoHz,
          crcValid: crcOk,
          payloadHex: Array.from(bptc.bytes)
            .map((b) => b.toString(16).toUpperCase().padStart(2, '0'))
            .join(' '),
          payloadBytes: Array.from(bptc.bytes),
          sourceLabel,
          summary,
          details: {
            Mode: syncKindLabel(burst.syncKind),
            Slot: `TS${slot}`,
            'Color Code': cc,
            Type: dtName,
            Opcode: opName,
            ...(isCapPlusBeacon
              ? { System: 'Motorola Capacity Plus', 'Rest Channel LSN': capRestCh }
              : { 'Src ID': srcId, 'Dst ID': dstId }),
            CRC: crcOk ? 'OK' : 'FAIL',
          },
        },
        audioPcm: null,
        timeslot: slot,
      };
    }

    // MBC Header (dt = 4) — Multi-Block Control (Tier III Absolute Frequency Grants & Extended Broadcasts)
    if (dt === 4) {
      const rxCrc = (bptc.bytes[10] << 8) | bptc.bytes[11];
      const calcMbc = computeDmrCrcCcitt(bptc.bytes, 10, 0xaaaa);
      const crcOk = rxCrc === calcMbc;
      const opcode = bptc.bytes[0] & 0x3f;
      const fid = bptc.bytes[1];
      const acceptRasMbc = !crcOk && bptc.uncorrectedErrors === 0 && this.tier3RasDetected;
      if (crcOk || acceptRasMbc) {
        this.pendingMbc[slot] = {
          headerBytes: new Uint8Array(bptc.bytes),
          opcode,
          fid,
          cc,
          timestampMs: burst.timestampMs,
          freqHz: burst.freqHz,
          snrDb: burst.snrDb,
          cfoHz: burst.cfoHz,
          syncKind: burst.syncKind,
          crcOk,
        };
      }
      return { packet: null, audioPcm: null, timeslot: slot };
    }

    // MBC Continuation (dt = 5) — Complete pending Tier III Multi-Block Control PDU
    if (dt === 5) {
      const pending = this.pendingMbc[slot];
      if (pending && burst.timestampMs - pending.timestampMs <= 1_000) {
        const isLast = ((bptc.bytes[0] >>> 7) & 1) === 1;
        if (isLast) {
          this.pendingMbc[slot] = null;
          if (pending.fid === 0x00) {
            const absFreq = parseDmrTier3MbcAbsFreq(bptc.bytes);
            const t3Res = this.handleTier3Csbk(
              burst,
              slot,
              pending.cc,
              'MBC',
              pending.opcode,
              pending.headerBytes,
              pending.crcOk,
              absFreq,
              !pending.crcOk && bptc.uncorrectedErrors === 0 && this.tier3RasDetected,
              pending.fid,
            );
            if (t3Res !== undefined) {
              return { packet: logControlPackets ? t3Res : null, audioPcm: null, timeslot: slot };
            }
          }
        }
      }
      return { packet: null, audioPcm: null, timeslot: slot };
    }

    // Data Header (dt = 6: SMS / IP / GPS / UDT)
    if (dt === 6) {
      const rxCrc = (bptc.bytes[10] << 8) | bptc.bytes[11];
      const calcCrc = computeDmrCrcCcitt(bptc.bytes, 10, 0xcccc);
      const crcOk = rxCrc === calcCrc;
      const groupFlag = ((bptc.bytes[0] >>> 7) & 1) === 1;
      const dpf = bptc.bytes[0] & 0x0f;
      const confirmed = dpf === 3; // DPF 3 = Confirmed Data Packet
      const padOctets = (((bptc.bytes[0] >>> 4) & 1) << 4) | (bptc.bytes[1] & 0x0f);
      const sap = (bptc.bytes[1] >>> 4) & 0xf;
      const sapName = DATA_SAP_NAMES[sap] ?? `SAP ${sap}`;
      const dstId = (bptc.bytes[2] << 16) | (bptc.bytes[3] << 8) | bptc.bytes[4];
      const srcId = (bptc.bytes[5] << 16) | (bptc.bytes[6] << 8) | bptc.bytes[7];
      const blocksToFollow = bptc.bytes[8] & 0x7f;

      this.upsertSeenRadio(srcId, slot, cc, burst.timestampMs, {
        dstId,
        dstIsGroup: groupFlag,
      });

      if (crcOk && blocksToFollow > 0 && blocksToFollow <= 40) {
        this.pendingData[slot] = {
          srcId,
          dstId,
          isGroup: groupFlag,
          sap,
          confirmed,
          blocksExpected: blocksToFollow,
          padOctets: Math.min(20, padOctets),
          colorCode: cc,
          chunks: [],
          startedAtMs: burst.timestampMs,
        };
      }

      this.slots[slot] = {
        timeslot: slot,
        colorCode: cc,
        sourceType: syncKindLabel(burst.syncKind),
        callType: `Data (${sapName})`,
        srcId,
        dstId,
        dstIsGroup: groupFlag,
        talkerAlias: this.seenRadiosMap.get(srcId)?.talkerAlias ?? null,
        gps: this.seenRadiosMap.get(srcId)?.lastGps ?? null,
        encrypted: false,
        active: false,
        lastSeenMs: burst.timestampMs,
      };

      return {
        packet: {
          id: `dmr-${burst.timestampMs}-${this.burstCounter}`,
          timestampMs: burst.timestampMs,
          protocol: 'dmr',
          freqHz: burst.freqHz,
          phyLabel: `TS${slot} · CC${cc} · ${syncKindLabel(burst.syncKind)}`,
          sf: 7,
          bandwidthHz: 12_500,
          codingRate: 'BPTC',
          syncWord: cc,
          snrDb: burst.snrDb,
          cfoHz: burst.cfoHz,
          crcValid: crcOk,
          payloadHex: Array.from(bptc.bytes)
            .map((b) => b.toString(16).toUpperCase().padStart(2, '0'))
            .join(' '),
          payloadBytes: Array.from(bptc.bytes),
          sourceLabel: `${srcId} → ${groupFlag ? 'TG ' : ''}${dstId}`,
          summary: `TS${slot} CC${cc} Data (${sapName}) · ${srcId} → ${groupFlag ? 'TG ' : ''}${dstId} (${blocksToFollow} blks)`,
          details: {
            Mode: syncKindLabel(burst.syncKind),
            Slot: `TS${slot}`,
            'Color Code': cc,
            Type: dtName,
            SAP: sapName,
            'Src ID': srcId,
            'Dst ID': dstId,
            Blocks: blocksToFollow,
            CRC: crcOk ? 'OK' : 'FAIL',
          },
        },
        audioPcm: null,
        timeslot: slot,
      };
    }

    // Rate 1/2 Data Continuation Block (dt = 7) -> reassemble SMS / LRRP GPS
    if (dt === 7) {
      const sess = this.pendingData[slot];
      if (!sess || burst.timestampMs - sess.startedAtMs > 10_000) {
        this.pendingData[slot] = null;
        return { packet: null, audioPcm: null, timeslot: slot };
      }

      // Confirmed data blocks carry 2-byte DBSN+CRC9 prefix; unconfirmed carry all 12 bytes
      const chunk = sess.confirmed ? bptc.bytes.subarray(2, 12) : bptc.bytes.subarray(0, 12);
      sess.chunks.push(new Uint8Array(chunk));

      if (sess.chunks.length >= sess.blocksExpected) {
        this.pendingData[slot] = null;
        const totalBytes = sess.chunks.reduce((sum, c) => sum + c.length, 0);
        const full = new Uint8Array(totalBytes);
        let off = 0;
        for (const c of sess.chunks) {
          full.set(c, off);
          off += c.length;
        }
        // Strip trailing 4-byte packet CRC32 + padding octets
        const trimmedLen = Math.max(0, full.length - 4 - sess.padOctets);
        const payload = full.subarray(0, trimmedLen > 0 ? trimmedLen : full.length);
        const { smsText, gps } = extractSmsOrLrrpFromDataPayload(payload, burst.timestampMs);

        if (gps) {
          this.upsertSeenRadio(sess.srcId, slot, sess.colorCode, burst.timestampMs, { gps });
          if (this.slots[slot]) this.slots[slot]!.gps = gps;
        }
        if (smsText) {
          this.upsertSeenRadio(sess.srcId, slot, sess.colorCode, burst.timestampMs, {
            text: smsText,
          });
          this.recentMessages.unshift({
            id: `sms-${burst.timestampMs}-${this.burstCounter}`,
            timestampMs: burst.timestampMs,
            timeslot: slot,
            srcId: sess.srcId,
            dstId: sess.dstId,
            isGroup: sess.isGroup,
            text: smsText,
          });
          if (this.recentMessages.length > 20) this.recentMessages.length = 20;
        }

        if (smsText || gps) {
          const dstTag = sess.isGroup ? `TG ${sess.dstId}` : `${sess.dstId}`;
          const summary = gps
            ? `TS${slot} CC${sess.colorCode} GPS (${gps.source}) · ${sess.srcId}: ${gps.lat.toFixed(5)}°, ${gps.lon.toFixed(5)}°`
            : `TS${slot} CC${sess.colorCode} SMS · ${sess.srcId} → ${dstTag}: "${smsText}"`;
          return {
            packet: {
              id: `dmr-data-${burst.timestampMs}-${this.burstCounter}`,
              timestampMs: burst.timestampMs,
              protocol: 'dmr',
              freqHz: burst.freqHz,
              phyLabel: `TS${slot} · CC${sess.colorCode} · ${gps ? 'GPS' : 'SMS'}`,
              sf: 7,
              bandwidthHz: 12_500,
              codingRate: 'R1/2',
              syncWord: sess.colorCode,
              snrDb: burst.snrDb,
              cfoHz: burst.cfoHz,
              crcValid: true,
              payloadHex: Array.from(payload.subarray(0, 48))
                .map((b) => b.toString(16).toUpperCase().padStart(2, '0'))
                .join(' '),
              payloadBytes: Array.from(payload),
              sourceLabel: `${sess.srcId} → ${dstTag}`,
              summary,
              details: {
                Slot: `TS${slot}`,
                'Color Code': sess.colorCode,
                'Src Radio': sess.srcId,
                Destination: dstTag,
                ...(smsText ? { Message: smsText } : {}),
                ...(gps ? { Latitude: gps.lat, Longitude: gps.lon, Source: gps.source } : {}),
              },
            },
            audioPcm: null,
            timeslot: slot,
          };
        }
      }
      return { packet: null, audioPcm: null, timeslot: slot };
    }

    // PI Header (dt = 0: Encryption algorithm / Key ID)
    if (dt === 0) {
      const algId = bptc.bytes[0] & 0x07;
      const keyId = bptc.bytes[2];
      const dstId = (bptc.bytes[7] << 16) | (bptc.bytes[8] << 8) | bptc.bytes[9];
      if (this.slots[slot]) this.slots[slot]!.encrypted = true;
      return {
        packet: {
          id: `dmr-${burst.timestampMs}-${this.burstCounter}`,
          timestampMs: burst.timestampMs,
          protocol: 'dmr',
          freqHz: burst.freqHz,
          phyLabel: `TS${slot} · CC${cc} · ${syncKindLabel(burst.syncKind)}`,
          sf: 7,
          bandwidthHz: 12_500,
          codingRate: 'BPTC',
          syncWord: cc,
          snrDb: burst.snrDb,
          cfoHz: burst.cfoHz,
          crcValid: true,
          payloadHex: Array.from(bptc.bytes)
            .map((b) => b.toString(16).toUpperCase().padStart(2, '0'))
            .join(' '),
          payloadBytes: Array.from(bptc.bytes),
          sourceLabel: `PI Alg ${algId} → ${dstId}`,
          summary: `TS${slot} CC${cc} Encrypted PI Header · Alg ${algId} Key ${keyId} → ${dstId}`,
          details: {
            Mode: syncKindLabel(burst.syncKind),
            Slot: `TS${slot}`,
            'Color Code': cc,
            Type: dtName,
            Algorithm: algId,
            'Key ID': keyId,
            'Dst ID': dstId,
          },
        },
        audioPcm: null,
        timeslot: slot,
      };
    }

    return { packet: null, audioPcm: null, timeslot: slot };
  }

  /** Convenience wrapper returning just the decoded packet (no voice synthesis). */
  processBurst(burst: DmrRawBurst): DecodedPacket | null {
    return this.processBurstWithVoice(burst, 'off').packet;
  }

  private handleEmbeddedOrFullLc(
    burst: DmrRawBurst,
    slot: 1 | 2,
    cc: number,
    lc: ParsedFullLc,
    piEncrypted: boolean,
    rawBytes: Uint8Array,
    stage: 'Voice Header' | 'Voice' | 'Terminator',
  ): DecodedPacket | null {
    const srcType = syncKindLabel(burst.syncKind);

    // A. Talker Alias (FLCO 4 = Header, FLCO 5..7 = Data blocks 1..3)
    if (lc.flco >= 4 && lc.flco <= 7) {
      const ta = this.aliasAcc[slot];
      if (lc.flco === 4) {
        ta.format = (rawBytes[2] >>> 6) & 0x03;
        ta.charLen = (rawBytes[2] >>> 1) & 0x1f;
        ta.headerBit0 = rawBytes[2] & 0x01;
        ta.bytes.fill(0);
        ta.bytes.set(rawBytes.subarray(3, 9), 0); // 6 bytes
        ta.receivedMask = 1;
      } else {
        const blkIdx = lc.flco - 4; // 1, 2, or 3
        const offset = 6 + (blkIdx - 1) * 7;
        ta.bytes.set(rawBytes.subarray(2, 9), offset); // 7 bytes
        ta.receivedMask |= 1 << blkIdx;
      }

      if (ta.receivedMask & 1) {
        const alias = decodeTalkerAliasBytes(ta.format, ta.charLen, ta.headerBit0, ta.bytes);
        if (alias) {
          const curSlot = this.slots[slot];
          const radioId = curSlot?.srcId ?? null;
          if (curSlot) curSlot.talkerAlias = alias;
          if (radioId !== null) {
            this.upsertSeenRadio(radioId, slot, cc, burst.timestampMs, { talkerAlias: alias });
          }
          // Emit packet when we hit the expected character length
          if (alias.length >= Math.min(ta.charLen, 24)) {
            const key = `TA|${radioId}|${alias}`;
            if (
              this.lastVoicePacketKey[slot] !== key ||
              burst.timestampMs - this.lastVoicePacketMs[slot] > 5_000
            ) {
              this.lastVoicePacketKey[slot] = key;
              this.lastVoicePacketMs[slot] = burst.timestampMs;
              return {
                id: `dmr-ta-${burst.timestampMs}-${this.burstCounter}`,
                timestampMs: burst.timestampMs,
                protocol: 'dmr',
                freqHz: burst.freqHz,
                phyLabel: `TS${slot} · CC${cc} · Alias`,
                sf: 7,
                bandwidthHz: 12_500,
                codingRate: 'EMB',
                syncWord: cc,
                snrDb: burst.snrDb,
                cfoHz: burst.cfoHz,
                crcValid: true,
                payloadHex: Array.from(rawBytes)
                  .map((b) => b.toString(16).toUpperCase().padStart(2, '0'))
                  .join(' '),
                payloadBytes: Array.from(rawBytes),
                sourceLabel: radioId ? `${radioId} (${alias})` : alias,
                summary: `TS${slot} CC${cc} Talker Alias: "${alias}"${radioId ? ` (ID ${radioId})` : ''}`,
                details: {
                  Slot: `TS${slot}`,
                  'Color Code': cc,
                  'Talker Alias': alias,
                  'Src Radio': radioId,
                },
              };
            }
          }
        }
      }
      return null;
    }

    // B. ETSI Embedded GPS Info (FLCO 8)
    if (lc.flco === 8) {
      const gps = decodeFlco8Gps(rawBytes, burst.timestampMs);
      if (!gps) return null;
      const curSlot = this.slots[slot];
      const radioId = curSlot?.srcId ?? null;
      if (curSlot) curSlot.gps = gps;
      if (radioId !== null) {
        this.upsertSeenRadio(radioId, slot, cc, burst.timestampMs, { gps });
      }
      return {
        id: `dmr-gps-${burst.timestampMs}-${this.burstCounter}`,
        timestampMs: burst.timestampMs,
        protocol: 'dmr',
        freqHz: burst.freqHz,
        phyLabel: `TS${slot} · CC${cc} · GPS`,
        sf: 7,
        bandwidthHz: 12_500,
        codingRate: 'EMB',
        syncWord: cc,
        snrDb: burst.snrDb,
        cfoHz: burst.cfoHz,
        crcValid: true,
        payloadHex: Array.from(rawBytes)
          .map((b) => b.toString(16).toUpperCase().padStart(2, '0'))
          .join(' '),
        payloadBytes: Array.from(rawBytes),
        sourceLabel: radioId ? `${radioId}` : `TS${slot}`,
        summary: `TS${slot} CC${cc} GPS (FLCO 8)${radioId ? ` · ID ${radioId}` : ''}: ${gps.lat.toFixed(5)}°, ${gps.lon.toFixed(5)}° (${gps.accuracyLabel})`,
        details: {
          Slot: `TS${slot}`,
          'Color Code': cc,
          'Src Radio': radioId,
          Latitude: gps.lat,
          Longitude: gps.lon,
          Accuracy: gps.accuracyLabel,
        },
      };
    }

    // C. Standard Voice Call LC (FLCO 0 = Group Voice, FLCO 3 = Private Call)
    const encrypted = lc.encrypted || piEncrypted;
    const isActive = stage !== 'Terminator';
    const isGroup = lc.callKind === 'group';
    const existingAlias =
      this.slots[slot]?.srcId === lc.srcId
        ? this.slots[slot]?.talkerAlias ?? null
        : this.seenRadiosMap.get(lc.srcId)?.talkerAlias ?? null;
    const existingGps = this.seenRadiosMap.get(lc.srcId)?.lastGps ?? null;

    this.slots[slot] = {
      timeslot: slot,
      colorCode: cc,
      sourceType: srcType,
      callType: lc.callLabel,
      srcId: lc.srcId,
      dstId: lc.dstId,
      dstIsGroup: isGroup,
      talkerAlias: existingAlias,
      gps: existingGps,
      encrypted,
      active: isActive,
      lastSeenMs: burst.timestampMs,
    };

    const dedupKey = `${stage}|${cc}|${lc.flco}|${lc.srcId}|${lc.dstId}|${encrypted}`;
    const isNewCallEvent =
      stage === 'Voice Header' ||
      (stage === 'Voice' &&
        (this.lastVoicePacketKey[slot] !== dedupKey ||
          burst.timestampMs - this.lastVoicePacketMs[slot] >= 2_500));

    this.upsertSeenRadio(lc.srcId, slot, cc, burst.timestampMs, {
      dstId: lc.dstId,
      dstIsGroup: isGroup,
      incrementCalls: isNewCallEvent,
    });

    if (stage === 'Voice' && !isNewCallEvent) {
      return null;
    }
    this.lastVoicePacketKey[slot] = dedupKey;
    this.lastVoicePacketMs[slot] = burst.timestampMs;

    const dstTag = isGroup ? `TG ${lc.dstId}` : `ID ${lc.dstId}`;
    const secTag = encrypted ? 'ENC' : 'Clear';
    const stageTag = stage === 'Voice' ? lc.callLabel : `${stage} (${lc.callLabel})`;

    return {
      id: `dmr-${burst.timestampMs}-${this.burstCounter}`,
      timestampMs: burst.timestampMs,
      protocol: 'dmr',
      freqHz: burst.freqHz,
      phyLabel: `TS${slot} · CC${cc} · ${srcType}`,
      sf: 7,
      bandwidthHz: 12_500,
      codingRate: stage === 'Voice' ? 'EMB' : 'BPTC',
      syncWord: cc,
      snrDb: burst.snrDb,
      cfoHz: burst.cfoHz,
      crcValid: true,
      payloadHex: Array.from(rawBytes)
        .map((b) => b.toString(16).toUpperCase().padStart(2, '0'))
        .join(' '),
      payloadBytes: Array.from(rawBytes),
      sourceLabel: `${lc.srcId} → ${dstTag}`,
      summary: `TS${slot} CC${cc} ${srcType} ${stageTag} · ${lc.srcId} → ${dstTag} [${secTag}]`,
      details: {
        Mode: srcType,
        Slot: `TS${slot}`,
        'Color Code': cc,
        Stage: stage,
        'Call Type': lc.callLabel,
        'Src Radio': lc.srcId,
        [isGroup ? 'Talkgroup' : 'Dst Radio']: lc.dstId,
        Privacy: encrypted ? 'Encrypted' : 'Clear',
        ...(existingAlias ? { 'Talker Alias': existingAlias } : {}),
      },
    };
  }

  /**
   * Dissects ETSI TS 102 361-4 DMR Tier III Trunking CSBK / MBC PDUs (FID = 0x00).
   * Returns:
   *  - `DecodedPacket` when a packet should be emitted to the console
   *  - `null` when handled as Tier III (state updated) but throttled/deduplicated
   *  - `undefined` when not a Tier III trunking opcode (fall through to generic CSBK)
   */
  private handleTier3Csbk(
    burst: DmrRawBurst,
    slot: 1 | 2,
    cc: number,
    dtLabel: string,
    opcode: number,
    bytes: Uint8Array,
    crcOk: boolean,
    absFreq: {
      colorCode: number;
      lpcn: number;
      txFreqHz: number | null;
      rxFreqHz: number | null;
    } | null,
    acceptRas = false,
    fid = 0x00,
  ): DecodedPacket | null | undefined {
    const valid = crcOk || acceptRas;
    const isRasFrame = !crcOk && acceptRas;
    const crcLabel = crcOk ? 'OK' : 'RAS (BPTC OK)';
    const sysName =
      this.tier3CapacityMax || fid === 0x10
        ? `Motorola Capacity Max (DMR Tier III${isRasFrame || this.tier3RasDetected ? ' · RAS' : ''})`
        : `DMR Tier III (ETSI TS 102 361-4${isRasFrame || this.tier3RasDetected ? ' · RAS' : ''})`;
    const srcType = syncKindLabel(burst.syncKind);
    const opName =
      CSBK_OPCODES[opcode] ?? `CSBK 0x${opcode.toString(16).toUpperCase().padStart(2, '0')}`;
    const hex = Array.from(bytes)
      .map((b) => b.toString(16).toUpperCase().padStart(2, '0'))
      .join(' ');

    // 1. C_ALOHA (0x19) — Periodic TSCC Site Beacon (ETSI FID 0x00 & Motorola Capacity Max FID 0x10)
    if (opcode === 0x19) {
      if (!valid) return null;
      const version = (bytes[2] >>> 1) & 0x07;
      const offsetTiming = (bytes[2] & 1) === 1;
      const activeNet = ((bytes[3] >>> 7) & 1) === 1;
      const mask = (bytes[3] >>> 2) & 0x1f;
      const sfIdx = bytes[3] & 0x03;
      const sfLabel = TIER3_SERVICE_FUNCTIONS[sfIdx] ?? 'All Services';
      const nRandWait = (bytes[4] >>> 4) & 0x0f;
      const regReq = ((bytes[4] >>> 3) & 1) === 1;
      const backoff = bytes[4] & 0x07;
      const sys = parseDmrTier3SysCode((bytes[5] << 8) | bytes[6]);
      const msAddr = (bytes[7] << 16) | (bytes[8] << 8) | bytes[9];

      this.tier3Detected = true;
      // Prefer standard ETSI FID 0x00 SysCode when both TS1 (FID 0x00) and TS2 (Capacity Max FID 0x10) are present
      if (fid === 0x00 || !this.tier3SysCode) {
        this.tier3SysCode = sys;
      }
      this.tier3Version = version;
      this.tier3RegRequired = regReq;
      this.tier3ActiveNetwork = activeNet;
      this.tier3ServiceFunction = sfLabel;
      this.tier3CcFreqHz = burst.freqHz;
      this.tier3AlohaCount++;

      this.slots[slot] = {
        timeslot: slot,
        colorCode: cc,
        sourceType: this.tier3CapacityMax ? 'CapMax TSCC' : 'Tier III TSCC',
        callType: `C_ALOHA · Site ${sys.siteLabel}${this.tier3RasDetected ? ' [RAS]' : ''}`,
        srcId: msAddr > 0 ? msAddr : null,
        dstId: null,
        dstIsGroup: false,
        talkerAlias: `${sys.model} Net ${sys.netId} Site ${sys.siteId}`,
        gps: null,
        encrypted: false,
        active: true,
        lastSeenMs: burst.timestampMs,
      };

      // Throttle identical idle beacons per (cc, fid, sysCode) to 1 log entry per 15s
      const logKey = `${cc}|${fid}|${sys.hex}|${version}|${regReq}|${activeNet}|${sfIdx}|${msAddr}`;
      const prevAlohaMs = this.tier3LastAlohaLogMs.get(logKey) ?? 0;
      if (msAddr === 0 && prevAlohaMs > 0 && burst.timestampMs - prevAlohaMs < 15_000) {
        return null;
      }
      this.tier3LastAlohaLogMs.set(logKey, burst.timestampMs);

      const msTag = msAddr > 0 ? ` · MS ${msAddr}` : '';
      const rasTag = isRasFrame ? ' [RAS]' : '';
      return {
        id: `dmr-${burst.timestampMs}-${this.burstCounter}`,
        timestampMs: burst.timestampMs,
        protocol: 'dmr',
        freqHz: burst.freqHz,
        phyLabel: `TS${slot} · CC${cc} · ${this.tier3CapacityMax ? 'CapMax' : 'Tier III'} TSCC`,
        sf: 7,
        bandwidthHz: 12_500,
        codingRate: 'BPTC',
        syncWord: cc,
        snrDb: burst.snrDb,
        cfoHz: burst.cfoHz,
        crcValid: crcOk || isRasFrame,
        payloadHex: hex,
        payloadBytes: Array.from(bytes),
        sourceLabel: `T3 ${sys.siteLabel}`,
        summary: `TS${slot} CC${cc} ${this.tier3CapacityMax ? 'CapMax' : 'Tier III'} C_ALOHA · Site ${sys.siteLabel} (${sys.model} Net ${sys.netId} Site ${sys.siteId}, ${sys.par}) · ${sfLabel}${regReq ? ' · RegReq' : ''}${rasTag}${msTag}`,
        details: {
          System: sysName,
          Mode: srcType,
          Slot: `TS${slot}`,
          'Color Code': cc,
          Type: dtLabel,
          Opcode: opName,
          SysCode: sys.hex,
          'Site ID': sys.siteLabel,
          'Network Model': sys.model,
          'Net ID': sys.netId,
          'Site Number': sys.siteId,
          PAR: sys.par,
          Version: version,
          Timing: offsetTiming ? 'Offset' : 'Aligned',
          'Active Network': activeNet ? 'Yes' : 'No',
          'Service Function': sfLabel,
          'Registration Required': regReq ? 'Yes' : 'No',
          'Aloha Mask': mask,
          'Rand Wait / Backoff': `${nRandWait} / ${backoff}`,
          ...(msAddr > 0 ? { 'MS Address': msAddr } : {}),
          CRC: crcLabel,
        },
      };
    }

    // 2. C_BCAST (0x28) — Tier III System Broadcast / Site Announcement
    if (opcode === 0x28) {
      if (!valid) return null;
      const annType = (bytes[2] >>> 3) & 0x1f;
      const annName = TIER3_BCAST_ANN_TYPES[annType] ?? `Announce Type ${annType}`;
      const sys = parseDmrTier3SysCode((bytes[5] << 8) | bytes[6]);
      const regReq = ((bytes[4] >>> 3) & 1) === 1;

      this.tier3Detected = true;
      this.tier3BcastCount++;
      this.tier3CcFreqHz = burst.freqHz;
      this.tier3LastAnnouncement = annName;
      if (!this.tier3SysCode && (annType === 0 || annType === 1 || annType === 4 || annType === 7)) {
        this.tier3SysCode = sys;
        this.tier3RegRequired = regReq;
      }

      // Extract neighbour site + LPCN on Adjacent Site (6) or Vote Now (2) announcements
      let adjLpcn: number | null = null;
      if (annType === 2 || annType === 6) {
        const lpcnFromParms1 = ((bytes[3] << 4) | (bytes[4] >>> 4)) & 0xfff;
        const lpcnFromParms2 = ((bytes[8] << 4) | (bytes[9] >>> 4)) & 0xfff;
        const candLpcn =
          annType === 6 && lpcnFromParms1 > 0 && lpcnFromParms1 < 4095
            ? lpcnFromParms1
            : lpcnFromParms2;
        adjLpcn = candLpcn > 0 && candLpcn < 4095 ? candLpcn : null;
        const adjKey = `${sys.hex}:${adjLpcn ?? ''}`;
        this.tier3AdjacentSites.set(adjKey, {
          sysCodeHex: sys.hex,
          siteLabel: sys.siteLabel,
          model: sys.model,
          netId: sys.netId,
          siteId: sys.siteId,
          lpcn: adjLpcn,
          lastSeenMs: burst.timestampMs,
        });
      }

      const lastLog = this.tier3LastBcastLogMs.get(annType) ?? 0;
      if (burst.timestampMs - lastLog < 15_000) {
        return null;
      }
      this.tier3LastBcastLogMs.set(annType, burst.timestampMs);

      const extraTag =
        adjLpcn !== null
          ? ` · Neighbour ${sys.siteLabel} LCN ${adjLpcn}`
          : absFreq?.txFreqHz
            ? ` · ${(absFreq.txFreqHz / 1e6).toFixed(5)} MHz`
            : ` · Site ${sys.siteLabel}`;

      return {
        id: `dmr-${burst.timestampMs}-${this.burstCounter}`,
        timestampMs: burst.timestampMs,
        protocol: 'dmr',
        freqHz: burst.freqHz,
        phyLabel: `TS${slot} · CC${cc} · ${this.tier3CapacityMax ? 'CapMax' : 'Tier III'} TSCC`,
        sf: 7,
        bandwidthHz: 12_500,
        codingRate: 'BPTC',
        syncWord: cc,
        snrDb: burst.snrDb,
        cfoHz: burst.cfoHz,
        crcValid: crcOk || isRasFrame,
        payloadHex: hex,
        payloadBytes: Array.from(bytes),
        sourceLabel: `T3 ${sys.siteLabel}`,
        summary: `TS${slot} CC${cc} Tier III C_BCAST · ${annName}${extraTag}${isRasFrame ? ' [RAS]' : ''}`,
        details: {
          System: sysName,
          Mode: srcType,
          Slot: `TS${slot}`,
          'Color Code': cc,
          Type: dtLabel,
          Opcode: opName,
          Announcement: annName,
          'Ann Type': annType,
          SysCode: sys.hex,
          'Site ID': sys.siteLabel,
          ...(adjLpcn !== null ? { 'Neighbour LPCN': adjLpcn } : {}),
          ...(absFreq?.txFreqHz ? { 'Downlink Freq (MHz)': Number((absFreq.txFreqHz / 1e6).toFixed(5)) } : {}),
          ...(absFreq?.rxFreqHz ? { 'Uplink Freq (MHz)': Number((absFreq.rxFreqHz / 1e6).toFixed(5)) } : {}),
          CRC: crcLabel,
        },
      };
    }

    // 3. Tier III Channel Grants (0x30..0x36: PV_GRANT, TV_GRANT, BTV_GRANT, PD_GRANT, TD_GRANT, Duplex)
    if (TIER3_GRANT_OPCODES.has(opcode)) {
      if (!valid) return null;
      const rawLpcn = ((bytes[2] << 4) | (bytes[3] >>> 4)) & 0xfff;
      const grantSlot: 1 | 2 = ((bytes[3] >>> 3) & 1) === 1 ? 2 : 1;
      const ovcm = ((bytes[3] >>> 2) & 1) === 1;
      const emergency = ((bytes[3] >>> 1) & 1) === 1;
      const offsetTiming = (bytes[3] & 1) === 1;
      const dstId = (bytes[4] << 16) | (bytes[5] << 8) | bytes[6];
      const srcId = (bytes[7] << 16) | (bytes[8] << 8) | bytes[9];
      const dstIsGroup = opcode === 0x31 || opcode === 0x32 || opcode === 0x34;

      const lpcn = rawLpcn === 4095 && absFreq ? absFreq.lpcn : rawLpcn;
      const lsn = lpcn < 4095 ? lpcn * 2 + (grantSlot - 1) : 0;
      const txFreqHz = absFreq?.txFreqHz ?? null;
      const rxFreqHz = absFreq?.rxFreqHz ?? null;

      this.tier3Detected = true;
      this.tier3GrantCount++;
      this.tier3CcFreqHz = burst.freqHz;

      if (srcId > 0) {
        this.upsertSeenRadio(srcId, grantSlot, cc, burst.timestampMs, {
          dstId,
          dstIsGroup,
          incrementCalls: true,
        });
      }

      const grantEntry: DmrTier3Grant = {
        id: `t3g-${burst.timestampMs}-${this.burstCounter}`,
        timestampMs: burst.timestampMs,
        opcode,
        callType: opName,
        lpcn,
        lsn,
        timeslot: grantSlot,
        srcId,
        dstId,
        dstIsGroup,
        emergency,
        ovcm,
        txFreqHz,
        rxFreqHz,
        cleared: false,
      };

      const existingIdx = this.tier3Grants.findIndex(
        (g) => !g.cleared && g.lpcn === lpcn && g.timeslot === grantSlot && g.dstId === dstId,
      );
      if (existingIdx >= 0) {
        this.tier3Grants.splice(existingIdx, 1);
      }
      this.tier3Grants.unshift(grantEntry);
      if (this.tier3Grants.length > 24) this.tier3Grants.length = 24;

      const dstTag = dstIsGroup ? `TG ${dstId}` : `ID ${dstId}`;
      const chTag =
        txFreqHz !== null
          ? `${(txFreqHz / 1e6).toFixed(5)} MHz (LCN ${lpcn} TS${grantSlot})`
          : lpcn === 4095
            ? `AbsFreq TS${grantSlot}`
            : `LCN ${lpcn} (LSN ${lsn} · TS${grantSlot})`;

      this.slots[slot] = {
        timeslot: slot,
        colorCode: cc,
        sourceType: 'Tier III Grant',
        callType: `${opName} · ${chTag}`,
        srcId: srcId > 0 ? srcId : null,
        dstId,
        dstIsGroup,
        talkerAlias: srcId > 0 ? this.seenRadiosMap.get(srcId)?.talkerAlias ?? null : null,
        gps: srcId > 0 ? this.seenRadiosMap.get(srcId)?.lastGps ?? null : null,
        encrypted: false,
        active: true,
        lastSeenMs: burst.timestampMs,
      };

      const grantLogKey = `${opcode}|${lpcn}|${grantSlot}|${srcId}|${dstId}|${txFreqHz ?? 0}`;
      if (
        this.tier3LastGrantLogKey === grantLogKey &&
        burst.timestampMs - this.tier3LastGrantLogMs < 1_500
      ) {
        return null;
      }
      this.tier3LastGrantLogKey = grantLogKey;
      this.tier3LastGrantLogMs = burst.timestampMs;

      return {
        id: `dmr-${burst.timestampMs}-${this.burstCounter}`,
        timestampMs: burst.timestampMs,
        protocol: 'dmr',
        freqHz: txFreqHz ?? burst.freqHz,
        phyLabel: `TS${slot} · CC${cc} · Tier III ${dtLabel}`,
        sf: 7,
        bandwidthHz: 12_500,
        codingRate: 'BPTC',
        syncWord: cc,
        snrDb: burst.snrDb,
        cfoHz: burst.cfoHz,
        crcValid: true,
        payloadHex: hex,
        payloadBytes: Array.from(bytes),
        sourceLabel: `${srcId} → ${dstTag}`,
        summary: `TS${slot} CC${cc} Tier III ${opName} · ${srcId} → ${dstTag} on ${chTag}${emergency ? ' [EMERGENCY]' : ''}${ovcm ? ' [OVCM]' : ''}${isRasFrame ? ' [RAS]' : ''}`,
        details: {
          System: sysName,
          Mode: srcType,
          Slot: `TS${slot}`,
          'Color Code': cc,
          Type: dtLabel,
          Opcode: opName,
          'Assigned LPCN': lpcn,
          'Assigned LSN': lsn,
          'Assigned Slot': `TS${grantSlot}`,
          ...(txFreqHz !== null ? { 'Downlink Freq (MHz)': Number((txFreqHz / 1e6).toFixed(5)) } : {}),
          ...(rxFreqHz !== null ? { 'Uplink Freq (MHz)': Number((rxFreqHz / 1e6).toFixed(5)) } : {}),
          'Src Radio': srcId,
          [dstIsGroup ? 'Talkgroup' : 'Dst Radio']: dstId,
          Emergency: emergency ? 'YES' : 'No',
          OVCM: ovcm ? 'Yes' : 'No',
          Timing: offsetTiming ? 'Offset' : 'Aligned',
          CRC: crcLabel,
        },
      };
    }

    // 4. P_CLEAR (0x2E) — Traffic Channel Release
    // NOTE: Traffic channels (TCH) also transmit P_CLEAR on call teardown, so P_CLEAR alone
    // MUST NOT mark a channel as a Tier III TSCC control site!
    if (opcode === 0x2e) {
      if (!valid) return null;
      const lpcn = ((bytes[2] << 4) | (bytes[3] >>> 4)) & 0xfff;
      const dstId = (bytes[4] << 16) | (bytes[5] << 8) | bytes[6];
      const srcId = (bytes[7] << 16) | (bytes[8] << 8) | bytes[9];

      for (const g of this.tier3Grants) {
        if (!g.cleared && (g.lpcn === lpcn || (dstId > 0 && g.dstId === dstId))) {
          g.cleared = true;
        }
      }

      return {
        id: `dmr-${burst.timestampMs}-${this.burstCounter}`,
        timestampMs: burst.timestampMs,
        protocol: 'dmr',
        freqHz: burst.freqHz,
        phyLabel: `TS${slot} · CC${cc} · Tier III TSCC`,
        sf: 7,
        bandwidthHz: 12_500,
        codingRate: 'BPTC',
        syncWord: cc,
        snrDb: burst.snrDb,
        cfoHz: burst.cfoHz,
        crcValid: true,
        payloadHex: hex,
        payloadBytes: Array.from(bytes),
        sourceLabel: `T3 Clear LCN ${lpcn}`,
        summary: `TS${slot} CC${cc} Tier III P_CLEAR · LCN ${lpcn} released (${srcId} → ${dstId})`,
        details: {
          System: sysName,
          Slot: `TS${slot}`,
          'Color Code': cc,
          Opcode: opName,
          'Released LPCN': lpcn,
          'Src ID': srcId,
          'Dst ID': dstId,
          CRC: crcLabel,
        },
      };
    }

    // 5. C_MOVE (0x39) — TSCC Control Channel Move
    if (opcode === 0x39) {
      if (!valid) return null;
      const newLpcn = ((bytes[2] << 4) | (bytes[3] >>> 4)) & 0xfff;
      const mask = bytes[4] & 0x1f;
      const msAddr = (bytes[7] << 16) | (bytes[8] << 8) | bytes[9];
      return {
        id: `dmr-${burst.timestampMs}-${this.burstCounter}`,
        timestampMs: burst.timestampMs,
        protocol: 'dmr',
        freqHz: burst.freqHz,
        phyLabel: `TS${slot} · CC${cc} · Tier III TSCC`,
        sf: 7,
        bandwidthHz: 12_500,
        codingRate: 'BPTC',
        syncWord: cc,
        snrDb: burst.snrDb,
        cfoHz: burst.cfoHz,
        crcValid: true,
        payloadHex: hex,
        payloadBytes: Array.from(bytes),
        sourceLabel: `T3 Move → LCN ${newLpcn}`,
        summary: `TS${slot} CC${cc} Tier III C_MOVE · Move TSCC to LCN ${newLpcn}${msAddr > 0 ? ` (MS ${msAddr})` : ''}`,
        details: {
          System: sysName,
          Slot: `TS${slot}`,
          'Color Code': cc,
          Opcode: opName,
          'New TSCC LPCN': newLpcn,
          Mask: mask,
          ...(msAddr > 0 ? { 'MS Address': msAddr } : {}),
          CRC: crcLabel,
        },
      };
    }

    // 6. C_AHOY (0x1C), C_ACKD (0x20), C_ACKU (0x21), C_NACKD (0x26), C_RAND (0x29), P_PROTECT (0x2F)
    // NOTE: P_PROTECT and C_ACK* also occur on Traffic Channels — do not mark a channel as a TSCC site from these alone.
    if (
      opcode === 0x1c ||
      opcode === 0x20 ||
      opcode === 0x21 ||
      opcode === 0x26 ||
      opcode === 0x29 ||
      opcode === 0x2f
    ) {
      if (!valid) return null;
      const dstId = (bytes[4] << 16) | (bytes[5] << 8) | bytes[6];
      const srcId = (bytes[7] << 16) | (bytes[8] << 8) | bytes[9];
      if (srcId > 0) {
        this.upsertSeenRadio(srcId, slot, cc, burst.timestampMs, { dstId, dstIsGroup: false });
      }
      return {
        id: `dmr-${burst.timestampMs}-${this.burstCounter}`,
        timestampMs: burst.timestampMs,
        protocol: 'dmr',
        freqHz: burst.freqHz,
        phyLabel: `TS${slot} · CC${cc} · Tier III TSCC`,
        sf: 7,
        bandwidthHz: 12_500,
        codingRate: 'BPTC',
        syncWord: cc,
        snrDb: burst.snrDb,
        cfoHz: burst.cfoHz,
        crcValid: true,
        payloadHex: hex,
        payloadBytes: Array.from(bytes),
        sourceLabel: `${srcId} → ${dstId}`,
        summary: `TS${slot} CC${cc} Tier III ${opName} · ${srcId} → ${dstId}`,
        details: {
          System: sysName,
          Slot: `TS${slot}`,
          'Color Code': cc,
          Opcode: opName,
          'Src ID': srcId,
          'Dst ID': dstId,
          CRC: crcLabel,
        },
      };
    }

    return undefined;
  }
}
