import type {
  DecodedPacket,
  GsmCellInfo,
  GsmLiveState,
  GsmRawBurst,
} from '../types';

/**
 * GSM 2G BCCH / SCH / CCCH FEC, Fire code, and Layer 3 RR System Information Dissector.
 * Strictly decodes unencrypted public broadcast channels (FCCH, SCH, BCCH SI1/2/3/4/13, CCCH Paging).
 *
 * References:
 *  - 3GPP TS 45.002 (Bursts & 51-multiframe structure)
 *  - 3GPP TS 45.003 (SCH/BCCH convolutional coding, interleaving, Fire code)
 *  - 3GPP TS 44.018 (L3 RR System Information 1, 2, 3, 4, 13 & Paging)
 */

// ─── GSM Frequency / ARFCN Helpers ────────────────────────────────────────────

export interface GsmArfcnInfo {
  arfcn: number;
  band: 'P-GSM-900' | 'E-GSM-900' | 'R-GSM-900' | 'DCS-1800' | 'GSM-850' | 'PCS-1900';
  dlFreqHz: number;
}

/** Converts a downlink frequency (Hz) to the nearest GSM ARFCN & band, if inside a GSM band. */
export function freqHzToGsmArfcn(freqHz: number): GsmArfcnInfo | null {
  const mhz = freqHz / 1e6;
  // P-GSM-900: ARFCN 1..124 -> 935.2 .. 959.8 MHz
  if (mhz >= 935.1 && mhz <= 960.0) {
    const arfcn = Math.round((mhz - 935.0) / 0.2);
    if (arfcn >= 1 && arfcn <= 124) {
      return { arfcn, band: 'P-GSM-900', dlFreqHz: Math.round((935.0 + 0.2 * arfcn) * 1e6) };
    }
  }
  // E-GSM-900: ARFCN 975..1023 -> 925.2 .. 934.8 MHz; ARFCN 0 -> 935.0 MHz
  if (mhz >= 925.1 && mhz < 935.1) {
    const arfcn = Math.round((mhz - 935.0) / 0.2) + 1024;
    if (arfcn === 1024) {
      return { arfcn: 0, band: 'E-GSM-900', dlFreqHz: 935_000_000 };
    }
    if (arfcn >= 975 && arfcn <= 1023) {
      return {
        arfcn,
        band: 'E-GSM-900',
        dlFreqHz: Math.round((935.0 + 0.2 * (arfcn - 1024)) * 1e6),
      };
    }
  }
  // R-GSM-900 (GSM-R Railways): ARFCN 955..974 -> 921.2 .. 925.0 MHz
  if (mhz >= 921.1 && mhz < 925.1) {
    const arfcn = Math.round((mhz - 935.0) / 0.2) + 1024;
    if (arfcn >= 955 && arfcn <= 974) {
      return {
        arfcn,
        band: 'R-GSM-900',
        dlFreqHz: Math.round((935.0 + 0.2 * (arfcn - 1024)) * 1e6),
      };
    }
  }
  // GSM-850 (Americas): ARFCN 128..251 -> 869.2 .. 893.8 MHz
  if (mhz >= 869.1 && mhz <= 894.0) {
    const arfcn = Math.round((mhz - 869.2) / 0.2) + 128;
    if (arfcn >= 128 && arfcn <= 251) {
      return {
        arfcn,
        band: 'GSM-850',
        dlFreqHz: Math.round((869.2 + 0.2 * (arfcn - 128)) * 1e6),
      };
    }
  }
  // DCS-1800: ARFCN 512..885 -> 1805.2 .. 1879.8 MHz
  if (mhz >= 1805.1 && mhz <= 1880.0) {
    const arfcn = Math.round((mhz - 1805.2) / 0.2) + 512;
    if (arfcn >= 512 && arfcn <= 885) {
      return {
        arfcn,
        band: 'DCS-1800',
        dlFreqHz: Math.round((1805.2 + 0.2 * (arfcn - 512)) * 1e6),
      };
    }
  }
  return null;
}

export function gsmArfcnToFreqHz(arfcn: number): number | null {
  if (arfcn === 0) return 935_000_000;
  if (arfcn >= 1 && arfcn <= 124) return Math.round((935.0 + 0.2 * arfcn) * 1e6);
  if (arfcn >= 955 && arfcn <= 1023) return Math.round((935.0 + 0.2 * (arfcn - 1024)) * 1e6);
  if (arfcn >= 128 && arfcn <= 251) return Math.round((869.2 + 0.2 * (arfcn - 128)) * 1e6);
  if (arfcn >= 512 && arfcn <= 885) return Math.round((1805.2 + 0.2 * (arfcn - 512)) * 1e6);
  return null;
}

// ─── MCC / MNC Operator Lookup ────────────────────────────────────────────────

