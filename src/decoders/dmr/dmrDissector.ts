/**
 * DMR (ETSI TS 102 361) FEC & Protocol Dissector.
 *
 * Implements:
 *  - Golay(20,8) maximum-likelihood Slot Type FEC (Color Code 0..15 + Data Type 0..15)
 *  - QR(16,7,6) maximum-likelihood Embedded Signalling (EMB) FEC (Color Code + PI + LCSS)
 *  - BPTC(196,96) deinterleaver + iterative Hamming(15,11) / Hamming(13,9) FEC decoder
 *  - Embedded Link Control (4×32-bit deinterleaver + column parity + mod-31 checksum)
 *  - Voice LC Header, Terminator with LC, CSBK, Data Header (SMS/IP/GPS), PI Header, Idle
 *  - Stateful `DmrSessionTracker` producing deduplicated Packet Console events + live TS1/TS2 state
 */

import type {
  DecodedPacket,
  DmrCallSummary,
  DmrDataTypeName,
  DmrLiveState,
  DmrRawBurst,
  DmrSyncKind,
} from '../types';

// ---------------------------------------------------------------------------
// 1. Golay(20,8) FEC for Slot Type (g(x) = 0x149F, 256 codewords, corrects <= 3 bits)
// ---------------------------------------------------------------------------

const GOLAY_20_8_POLY = 0x149f;
const GOLAY_20_8_TABLE = new Uint32Array(256);

