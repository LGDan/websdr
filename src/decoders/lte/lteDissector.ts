import { lookupGsmOperator } from '../gsm/gsmDissector';
import type {
  DecodedPacket,
  LteCellInfo,
  LteLiveState,
  LteRawDetection,
} from '../types';

/**
 * 4G LTE & NB-IoT Broadcast Dissector (3GPP TS 36.211 / TS 36.212 / TS 36.331).
 *
 * Implements:
 *  - Global LTE EARFCN / Band lookup (Bands 1, 3, 5, 7, 8, 12, 13, 18, 19, 20, 28, 71)
 *  - LTE Gold PRBS generator (c_init = PCI) for PBCH & NPBCH descrambling
 *  - 3GPP TS 36.212 §5.1.4.2 Sub-block Interleaver & Rate Matching (LTE D=40 & NB-IoT D=50)
 *  - Tail-Biting Rate-1/3 K=7 Viterbi Decoder (G0=0133, G1=0171, G2=0165)
 *  - 16-bit CRC-CCITT (0x11021) with Tx Antenna Port masks (1T: 0x0000, 2T: 0xFFFF, 4T: 0x5555)
 *  - 24-bit LTE MIB parser & 34-bit NB-IoT MIB-NB parser
 *  - LteSessionTracker for live UI state + Packet Console integration
 */

// ─── Global LTE EARFCN & Band Table ───────────────────────────────────────────

interface LteBandDef {
  band: number;
  name: string;
  fDlLowMhz: number;
  nOffsDl: number;
  nDlMin: number;
  nDlMax: number;
}

const LTE_BANDS: LteBandDef[] = [
  { band: 71, name: 'B71 (600 MHz US/CA)', fDlLowMhz: 617.0, nOffsDl: 68586, nDlMin: 68586, nDlMax: 68935 },
  { band: 12, name: 'B12 (700 MHz US/CA)', fDlLowMhz: 729.0, nOffsDl: 5010, nDlMin: 5010, nDlMax: 5179 },
  { band: 13, name: 'B13 (700 MHz US/CA)', fDlLowMhz: 746.0, nOffsDl: 5180, nDlMin: 5180, nDlMax: 5279 },
  { band: 20, name: 'B20 (800 MHz EU)', fDlLowMhz: 791.0, nOffsDl: 6150, nDlMin: 6150, nDlMax: 6449 },
  { band: 28, name: 'B28 (700 MHz APT)', fDlLowMhz: 758.0, nOffsDl: 9210, nDlMin: 9210, nDlMax: 9659 },
  { band: 18, name: 'B18 (850 MHz JP)', fDlLowMhz: 860.0, nOffsDl: 5850, nDlMin: 5850, nDlMax: 5999 },
  { band: 5, name: 'B5 (850 MHz)', fDlLowMhz: 869.0, nOffsDl: 2400, nDlMin: 2400, nDlMax: 2649 },
  { band: 19, name: 'B19 (850 MHz JP)', fDlLowMhz: 875.0, nOffsDl: 6000, nDlMin: 6000, nDlMax: 6149 },
  { band: 8, name: 'B8 (900 MHz)', fDlLowMhz: 925.0, nOffsDl: 3450, nDlMin: 3450, nDlMax: 3799 },
  { band: 3, name: 'B3 (1800 MHz)', fDlLowMhz: 1805.0, nOffsDl: 1200, nDlMin: 1200, nDlMax: 1949 },
  { band: 1, name: 'B1 (2100 MHz)', fDlLowMhz: 2110.0, nOffsDl: 0, nDlMin: 0, nDlMax: 599 },
  { band: 7, name: 'B7 (2600 MHz)', fDlLowMhz: 2620.0, nOffsDl: 2750, nDlMin: 2750, nDlMax: 3449 },
];

export function freqHzToLteEarfcn(freqHz: number): {
  earfcn: number;
  band: number;
  bandName: string;
} | null {
  const mhz = freqHz / 1e6;
  for (const b of LTE_BANDS) {
    const fMax = b.fDlLowMhz + 0.1 * (b.nDlMax - b.nOffsDl);
    if (mhz >= b.fDlLowMhz - 0.05 && mhz <= fMax + 0.05) {
      const earfcn = Math.round((mhz - b.fDlLowMhz) * 10) + b.nOffsDl;
      if (earfcn >= b.nDlMin && earfcn <= b.nDlMax) {
        return { earfcn, band: b.band, bandName: b.name };
      }
    }
  }
  return null;
}

// ─── 3GPP TS 36.211 §7.2 Gold Pseudo-Random Sequence Generator ────────────────

export function generateLteGoldSeq(cInit: number, length: number): Uint8Array {
  const Nc = 1600;
  const total = Nc + length;
  const x1 = new Uint8Array(total);
  const x2 = new Uint8Array(total);

  x1[0] = 1;
  for (let i = 0; i < 31; i++) {
    x2[i] = (cInit >>> i) & 1;
  }

  for (let n = 0; n < total - 31; n++) {
    x1[n + 31] = (x1[n + 3] + x1[n]) & 1;
    x2[n + 31] = (x2[n + 3] + x2[n + 2] + x2[n + 1] + x2[n]) & 1;
  }

  const c = new Uint8Array(length);
  for (let n = 0; n < length; n++) {
    c[n] = (x1[n + Nc] + x2[n + Nc]) & 1;
  }
  return c;
}

// ─── 3GPP TS 36.212 §5.1.1 CRC-16-CCITT (g(D) = D^16 + D^12 + D^5 + 1) ───────

export function computeLteCrc16Bits(bits: Uint8Array, len: number): number {
  let crc = 0;
  for (let i = 0; i < len; i++) {
    const bit = bits[i] & 1;
    const msb = (crc >> 15) & 1;
    crc = (crc << 1) & 0xffff;
    if (bit ^ msb) {
      crc ^= 0x1021;
    }
  }
  return crc & 0xffff;
}

export function computeLteCrc16(bits24: Uint8Array): number {
  return computeLteCrc16Bits(bits24, 24);
}

/** 3GPP TS 36.212 §5.1.1 CRC24A (g(D) = D^24 + D^23 + D^18 + D^17 + D^14 + D^11 + D^10 + D^7 + D^6 + D^5 + D^4 + D^3 + D + 1). */
export function computeLteCrc24ABits(bits: Uint8Array, len: number): number {
  let crc = 0;
  for (let i = 0; i < len; i++) {
    const bit = bits[i] & 1;
    const msb = (crc >>> 23) & 1;
    crc = ((crc << 1) & 0xffffff) >>> 0;
    if (bit ^ msb) {
      crc = (crc ^ 0x864cfb) >>> 0;
    }
  }
  return crc & 0xffffff;
}

const LTE_PORT_CRC_MASKS: ReadonlyArray<{ ports: 1 | 2 | 4; mask: number }> = [
  { ports: 1, mask: 0x0000 },
  { ports: 2, mask: 0xffff },
  { ports: 4, mask: 0x5555 },
];

const NBIOT_PORT_CRC_MASKS: ReadonlyArray<{ ports: 1 | 2; mask: number }> = [
  { ports: 1, mask: 0x0000 },
  { ports: 2, mask: 0xffff },
];

// ─── 3GPP TS 36.212 §5.1.3.1 Rate-1/3 K=7 Tail-Biting Convolutional Codec ─────
// G0 = 0133 (0x5B), G1 = 0171 (0x79), G2 = 0165 (0x75)

const TB_STATES = 64;
const TB_OUT0 = new Uint8Array(TB_STATES * 2);
const TB_OUT1 = new Uint8Array(TB_STATES * 2);
const TB_OUT2 = new Uint8Array(TB_STATES * 2);
const TB_NEXT = new Uint8Array(TB_STATES * 2);