const GSM_OPERATORS: Record<string, string> = {
  // United Kingdom (MCC 234)
  '234-10': 'O2 UK',
  '234-11': 'O2 UK',
  '234-15': 'Vodafone UK',
  '234-20': 'Three UK',
  '234-30': 'EE (T-Mobile UK)',
  '234-31': 'EE (Virgin)',
  '234-32': 'EE',
  '234-33': 'EE (Orange UK)',
  '234-34': 'EE',
  '234-14': 'Network Rail (GSM-R)',
  '234-50': 'JT (Jersey)',
  '234-55': 'Sure (Guernsey)',
  '234-58': 'Manx Telecom',
  // Ireland (272)
  '272-01': 'Vodafone IE',
  '272-02': 'Three IE',
  '272-03': 'Eir IE',
  '272-05': 'Three IE',
  // Germany (262)
  '262-01': 'Telekom DE',
  '262-02': 'Vodafone DE',
  '262-03': 'O2 DE',
  '262-10': 'DB Netz (GSM-R)',
  // France (208)
  '208-01': 'Orange FR',
  '208-10': 'SFR FR',
  '208-15': 'Free FR',
  '208-20': 'Bouygues FR',
  '208-14': 'SNCF (GSM-R)',
  // Netherlands (204)
  '204-04': 'Vodafone NL',
  '204-08': 'KPN NL',
  '204-16': 'Odido NL',
  // Spain (214), Italy (222), Poland (260), Sweden (240)
  '214-01': 'Vodafone ES',
  '214-03': 'Orange ES',
  '214-07': 'Movistar ES',
  '222-01': 'TIM IT',
  '222-10': 'Vodafone IT',
  '222-88': 'WindTre IT',
  '260-01': 'Plus PL',
  '260-02': 'T-Mobile PL',
  '260-03': 'Orange PL',
  '240-01': 'Telia SE',
  '240-07': 'Tele2 SE',
  // Switzerland (228) & Norway (242)
  '228-01': 'Swisscom CH',
  '228-02': 'Sunrise CH',
  '228-03': 'Salt CH',
  '242-01': 'Telenor NO',
  '242-02': 'Telia NO',
  '242-14': 'Ice NO',
  // North America (310/311/302)
  '310-260': 'T-Mobile US',
  '310-410': 'AT&T US',
  '311-480': 'Verizon US',
  '302-220': 'Telus CA',
  '302-610': 'Bell CA',
  '302-720': 'Rogers CA',
  // Japan (440)
  '440-10': 'NTT Docomo JP',
  '440-20': 'SoftBank JP',
  '440-50': 'KDDI au JP',
  '440-51': 'KDDI au JP',
  // Australia (505)
  '505-01': 'Telstra AU',
  '505-02': 'Optus AU',
  '505-03': 'Vodafone AU',
};

const MCC_COUNTRIES: Record<number, string> = {
  204: 'Netherlands',
  206: 'Belgium',
  208: 'France',
  214: 'Spain',
  222: 'Italy',
  228: 'Switzerland',
  232: 'Austria',
  234: 'United Kingdom',
  235: 'United Kingdom',
  238: 'Denmark',
  240: 'Sweden',
  242: 'Norway',
  244: 'Finland',
  260: 'Poland',
  262: 'Germany',
  272: 'Ireland',
  302: 'Canada',
  310: 'United States',
  311: 'United States',
  440: 'Japan',
  441: 'Japan',
  505: 'Australia',
  530: 'New Zealand',
};

export function lookupGsmOperator(mcc: number, mnc: number): {
  operator: string | null;
  country: string | null;
} {
  const mnc2 = String(mnc).padStart(2, '0');
  const mnc3 = String(mnc).padStart(3, '0');
  const operator = GSM_OPERATORS[`${mcc}-${mnc2}`] ?? GSM_OPERATORS[`${mcc}-${mnc3}`] ?? null;
  const country = MCC_COUNTRIES[mcc] ?? null;
  return { operator, country };
}

// ─── Rate-1/2 K=5 Convolutional Codec (3GPP TS 45.003 §4.1.3 & §4.7.3) ───────
// G0(D) = 1 + D^3 + D^4  (taps: u[k], u[k-3], u[k-4]) -> mask 0b11001 (0x19)
// G1(D) = 1 + D + D^3 + D^4 (taps: u[k], u[k-1], u[k-3], u[k-4]) -> mask 0b11011 (0x1B)

const NUM_STATES = 16; // 2^(K-1) where K=5
const CONV_OUT0 = new Uint8Array(NUM_STATES * 2);
const CONV_OUT1 = new Uint8Array(NUM_STATES * 2);
const CONV_NEXT = new Uint8Array(NUM_STATES * 2);

for (let st = 0; st < NUM_STATES; st++) {
  for (let bit = 0; bit < 2; bit++) {
    // State holds [u[k-1], u[k-2], u[k-3], u[k-4]] from MSB to LSB (bit 3..bit 0)
    const u1 = (st >> 3) & 1;
    const u3 = (st >> 1) & 1;
    const u4 = st & 1;
    const c0 = bit ^ u3 ^ u4;
    const c1 = bit ^ u1 ^ u3 ^ u4;
    const idx = (st << 1) | bit;
    CONV_OUT0[idx] = c0;
    CONV_OUT1[idx] = c1;
    CONV_NEXT[idx] = ((bit << 3) | (st >> 1)) & 0x0f;
  }
}

/** Encodes `bits` (which should include 4 trailing zero tail bits) with GSM rate-1/2 K=5 code. */
export function encodeGsmConv(bits: Uint8Array): Uint8Array {
  const out = new Uint8Array(bits.length * 2);
  let st = 0;
  for (let i = 0; i < bits.length; i++) {
    const b = bits[i] & 1;
    const idx = (st << 1) | b;
    out[i * 2] = CONV_OUT0[idx];
    out[i * 2 + 1] = CONV_OUT1[idx];
    st = CONV_NEXT[idx];
  }
  return out;
}

/**
 * Soft-decision Viterbi decoder for GSM rate-1/2 K=5 terminated convolutional code.
 * Soft-bit convention: negative => bit 0, positive => bit 1.
 * Returns `numBits` decoded bits (including the 4 tail bits).
 */