export function encodeGolay20_8(data8: number): number {
  let reg = (data8 & 0xff) << 12;
  for (let bit = 19; bit >= 12; bit--) {
    if ((reg >>> bit) & 1) {
      reg ^= GOLAY_20_8_POLY << (bit - 12);
    }
  }
  return (((data8 & 0xff) << 12) | (reg & 0xfff)) >>> 0;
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

// Hamming(15,11) syndrome -> bit index to flip (0..14), or -1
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

  // 13x15 matrix stored at mat[1..195] (mat[0] = R3 = 0)
  const mat = new Uint8Array(196);
  // Row 0: R2, R1, R0 = 0, followed by info96[0..7]
  for (let i = 0; i < 8; i++) mat[4 + i] = info96[i];
  // Rows 1..8: 11 info bits each
  let src = 8;
  for (let r = 1; r < 9; r++) {
    const base = 1 + r * 15;
    for (let c = 0; c < 11; c++) mat[base + c] = info96[src++];
  }

  // Row Hamming(15,11) parities for rows 0..8
  for (let r = 0; r < 9; r++) {
    const base = 1 + r * 15;
    const d = (i: number) => mat[base + i];
    mat[base + 11] = d(0) ^ d(1) ^ d(2) ^ d(3) ^ d(5) ^ d(7) ^ d(8);
    mat[base + 12] = d(1) ^ d(2) ^ d(3) ^ d(4) ^ d(6) ^ d(8) ^ d(9);
    mat[base + 13] = d(2) ^ d(3) ^ d(4) ^ d(5) ^ d(7) ^ d(9) ^ d(10);
    mat[base + 14] = d(0) ^ d(1) ^ d(2) ^ d(4) ^ d(6) ^ d(7) ^ d(10);
  }

  // Column Hamming(13,9) parities for cols 0..14 (shortened Hamming(15,11))
  for (let c = 0; c < 15; c++) {
    const col = (r: number) => mat[1 + r * 15 + c];
    mat[1 + 9 * 15 + c] = col(0) ^ col(1) ^ col(3) ^ col(5) ^ col(6);
    mat[1 + 10 * 15 + c] = col(0) ^ col(1) ^ col(2) ^ col(4) ^ col(6) ^ col(7);
    mat[1 + 11 * 15 + c] = col(0) ^ col(1) ^ col(2) ^ col(3) ^ col(5) ^ col(7) ^ col(8);
    mat[1 + 12 * 15 + c] = col(0) ^ col(2) ^ col(4) ^ col(5) ^ col(8);
  }

  // Interleave: tx[(i * 181) % 196] = mat[i]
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
  // 3 iterations of row Hamming(15,11) + column Hamming(13,9) error correction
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

  // Count remaining row syndrome failures as quality metric
  let uncorrectedErrors = 0;
  for (let r = 0; r < 9; r++) {
    if (hamming15_11Syndrome(mat, 1 + r * 15) !== 0) uncorrectedErrors++;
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
// 4. CRC-CCITT (16-bit) & Embedded LC helpers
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
  return (crc ^ mask16) & 0xffff;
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
  0x19: 'Aloha / Site Beacon',
  0x1c: 'Random Access',
  0x24: 'Radio Check / Service',
  0x26: 'Negative Acknowledge',
  0x27: 'Acknowledge Response',
  0x28: 'Broadcast Announce',
  0x29: 'Clear / Channel Release',
  0x2a: 'Protect / Channel Grant',
  0x38: 'BS Outbound Activation',
  0x3d: 'Preamble',
};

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
  // Deinterleave 8x16 column-wise (ETSI TS 102 361-1 B.2.1)
  const grid = new Uint8Array(128);
  for (let i = 0; i < 128; i++) {
    const r = i & 7;
    const c = i >>> 3;
    grid[r * 16 + c] = bits128[i] & 1;
  }

  // Count column even-parity errors across rows 0..7
  let parityErrors = 0;
  for (let c = 0; c < 16; c++) {
    let p = 0;
    for (let r = 0; r < 8; r++) p ^= grid[r * 16 + c];
    if (p !== 0) parityErrors++;
  }

  // Extract 72 LC bits (rows 0..1: 11 bits each = 22; rows 2..6: 10 bits each = 50)
  // + 5-bit modulo-31 checksum in rows 2..6 col 10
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

/** Extracts Timeslot (1 or 2) from 12-dibit (24-bit) CACH TACT field if present. */
function decodeCachTimeslot(cachDibits: Uint8Array | null): 1 | 2 | null {
  if (!cachDibits || cachDibits.length < 12) return null;
  const bits = new Uint8Array(24);
  for (let i = 0; i < 12; i++) {
    bits[i * 2] = (cachDibits[i] >>> 1) & 1;
    bits[i * 2 + 1] = cachDibits[i] & 1;
  }
  // ETSI TS 102 361-1 Table 7.1: TC bit sits at bit index 1 (0 = TS1, 1 = TS2)
  // Verify Hamming(7,4) on TACT bits [0, 1, 2, 4, 8, 14, 19]
  const at = bits[0];
  const tc = bits[1];
  const ls1 = bits[2];
  const ls0 = bits[4];
  const h2 = bits[8];
  const h1 = bits[14];
  const h0 = bits[19];
  const s0 = at ^ tc ^ ls1 ^ h2;
  const s1 = tc ^ ls1 ^ ls0 ^ h1;
  const s2 = at ^ tc ^ ls0 ^ h0;
  if (s0 === 0 && s1 === 0 && s2 === 0) {
    return tc === 0 ? 1 : 2;
  }
  return null;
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
  // 0..97: payload[0..97]
  for (let i = 0; i < 98; i++) bits264[i] = payload196[i];
  // 98..107: slotType[0..9]
  for (let i = 0; i < 10; i++) bits264[98 + i] = (stWord20 >>> (19 - i)) & 1;
  // 108..155: 48-bit sync
  for (let i = 0; i < 24; i++) bits264[108 + i] = (syncHi >>> (23 - i)) & 1;
  for (let i = 0; i < 24; i++) bits264[132 + i] = (syncLo >>> (23 - i)) & 1;
  // 156..165: slotType[10..19]
  for (let i = 0; i < 10; i++) bits264[156 + i] = (stWord20 >>> (9 - i)) & 1;
  // 166..263: payload[98..195]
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
  fragsMask: number; // bit 0=B, bit 1=C, bit 2=D, bit 3=E
  colorCode: number;
  piEncrypted: boolean;
}

/**
 * Stateful ETSI TS 102 361 DMR session tracker:
 *  - Assembles Voice Superframe Embedded LC across bursts B..E
 *  - Decodes Data/Control bursts (Voice LC Header, Terminator, CSBK, Data Header, Idle)
 *  - Maintains live Timeslot 1 & Timeslot 2 call state for the UI
 *  - Emits clean, deduplicated `DecodedPacket` events for the Packet Console
 */
export class DmrSessionTracker {
  private burstCounter = 0;
  private framesDecoded = 0;
  private lastColorCode: number | null = null;
  private lastFreqHz = 0;
  private lastSnrDb = 0;
  private lastSyncKind: DmrSyncKind | null = null;
  private lastSeenMs = 0;

  private slots: Record<1 | 2, DmrCallSummary | null> = { 1: null, 2: null };
  private embAcc: Record<1 | 2, EmbAccumulator> = {
    1: { bits: new Uint8Array(128), fragsMask: 0, colorCode: 0, piEncrypted: false },
    2: { bits: new Uint8Array(128), fragsMask: 0, colorCode: 0, piEncrypted: false },
  };
  private lastVoicePacketKey: Record<1 | 2, string> = { 1: '', 2: '' };
  private lastVoicePacketMs: Record<1 | 2, number> = { 1: 0, 2: 0 };

  reset(): void {
    this.burstCounter = 0;
    this.framesDecoded = 0;
    this.lastColorCode = null;
    this.lastFreqHz = 0;
    this.lastSnrDb = 0;
    this.lastSyncKind = null;
    this.lastSeenMs = 0;
    this.slots = { 1: null, 2: null };
    this.embAcc = {
      1: { bits: new Uint8Array(128), fragsMask: 0, colorCode: 0, piEncrypted: false },
      2: { bits: new Uint8Array(128), fragsMask: 0, colorCode: 0, piEncrypted: false },
    };
    this.lastVoicePacketKey = { 1: '', 2: '' };
    this.lastVoicePacketMs = { 1: 0, 2: 0 };
  }

  getLiveState(): DmrLiveState {
    return {
      active: this.lastSeenMs > 0 && Date.now() - this.lastSeenMs < 4_000,
      freqHz: this.lastFreqHz,
      snrDb: this.lastSnrDb,
      colorCode: this.lastColorCode,
      syncKind: this.lastSyncKind,
      framesDecoded: this.framesDecoded,
      slot1: this.slots[1] ? { ...this.slots[1] } : null,
      slot2: this.slots[2] ? { ...this.slots[2] } : null,
    };
  }

  processBurst(burst: DmrRawBurst): DecodedPacket | null {
    this.burstCounter++;
    this.lastFreqHz = burst.freqHz;
    this.lastSnrDb = burst.snrDb;
    this.lastSyncKind = burst.syncKind;
    this.lastSeenMs = burst.timestampMs;

    const slot: 1 | 2 = burst.fixedSlot ?? decodeCachTimeslot(burst.cachDibits) ?? 1;

    // 1. Voice Superframe Burst A (Voice Sync) -> start fresh EMB LC accumulator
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
          encrypted: false,
          active: true,
          lastSeenMs: burst.timestampMs,
        };
      }
      return null;
    }

    // 2. Voice Superframe Bursts B..F (Embedded Signalling + Embedded LC)
    if (burst.voiceBurstIndex >= 1 && burst.voiceBurstIndex <= 5) {
      // Middle 24 dibits sit at dibits[54..77]:
      //   dibits[54..57] = EMB[0..7], dibits[58..73] = Embedded LC (32 bits), dibits[74..77] = EMB[8..15]
      let emb16 = 0;
      for (let k = 0; k < 4; k++) emb16 = (emb16 << 2) | (burst.dibits[54 + k] & 3);
      for (let k = 0; k < 4; k++) emb16 = (emb16 << 2) | (burst.dibits[74 + k] & 3);

      const qr = decodeQr16_7(emb16);
      if (!qr.valid) return null;

      this.framesDecoded++;
      const cc = (qr.data7 >>> 3) & 0xf;
      const piEnc = ((qr.data7 >>> 2) & 1) === 1;
      const lcss = qr.data7 & 0x3;
      this.lastColorCode = cc;

      const acc = this.embAcc[slot];
      acc.colorCode = cc;
      acc.piEncrypted = piEnc;

      // Map burstIndex 1..4 (B,C,D,E) -> 32-bit fragment slot 0..3
      if (burst.voiceBurstIndex >= 1 && burst.voiceBurstIndex <= 4 && lcss !== 0) {
        const fragIdx = burst.voiceBurstIndex - 1;
        const bitOff = fragIdx * 32;
        for (let k = 0; k < 16; k++) {
          const d = burst.dibits[58 + k] & 3;
          acc.bits[bitOff + k * 2] = (d >>> 1) & 1;
          acc.bits[bitOff + k * 2 + 1] = d & 1;
        }
        acc.fragsMask |= 1 << fragIdx;

        // When all 4 fragments (B, C, D, E) have arrived, decode the 72-bit Embedded LC!
        if (acc.fragsMask === 0b1111) {
          acc.fragsMask = 0;
          const res = decodeEmbeddedLc128(acc.bits);
          if (res.checksumOk && res.parityErrors <= 2) {
            return this.handleVoiceLc(burst, slot, cc, res.lc, piEnc, res.bytes9, 'Voice');
          }
        }
      }
      return null;
    }

    // 3. Data / Control Burst (BS Data, MS Data, Direct Data, TDMA1/2 Data)
    const bits264 = new Uint8Array(264);
    for (let k = 0; k < 132; k++) {
      const d = burst.dibits[k] & 3;
      bits264[k * 2] = (d >>> 1) & 1;
      bits264[k * 2 + 1] = d & 1;
    }

    // Slot Type (20 bits = bits 98..107 + 156..165)
    let st20 = 0;
    for (let i = 0; i < 10; i++) st20 = (st20 << 1) | bits264[98 + i];
    for (let i = 0; i < 10; i++) st20 = (st20 << 1) | bits264[156 + i];

    const golay = decodeGolay20_8(st20);
    if (!golay.valid) return null;

    this.framesDecoded++;
    const cc = (golay.data8 >>> 4) & 0xf;
    const dt = golay.data8 & 0xf;
    const dtName: DmrDataTypeName = DATA_TYPE_NAMES[dt] ?? 'Reserved';
    this.lastColorCode = cc;

    // Ignore Idle filler bursts so the Packet Console stays uncluttered
    if (dt === 9) {
      return null;
    }

    // Decode 196-bit BPTC payload (bits 0..97 + 166..263)
    const rx196 = new Uint8Array(196);
    for (let i = 0; i < 98; i++) rx196[i] = bits264[i];
    for (let i = 0; i < 98; i++) rx196[98 + i] = bits264[166 + i];

    const bptc = decodeBptc196_96(rx196);
    if (bptc.uncorrectedErrors > 3) return null;

    // Voice LC Header (dt = 1) or Terminator with LC (dt = 2)
    if (dt === 1 || dt === 2) {
      const lc = parseFullLc(bptc.bytes.subarray(0, 9));
      const stage = dt === 1 ? 'Voice Header' : 'Terminator';
      return this.handleVoiceLc(burst, slot, cc, lc, lc.encrypted, bptc.bytes, stage);
    }

    // CSBK (dt = 3)
    if (dt === 3) {
      const rxCrc = (bptc.bytes[10] << 8) | bptc.bytes[11];
      const calcCrc = computeDmrCrcCcitt(bptc.bytes, 10, 0xa5a5);
      const crcOk = rxCrc === calcCrc;
      const opcode = bptc.bytes[0] & 0x3f;
      const opName = CSBK_OPCODES[opcode] ?? `CSBK 0x${opcode.toString(16).toUpperCase().padStart(2, '0')}`;
      const dstId = (bptc.bytes[4] << 16) | (bptc.bytes[5] << 8) | bptc.bytes[6];
      const srcId = (bptc.bytes[7] << 16) | (bptc.bytes[8] << 8) | bptc.bytes[9];

      this.slots[slot] = {
        timeslot: slot,
        colorCode: cc,
        sourceType: syncKindLabel(burst.syncKind),
        callType: opName,
        srcId,
        dstId,
        encrypted: false,
        active: false,
        lastSeenMs: burst.timestampMs,
      };

      return {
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
        sourceLabel: `${srcId} → ${dstId}`,
        summary: `TS${slot} CC${cc} ${opName} · ${srcId} → ${dstId}`,
        details: {
          Mode: syncKindLabel(burst.syncKind),
          Slot: `TS${slot}`,
          'Color Code': cc,
          Type: dtName,
          Opcode: opName,
          'Src ID': srcId,
          'Dst ID': dstId,
          CRC: crcOk ? 'OK' : 'FAIL',
        },
      };
    }

    // Data Header (dt = 6: SMS / IP / GPS / UDT)
    if (dt === 6) {
      const rxCrc = (bptc.bytes[10] << 8) | bptc.bytes[11];
      const calcCrc = computeDmrCrcCcitt(bptc.bytes, 10, 0xcccc);
      const crcOk = rxCrc === calcCrc;
      const groupFlag = ((bptc.bytes[0] >>> 7) & 1) === 1;
      const sap = (bptc.bytes[1] >>> 4) & 0xf;
      const sapName = DATA_SAP_NAMES[sap] ?? `SAP ${sap}`;
      const dstId = (bptc.bytes[2] << 16) | (bptc.bytes[3] << 8) | bptc.bytes[4];
      const srcId = (bptc.bytes[5] << 16) | (bptc.bytes[6] << 8) | bptc.bytes[7];
      const blocksToFollow = bptc.bytes[8] & 0x7f;

      this.slots[slot] = {
        timeslot: slot,
        colorCode: cc,
        sourceType: syncKindLabel(burst.syncKind),
        callType: `Data (${sapName})`,
        srcId,
        dstId,
        encrypted: false,
        active: false,
        lastSeenMs: burst.timestampMs,
      };

      return {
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
      };
    }

    // PI Header (dt = 0: Encryption algorithm / Key ID)
    if (dt === 0) {
      const algId = bptc.bytes[0] & 0x07;
      const keyId = bptc.bytes[2];
      const dstId = (bptc.bytes[7] << 16) | (bptc.bytes[8] << 8) | bptc.bytes[9];
      return {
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
      };
    }

    return null;
  }

  private handleVoiceLc(
    burst: DmrRawBurst,
    slot: 1 | 2,
    cc: number,
    lc: ParsedFullLc,
    piEncrypted: boolean,
    rawBytes: Uint8Array,
    stage: 'Voice Header' | 'Voice' | 'Terminator',
  ): DecodedPacket | null {
    const encrypted = lc.encrypted || piEncrypted;
    const isActive = stage !== 'Terminator';
    const srcType = syncKindLabel(burst.syncKind);

    this.slots[slot] = {
      timeslot: slot,
      colorCode: cc,
      sourceType: srcType,
      callType: lc.callLabel,
      srcId: lc.srcId,
      dstId: lc.dstId,
      encrypted,
      active: isActive,
      lastSeenMs: burst.timestampMs,
    };

    // Deduplicate identical repeated Embedded LC frames within 2.5 seconds so a 5-second
    // voice call doesn't flood the console (always emit Voice Header & Terminator immediately)
    const dedupKey = `${stage}|${cc}|${lc.flco}|${lc.srcId}|${lc.dstId}|${encrypted}`;
    if (
      stage === 'Voice' &&
      this.lastVoicePacketKey[slot] === dedupKey &&
      burst.timestampMs - this.lastVoicePacketMs[slot] < 2_500
    ) {
      return null;
    }
    this.lastVoicePacketKey[slot] = dedupKey;
    this.lastVoicePacketMs[slot] = burst.timestampMs;

    const dstTag = lc.callKind === 'group' ? `TG ${lc.dstId}` : `ID ${lc.dstId}`;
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
        [lc.callKind === 'group' ? 'Talkgroup' : 'Dst Radio']: lc.dstId,
        Privacy: encrypted ? 'Encrypted' : 'Clear',
      },
    };
  }
}