function popcountParity(v: number): number {
  let x = v;
  let c = 0;
  while (x) {
    c ^= x & 1;
    x >>= 1;
  }
  return c;
}

for (let st = 0; st < TB_STATES; st++) {
  for (let bit = 0; bit < 2; bit++) {
    const reg = (bit << 6) | st;
    const idx = (st << 1) | bit;
    TB_OUT0[idx] = popcountParity(reg & 0x5b);
    TB_OUT1[idx] = popcountParity(reg & 0x79);
    TB_OUT2[idx] = popcountParity(reg & 0x75);
    TB_NEXT[idx] = ((bit << 5) | (st >> 1)) & 0x3f;
  }
}

/** Tail-biting convolutional encoder for an N-bit block (40 for LTE PBCH, 50 for NB-IoT NPBCH). */
export function encodeLteTailBitingConv(bits: Uint8Array): [Uint8Array, Uint8Array, Uint8Array] {
  const n = bits.length;
  let st = 0;
  for (let i = 0; i < 6; i++) {
    st |= (bits[n - 1 - i] & 1) << (5 - i);
  }
  const d0 = new Uint8Array(n);
  const d1 = new Uint8Array(n);
  const d2 = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const idx = (st << 1) | (bits[i] & 1);
    d0[i] = TB_OUT0[idx];
    d1[i] = TB_OUT1[idx];
    d2[i] = TB_OUT2[idx];
    st = TB_NEXT[idx];
  }
  return [d0, d1, d2];
}

// ─── 3GPP TS 36.212 §5.1.4.2.1 Sub-Block Interleaver ─────────────────────────

const SUBBLOCK_COL_PERM = [
  1, 17, 9, 25, 5, 21, 13, 29, 3, 19, 11, 27, 7, 23, 15, 31,
  0, 16, 8, 24, 4, 20, 12, 28, 2, 18, 10, 26, 6, 22, 14, 30,
];

function buildSubblockInterleaveMap(D: number): Uint16Array {
  const C = 32;
  const R = Math.ceil(D / C);
  const ND = R * C - D;
  const mat = new Int16Array(R * C).fill(-1);
  for (let i = 0; i < D; i++) mat[ND + i] = i;
  const outIdx: number[] = [];
  for (let j = 0; j < C; j++) {
    const col = SUBBLOCK_COL_PERM[j];
    for (let r = 0; r < R; r++) {
      const src = mat[r * C + col];
      if (src >= 0) outIdx.push(src);
    }
  }
  return new Uint16Array(outIdx);
}

const SUBBLOCK_MAP_CACHE = new Map<number, Uint16Array>();
function getSubblockMap(D: number): Uint16Array {
  let m = SUBBLOCK_MAP_CACHE.get(D);
  if (!m) {
    m = buildSubblockInterleaveMap(D);
    SUBBLOCK_MAP_CACHE.set(D, m);
  }
  return m;
}

const PBCH_SUBBLOCK_MAP = getSubblockMap(40);
const NPBCH_SUBBLOCK_MAP = getSubblockMap(50);

/**
 * Wrap-around (3-pass) Tail-Biting Viterbi Decoder for 3 × N soft bits (N = 40 or 50).
 * Soft-bit convention: negative => bit 0, positive => bit 1.
 */
function decodeLteTbViterbiN<TPort extends number>(
  s0: Float32Array,
  s1: Float32Array,
  s2: Float32Array,
  N: number,
  portMasks: ReadonlyArray<{ ports: TPort; mask: number }>,
): { payloadBits: Uint8Array; txPorts: TPort } | null {
  const payloadLen = N - 16;
  const PASSES = 3;
  const totalSteps = N * PASSES;

  let prev = new Float32Array(TB_STATES).fill(0);
  let next = new Float32Array(TB_STATES);
  const prevStateTbl = new Uint8Array(totalSteps * TB_STATES);
  const prevBitTbl = new Uint8Array(totalSteps * TB_STATES);

  for (let step = 0; step < totalSteps; step++) {
    const t = step % N;
    const y0 = s0[t];
    const y1 = s1[t];
    const y2 = s2[t];
    next.fill(1e12);
    const rowOff = step * TB_STATES;

    for (let st = 0; st < TB_STATES; st++) {
      const pm = prev[st];
      for (let bit = 0; bit < 2; bit++) {
        const idx = (st << 1) | bit;
        const e0 = TB_OUT0[idx] ? 1 : -1;
        const e1 = TB_OUT1[idx] ? 1 : -1;
        const e2 = TB_OUT2[idx] ? 1 : -1;
        const bm = -(y0 * e0 + y1 * e1 + y2 * e2);
        const cand = pm + bm;
        const ns = TB_NEXT[idx];
        if (cand < next[ns]) {
          next[ns] = cand;
          prevStateTbl[rowOff + ns] = st;
          prevBitTbl[rowOff + ns] = bit;
        }
      }
    }

    const tmp = prev;
    prev = next;
    next = tmp;
  }

  const order = Array.from({ length: TB_STATES }, (_, i) => i).sort((a, b) => prev[a] - prev[b]);
  const bitsN = new Uint8Array(N);

  for (let cIdx = 0; cIdx < 8; cIdx++) {
    let st = order[cIdx];
    for (let step = totalSteps - 1; step >= totalSteps - N; step--) {
      const rowOff = step * TB_STATES;
      bitsN[step - (totalSteps - N)] = prevBitTbl[rowOff + st];
      st = prevStateTbl[rowOff + st];
    }
    const computedCrc = computeLteCrc16Bits(bitsN, payloadLen);
    let rxCrc = 0;
    for (let k = 0; k < 16; k++) rxCrc = (rxCrc << 1) | (bitsN[payloadLen + k] & 1);
    const diff = computedCrc ^ rxCrc;
    for (const entry of portMasks) {
      if (diff === entry.mask) {
        return { payloadBits: bitsN.slice(0, payloadLen), txPorts: entry.ports };
      }
    }
  }
  return null;
}

// ─── Standard 4G LTE PBCH / MIB Codec ─────────────────────────────────────────

export interface DecodedLteMib {
  dlBandwidthMhz: 1.4 | 3 | 5 | 10 | 15 | 20;
  dlPrbs: 6 | 15 | 25 | 50 | 75 | 100;
  phichDuration: 'Normal' | 'Extended';
  phichNg: '1/6' | '1/2' | '1' | '2';
  sfn: number;
  txPorts: 1 | 2 | 4;
  pbchPhaseMod4: 0 | 1 | 2 | 3;
  rawHex: string;
}

const MIB_BW_TABLE: ReadonlyArray<{ mhz: 1.4 | 3 | 5 | 10 | 15 | 20; prbs: 6 | 15 | 25 | 50 | 75 | 100 }> = [
  { mhz: 1.4, prbs: 6 },
  { mhz: 3, prbs: 15 },
  { mhz: 5, prbs: 25 },
  { mhz: 10, prbs: 50 },
  { mhz: 15, prbs: 75 },
  { mhz: 20, prbs: 100 },
];

const PHICH_NG_TABLE: ReadonlyArray<'1/6' | '1/2' | '1' | '2'> = ['1/6', '1/2', '1', '2'];

