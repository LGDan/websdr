import type { DabProtectionType } from '../types';
import {
  buildDabPrbs,
  DAB_P_CODES,
  PI_X,
  UEP_PROFILE_TABLE,
} from './dabTables';
import { DabViterbiDecoder } from './dabViterbi';

/**
 * ETSI EN 300 401 Section 12 MSC 16-frame time interleaving delay table.
 * Matches welle.io `dab-audio.cpp` `interleaveMap`.
 */
const TIME_INTERLEAVE_MAP = [0, 8, 4, 12, 2, 10, 6, 14, 1, 9, 5, 13, 3, 11, 7, 15] as const;

/**
 * ETSI EN 300 401 Section 12 MSC 16-frame Convolutional Time Deinterleaver.
 * Buffers 16 incoming CIF subchannel fragments (`sizeCu * 64` soft bits each)
 * before emitting time-deinterleaved 24 ms subchannel frames.
 */
export class DabTimeDeinterleaver {
  private readonly fragmentSize: number;
  private readonly ring: Int16Array[];
  private readonly output: Int16Array;
  private writeIdx = 0;
  private framesSeen = 0;

  constructor(fragmentSize: number) {
    this.fragmentSize = fragmentSize;
    this.ring = Array.from({ length: 16 }, () => new Int16Array(fragmentSize));
    this.output = new Int16Array(fragmentSize);
  }

  reset(): void {
    for (const buf of this.ring) buf.fill(0);
    this.writeIdx = 0;
    this.framesSeen = 0;
  }

  /**
   * Pushes one CIF subchannel soft-bit vector (`fragmentSize = sizeCu * 64`).
   * Returns a view of the deinterleaved `fragmentSize` vector once the 16-frame
   * interleaving delay has filled, or `null` during the initial 15-frame warmup.
   */
  push(incoming: Int16Array): Int16Array | null {
    const n = Math.min(this.fragmentSize, incoming.length);
    const out = this.output;
    const idx = this.writeIdx;
    const ring = this.ring;

    // Exact welle.io / ETSI order:
    //   ring[idx] holds the oldest frame (delay 16 before overwrite);
    //   for bit i, read from (idx + INTERLEAVE_MAP[i & 15]) & 15, then overwrite ring[idx][i].
    for (let i = 0; i < n; i++) {
      const readSlot = (idx + TIME_INTERLEAVE_MAP[i & 15]) & 15;
      out[i] = ring[readSlot][i];
      ring[idx][i] = incoming[i];
    }

    this.writeIdx = (idx + 1) & 15;
    this.framesSeen++;
    // Match welle.io: read-before-write gives delay (16 - map[i&15]) ∈ [1..16],
    // so the ring is fully populated on the 17th frame (index 16).
    return this.framesSeen > 16 ? out : null;
  }
}

/**
 * Inverse MSC 16-frame Time Interleaver (transmitter side), used in unit tests
 * to verify exact bit-for-bit roundtrip with `DabTimeDeinterleaver`.
 */
export class DabTimeInterleaver {
  private readonly fragmentSize: number;
  private readonly ring: Int16Array[];
  private writeIdx = 0;

  constructor(fragmentSize: number) {
    this.fragmentSize = fragmentSize;
    this.ring = Array.from({ length: 16 }, () => new Int16Array(fragmentSize));
  }

  push(frame: Int16Array): Int16Array {
    const n = this.fragmentSize;
    const out = new Int16Array(n);
    const idx = this.writeIdx;
    const ring = this.ring;

    for (let i = 0; i < n; i++) {
      // ETSI EN 300 401 Section 12: TX delays bit i by TIME_INTERLEAVE_MAP[i & 15] frames (0..15),
      // so TX delay + RX delay (16 - map) = constant 16 frames across all bits.
      const delay = TIME_INTERLEAVE_MAP[i & 15];
      ring[idx][i] = frame[i];
      const readSlot = (idx - delay + 16) & 15;
      out[i] = ring[readSlot][i];
    }

    this.writeIdx = (idx + 1) & 15;
    return out;
  }
}

export interface MscProtectionPlan {
  bitrateKbps: number;
  outBits: number; // 24 * bitrateKbps
  outBytes: number; // 3 * bitrateKbps
  segments: Array<{ blocks128: number; piCode: Uint8Array }>;
}

