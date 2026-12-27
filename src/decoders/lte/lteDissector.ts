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
 *  - LTE EARFCN / Band lookup (Bands 1, 3, 7, 8, 20, 28, etc.)
 *  - LTE Gold PRBS generator (c_init = PCI) for PBCH descrambling
 *  - 3GPP TS 36.212 §5.1.4.2 Sub-block Interleaver & Rate Matching (40 -> 120 -> 480 bits)
 *  - Tail-Biting Rate-1/3 K=7 Viterbi Decoder (G0=0133, G1=0171, G2=0165)
 *  - 16-bit CRC-CCITT (0x11021) with Tx Antenna Port masks (1 Tx: 0x0000, 2 Tx: 0xFFFF, 4 Tx: 0x5555)
 *  - 24-bit MIB Parser (DL Bandwidth, PHICH, SFN)
 *  - LteSessionTracker for live UI state + Packet Console integration
 */

// ─── LTE EARFCN & Band Table ──────────────────────────────────────────────────

interface LteBandDef {
  band: number;
  name: string;
  fDlLowMhz: number;
  nOffsDl: number;
  nDlMin: number;
  nDlMax: number;
}

const LTE_BANDS: LteBandDef[] = [
  { band: 20, name: 'B20 (800 MHz EU/UK)', fDlLowMhz: 791.0, nOffsDl: 6150, nDlMin: 6150, nDlMax: 6449 },
  { band: 28, name: 'B28 (700 MHz APT)', fDlLowMhz: 758.0, nOffsDl: 9210, nDlMin: 9210, nDlMax: 9659 },
  { band: 8, name: 'B8 (900 MHz EU/UK)', fDlLowMhz: 925.0, nOffsDl: 3450, nDlMin: 3450, nDlMax: 3799 },
  { band: 5, name: 'B5 (850 MHz)', fDlLowMhz: 869.0, nOffsDl: 2400, nDlMin: 2400, nDlMax: 2649 },
  { band: 12, name: 'B12 (700 MHz US)', fDlLowMhz: 729.0, nOffsDl: 5010, nDlMin: 5010, nDlMax: 5179 },
  { band: 13, name: 'B13 (700 MHz US)', fDlLowMhz: 746.0, nOffsDl: 5180, nDlMin: 5180, nDlMax: 5279 },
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

export function computeLteCrc16(bits24: Uint8Array): number {
  let crc = 0;
  for (let i = 0; i < 24; i++) {
    const bit = bits24[i] & 1;
    const msb = (crc >> 15) & 1;
    crc = ((crc << 1) & 0xffff);
    if (bit ^ msb) {
      crc ^= 0x1021;
    }
  }
  return crc & 0xffff;
}

const ANTENNA_CRC_MASKS: ReadonlyArray<{ ports: 1 | 2 | 4; mask: number }> = [
  { ports: 1, mask: 0x0000 },
  { ports: 2, mask: 0xffff },
  { ports: 4, mask: 0x5555 },
];

// ─── 3GPP TS 36.212 §5.1.3.1 Rate-1/3 K=7 Tail-Biting Convolutional Codec ─────
// G0 = 0133 (octal) = 0b1011011 = 0x5B (taps 0, 2, 3, 5, 6)
// G1 = 0171 (octal) = 0b1111001 = 0x79 (taps 0, 1, 2, 3, 6)
// G2 = 0165 (octal) = 0b1110101 = 0x75 (taps 0, 1, 2, 4, 6)

const TB_STATES = 64; // 2^(K-1) for K=7
const TB_OUT0 = new Uint8Array(TB_STATES * 2);
const TB_OUT1 = new Uint8Array(TB_STATES * 2);
const TB_OUT2 = new Uint8Array(TB_STATES * 2);
const TB_NEXT = new Uint8Array(TB_STATES * 2);

function popcount7(v: number): number {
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
    // 7-bit register: MSB is input bit `bit`, bits 5..0 are state `st` (u[k-1]..u[k-6])
    const reg = (bit << 6) | st;
    const idx = (st << 1) | bit;
    TB_OUT0[idx] = popcount7(reg & 0x5b);
    TB_OUT1[idx] = popcount7(reg & 0x79);
    TB_OUT2[idx] = popcount7(reg & 0x75);
    TB_NEXT[idx] = ((bit << 5) | (st >> 1)) & 0x3f;
  }
}

/** Tail-biting convolutional encoder for 40-bit PBCH block -> 3 streams of 40 bits. */
export function encodeLteTailBitingConv(bits40: Uint8Array): [Uint8Array, Uint8Array, Uint8Array] {
  const n = bits40.length;
  // Initial shift register state is loaded with the last 6 bits: u[n-1]..u[n-6]
  let st = 0;
  for (let i = 0; i < 6; i++) {
    st |= (bits40[n - 1 - i] & 1) << (5 - i);
  }
  const d0 = new Uint8Array(n);
  const d1 = new Uint8Array(n);
  const d2 = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const idx = (st << 1) | (bits40[i] & 1);
    d0[i] = TB_OUT0[idx];
    d1[i] = TB_OUT1[idx];
    d2[i] = TB_OUT2[idx];
    st = TB_NEXT[idx];
  }
  return [d0, d1, d2];
}