export function buildLteMib24Bits(opts: {
  dlBandwidthMhz: 1.4 | 3 | 5 | 10 | 15 | 20;
  phichDuration?: 'Normal' | 'Extended';
  phichNg?: '1/6' | '1/2' | '1' | '2';
  sfn: number;
}): Uint8Array {
  const bwIdx = Math.max(
    0,
    MIB_BW_TABLE.findIndex((b) => b.mhz === opts.dlBandwidthMhz),
  );
  const phichDur = opts.phichDuration === 'Extended' ? 1 : 0;
  const ngIdx = Math.max(0, PHICH_NG_TABLE.indexOf(opts.phichNg ?? '1'));
  const sfnMsb8 = (opts.sfn >> 2) & 0xff;

  const bits = new Uint8Array(24);
  bits[0] = (bwIdx >> 2) & 1;
  bits[1] = (bwIdx >> 1) & 1;
  bits[2] = bwIdx & 1;
  bits[3] = phichDur;
  bits[4] = (ngIdx >> 1) & 1;
  bits[5] = ngIdx & 1;
  for (let i = 0; i < 8; i++) {
    bits[6 + i] = (sfnMsb8 >> (7 - i)) & 1;
  }
  return bits;
}

export function encodeLtePbch(mib24: Uint8Array, pci: number, txPorts: 1 | 2 | 4): Uint8Array {
  const crc = computeLteCrc16Bits(mib24, 24);
  const mask = txPorts === 1 ? 0x0000 : txPorts === 2 ? 0xffff : 0x5555;
  const maskedCrc = crc ^ mask;

  const bits40 = new Uint8Array(40);
  bits40.set(mib24.subarray(0, 24), 0);
  for (let k = 0; k < 16; k++) bits40[24 + k] = (maskedCrc >> (15 - k)) & 1;

  const [d0, d1, d2] = encodeLteTailBitingConv(bits40);
  const w120 = new Uint8Array(120);
  for (let i = 0; i < 40; i++) {
    const src = PBCH_SUBBLOCK_MAP[i];
    w120[i] = d0[src];
    w120[40 + i] = d1[src];
    w120[80 + i] = d2[src];
  }

  const gold = generateLteGoldSeq(pci, 1920);
  const out = new Uint8Array(1920);
  for (let i = 0; i < 1920; i++) out[i] = w120[i % 120] ^ gold[i];
  return out;
}

export function decodeLtePbchFrame(soft480: Int8Array | Float32Array, pci: number): DecodedLteMib | null {
  if (soft480.length < 480) return null;
  const gold1920 = generateLteGoldSeq(pci, 1920);
  const s0 = new Float32Array(40);
  const s1 = new Float32Array(40);
  const s2 = new Float32Array(40);
  const acc120 = new Float32Array(120);

  for (let phase = 0; phase < 4; phase++) {
    const gOff = phase * 480;
    acc120.fill(0);
    for (let i = 0; i < 480; i++) {
      acc120[i % 120] += gold1920[gOff + i] ? -soft480[i] : soft480[i];
    }

    for (let i = 0; i < 40; i++) {
      const dst = PBCH_SUBBLOCK_MAP[i];
      s0[dst] = acc120[i];
      s1[dst] = acc120[40 + i];
      s2[dst] = acc120[80 + i];
    }

    const res = decodeLteTbViterbiN(s0, s1, s2, 40, LTE_PORT_CRC_MASKS);
    if (!res) continue;

    const b = res.payloadBits;
    const bwIdx = (b[0] << 2) | (b[1] << 1) | b[2];
    if (bwIdx >= MIB_BW_TABLE.length) continue;
    let spareNonZero = 0;
    for (let k = 14; k < 24; k++) spareNonZero += b[k];
    if (spareNonZero > 0) continue;

    const bwEntry = MIB_BW_TABLE[bwIdx];
    const phichDuration = b[3] ? 'Extended' : 'Normal';
    const phichNg = PHICH_NG_TABLE[(b[4] << 1) | b[5]];
    let sfnMsb8 = 0;
    for (let k = 0; k < 8; k++) sfnMsb8 = (sfnMsb8 << 1) | b[6 + k];
    const sfn = (sfnMsb8 << 2) | phase;

    let hex = '';
    for (let byteIdx = 0; byteIdx < 3; byteIdx++) {
      let v = 0;
      for (let bit = 0; bit < 8; bit++) v = (v << 1) | b[byteIdx * 8 + bit];
      hex += v.toString(16).padStart(2, '0').toUpperCase();
    }

    return {
      dlBandwidthMhz: bwEntry.mhz,
      dlPrbs: bwEntry.prbs,
      phichDuration,
      phichNg,
      sfn,
      txPorts: res.txPorts,
      pbchPhaseMod4: phase as 0 | 1 | 2 | 3,
      rawHex: hex,
    };
  }
  return null;
}

// ─── 4G NB-IoT NPBCH / MIB-NB Codec (3GPP TS 36.212 §6.4.1 & TS 36.331) ──────

export type NbIotOperationMode = 'inband_same_pci' | 'inband_diff_pci' | 'guardband' | 'standalone';

export interface DecodedNbIotMib {
  sfnMsb4: number;
  sfnBase: number; // sfnMsb4 * 64 (exact SFN start of the 640 ms TTI)
  hyperSfnLsb2: number;
  schedulingInfoSIB1: number;
  systemInfoValueTag: number;
  abEnabled: boolean;
  operationMode: NbIotOperationMode;
  operationModeLabel: string;
  rasterOffsetKhz: number | null;
  txPorts: 1 | 2;
  ttiStartBlock: number;
  rawHex: string;
}

const NB_RASTER_OFFSETS_KHZ = [-7.5, -2.5, 2.5, 7.5] as const;

/** Builds a 34-bit NB-IoT MIB-NB payload (3GPP TS 36.331 MasterInformationBlock-NB). */
export function buildNbIotMib34Bits(opts: {
  sfnMsb4: number;
  hyperSfnLsb2?: number;
  schedulingInfoSIB1?: number;
  systemInfoValueTag?: number;
  abEnabled?: boolean;
  operationMode?: NbIotOperationMode;
  rasterOffsetKhz?: -7.5 | -2.5 | 2.5 | 7.5;
}): Uint8Array {
  const b = new Uint8Array(34);
  const sfnMsb = opts.sfnMsb4 & 0x0f;
  const hsfn = (opts.hyperSfnLsb2 ?? 0) & 0x03;
  const sib1 = (opts.schedulingInfoSIB1 ?? 5) & 0x0f;
  const siTag = (opts.systemInfoValueTag ?? 1) & 0x1f;
  const ab = opts.abEnabled ? 1 : 0;

  for (let i = 0; i < 4; i++) b[i] = (sfnMsb >> (3 - i)) & 1;
  for (let i = 0; i < 2; i++) b[4 + i] = (hsfn >> (1 - i)) & 1;
  for (let i = 0; i < 4; i++) b[6 + i] = (sib1 >> (3 - i)) & 1;
  for (let i = 0; i < 5; i++) b[10 + i] = (siTag >> (4 - i)) & 1;
  b[15] = ab;

  const mode = opts.operationMode ?? 'guardband';
  const modeCode =
    mode === 'inband_same_pci' ? 0 : mode === 'inband_diff_pci' ? 1 : mode === 'guardband' ? 2 : 3;
  b[16] = (modeCode >> 1) & 1;
  b[17] = modeCode & 1;

  if (mode === 'guardband') {
    const rIdx = Math.max(
      0,
      NB_RASTER_OFFSETS_KHZ.indexOf(opts.rasterOffsetKhz ?? 2.5),
    );
    b[18] = (rIdx >> 1) & 1;
    b[19] = rIdx & 1;
  }
  // Remaining bits up to 33 are 0 (spare11)
  return b;
}