/**
 * Resolves exact ETSI EN 300 401 Chapter 11 puncturing segments `(L_k, PI_k)`
 * for EEP-A (levels 1..4), EEP-B (levels 1..4), or UEP (levels 1..5).
 * Verified directly against welle.io `eep-protection.cpp` and `uep-protection.cpp`.
 */
export function buildMscProtectionPlan(
  bitrateKbps: number,
  protectionType: DabProtectionType,
  protectionLevel: number,
): MscProtectionPlan {
  const outBits = 24 * bitrateKbps;
  const outBytes = 3 * bitrateKbps;
  const segments: Array<{ blocks128: number; piCode: Uint8Array }> = [];

  if (protectionType === 'EEP-A') {
    const n = Math.floor(bitrateKbps / 8);
    let L1 = 0;
    let L2 = 0;
    let pi1 = 24;
    let pi2 = 23;
    switch (protectionLevel) {
      case 1:
        L1 = 6 * n - 3;
        L2 = 3;
        pi1 = 24;
        pi2 = 23;
        break;
      case 2:
        if (n === 1) {
          L1 = 5;
          L2 = 1;
          pi1 = 13;
          pi2 = 12;
        } else {
          L1 = 2 * n - 3;
          L2 = 4 * n + 3;
          pi1 = 14;
          pi2 = 13;
        }
        break;
      case 3:
        L1 = 6 * n - 3;
        L2 = 3;
        pi1 = 8;
        pi2 = 7;
        break;
      case 4:
      default:
        L1 = 4 * n - 3;
        L2 = 2 * n + 3;
        pi1 = 3;
        pi2 = 2;
        break;
    }
    if (L1 > 0) segments.push({ blocks128: L1, piCode: DAB_P_CODES[pi1 - 1] });
    if (L2 > 0) segments.push({ blocks128: L2, piCode: DAB_P_CODES[pi2 - 1] });
  } else if (protectionType === 'EEP-B') {
    const n = Math.floor(bitrateKbps / 32);
    const L1 = 24 * n - 3;
    const L2 = 3;
    let pi1 = 10;
    let pi2 = 9;
    switch (protectionLevel) {
      case 1:
        pi1 = 10;
        pi2 = 9;
        break;
      case 2:
        pi1 = 6;
        pi2 = 5;
        break;
      case 3:
        pi1 = 4;
        pi2 = 3;
        break;
      case 4:
      default:
        pi1 = 2;
        pi2 = 1;
        break;
    }
    if (L1 > 0) segments.push({ blocks128: L1, piCode: DAB_P_CODES[pi1 - 1] });
    if (L2 > 0) segments.push({ blocks128: L2, piCode: DAB_P_CODES[pi2 - 1] });
  } else {
    // Classic DAB UEP
    const entry =
      UEP_PROFILE_TABLE.find(
        (p) => p.bitRate === bitrateKbps && p.protLevel === protectionLevel,
      ) ?? UEP_PROFILE_TABLE[1];
    if (entry.L1 > 0) segments.push({ blocks128: entry.L1, piCode: DAB_P_CODES[entry.PI1 - 1] });
    if (entry.L2 > 0) segments.push({ blocks128: entry.L2, piCode: DAB_P_CODES[entry.PI2 - 1] });
    if (entry.L3 > 0) segments.push({ blocks128: entry.L3, piCode: DAB_P_CODES[entry.PI3 - 1] });
    if (entry.L4 > 0 && entry.PI4 > 0) {
      segments.push({ blocks128: entry.L4, piCode: DAB_P_CODES[entry.PI4 - 1] });
    }
  }

  return { bitrateKbps, outBits, outBytes, segments };
}

/**
 * Punctures an MSC mother codeword (`(outBits + 6) * 4` bits) according to `plan`.
 * Used by unit tests to verify exact EEP-A / EEP-B / UEP convolutional round-trips.
 */