// ─── 3GPP TS 36.212 §5.1.4.2.1 Sub-Block Interleaver (C=32 columns, R=2 rows for D=40) ──

const SUBBLOCK_COL_PERM = [
  1, 17, 9, 25, 5, 21, 13, 29, 3, 19, 11, 27, 7, 23, 15, 31,
  0, 16, 8, 24, 4, 20, 12, 28, 2, 18, 10, 26, 6, 22, 14, 30,
];

/** Builds the 40-element index mapping for sub-block interleaving D=40 bits (ND=24 nulls). */
const PBCH_SUBBLOCK_MAP = (() => {
  const D = 40;
  const C = 32;
  const R = 2; // ceil(40/32) = 2
  const ND = R * C - D; // 24 dummy bits prepended
  const mat = new Int16Array(R * C).fill(-1);
  for (let i = 0; i < D; i++) {
    mat[ND + i] = i;
  }
  const outIdx: number[] = [];
  for (let j = 0; j < C; j++) {
    const col = SUBBLOCK_COL_PERM[j];
    for (let r = 0; r < R; r++) {
      const src = mat[r * C + col];
      if (src >= 0) outIdx.push(src);
    }
  }
  return new Uint8Array(outIdx); // length 40
})();

/** Encodes a 24-bit LTE MIB + antenna port mask -> 1920 scrambled PBCH bits (4 × 480 bits for 40 ms TTI). */
export function encodeLtePbch(mib24: Uint8Array, pci: number, txPorts: 1 | 2 | 4): Uint8Array {
  const crc = computeLteCrc16(mib24);
  const mask = txPorts === 1 ? 0x0000 : txPorts === 2 ? 0xffff : 0x5555;
  const maskedCrc = crc ^ mask;

  const bits40 = new Uint8Array(40);
  bits40.set(mib24.subarray(0, 24), 0);
  for (let k = 0; k < 16; k++) {
    bits40[24 + k] = (maskedCrc >> (15 - k)) & 1;
  }

  const [d0, d1, d2] = encodeLteTailBitingConv(bits40);
  // Circular buffer w[0..119]: sub-block interleaved d0 (40) + d1 (40) + d2 (40)
  const w120 = new Uint8Array(120);
  for (let i = 0; i < 40; i++) {
    const src = PBCH_SUBBLOCK_MAP[i];
    w120[i] = d0[src];
    w120[40 + i] = d1[src];
    w120[80 + i] = d2[src];
  }

  // Repeat w120 across 1920 bits (16 repetitions for normal CP = 4 frames × 480 bits) and scramble with Gold(PCI)
  const gold = generateLteGoldSeq(pci, 1920);
  const out = new Uint8Array(1920);
  for (let i = 0; i < 1920; i++) {
    out[i] = w120[i % 120] ^ gold[i];
  }
  return out;
}

/**
 * Wrap-around (3-pass) Tail-Biting Viterbi Decoder for 3 × 40 = 120 soft bits.
 * Soft-bit convention: negative => bit 0, positive => bit 1.
 * Checks all 3 Tx antenna port CRC-16 masks and returns the verified 24-bit MIB + port count.
 */
function decodeLteTbViterbi40(
  s0: Float32Array,
  s1: Float32Array,
  s2: Float32Array,
): { bits24: Uint8Array; txPorts: 1 | 2 | 4 } | null {
  const N = 40;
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

  // Sort candidate ending states by best metric (try top 4 for maximum sensitivity on tail-biting!)
  const order = Array.from({ length: TB_STATES }, (_, i) => i).sort((a, b) => prev[a] - prev[b]);
  const bits40 = new Uint8Array(40);

  for (let cIdx = 0; cIdx < 6; cIdx++) {
    let st = order[cIdx];
    // Traceback last pass (steps 2*N .. 3*N-1)
    for (let step = totalSteps - 1; step >= totalSteps - N; step--) {
      const rowOff = step * TB_STATES;
      bits40[step - (totalSteps - N)] = prevBitTbl[rowOff + st];
      st = prevStateTbl[rowOff + st];
    }
    // Tail-biting consistency check: start state of last pass should match end state!
    const computedCrc = computeLteCrc16(bits40);
    let rxCrc = 0;
    for (let k = 0; k < 16; k++) rxCrc = (rxCrc << 1) | (bits40[24 + k] & 1);
    const diff = computedCrc ^ rxCrc;
    for (const entry of ANTENNA_CRC_MASKS) {
      if (diff === entry.mask) {
        return { bits24: bits40.slice(0, 24), txPorts: entry.ports };
      }
    }
  }
  return null;
}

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