/** Encodes a 34-bit MIB-NB into 1600 Gold(NCellID)-scrambled NPBCH bits (8 × 200-bit sub-blocks). */
export function encodeNbIotNpbch(mib34: Uint8Array, ncellId: number, txPorts: 1 | 2): Uint8Array {
  const crc = computeLteCrc16Bits(mib34, 34);
  const mask = txPorts === 2 ? 0xffff : 0x0000;
  const maskedCrc = crc ^ mask;

  const bits50 = new Uint8Array(50);
  bits50.set(mib34.subarray(0, 34), 0);
  for (let k = 0; k < 16; k++) bits50[34 + k] = (maskedCrc >> (15 - k)) & 1;

  const [d0, d1, d2] = encodeLteTailBitingConv(bits50);
  const w150 = new Uint8Array(150);
  for (let i = 0; i < 50; i++) {
    const src = NPBCH_SUBBLOCK_MAP[i];
    w150[i] = d0[src];
    w150[50 + i] = d1[src];
    w150[100 + i] = d2[src];
  }

  const gold1600 = generateLteGoldSeq(ncellId, 1600);
  const out = new Uint8Array(1600);
  for (let i = 0; i < 1600; i++) {
    out[i] = w150[i % 150] ^ gold1600[i];
  }
  return out;
}

/**
 * Decodes NB-IoT MIB-NB from >= 8 consecutive 80 ms NPBCH sub-blocks (each 200 soft bits).
 * Tests all available 640 ms TTI start alignments (`0 .. subblocks.length - 8`) with
 * Gold(NCellID) descrambling, Tail-Biting Rate-1/3 K=7 Viterbi, and 1T/2T CRC-16 verification.
 */
export function decodeNbIotNpbch(
  subblocks200: ReadonlyArray<Int8Array | Float32Array>,
  ncellId: number,
): DecodedNbIotMib | null {
  if (subblocks200.length < 8) return null;
  const gold1600 = generateLteGoldSeq(ncellId, 1600);
  const acc150 = new Float32Array(150);
  const s0 = new Float32Array(50);
  const s1 = new Float32Array(50);
  const s2 = new Float32Array(50);

  const maxStarts = Math.min(8, subblocks200.length - 7);
  for (let blkStart = 0; blkStart < maxStarts; blkStart++) {
    acc150.fill(0);
    for (let sb = 0; sb < 8; sb++) {
      const blk = subblocks200[blkStart + sb];
      if (blk.length < 200) continue;
      const base = sb * 200;
      for (let i = 0; i < 200; i++) {
        const gBit = gold1600[base + i];
        acc150[(base + i) % 150] += gBit ? -blk[i] : blk[i];
      }
    }

    for (let i = 0; i < 50; i++) {
      const dst = NPBCH_SUBBLOCK_MAP[i];
      s0[dst] = acc150[i];
      s1[dst] = acc150[50 + i];
      s2[dst] = acc150[100 + i];
    }

    const res = decodeLteTbViterbiN(s0, s1, s2, 50, NBIOT_PORT_CRC_MASKS);
    if (!res) continue;

    const b = res.payloadBits;
    // Verify 11 trailing spare bits are 0 (prevents rare random 16-bit CRC collisions)
    let spareNonZero = 0;
    for (let k = 23; k < 34; k++) spareNonZero += b[k];
    if (spareNonZero > 0) continue;

    const sfnMsb4 = (b[0] << 3) | (b[1] << 2) | (b[2] << 1) | b[3];
    const hyperSfnLsb2 = (b[4] << 1) | b[5];
    const schedulingInfoSIB1 = (b[6] << 3) | (b[7] << 2) | (b[8] << 1) | b[9];
    const systemInfoValueTag = (b[10] << 4) | (b[11] << 3) | (b[12] << 2) | (b[13] << 1) | b[14];
    const abEnabled = b[15] === 1;
    const modeCode = (b[16] << 1) | b[17];

    let operationMode: NbIotOperationMode;
    let operationModeLabel: string;
    let rasterOffsetKhz: number | null = null;
    if (modeCode === 0) {
      operationMode = 'inband_same_pci';
      operationModeLabel = 'In-band (Same PCI)';
    } else if (modeCode === 1) {
      operationMode = 'inband_diff_pci';
      operationModeLabel = 'In-band (Diff PCI)';
    } else if (modeCode === 2) {
      operationMode = 'guardband';
      const rIdx = (b[18] << 1) | b[19];
      rasterOffsetKhz = NB_RASTER_OFFSETS_KHZ[rIdx];
      operationModeLabel = `Guard-band (${rasterOffsetKhz >= 0 ? '+' : ''}${rasterOffsetKhz} kHz)`;
    } else {
      operationMode = 'standalone';
      operationModeLabel = 'Standalone';
    }

    // Format 34 bits as 9-char hex (5 bytes, padded with 6 trailing zero bits)
    let hex = '';
    for (let byteIdx = 0; byteIdx < 5; byteIdx++) {
      let v = 0;
      for (let bit = 0; bit < 8; bit++) {
        const bi = byteIdx * 8 + bit;
        v = (v << 1) | (bi < 34 ? b[bi] : 0);
      }
      hex += v.toString(16).padStart(2, '0').toUpperCase();
    }

    return {
      sfnMsb4,
      sfnBase: sfnMsb4 * 64,
      hyperSfnLsb2,
      schedulingInfoSIB1,
      systemInfoValueTag,
      abEnabled,
      operationMode,
      operationModeLabel,
      rasterOffsetKhz,
      txPorts: res.txPorts,
      ttiStartBlock: blkStart,
      rawHex: hex,
    };
  }
  return null;
}

// ─── 4G NB-IoT NPDSCH / SIB1-NB Codec & ASN.1 uPER Parser (3GPP TS 36.211/212/213/331) ─

/** 3GPP TS 36.213 Table 16.4.1.3-3 (TBS in bits for schedulingInfoSIB1 = 0..11). */
export const NBIOT_SIB1_TBS_TABLE = [
  208, 208, 208, 328, 328, 328, 440, 440, 440, 680, 680, 680,
] as const;

/** 3GPP TS 36.213 Table 16.4.1.3-4 (Repetitions over 256 radio frames for schedulingInfoSIB1 = 0..11). */
export const NBIOT_SIB1_REPS_TABLE = [
  4, 8, 16, 4, 8, 16, 4, 8, 16, 4, 8, 16,
] as const;

export interface DecodedNbIotSib1 {
  hyperSfnMsb: number;
  mcc: number;
  mnc: number;
  operator: string | null;
  country: string | null;
  tac: number;
  cellIdentity: number; // 28-bit E-UTRAN Cell Identity
  enbId: number; // Top 20 bits (physical base station / mast ID)
  sectorId: number; // Bottom 8 bits (sector / cell number)
  cellBarred: boolean;
  intraFreqReselectionAllowed: boolean;
  qRxLevMinDbm: number;
  qQualMinDb: number;
  pMaxDbm: number | null;
  freqBandIndicator: number;
  tbsBits: number;
  repsCombined: number;
  rawHex: string;
}