export function decodeGsmConvViterbi(softBits: Int8Array | Float32Array): Uint8Array {
  const numBits = softBits.length >> 1;
  const INF = 1e9;
  let prevMetrics = new Float32Array(NUM_STATES).fill(INF);
  let nextMetrics = new Float32Array(NUM_STATES).fill(INF);
  prevMetrics[0] = 0;

  const prevStateTbl = new Uint8Array(numBits * NUM_STATES);
  const prevBitTbl = new Uint8Array(numBits * NUM_STATES);

  for (let t = 0; t < numBits; t++) {
    const s0 = softBits[t * 2];
    const s1 = softBits[t * 2 + 1];
    nextMetrics.fill(INF);
    const rowOff = t * NUM_STATES;

    for (let st = 0; st < NUM_STATES; st++) {
      const pm = prevMetrics[st];
      if (pm >= INF * 0.5) continue;

      for (let bit = 0; bit < 2; bit++) {
        const idx = (st << 1) | bit;
        const exp0 = CONV_OUT0[idx] ? 1 : -1;
        const exp1 = CONV_OUT1[idx] ? 1 : -1;
        // Branch metric: minimize -sum(s_i * exp_i) (or equivalently penalize sign mismatch)
        const bm = -(s0 * exp0 + s1 * exp1);
        const cand = pm + bm;
        const ns = CONV_NEXT[idx];
        if (cand < nextMetrics[ns]) {
          nextMetrics[ns] = cand;
          prevStateTbl[rowOff + ns] = st;
          prevBitTbl[rowOff + ns] = bit;
        }
      }
    }

    const tmp = prevMetrics;
    prevMetrics = nextMetrics;
    nextMetrics = tmp;
  }

  // Terminated at state 0 (4 tail zeros)
  const decoded = new Uint8Array(numBits);
  let st = 0;
  for (let t = numBits - 1; t >= 0; t--) {
    const rowOff = t * NUM_STATES;
    decoded[t] = prevBitTbl[rowOff + st];
    st = prevStateTbl[rowOff + st];
  }
  return decoded;
}

// ─── SCH 10-bit CRC (3GPP TS 45.003 §4.7.2) ───────────────────────────────────
// g(D) = D^10 + D^8 + D^6 + D^5 + D^4 + D^2 + 1 -> 0b10101110101 = 0x575
// Parity bits p[0..9] are inverted (1 - remainder) so codeword mod g(D) == 0x3FF (all ones) or check directly.

const SCH_CRC_POLY = 0x575;

export function computeSchParity10(data25: Uint8Array): Uint8Array {
  // Polynomial division of (data25 * D^10) by g(D), then invert remainder bits
  const reg = new Uint8Array(35);
  for (let i = 0; i < 25; i++) reg[i] = data25[i] & 1;
  for (let i = 0; i < 25; i++) {
    if (reg[i]) {
      for (let k = 0; k <= 10; k++) {
        if ((SCH_CRC_POLY >> (10 - k)) & 1) {
          reg[i + k] ^= 1;
        }
      }
    }
  }
  const parity = new Uint8Array(10);
  for (let k = 0; k < 10; k++) {
    parity[k] = reg[25 + k] ^ 1; // inverted per 3GPP TS 45.003 §4.7.2
  }
  return parity;
}

export function verifySchCrc10(bits35: Uint8Array): boolean {
  if (bits35.length < 35) return false;
  const expected = computeSchParity10(bits35);
  for (let k = 0; k < 10; k++) {
    if ((bits35[25 + k] & 1) !== expected[k]) return false;
  }
  return true;
}

export interface DecodedSchPayload {
  bsic: number;
  ncc: number;
  bcc: number;
  t1: number;
  t2: number;
  t3Prime: number;
  t3: number;
  fn: number;
}

/**
 * Decodes 78 SCH soft bits (39 left + 39 right of the 64-bit sync sequence).
 * Returns BSIC & TDMA Frame Number if the 10-bit CRC passes.
 */
export function decodeGsmSch(soft78: Int8Array | Float32Array): DecodedSchPayload | null {
  if (soft78.length < 78) return null;
  const bits39 = decodeGsmConvViterbi(soft78.subarray(0, 78));
  if (!verifySchCrc10(bits39)) return null;

  // 3GPP TS 44.018 §9.1.30 / TS 45.002 §3.3.2.2.1 bit mapping (LSB-first inside fields):
  // bits[0..7]:   d0..d7 -> [T1(9), T1(10), BCC(0), BCC(1), BCC(2), NCC(0), NCC(1), NCC(2)]
  // Wait: TS 44.018 §9.1.30:
  //   Octet 1 (bits 0..7):  BSIC = bits[2..7] (bits 7..5 = NCC, bits 4..2 = BCC), T1_hi (bits 10..9) = bits[0..1]
  //   Actually exact 3GPP TS 45.003 / osmo-gsm standard bit ordering (a[0..24]):
  //     a[0..1]   = T1 bits 10..9  (T1 = (a[0]<<10)|(a[1]<<9)|...) -- wait: let's follow exact 3GPP TS 44.018 §9.1.30:
  //     Byte 0 (a[0..7], LSB-first per GSM 04.04):
  //       a[0] = T1(9), a[1] = T1(10), a[2] = BSIC(0)=BCC(0), a[3] = BCC(1), a[4] = BCC(2), a[5] = NCC(0), a[6] = NCC(1), a[7] = NCC(2)
  //     Byte 1 (a[8..15], LSB-first):
  //       a[8..15] = T1(1)..T1(8)
  //     Byte 2 (a[16..23], LSB-first):
  //       a[16] = T3'(1), a[17] = T3'(2), a[18..22] = T2(0..4), a[23] = T1(0)
  //     Byte 3 (a[24]):
  //       a[24] = T3'(0)
  const a = bits39;
  const bcc = (a[2] & 1) | ((a[3] & 1) << 1) | ((a[4] & 1) << 2);
  const ncc = (a[5] & 1) | ((a[6] & 1) << 1) | ((a[7] & 1) << 2);
  const bsic = (ncc << 3) | bcc;

  let t1 = (a[23] & 1);
  for (let i = 0; i < 8; i++) t1 |= (a[8 + i] & 1) << (i + 1);
  t1 |= (a[0] & 1) << 9;
  t1 |= (a[1] & 1) << 10;

  let t2 = 0;
  for (let i = 0; i < 5; i++) t2 |= (a[18 + i] & 1) << i;

  const t3Prime = (a[24] & 1) | ((a[16] & 1) << 1) | ((a[17] & 1) << 2);
  if (t2 > 25 || t3Prime > 4) return null;

  const t3 = 10 * t3Prime + 1;
  // FN = 51 * ((t3 - t2) mod 26) + t3 + 51 * 26 * t1
  const diff = (t3 - t2 + 26) % 26;
  const fn = 51 * diff + t3 + 51 * 26 * t1;

  return { bsic, ncc, bcc, t1, t2, t3Prime, t3, fn };
}