export function punctureMscMother(motherBits: Uint8Array, plan: MscProtectionPlan): Uint8Array {
  // Compute exact punctured length first
  let totalOut = 0;
  for (const seg of plan.segments) {
    let onesPer32 = 0;
    for (let k = 0; k < 32; k++) onesPer32 += seg.piCode[k];
    totalOut += seg.blocks128 * 4 * onesPer32;
  }
  for (let k = 0; k < 24; k++) totalOut += PI_X[k];

  const out = new Uint8Array(totalOut);
  let src = 0;
  let dst = 0;
  for (const seg of plan.segments) {
    const pi = seg.piCode;
    for (let i = 0; i < seg.blocks128; i++) {
      for (let j = 0; j < 128; j++) {
        if (pi[j & 31] !== 0) {
          out[dst++] = motherBits[src];
        }
        src++;
      }
    }
  }
  for (let i = 0; i < 24; i++) {
    if (PI_X[i] !== 0) {
      out[dst++] = motherBits[src];
    }
    src++;
  }
  return out;
}

/**
 * Complete MSC Subchannel FEC Pipeline:
 *   CIF soft bits (`sizeCu * 64`) -> 16-frame Time Deinterleaver ->
 *   EEP/UEP Depuncturer -> 64-State Soft Viterbi -> PRBS Energy Dispersal ->
 *   24 ms logical frame (`3 * bitrateKbps` bytes).
 */
export class DabMscSubchannelDecoder {
  readonly bitrateKbps: number;
  readonly frameBytes: number;
  private readonly plan: MscProtectionPlan;
  private readonly deinterleaver: DabTimeDeinterleaver;
  private readonly viterbi: DabViterbiDecoder;
  private readonly prbs: Uint8Array;
  private readonly motherSoft: Int16Array;
  private readonly decodedBits: Uint8Array;

  constructor(
    sizeCu: number,
    bitrateKbps: number,
    protectionType: DabProtectionType,
    protectionLevel: number,
  ) {
    this.bitrateKbps = bitrateKbps;
    this.plan = buildMscProtectionPlan(bitrateKbps, protectionType, protectionLevel);
    this.frameBytes = this.plan.outBytes;
    this.deinterleaver = new DabTimeDeinterleaver(sizeCu * 64);
    this.viterbi = new DabViterbiDecoder(this.plan.outBits);
    this.prbs = buildDabPrbs(this.plan.outBits);
    this.motherSoft = new Int16Array(this.plan.outBits * 4 + 24);
    this.decodedBits = new Uint8Array(this.plan.outBits);
  }

  reset(): void {
    this.deinterleaver.reset();
  }

  /**
   * Decodes one incoming CIF subchannel soft-bit slice (`sizeCu * 64` Int16 values).
   * Returns a freshly allocated `3 * bitrateKbps`-byte 24 ms logical frame once the
   * 16-frame time deinterleaver has filled, or `null` during warmup.
   */
  processCif(cifSoftBits: Int16Array): Uint8Array | null {
    const deinterleaved = this.deinterleaver.push(cifSoftBits);
    if (!deinterleaved) return null;
    return this.decodeDeinterleaved(deinterleaved);
  }

  /**
   * Depunctures, Viterbi-decodes, and energy-dispersal-descrambles a single
   * already time-deinterleaved soft-bit block into `3 * bitrateKbps` bytes.
   */
  decodeDeinterleaved(softBits: Int16Array): Uint8Array {
    const mother = this.motherSoft;
    mother.fill(0);

    let inIdx = 0;
    let mIdx = 0;
    const inLen = softBits.length;

    for (const seg of this.plan.segments) {
      const pi = seg.piCode;
      for (let i = 0; i < seg.blocks128; i++) {
        for (let j = 0; j < 128; j++) {
          if (pi[j & 31] !== 0) {
            if (inIdx < inLen) mother[mIdx] = softBits[inIdx];
            inIdx++;
          }
          mIdx++;
        }
      }
    }

    for (let i = 0; i < 24; i++) {
      if (PI_X[i] !== 0) {
        if (inIdx < inLen) mother[mIdx] = softBits[inIdx];
        inIdx++;
      }
      mIdx++;
    }

    this.viterbi.decode(mother, this.decodedBits);

    // Energy dispersal descramble & MSB-first byte packing
    const out = new Uint8Array(this.frameBytes);
    const bits = this.decodedBits;
    const prbs = this.prbs;
    for (let byteIdx = 0; byteIdx < this.frameBytes; byteIdx++) {
      const base = byteIdx << 3;
      let b = 0;
      for (let k = 0; k < 8; k++) {
        b = (b << 1) | (bits[base + k] ^ prbs[base + k]);
      }
      out[byteIdx] = b;
    }
    return out;
  }
}