/** Tail-Biting Rate-1/3 K=7 Viterbi Decoder with 24-bit CRC24A verification (for NB-IoT SIB1-NB). */
function decodeLteTbViterbiCrc24A(
  s0: Float32Array,
  s1: Float32Array,
  s2: Float32Array,
  D: number,
): Uint8Array | null {
  const payloadLen = D - 24;
  if (payloadLen <= 0) return null;
  const PASSES = 3;
  const totalSteps = D * PASSES;

  let prev = new Float32Array(TB_STATES).fill(0);
  let next = new Float32Array(TB_STATES);
  const prevStateTbl = new Uint8Array(totalSteps * TB_STATES);
  const prevBitTbl = new Uint8Array(totalSteps * TB_STATES);

  for (let step = 0; step < totalSteps; step++) {
    const t = step % D;
    const y0 = s0[t];
    const y1 = s1[t];
    const y2 = s2[t];
    next.fill(1e12);
    const rowOff = step * TB_STATES;

    for (let st = 0; st < TB_STATES; st++) {
      const pm = prev[st];
      for (let bit = 0; bit < 2; bit++) {
        const idx = (st << 1) | bit;
        const e0 = TB_OUT0[idx] ? 1 : -1;
        const e1 = TB_OUT1[idx] ? 1 : -1;
        const e2 = TB_OUT2[idx] ? 1 : -1;
        const bm = -(y0 * e0 + y1 * e1 + y2 * e2);
        const cand = pm + bm;
        const ns = TB_NEXT[idx];
        if (cand < next[ns]) {
          next[ns] = cand;
          prevStateTbl[rowOff + ns] = st;
          prevBitTbl[rowOff + ns] = bit;
        }
      }
    }
    const tmp = prev;
    prev = next;
    next = tmp;
  }

  const order = Array.from({ length: TB_STATES }, (_, i) => i).sort((a, b) => prev[a] - prev[b]);
  const bits = new Uint8Array(D);
  for (let rank = 0; rank < 8; rank++) {
    let st = order[rank];
    for (let step = totalSteps - 1; step >= totalSteps - D; step--) {
      const pos = step - (totalSteps - D);
      bits[pos] = prevBitTbl[step * TB_STATES + st];
      st = prevStateTbl[step * TB_STATES + st];
    }
    const expectedCrc = computeLteCrc24ABits(bits, payloadLen);
    let rxCrc = 0;
    for (let i = 0; i < 24; i++) rxCrc = ((rxCrc << 1) | bits[payloadLen + i]) >>> 0;
    if (expectedCrc === rxCrc) {
      return bits.slice(0, payloadLen);
    }
  }
  return null;
}

/** Computes 3GPP TS 36.211 §10.2.3.1 SIB1-NB NPDSCH Gold scrambling seed for starting SFN `nf0`. */
export function computeNbIotSib1ScramInit(ncellId: number, nf0: number): number {
  return (65535 * 32768 + (ncellId + 1) * ((nf0 % 61) + 1)) >>> 0;
}

/** Builds a valid 3GPP TS 36.331 uPER SystemInformationBlockType1-NB payload bit array (padded to `tbsBits`). */
export function buildNbIotSib1Bits(opts: {
  tbsBits?: 208 | 328 | 440 | 680;
  hyperSfnMsb?: number;
  mcc: number;
  mnc: number;
  mncDigits?: 2 | 3;
  tac: number;
  cellIdentity: number;
  cellBarred?: boolean;
  intraFreqReselectionAllowed?: boolean;
  qRxLevMinDbm?: number;
  qQualMinDb?: number;
  freqBandIndicator: number;
}): Uint8Array {
  const tbs = opts.tbsBits ?? 328;
  const out = new Uint8Array(tbs);
  let pos = 0;
  const writeBits = (val: number, n: number) => {
    for (let i = n - 1; i >= 0; i--) {
      if (pos < tbs) out[pos++] = (val >>> i) & 1;
    }
  };

  // BCCH-DL-SCH-Message-NB: choice c1 (0), systemInformationBlockType1-r13 (1)
  writeBits(0, 1);
  writeBits(1, 1);
  // SystemInformationBlockType1-NB 10-bit optional bitmap (all optional fields absent = 0)
  writeBits(0, 10);
  // hyperSFN-MSB-r13 (8 bits)
  writeBits((opts.hyperSfnMsb ?? 0) & 0xff, 8);
  // plmn-IdentityList-r13: 1 PLMN -> 3 bits = 0
  writeBits(0, 3);
  // PLMN-IdentityInfo-NB-r13: attachWithoutPDN optional bit (0)
  writeBits(0, 1);
  // PLMN-Identity: mcc present (1)
  writeBits(1, 1);
  const mccStr = String(opts.mcc).padStart(3, '0').slice(-3);
  for (let i = 0; i < 3; i++) writeBits(Number(mccStr[i]) & 0x0f, 4);
  const mncDigits = opts.mncDigits ?? (opts.mnc >= 100 ? 3 : 2);
  writeBits(mncDigits === 3 ? 1 : 0, 1);
  const mncStr = String(opts.mnc).padStart(mncDigits, '0').slice(-mncDigits);
  for (let i = 0; i < mncDigits; i++) writeBits(Number(mncStr[i]) & 0x0f, 4);
  // cellReservedForOperatorUse-r13: notReserved (1)
  writeBits(1, 1);
  // trackingAreaCode-r13 (16 bits)
  writeBits(opts.tac & 0xffff, 16);
  // cellIdentity-r13 (28 bits)
  writeBits(opts.cellIdentity & 0x0fffffff, 28);
  // cellBarred-r13: 0=barred, 1=notBarred
  writeBits(opts.cellBarred ? 0 : 1, 1);
  // intraFreqReselection-r13: 0=allowed, 1=notAllowed
  writeBits(opts.intraFreqReselectionAllowed === false ? 1 : 0, 1);
  // cellSelectionInfo-r13: q-RxLevMin (-70..-22 -> 6 bits), q-QualMin (-34..-3 -> 5 bits)
  const qRxEnc = Math.max(0, Math.min(48, Math.round((opts.qRxLevMinDbm ?? -138) / 2) + 70));
  const qQualEnc = Math.max(0, Math.min(31, (opts.qQualMinDb ?? -26) + 34));
  writeBits(qRxEnc, 6);
  writeBits(qQualEnc, 5);
  // freqBandIndicator-r13: INTEGER (1..256) -> 8 bits (band - 1)
  writeBits((opts.freqBandIndicator - 1) & 0xff, 8);
  // Minimal schedulingInfoList-r13 (1 entry, period=512, rep=4, 0 extra SIBs, TBS=208) + si-WindowLength=320ms
  writeBits(0, 3); // 1 entry
  writeBits(3, 3); // rf512
  writeBits(1, 2); // every4thRF
  writeBits(0, 5); // 0 extra SIBs
  writeBits(2, 3); // b208
  writeBits(1, 3); // ms320

  return out;
}

/** Encodes a SIB1-NB payload into `numBitsOut` (e.g. 2432 for 2T or 2560 for 1T) scrambled NPDSCH bits for repetition starting at `nf0`. */
export function encodeNbIotSib1(
  payloadBits: Uint8Array,
  ncellId: number,
  nf0: number,
  numBitsOut: number,
): Uint8Array {
  const A = payloadBits.length;
  const D = A + 24;
  const crc = computeLteCrc24ABits(payloadBits, A);
  const full = new Uint8Array(D);
  full.set(payloadBits, 0);
  for (let i = 0; i < 24; i++) full[A + i] = (crc >>> (23 - i)) & 1;

  const [d0, d1, d2] = encodeLteTailBitingConv(full);
  const sbMap = getSubblockMap(D);
  const circ = new Uint8Array(3 * D);
  for (let i = 0; i < D; i++) {
    const src = sbMap[i];
    circ[i] = d0[src];
    circ[D + i] = d1[src];
    circ[2 * D + i] = d2[src];
  }

  const gold = generateLteGoldSeq(computeNbIotSib1ScramInit(ncellId, nf0), numBitsOut);
  const out = new Uint8Array(numBitsOut);
  for (let i = 0; i < numBitsOut; i++) {
    out[i] = circ[i % (3 * D)] ^ gold[i];
  }
  return out;
}