/** Encodes BSIC & TDMA Frame Number into 78 SCH coded bits (for loopback/tests). */
export function encodeGsmSchBits(ncc: number, bcc: number, fn: number): Uint8Array {
  const t1 = Math.floor(fn / (51 * 26)) & 0x7ff;
  const t2 = fn % 26;
  const t3 = fn % 51;
  const t3Prime = Math.floor((t3 - 1) / 10) & 0x7;

  const a = new Uint8Array(39);
  a[0] = (t1 >> 9) & 1;
  a[1] = (t1 >> 10) & 1;
  a[2] = bcc & 1;
  a[3] = (bcc >> 1) & 1;
  a[4] = (bcc >> 2) & 1;
  a[5] = ncc & 1;
  a[6] = (ncc >> 1) & 1;
  a[7] = (ncc >> 2) & 1;
  for (let i = 0; i < 8; i++) a[8 + i] = (t1 >> (i + 1)) & 1;
  a[16] = (t3Prime >> 1) & 1;
  a[17] = (t3Prime >> 2) & 1;
  for (let i = 0; i < 5; i++) a[18 + i] = (t2 >> i) & 1;
  a[23] = t1 & 1;
  a[24] = t3Prime & 1;

  const parity = computeSchParity10(a);
  for (let k = 0; k < 10; k++) a[25 + k] = parity[k];
  // a[35..38] are 4 zero tail bits
  return encodeGsmConv(a);
}

// ─── BCCH / CCCH 40-bit Fire Code & Interleaver (3GPP TS 45.003 §4.1) ────────
// Generator polynomial: g(D) = (D^23 + 1)(D^17 + D^3 + 1)
//   = D^40 + D^26 + D^23 + D^17 + D^3 + 1
// Non-zero exponents from degree 40 down to 0: [40, 26, 23, 17, 3, 0]
// Parity bits p[0..39] are inverted (1 - remainder).

const FIRE_TAPS = [0, 14, 17, 23, 37, 40]; // offsets k = 40 - deg

export function computeGsmFireParity40(data184: Uint8Array): Uint8Array {
  const reg = new Uint8Array(224);
  for (let i = 0; i < 184; i++) reg[i] = data184[i] & 1;
  for (let i = 0; i < 184; i++) {
    if (reg[i]) {
      for (let t = 0; t < FIRE_TAPS.length; t++) {
        reg[i + FIRE_TAPS[t]] ^= 1;
      }
    }
  }
  const parity = new Uint8Array(40);
  for (let k = 0; k < 40; k++) {
    parity[k] = reg[184 + k] ^ 1;
  }
  return parity;
}

export function verifyGsmFireCrc40(bits224: Uint8Array): boolean {
  if (bits224.length < 224) return false;
  const expected = computeGsmFireParity40(bits224);
  for (let k = 0; k < 40; k++) {
    if ((bits224[184 + k] & 1) !== expected[k]) return false;
  }
  return true;
}

/**
 * GSM 45.003 §4.1.4 Block Rectangular Interleaver (456 coded bits <-> 4 bursts × 114 bits).
 *   B = k mod 4
 *   j = 2 * ((49 * k) mod 57) + ((k mod 8) >> 2)
 */
export function interleaveGsmControlBlock(coded456: Uint8Array): Uint8Array[] {
  const bursts = [
    new Uint8Array(114),
    new Uint8Array(114),
    new Uint8Array(114),
    new Uint8Array(114),
  ];
  for (let k = 0; k < 456; k++) {
    const b = k & 3;
    const j = 2 * ((49 * k) % 57) + ((k & 7) >> 2);
    bursts[b][j] = coded456[k] & 1;
  }
  return bursts;
}

export function deinterleaveGsmControlBlock(bursts4: Int8Array[]): Int8Array {
  const out = new Int8Array(456);
  for (let k = 0; k < 456; k++) {
    const b = k & 3;
    const j = 2 * ((49 * k) % 57) + ((k & 7) >> 2);
    out[k] = bursts4[b][j];
  }
  return out;
}