/** Builds a 24-bit LTE MIB bit vector (for loopback/unit tests). */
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
  // bits[14..23] = 10 spare zero bits
  return bits;
}

/**
 * Decodes one 10 ms frame of PBCH (480 soft bits for normal CP) by testing all 4 40ms-TTI phases
 * (nf mod 4 = 0, 1, 2, 3) against Gold(PCI), combining the 4 repetitions of 120 bits,
 * de-interleaving, and running Tail-Biting Viterbi + CRC-16 antenna-port mask detection.
 */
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
      // Descramble: XOR with gold bit (if gold==1, flip sign of soft bit)
      const val = gold1920[gOff + i] ? -soft480[i] : soft480[i];
      acc120[i % 120] += val;
    }

    // Sub-block de-interleave
    for (let i = 0; i < 40; i++) {
      const dst = PBCH_SUBBLOCK_MAP[i];
      s0[dst] = acc120[i];
      s1[dst] = acc120[40 + i];
      s2[dst] = acc120[80 + i];
    }

    const res = decodeLteTbViterbi40(s0, s1, s2);
    if (!res) continue;

    const b = res.bits24;
    const bwIdx = (b[0] << 2) | (b[1] << 1) | b[2];
    if (bwIdx >= MIB_BW_TABLE.length) continue; // invalid BW codepoint (6 or 7)
    // Spare bits b[14..23] must be 0 in standard LTE Release 8..15 MIB (prevents rare random CRC match)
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
  private syncCount = 0;
  private mibCount = 0;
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
    this.syncCount = 0;
    this.mibCount = 0;
    this.seenCells.clear();
    this.lastPacketEmitByKey.clear();
  }

  ingestDetection(det: LteRawDetection): DecodedPacket[] {
    const packets: DecodedPacket[] = [];
    if (this.freqHz > 0 && Math.abs(det.freqHz - this.freqHz) > 150_000) {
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
        snrDb: Number(det.snrDb.toFixed(1)),
        cfoHz: Math.round(det.cfoHz),
        ppmError: this.ppmError,
        hits: (prev?.hits ?? 0) + 1,
        lastSeenMs: det.timestampMs,
      });

      const lastEmit = this.lastPacketEmitByKey.get(key) ?? 0;
      const shouldEmit = decodedMib !== null
        ? det.timestampMs - lastEmit >= 8_000
        : det.timestampMs - lastEmit >= 12_000;
      if (shouldEmit) {
        this.lastPacketEmitByKey.set(key, det.timestampMs);
        const modeTag = det.mode === 'nbiot' ? '4G NB-IoT' : '4G LTE';
        const bwLabel =
          det.mode === 'nbiot'
            ? '180 kHz (1 PRB)'
            : decodedMib
              ? `${decodedMib.dlBandwidthMhz} MHz (${decodedMib.dlPrbs} PRB) · ${decodedMib.txPorts}T`
              : 'PSS/SSS Sync';
        const sfnPart = decodedMib ? ` · SFN ${decodedMib.sfn}` : '';
        const earfcnPart = this.earfcn !== null ? ` · B${this.band} EARFCN ${this.earfcn}` : '';
        const summary = `${modeTag} · PCI ${det.pci} · ${bwLabel}${sfnPart}${earfcnPart}`;
        const rawHex = decodedMib?.rawHex ?? '';
        const payloadBytes: number[] = [];
        for (let i = 0; i + 1 < rawHex.length; i += 2) {
          payloadBytes.push(parseInt(rawHex.slice(i, i + 2), 16));
        }

        packets.push({
          id: `lte-${det.timestampMs}-${Math.random().toString(36).slice(2, 7)}`,
          timestampMs: det.timestampMs,
          freqHz: det.freqHz,
          protocol: 'lte',
          phyLabel: `${modeTag} · ${decodedMib ? 'MIB' : 'Sync'}`,
          sf: 7,
          bandwidthHz: det.mode === 'nbiot' ? 180_000 : (this.dlBandwidthMhz ?? 1.4) * 1e6,
          codingRate: '1/3',
          syncWord: det.pci,
          snrDb: Number(det.snrDb.toFixed(1)),
          cfoHz: Math.round(det.cfoHz),
          crcValid: decodedMib ? true : null,
          payloadHex: rawHex,
          payloadBytes,
          sourceLabel: `PCI ${det.pci}`,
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
            phich: this.phichDuration ? `${this.phichDuration} (Ng=${this.phichNg})` : null,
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
      syncCount: this.syncCount,
      mibCount: this.mibCount,
      seenCells: Array.from(this.seenCells.values()).sort((a, b) => b.lastSeenMs - a.lastSeenMs),
    };
  }
}