/** Parses 3GPP TS 36.331 uPER BCCH-DL-SCH-Message-NB -> SystemInformationBlockType1-NB. */
export function parseNbIotSib1Asn1(
  bits: Uint8Array,
  repsCombined = 1,
): DecodedNbIotSib1 | null {
  if (bits.length < 112) return null;
  let pos = 0;
  const read = (n: number): number => {
    let v = 0;
    for (let i = 0; i < n; i++) {
      v = ((v << 1) | (pos < bits.length ? bits[pos++] & 1 : 0)) >>> 0;
    }
    return v;
  };

  const msgChoice = read(1); // 0 = c1
  const c1Choice = read(1); // 1 = systemInformationBlockType1-r13
  if (msgChoice !== 0 || c1Choice !== 1) return null;

  const optBm = read(10); // 10 top-level OPTIONAL fields in SystemInformationBlockType1-NB
  const hyperSfnMsb = read(8);

  // cellAccessRelatedInfo-r13
  const numPlmns = read(3) + 1;
  let firstMcc = 0;
  let firstMnc = 0;
  let hasFirstPlmn = false;
  for (let pi = 0; pi < numPlmns; pi++) {
    read(1); // attachWithoutPDN-Connectivity-r13 optional bit
    const optMcc = read(1);
    let mcc = firstMcc;
    if (optMcc) {
      const d0 = read(4);
      const d1 = read(4);
      const d2 = read(4);
      if (d0 > 9 || d1 > 9 || d2 > 9) return null;
      mcc = d0 * 100 + d1 * 10 + d2;
    }
    const mncLen = read(1) + 2;
    let mnc = 0;
    for (let mi = 0; mi < mncLen; mi++) {
      const d = read(4);
      if (d > 9) return null;
      mnc = mnc * 10 + d;
    }
    read(1); // cellReservedForOperatorUse-r13
    if (!hasFirstPlmn) {
      firstMcc = mcc;
      firstMnc = mnc;
      hasFirstPlmn = true;
    }
  }

  const tac = read(16);
  const cellIdentity = read(28);
  const cellBarred = read(1) === 0;
  const intraFreqReselectionAllowed = read(1) === 0;

  // cellSelectionInfo-r13 (both q-RxLevMin and q-QualMin are mandatory in SIB1-NB)
  const qRxLevMinDbm = (read(6) - 70) * 2;
  const qQualMinDb = read(5) - 34;

  // p-Max-r13 OPTIONAL (MSB of 10-bit optional bitmap)
  const pMaxDbm = (optBm >>> 9) & 1 ? read(6) - 30 : null;
  const freqBandIndicator = read(8) + 1;

  const opInfo = lookupGsmOperator(firstMcc, firstMnc);
  let rawHex = '';
  const byteLen = Math.ceil(bits.length / 8);
  for (let bi = 0; bi < byteLen; bi++) {
    let b = 0;
    for (let k = 0; k < 8; k++) {
      const idx = bi * 8 + k;
      b = (b << 1) | (idx < bits.length ? bits[idx] & 1 : 0);
    }
    rawHex += b.toString(16).padStart(2, '0').toUpperCase();
  }

  return {
    hyperSfnMsb,
    mcc: firstMcc,
    mnc: firstMnc,
    operator: opInfo.operator,
    country: opInfo.country,
    tac,
    cellIdentity,
    enbId: cellIdentity >>> 8,
    sectorId: cellIdentity & 0xff,
    cellBarred,
    intraFreqReselectionAllowed,
    qRxLevMinDbm,
    qQualMinDb,
    pMaxDbm,
    freqBandIndicator,
    tbsBits: bits.length,
    repsCombined,
    rawHex,
  };
}

/**
 * Decodes NB-IoT `SIB1-NB` by soft-combining all complete 16-frame (8-subframe) repetitions present
 * in `sf4Frames`, descrambling each repetition with `Gold(SI-RNTI, NCellID, nf0 mod 61)`, and running
 * Tail-Biting Viterbi + 24-bit CRC24A + ASN.1 uPER unpacking.
 */
export function decodeNbIotSib1(
  sf4Frames: ReadonlyArray<Int8Array | Float32Array>,
  sf4FrameOffsets: Int16Array | readonly number[],
  ncellId: number,
  mib: DecodedNbIotMib,
): DecodedNbIotSib1 | null {
  if (sf4Frames.length < 8 || mib.schedulingInfoSIB1 > 11) return null;

  const tbs = NBIOT_SIB1_TBS_TABLE[mib.schedulingInfoSIB1];
  const nReps = NBIOT_SIB1_REPS_TABLE[mib.schedulingInfoSIB1];
  const bitsPerSf = sf4Frames[0].length;
  if (bitsPerSf < 200) return null;
  const repBits = 8 * bitsPerSf;

  // Map exact SFN (0..1023) -> soft-bit array using MIB-NB's verified `sfnBase` & `ttiStartBlock`
  const bySfn = new Map<number, Int8Array | Float32Array>();
  const sfnList: number[] = [];
  for (let i = 0; i < sf4Frames.length; i++) {
    const nf = (((mib.sfnBase + (sf4FrameOffsets[i] - mib.ttiStartBlock * 8)) % 1024) + 1024) % 1024;
    if (!bySfn.has(nf)) {
      bySfn.set(nf, sf4Frames[i]);
      sfnList.push(nf);
    }
  }

  // Determine valid SIB1-NB repetition starting SFNs per 3GPP TS 36.213 Table 16.4.1.3-4
  const period = nReps === 4 ? 64 : nReps === 8 ? 32 : 16;
  const startMod =
    nReps === 4 ? (ncellId % 4) * 16 : nReps === 8 ? (ncellId % 2) * 16 : ncellId % 2;

  const repStarts: number[] = [];
  const seenStarts = new Set<number>();
  for (const nf of sfnList) {
    if (nf % period !== startMod) continue;
    if (seenStarts.has(nf)) continue;
    let complete = true;
    for (let k = 0; k < 8; k++) {
      if (!bySfn.has((nf + 2 * k) & 1023)) {
        complete = false;
        break;
      }
    }
    if (complete) {
      seenStarts.add(nf);
      repStarts.push(nf);
    }
  }

  if (repStarts.length === 0) return null;

  // Group repetitions inside the same 256-frame SI-period (content stays constant within 256 frames)
  const comb = new Float32Array(repBits);
  let repsCombined = 0;
  const firstPeriod256 = repStarts[0] >> 8;

  for (const nf0 of repStarts) {
    if ((nf0 >> 8) !== firstPeriod256 && repsCombined > 0) continue;
    const gold = generateLteGoldSeq(computeNbIotSib1ScramInit(ncellId, nf0), repBits);
    for (let k = 0; k < 8; k++) {
      const sf = bySfn.get((nf0 + 2 * k) & 1023)!;
      const base = k * bitsPerSf;
      for (let i = 0; i < bitsPerSf; i++) {
        comb[base + i] += gold[base + i] ? -sf[i] : sf[i];
      }
    }
    repsCombined++;
  }

  const D = tbs + 24;
  const acc = new Float32Array(3 * D);
  for (let i = 0; i < repBits; i++) {
    acc[i % (3 * D)] += comb[i];
  }

  const sbMap = getSubblockMap(D);
  const s0 = new Float32Array(D);
  const s1 = new Float32Array(D);
  const s2 = new Float32Array(D);
  for (let i = 0; i < D; i++) {
    const dst = sbMap[i];
    s0[dst] = acc[i];
    s1[dst] = acc[D + i];
    s2[dst] = acc[2 * D + i];
  }

  const payload = decodeLteTbViterbiCrc24A(s0, s1, s2, D);
  if (!payload) return null;
  return parseNbIotSib1Asn1(payload, repsCombined);
}

// ─── Live LTE / NB-IoT Session Tracker ────────────────────────────────────────