/** Encodes a 23-byte (184-bit) GSM L2/L3 BCCH block into 4 interleaved 114-bit normal bursts. */
export function encodeGsmControlBlock(l2Bytes23: Uint8Array): Uint8Array[] {
  const bits228 = new Uint8Array(228);
  for (let byteIdx = 0; byteIdx < 23; byteIdx++) {
    const v = l2Bytes23[byteIdx] ?? 0x2b;
    // GSM transmits L2 octets LSB-first (bit 0 first on air)
    for (let b = 0; b < 8; b++) {
      bits228[byteIdx * 8 + b] = (v >> b) & 1;
    }
  }
  const parity = computeGsmFireParity40(bits228);
  for (let k = 0; k < 40; k++) bits228[184 + k] = parity[k];
  // bits228[224..227] are 4 zero tail bits
  const coded456 = encodeGsmConv(bits228);
  return interleaveGsmControlBlock(coded456);
}

/** Decodes 4 consecutive TS0 Normal Bursts (each 114 soft bits) into 23 L2 bytes if Fire CRC passes. */
export function decodeGsmControlBlock(bursts4: Int8Array[]): Uint8Array | null {
  if (bursts4.length !== 4) return null;
  for (let i = 0; i < 4; i++) {
    if (bursts4[i].length < 114) return null;
  }
  const deint = deinterleaveGsmControlBlock(bursts4);
  const bits228 = decodeGsmConvViterbi(deint);
  if (!verifyGsmFireCrc40(bits228)) return null;

  const bytes = new Uint8Array(23);
  for (let byteIdx = 0; byteIdx < 23; byteIdx++) {
    let v = 0;
    for (let b = 0; b < 8; b++) {
      v |= (bits228[byteIdx * 8 + b] & 1) << b;
    }
    bytes[byteIdx] = v;
  }
  return bytes;
}

// ─── Layer 3 RR System Information Dissector (3GPP TS 44.018) ────────────────

export interface DecodedGsmL3Message {
  msgType: number;
  msgName: string;
  mcc?: number;
  mnc?: number;
  operator?: string | null;
  country?: string | null;
  lac?: number;
  cellId?: number;
  gprsSupported?: boolean;
  neighbours?: number[];
  isPaging?: boolean;
  pagingSummary?: string;
  summary: string;
  rawHex: string;
}

function parseLai(bytes: Uint8Array, off: number): { mcc: number; mnc: number; lac: number } | null {
  if (off + 5 > bytes.length) return null;
  const b0 = bytes[off];
  const b1 = bytes[off + 1];
  const b2 = bytes[off + 2];
  const mcc1 = b0 & 0x0f;
  const mcc2 = (b0 >> 4) & 0x0f;
  const mcc3 = b1 & 0x0f;
  const mnc3 = (b1 >> 4) & 0x0f;
  const mnc1 = b2 & 0x0f;
  const mnc2 = (b2 >> 4) & 0x0f;
  if (mcc1 > 9 || mcc2 > 9 || mcc3 > 9 || mnc1 > 9 || mnc2 > 9) return null;
  const mcc = mcc1 * 100 + mcc2 * 10 + mcc3;
  const mnc = mnc3 === 0x0f ? mnc1 * 10 + mnc2 : mnc1 * 100 + mnc2 * 10 + mnc3;
  const lac = (bytes[off + 3] << 8) | bytes[off + 4];
  return { mcc, mnc, lac };
}

/** Decodes GSM Bit Map 0 (16 bytes -> ARFCNs 1..124) used in SI1/SI2. */
function parseBitMap0Arfcns(bytes: Uint8Array, off: number): number[] {
  if (off + 16 > bytes.length) return [];
  // Format ID bits (top 2 bits of byte 0 == 00 => Bit Map 0)
  if ((bytes[off] & 0xc0) !== 0x00) return [];
  const list: number[] = [];
  // Bit 3..0 of byte 0 -> ARFCN 124..121; bytes 1..15 -> ARFCN 120..1
  let arfcn = 124;
  for (let bit = 3; bit >= 0; bit--) {
    if ((bytes[off] >> bit) & 1) list.push(arfcn);
    arfcn--;
  }
  for (let i = 1; i < 16; i++) {
    for (let bit = 7; bit >= 0; bit--) {
      if ((bytes[off + i] >> bit) & 1) list.push(arfcn);
      arfcn--;
    }
  }
  return list.sort((a, b) => a - b);
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0').toUpperCase();
  }
  return out;
}

/** Dissects a 23-byte GSM BCCH/CCCH LAPDm pseudo-length L3 message. */
export function dissectGsmL2Block(bytes23: Uint8Array): DecodedGsmL3Message | null {
  if (bytes23.length < 23) return null;
  const rawHex = bytesToHex(bytes23);
  // Byte 0: L2 Pseudo Length (bits 7..2 = length in octets, bits 1..0 = 01)
  const l2PseudoLen = (bytes23[0] >> 2) & 0x3f;
  const pd = bytes23[1] & 0x0f; // Protocol Discriminator: 0x06 = Radio Resources Management (RR)
  if (pd !== 0x06) {
    return null;
  }
  const msgType = bytes23[2] & 0x3f;

  // SI Type 3 (0x1B): Cell Identity (2B) + LAI (5B) + Control Channel Desc (3B) + Cell Options (1B) + Cell Sel (2B) + RACH (3B) + Rest Octets
  if (msgType === 0x1b && l2PseudoLen >= 18) {
    const cellId = (bytes23[3] << 8) | bytes23[4];
    const lai = parseLai(bytes23, 5);
    if (!lai) return null;
    const { operator, country } = lookupGsmOperator(lai.mcc, lai.mnc);
    // SI3 Rest Octets byte 19 (optional GPRS indicator in bit 7 after optional fields; simplified check)
    const restStart = 19;
    const gprsSupported = bytes23[restStart] !== 0x2b;
    const opStr = operator ?? `MCC ${lai.mcc} / MNC ${String(lai.mnc).padStart(2, '0')}`;
    return {
      msgType,
      msgName: 'SI3 (Cell ID & LAI)',
      mcc: lai.mcc,
      mnc: lai.mnc,
      operator,
      country,
      lac: lai.lac,
      cellId,
      gprsSupported,
      summary: `SI3 · ${opStr} · LAC ${lai.lac} · CI ${cellId}`,
      rawHex,
    };
  }

  // SI Type 4 (0x1C): LAI (5B) + Cell Sel (2B) + RACH (3B)
  if (msgType === 0x1c && l2PseudoLen >= 12) {
    const lai = parseLai(bytes23, 3);
    if (!lai) return null;
    const { operator, country } = lookupGsmOperator(lai.mcc, lai.mnc);
    const opStr = operator ?? `MCC ${lai.mcc} / MNC ${String(lai.mnc).padStart(2, '0')}`;
    return {
      msgType,
      msgName: 'SI4 (LAI & Cell Select)',
      mcc: lai.mcc,
      mnc: lai.mnc,
      operator,
      country,
      lac: lai.lac,
      summary: `SI4 · ${opStr} · LAC ${lai.lac}`,
      rawHex,
    };
  }

  // SI Type 1 (0x19): Cell Channel Description (16B) + RACH Control (3B)
  if (msgType === 0x19) {
    const arfcns = parseBitMap0Arfcns(bytes23, 3);
    return {
      msgType,
      msgName: 'SI1 (Cell Channels)',
      neighbours: arfcns,
      summary:
        arfcns.length > 0
          ? `SI1 · Cell ARFCNs: ${arfcns.slice(0, 8).join(', ')}${arfcns.length > 8 ? '…' : ''}`
          : 'SI1 · Cell Channel Description',
      rawHex,
    };
  }

  // SI Type 2 (0x1A): Neighbour Cell Description (16B)
  if (msgType === 0x1a) {
    const arfcns = parseBitMap0Arfcns(bytes23, 3);
    return {
      msgType,
      msgName: 'SI2 (Neighbour Cells)',
      neighbours: arfcns,
      summary:
        arfcns.length > 0
          ? `SI2 · ${arfcns.length} Neighbour ARFCNs: ${arfcns.slice(0, 6).join(', ')}${arfcns.length > 6 ? '…' : ''}`
          : 'SI2 · Neighbour Cell Description',
      rawHex,
    };
  }

  // SI Type 13 (0x00): GPRS/EDGE Cell Options
  if (msgType === 0x00) {
    return {
      msgType,
      msgName: 'SI13 (GPRS/EDGE)',
      gprsSupported: true,
      summary: 'SI13 · GPRS/EDGE Broadcast Active',
      rawHex,
    };
  }

  // Paging Request Type 1 (0x21), Type 2 (0x22), Type 3 (0x24)
  if (msgType === 0x21 || msgType === 0x22 || msgType === 0x24) {
    const pType = msgType === 0x21 ? 1 : msgType === 0x22 ? 2 : 3;
    return {
      msgType,
      msgName: `Paging Request Type ${pType}`,
      isPaging: true,
      pagingSummary: `CCCH Paging Type ${pType}`,
      summary: `CCCH Paging Request Type ${pType} (public tower alert)`,
      rawHex,
    };
  }

  return {
    msgType,
    msgName: `RR 0x${msgType.toString(16).padStart(2, '0').toUpperCase()}`,
    summary: `RR Message 0x${msgType.toString(16).padStart(2, '0').toUpperCase()}`,
    rawHex,
  };
}

/** Builds a valid 23-byte GSM System Information Type 3 block (for loopback/unit tests). */
export function buildSyntheticGsmSi3Block(opts: {
  mcc: number;
  mnc: number;
  lac: number;
  cellId: number;
}): Uint8Array {
  const b = new Uint8Array(23).fill(0x2b); // GSM padding octet
  b[0] = (18 << 2) | 0x01; // L2 pseudo length = 18
  b[1] = 0x06; // RR Protocol Discriminator
  b[2] = 0x1b; // System Information Type 3
  b[3] = (opts.cellId >> 8) & 0xff;
  b[4] = opts.cellId & 0xff;

  const mccStr = String(opts.mcc).padStart(3, '0');
  const m1 = Number(mccStr[0]);
  const m2 = Number(mccStr[1]);
  const m3 = Number(mccStr[2]);
  const is3DigitMnc = opts.mnc >= 100;
  const mncStr = String(opts.mnc).padStart(is3DigitMnc ? 3 : 2, '0');
  const n1 = Number(mncStr[0]);
  const n2 = Number(mncStr[1]);
  const n3 = is3DigitMnc ? Number(mncStr[2]) : 0x0f;

  b[5] = ((m2 & 0x0f) << 4) | (m1 & 0x0f);
  b[6] = ((n3 & 0x0f) << 4) | (m3 & 0x0f);
  b[7] = ((n2 & 0x0f) << 4) | (n1 & 0x0f);
  b[8] = (opts.lac >> 8) & 0xff;
  b[9] = opts.lac & 0xff;
  // Control Channel Description (3B): ATT=1, BS_AG_BLKS_RES=1, CCCH_CONF=0, BS_PA_MFRMS=2, T3212=10
  b[10] = 0x48;
  b[11] = 0x02;
  b[12] = 0x0a;
  // Cell Options (1B) + Cell Selection (2B) + RACH Control (3B)
  b[13] = 0x62;
  b[14] = 0x00;
  b[15] = 0x05;
  b[16] = 0x10;
  b[17] = 0x00;
  b[18] = 0x00;
  b[19] = 0x80; // SI3 rest octet indicating GPRS present
  return b;
}