export class LteSessionTracker {
  private mode: 'lte' | 'nbiot' = 'lte';
  private locked = false;
  private freqHz = 0;
  private band: number | null = null;
  private bandName: string | null = null;
  private earfcn: number | null = null;
  private pci: number | null = null;
  private nId1: number | null = null;
  private nId2: number | null = null;
  private snrDb = 0;
  private cfoHz = 0;
  private ppmError: number | null = null;
  private ppmSamples: number[] = [];
  private dlBandwidthMhz: number | null = null;
  private dlPrbs: number | null = null;
  private txPorts: number | null = null;
  private sfn: number | null = null;
  private phichDuration: string | null = null;
  private phichNg: string | null = null;
  private nbOperationMode: string | null = null;
  private nbRasterOffsetKhz: number | null = null;
  private nbSib1Sched: number | null = null;
  private nbSiValueTag: number | null = null;
  private nbHyperSfnLsb: number | null = null;
  private nbAccessBarring: boolean | null = null;
  private mcc: number | null = null;
  private mnc: number | null = null;
  private operator: string | null = null;
  private country: string | null = null;
  private tac: number | null = null;
  private cellIdentity: number | null = null;
  private enbId: number | null = null;
  private sectorId: number | null = null;
  private qRxLevMinDbm: number | null = null;
  private syncCount = 0;
  private mibCount = 0;
  private sib1Count = 0;
  private seenCells = new Map<string, LteCellInfo>();
  private lastPacketEmitByKey = new Map<string, number>();

  reset(): void {
    this.locked = false;
    this.band = null;
    this.bandName = null;
    this.earfcn = null;
    this.pci = null;
    this.nId1 = null;
    this.nId2 = null;
    this.snrDb = 0;
    this.cfoHz = 0;
    this.ppmError = null;
    this.ppmSamples = [];
    this.dlBandwidthMhz = null;
    this.dlPrbs = null;
    this.txPorts = null;
    this.sfn = null;
    this.phichDuration = null;
    this.phichNg = null;
    this.nbOperationMode = null;
    this.nbRasterOffsetKhz = null;
    this.nbSib1Sched = null;
    this.nbSiValueTag = null;
    this.nbHyperSfnLsb = null;
    this.nbAccessBarring = null;
    this.mcc = null;
    this.mnc = null;
    this.operator = null;
    this.country = null;
    this.tac = null;
    this.cellIdentity = null;
    this.enbId = null;
    this.sectorId = null;
    this.qRxLevMinDbm = null;
    this.syncCount = 0;
    this.mibCount = 0;
    this.sib1Count = 0;
    this.seenCells.clear();
    this.lastPacketEmitByKey.clear();
  }