// ─── Live GSM Session Tracker ─────────────────────────────────────────────────

export class GsmSessionTracker {
  private freqHz = 0;
  private fcchLocked = false;
  private schLocked = false;
  private snrDb = 0;
  private cfoHz = 0;
  private ppmError: number | null = null;
  private ppmSamples: number[] = [];
  private arfcn: number | null = null;
  private band: string | null = null;
  private bsic: number | null = null;
  private ncc: number | null = null;
  private bcc: number | null = null;
  private frameNumber: number | null = null;
  private mcc: number | null = null;
  private mnc: number | null = null;
  private operator: string | null = null;
  private country: string | null = null;
  private lac: number | null = null;
  private cellId: number | null = null;
  private gprsSupported: boolean | null = null;
  private neighbourArfcns = new Set<number>();
  private fcchCount = 0;
  private schCount = 0;
  private bcchCount = 0;
  private pagingCount = 0;
  private seenCells = new Map<string, GsmCellInfo>();
  private nbQueue: Int8Array[] = [];
  private lastPacketEmitByKey = new Map<string, number>();

  reset(): void {
    this.fcchLocked = false;
    this.schLocked = false;
    this.snrDb = 0;
    this.cfoHz = 0;
    this.ppmError = null;
    this.ppmSamples = [];
    this.arfcn = null;
    this.band = null;
    this.bsic = null;
    this.ncc = null;
    this.bcc = null;
    this.frameNumber = null;
    this.mcc = null;
    this.mnc = null;
    this.operator = null;
    this.country = null;
    this.lac = null;
    this.cellId = null;
    this.gprsSupported = null;
    this.neighbourArfcns.clear();
    this.fcchCount = 0;
    this.schCount = 0;
    this.bcchCount = 0;
    this.pagingCount = 0;
    this.seenCells.clear();
    this.nbQueue = [];
    this.lastPacketEmitByKey.clear();
  }

  /** Process one raw GSM burst from the PHY scanner; returns any newly decoded packets. */
  ingestBurst(burst: GsmRawBurst): DecodedPacket[] {
    const packets: DecodedPacket[] = [];
    if (this.freqHz > 0 && Math.abs(burst.freqHz - this.freqHz) > 80_000) {
      // Retuned to a different ARFCN — clear per-channel lock state, keep seenCells history
      this.fcchLocked = false;
      this.schLocked = false;
      this.ppmSamples = [];
      this.bsic = null;
      this.ncc = null;
      this.bcc = null;
      this.frameNumber = null;
      this.mcc = null;
      this.mnc = null;
      this.operator = null;
      this.country = null;
      this.lac = null;
      this.cellId = null;
      this.gprsSupported = null;
      this.neighbourArfcns.clear();
      this.nbQueue = [];
    }

    this.freqHz = burst.freqHz;
    this.snrDb = burst.snrDb;
    const arfcnInfo = freqHzToGsmArfcn(burst.freqHz);
    if (arfcnInfo) {
      this.arfcn = arfcnInfo.arfcn;
      this.band = arfcnInfo.band;
    }

    if (burst.kind === 'fcch') {
      this.fcchLocked = true;
      this.fcchCount++;
      this.cfoHz = burst.cfoHz;
      if (burst.ppmError !== null && Number.isFinite(burst.ppmError)) {
        this.ppmSamples.push(burst.ppmError);
        if (this.ppmSamples.length > 24) this.ppmSamples.shift();
        // Trimmed median for outlier-proof RTL-SDR PPM calibration
        const sorted = [...this.ppmSamples].sort((a, b) => a - b);
        this.ppmError = Number(sorted[sorted.length >> 1].toFixed(2));
      }
      return packets;
    }

    if (burst.kind === 'sch' && burst.softBits) {
      const sch = decodeGsmSch(burst.softBits);
      if (sch) {
        this.schLocked = true;
        this.schCount++;
        this.bsic = sch.bsic;
        this.ncc = sch.ncc;
        this.bcc = sch.bcc;
        this.frameNumber = sch.fn;
        this.cfoHz = burst.cfoHz;
        if (burst.ppmError !== null && Number.isFinite(burst.ppmError) && this.ppmError === null) {
          this.ppmError = Number(burst.ppmError.toFixed(2));
        }
        this.upsertSeenCell(burst.timestampMs);

        const key = `sch-${this.arfcn ?? Math.round(burst.freqHz / 1000)}-${sch.bsic}`;
        const lastEmit = this.lastPacketEmitByKey.get(key) ?? 0;
        if (burst.timestampMs - lastEmit >= 10_000) {
          this.lastPacketEmitByKey.set(key, burst.timestampMs);
          packets.push(this.buildPacket(
            burst,
            'SCH',
            `ARFCN ${this.arfcn ?? '?'}`,
            `GSM SCH · BSIC ${sch.ncc}-${sch.bcc} · FN ${sch.fn} · CFO ${burst.cfoHz >= 0 ? '+' : ''}${Math.round(burst.cfoHz)} Hz`,
            {
              arfcn: this.arfcn,
              band: this.band,
              bsic: sch.bsic,
              ncc: sch.ncc,
              bcc: sch.bcc,
              frameNumber: sch.fn,
              ppmError: this.ppmError,
            },
            '',
          ));
        }
      }
      return packets;
    }

    if (burst.kind === 'nb' && burst.softBits && burst.softBits.length >= 114) {
      this.nbQueue.push(burst.softBits.subarray(0, 114));
      if (this.nbQueue.length > 4) {
        this.nbQueue.shift();
      }
      if (this.nbQueue.length === 4) {
        const l2 = decodeGsmControlBlock(this.nbQueue);
        if (l2) {
          // Consume the 4 bursts cleanly once decoded
          this.nbQueue = [];
          const msg = dissectGsmL2Block(l2);
          if (msg) {
            if (msg.isPaging) {
              this.pagingCount++;
            } else {
              this.bcchCount++;
            }
            if (msg.mcc !== undefined) this.mcc = msg.mcc;
            if (msg.mnc !== undefined) this.mnc = msg.mnc;
            if (msg.operator !== undefined) this.operator = msg.operator;
            if (msg.country !== undefined) this.country = msg.country;
            if (msg.lac !== undefined) this.lac = msg.lac;
            if (msg.cellId !== undefined) this.cellId = msg.cellId;
            if (msg.gprsSupported !== undefined) this.gprsSupported = msg.gprsSupported;
            if (msg.neighbours) {
              for (const n of msg.neighbours) this.neighbourArfcns.add(n);
            }
            this.upsertSeenCell(burst.timestampMs);

            const key = `bcch-${this.arfcn ?? 0}-${msg.msgType}-${this.cellId ?? 0}`;
            const lastEmit = this.lastPacketEmitByKey.get(key) ?? 0;
            const cooldownMs = msg.isPaging ? 4_000 : 8_000;
            if (burst.timestampMs - lastEmit >= cooldownMs) {
              this.lastPacketEmitByKey.set(key, burst.timestampMs);
              const src =
                this.operator ??
                (this.mcc !== null && this.mnc !== null
                  ? `${this.mcc}-${String(this.mnc).padStart(2, '0')}`
                  : `ARFCN ${this.arfcn ?? '?'}`);
              packets.push(this.buildPacket(
                burst,
                msg.msgName,
                src,
                msg.summary,
                {
                  messageType: msg.msgName,
                  arfcn: this.arfcn,
                  band: this.band,
                  bsic: this.bsic !== null ? `${this.ncc}-${this.bcc}` : null,
                  mcc: this.mcc,
                  mnc: this.mnc,
                  operator: this.operator,
                  country: this.country,
                  lac: this.lac,
                  cellId: this.cellId,
                  gprs: this.gprsSupported,
                  ppmError: this.ppmError,
                },
                msg.rawHex,
              ));
            }
          }
        }
      }
    }

    return packets;
  }

  private upsertSeenCell(nowMs: number): void {
    const key = `${this.arfcn ?? Math.round(this.freqHz / 1000)}-${this.bsic ?? 'x'}`;
    const existing = this.seenCells.get(key);
    this.seenCells.set(key, {
      key,
      freqHz: this.freqHz,
      arfcn: this.arfcn,
      band: this.band,
      bsic: this.bsic,
      ncc: this.ncc,
      bcc: this.bcc,
      mcc: this.mcc ?? existing?.mcc ?? null,
      mnc: this.mnc ?? existing?.mnc ?? null,
      operator: this.operator ?? existing?.operator ?? null,
      lac: this.lac ?? existing?.lac ?? null,
      cellId: this.cellId ?? existing?.cellId ?? null,
      snrDb: this.snrDb,
      cfoHz: this.cfoHz,
      ppmError: this.ppmError,
      hits: (existing?.hits ?? 0) + 1,
      lastSeenMs: nowMs,
    });
  }

  private buildPacket(
    burst: GsmRawBurst,
    phyTag: string,
    sourceLabel: string,
    summary: string,
    details: Record<string, string | number | boolean | null>,
    payloadHex: string,
  ): DecodedPacket {
    const payloadBytes: number[] = [];
    for (let i = 0; i + 1 < payloadHex.length; i += 2) {
      payloadBytes.push(parseInt(payloadHex.slice(i, i + 2), 16));
    }
    return {
      id: `gsm-${burst.timestampMs}-${Math.random().toString(36).slice(2, 7)}`,
      timestampMs: burst.timestampMs,
      freqHz: burst.freqHz,
      protocol: 'gsm',
      phyLabel: `2G GSM · ${phyTag}`,
      sf: 7,
      bandwidthHz: 200_000,
      codingRate: '1/2',
      syncWord: this.bsic ?? 0,
      snrDb: Number(burst.snrDb.toFixed(1)),
      cfoHz: Math.round(burst.cfoHz),
      crcValid: true,
      payloadHex,
      payloadBytes,
      sourceLabel,
      summary,
      details,
    };
  }

  getState(): GsmLiveState {
    return {
      fcchLocked: this.fcchLocked,
      schLocked: this.schLocked,
      freqHz: this.freqHz,
      arfcn: this.arfcn,
      band: this.band,
      snrDb: Number(this.snrDb.toFixed(1)),
      cfoHz: Math.round(this.cfoHz),
      ppmError: this.ppmError,
      bsic: this.bsic,
      ncc: this.ncc,
      bcc: this.bcc,
      frameNumber: this.frameNumber,
      mcc: this.mcc,
      mnc: this.mnc,
      operator: this.operator,
      country: this.country,
      lac: this.lac,
      cellId: this.cellId,
      gprsSupported: this.gprsSupported,
      neighbourArfcns: Array.from(this.neighbourArfcns).sort((a, b) => a - b).slice(0, 24),
      fcchCount: this.fcchCount,
      schCount: this.schCount,
      bcchCount: this.bcchCount,
      pagingCount: this.pagingCount,
      seenCells: Array.from(this.seenCells.values()).sort((a, b) => b.lastSeenMs - a.lastSeenMs),
    };
  }
}