  ingestDetection(det: LteRawDetection): DecodedPacket[] {
    const packets: DecodedPacket[] = [];
    if (
      (this.freqHz > 0 && Math.abs(det.freqHz - this.freqHz) > 150_000) ||
      this.mode !== det.mode
    ) {
      this.locked = false;
      this.pci = null;
      this.nId1 = null;
      this.nId2 = null;
      this.ppmSamples = [];
      this.ppmError = null;
      this.dlBandwidthMhz = null;
      this.dlPrbs = null;
      this.txPorts = null;
      this.sfn = null;
      this.phichDuration = null;
      this.phichNg = null;
      this.nbOperationMode = null;
      this.nbRasterOffsetKhz = null;
      this.nbSib1Sched = null;
      this.nbSiValueTag = null;
      this.nbHyperSfnLsb = null;
      this.nbAccessBarring = null;
      this.mcc = null;
      this.mnc = null;
      this.operator = null;
      this.country = null;
      this.tac = null;
      this.cellIdentity = null;
      this.enbId = null;
      this.sectorId = null;
      this.qRxLevMinDbm = null;
    }

    this.mode = det.mode;
    this.freqHz = det.freqHz;
    this.locked = true;
    this.syncCount++;
    this.snrDb = det.snrDb;
    this.cfoHz = det.cfoHz;
    if (det.ppmError !== null && Number.isFinite(det.ppmError)) {
      this.ppmSamples.push(det.ppmError);
      if (this.ppmSamples.length > 16) this.ppmSamples.shift();
      const sorted = [...this.ppmSamples].sort((a, b) => a - b);
      this.ppmError = Number(sorted[sorted.length >> 1].toFixed(2));
    }

    const bandInfo = freqHzToLteEarfcn(det.freqHz);
    if (bandInfo) {
      this.band = bandInfo.band;
      this.bandName = bandInfo.bandName;
      this.earfcn = bandInfo.earfcn;
    }

    this.pci = det.pci;
    this.nId1 = det.nId1;
    this.nId2 = det.nId2;

    let decodedMib: DecodedLteMib | null = null;
    let decodedNbMib: DecodedNbIotMib | null = null;
    let decodedNbSib1: DecodedNbIotSib1 | null = null;

    if (det.mode === 'lte' && det.pbchSoftBits && det.pci !== null) {
      decodedMib = decodeLtePbchFrame(det.pbchSoftBits, det.pci);
      if (decodedMib) {
        this.mibCount++;
        this.dlBandwidthMhz = decodedMib.dlBandwidthMhz;
        this.dlPrbs = decodedMib.dlPrbs;
        this.txPorts = decodedMib.txPorts;
        this.sfn = decodedMib.sfn;
        this.phichDuration = decodedMib.phichDuration;
        this.phichNg = decodedMib.phichNg;
      }
    } else if (det.mode === 'nbiot') {
      this.dlBandwidthMhz = 0.18;
      this.dlPrbs = 1;
      if (det.npbchSubblocks && det.npbchSubblocks.length >= 8 && det.pci !== null) {
        decodedNbMib = decodeNbIotNpbch(det.npbchSubblocks, det.pci);
        if (decodedNbMib) {
          this.mibCount++;
          this.txPorts = decodedNbMib.txPorts;
          this.sfn = decodedNbMib.sfnBase;
          this.nbOperationMode = decodedNbMib.operationModeLabel;
          this.nbRasterOffsetKhz = decodedNbMib.rasterOffsetKhz;
          this.nbSib1Sched = decodedNbMib.schedulingInfoSIB1;
          this.nbSiValueTag = decodedNbMib.systemInfoValueTag;
          this.nbHyperSfnLsb = decodedNbMib.hyperSfnLsb2;
          this.nbAccessBarring = decodedNbMib.abEnabled;

          if (
            det.nbSf4Frames &&
            det.nbSf4FrameOffsets &&
            det.nbSf4Frames.length >= 8
          ) {
            decodedNbSib1 = decodeNbIotSib1(
              det.nbSf4Frames,
              det.nbSf4FrameOffsets,
              det.pci,
              decodedNbMib,
            );
            if (decodedNbSib1) {
              this.sib1Count++;
              this.mcc = decodedNbSib1.mcc;
              this.mnc = decodedNbSib1.mnc;
              this.operator = decodedNbSib1.operator;
              this.country = decodedNbSib1.country;
              this.tac = decodedNbSib1.tac;
              this.cellIdentity = decodedNbSib1.cellIdentity;
              this.enbId = decodedNbSib1.enbId;
              this.sectorId = decodedNbSib1.sectorId;
              this.qRxLevMinDbm = decodedNbSib1.qRxLevMinDbm;
              if (decodedNbSib1.freqBandIndicator > 0) {
                this.band = decodedNbSib1.freqBandIndicator;
              }
            }
          }
        }
      }
    }

    if (det.pci !== null) {
      const key = `${det.mode}-${Math.round(det.freqHz / 100_000)}-${det.pci}`;
      const prev = this.seenCells.get(key);
      this.seenCells.set(key, {
        key,
        mode: det.mode,
        freqHz: det.freqHz,
        band: this.band,
        earfcn: this.earfcn,
        pci: det.pci,
        nId1: det.nId1 ?? prev?.nId1 ?? 0,
        nId2: det.nId2 ?? prev?.nId2 ?? 0,
        dlBandwidthMhz: this.dlBandwidthMhz ?? prev?.dlBandwidthMhz ?? null,
        txPorts: this.txPorts ?? prev?.txPorts ?? null,
        sfn: this.sfn ?? prev?.sfn ?? null,
        nbOperationMode: this.nbOperationMode ?? prev?.nbOperationMode ?? null,
        mcc: this.mcc ?? prev?.mcc ?? null,
        mnc: this.mnc ?? prev?.mnc ?? null,
        operator: this.operator ?? prev?.operator ?? null,
        tac: this.tac ?? prev?.tac ?? null,
        cellIdentity: this.cellIdentity ?? prev?.cellIdentity ?? null,
        enbId: this.enbId ?? prev?.enbId ?? null,
        sectorId: this.sectorId ?? prev?.sectorId ?? null,
        snrDb: Number(det.snrDb.toFixed(1)),
        cfoHz: Math.round(det.cfoHz),
        ppmError: this.ppmError,
        hits: (prev?.hits ?? 0) + 1,
        lastSeenMs: det.timestampMs,
      });

      const hasMib = decodedMib !== null || decodedNbMib !== null;
      const lastEmit = this.lastPacketEmitByKey.get(key) ?? 0;
      const shouldEmit = decodedNbSib1 !== null
        ? det.timestampMs - lastEmit >= 6_000
        : hasMib
          ? det.timestampMs - lastEmit >= 8_000
          : det.timestampMs - lastEmit >= 12_000;

      if (shouldEmit) {
        this.lastPacketEmitByKey.set(key, det.timestampMs);
        const modeTag = det.mode === 'nbiot' ? '4G NB-IoT' : '4G LTE';
        let summary: string;
        let rawHex = '';
        if (det.mode === 'nbiot') {
          if (decodedNbSib1 && decodedNbMib) {
            rawHex = decodedNbSib1.rawHex;
            const opLabel =
              decodedNbSib1.operator ??
              `PLMN ${decodedNbSib1.mcc}/${String(decodedNbSib1.mnc).padStart(2, '0')}`;
            summary = `4G NB-IoT · ${opLabel} · eNB ${decodedNbSib1.enbId} / Sec ${decodedNbSib1.sectorId} · TAC ${decodedNbSib1.tac} · B${decodedNbSib1.freqBandIndicator} · NCellID ${det.pci}`;
          } else if (decodedNbMib) {
            rawHex = decodedNbMib.rawHex;
            summary = `4G NB-IoT · NCellID ${det.pci} · ${decodedNbMib.operationModeLabel} · ${decodedNbMib.txPorts}T · SFN ${decodedNbMib.sfnBase} · SIB1#${decodedNbMib.schedulingInfoSIB1}`;
          } else {
            const earfcnPart = this.earfcn !== null ? ` · B${this.band} EARFCN ${this.earfcn}` : '';
            summary = `4G NB-IoT · NCellID ${det.pci} · 180 kHz (1 PRB)${earfcnPart}`;
          }
        } else {
          const bwLabel = decodedMib
            ? `${decodedMib.dlBandwidthMhz} MHz (${decodedMib.dlPrbs} PRB) · ${decodedMib.txPorts}T`
            : 'PSS/SSS Sync';
          const sfnPart = decodedMib ? ` · SFN ${decodedMib.sfn}` : '';
          const earfcnPart = this.earfcn !== null ? ` · B${this.band} EARFCN ${this.earfcn}` : '';
          rawHex = decodedMib?.rawHex ?? '';
          summary = `${modeTag} · PCI ${det.pci} · ${bwLabel}${sfnPart}${earfcnPart}`;
        }

        const payloadBytes: number[] = [];
        for (let i = 0; i + 1 < rawHex.length; i += 2) {
          payloadBytes.push(parseInt(rawHex.slice(i, i + 2), 16));
        }

        packets.push({
          id: `lte-${det.timestampMs}-${Math.random().toString(36).slice(2, 7)}`,
          timestampMs: det.timestampMs,
          freqHz: det.freqHz,
          protocol: 'lte',
          phyLabel: `${modeTag} · ${
            decodedNbSib1
              ? 'SIB1-NB'
              : hasMib
                ? det.mode === 'nbiot'
                  ? 'MIB-NB'
                  : 'MIB'
                : 'Sync'
          }`,
          sf: 7,
          bandwidthHz: det.mode === 'nbiot' ? 180_000 : (this.dlBandwidthMhz ?? 1.4) * 1e6,
          codingRate: '1/3',
          syncWord: det.pci,
          snrDb: Number(det.snrDb.toFixed(1)),
          cfoHz: Math.round(det.cfoHz),
          crcValid: hasMib ? true : null,
          payloadHex: rawHex,
          payloadBytes,
          sourceLabel:
            decodedNbSib1
              ? `eNB ${decodedNbSib1.enbId} (${decodedNbSib1.operator ?? `${decodedNbSib1.mcc}/${decodedNbSib1.mnc}`})`
              : det.mode === 'nbiot'
                ? `NCellID ${det.pci}`
                : `PCI ${det.pci}`,
          summary,
          details: {
            mode: modeTag,
            pci: det.pci,
            nId1: det.nId1,
            nId2: det.nId2,
            band: this.bandName,
            earfcn: this.earfcn,
            dlBandwidthMhz: this.dlBandwidthMhz,
            dlPrbs: this.dlPrbs,
            txPorts: this.txPorts,
            sfn: this.sfn,
            ...(det.mode === 'nbiot'
              ? {
                  operationMode: this.nbOperationMode,
                  rasterOffsetKhz: this.nbRasterOffsetKhz,
                  sib1Sched: this.nbSib1Sched,
                  siValueTag: this.nbSiValueTag,
                  hyperSfnLsb: this.nbHyperSfnLsb,
                  accessBarring: this.nbAccessBarring,
                  ...(decodedNbSib1
                    ? {
                        operator: decodedNbSib1.operator,
                        mcc: decodedNbSib1.mcc,
                        mnc: decodedNbSib1.mnc,
                        tac: decodedNbSib1.tac,
                        cellIdentity: decodedNbSib1.cellIdentity,
                        enbId: decodedNbSib1.enbId,
                        sectorId: decodedNbSib1.sectorId,
                        qRxLevMinDbm: decodedNbSib1.qRxLevMinDbm,
                      }
                    : {}),
                }
              : {
                  phich: this.phichDuration ? `${this.phichDuration} (Ng=${this.phichNg})` : null,
                }),
            ppmError: this.ppmError,
          },
        });
      }
    }

    return packets;
  }

  getState(): LteLiveState {
    return {
      mode: this.mode,
      locked: this.locked,
      freqHz: this.freqHz,
      band: this.band,
      bandName: this.bandName,
      earfcn: this.earfcn,
      pci: this.pci,
      nId1: this.nId1,
      nId2: this.nId2,
      snrDb: Number(this.snrDb.toFixed(1)),
      cfoHz: Math.round(this.cfoHz),
      ppmError: this.ppmError,
      dlBandwidthMhz: this.dlBandwidthMhz,
      dlPrbs: this.dlPrbs,
      txPorts: this.txPorts,
      sfn: this.sfn,
      phichDuration: this.phichDuration,
      phichNg: this.phichNg,
      nbOperationMode: this.nbOperationMode,
      nbRasterOffsetKhz: this.nbRasterOffsetKhz,
      nbSib1Sched: this.nbSib1Sched,
      nbSiValueTag: this.nbSiValueTag,
      nbHyperSfnLsb: this.nbHyperSfnLsb,
      nbAccessBarring: this.nbAccessBarring,
      mcc: this.mcc,
      mnc: this.mnc,
      operator: this.operator,
      country: this.country,
      tac: this.tac,
      cellIdentity: this.cellIdentity,
      enbId: this.enbId,
      sectorId: this.sectorId,
      qRxLevMinDbm: this.qRxLevMinDbm,
      syncCount: this.syncCount,
      mibCount: this.mibCount,
      sib1Count: this.sib1Count,
      seenCells: Array.from(this.seenCells.values()).sort((a, b) => b.lastSeenMs - a.lastSeenMs),
    };
  }
}
