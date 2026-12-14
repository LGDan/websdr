/**
 * ETSI EN 300 401 Transmission Mode I (Band III, 174–230 MHz) standardized constants,
 * Phase Reference Symbol (PRS) tables, frequency interleaver, puncturing matrices,
 * and UK/European Band III channel frequencies.
 */

export const DAB_SAMPLE_RATE_HZ = 2_048_000;
export const DAB_MODE1_TF = 196_608; // 96 ms total frame samples @ 2.048 MSPS
export const DAB_MODE1_TNULL = 2_656; // Null symbol samples
export const DAB_MODE1_TU = 2_048; // Useful OFDM FFT size (1.0 ms -> 1 kHz spacing)
export const DAB_MODE1_TG = 504; // Guard interval / cyclic prefix samples
export const DAB_MODE1_TS = DAB_MODE1_TU + DAB_MODE1_TG; // 2,552 samples/symbol
export const DAB_MODE1_L = 76; // OFDM symbols per frame (PRS + 3 FIC + 72 MSC)
export const DAB_MODE1_K = 1_536; // Active subcarriers (-768..-1, +1..+768)

export interface DabChannelEntry {
  block: string;
  freqHz: number;
  ukHint?: string;
}

/** Standard European / UK Band III DAB frequency blocks (5A–13F). */
export const DAB_BAND3_CHANNELS: readonly DabChannelEntry[] = [
  { block: '5A', freqHz: 174_928_000 },
  { block: '5B', freqHz: 176_640_000 },
  { block: '5C', freqHz: 178_352_000 },
  { block: '5D', freqHz: 180_064_000 },
  { block: '6A', freqHz: 181_936_000 },
  { block: '6B', freqHz: 183_648_000 },
  { block: '6C', freqHz: 185_360_000 },
  { block: '6D', freqHz: 187_072_000 },
  { block: '7A', freqHz: 188_928_000 },
  { block: '7B', freqHz: 190_640_000 },
  { block: '7C', freqHz: 192_352_000 },
  { block: '7D', freqHz: 194_064_000 },
  { block: '8A', freqHz: 195_936_000 },
  { block: '8B', freqHz: 197_648_000 },
  { block: '8C', freqHz: 199_360_000 },
  { block: '8D', freqHz: 201_072_000 },
  { block: '9A', freqHz: 202_928_000 },
  { block: '9B', freqHz: 204_640_000 },
  { block: '9C', freqHz: 206_352_000 },
  { block: '9D', freqHz: 208_064_000 },
  { block: '10A', freqHz: 209_936_000 },
  { block: '10B', freqHz: 211_648_000 },
  { block: '10C', freqHz: 213_360_000 },
  { block: '10D', freqHz: 215_072_000 },
  { block: '11A', freqHz: 216_928_000, ukHint: 'SDL National' },
  { block: '11B', freqHz: 218_640_000, ukHint: 'London 3' },
  { block: '11C', freqHz: 220_352_000 },
  { block: '11D', freqHz: 222_064_000, ukHint: 'D1 National' },
  { block: '12A', freqHz: 223_936_000, ukHint: 'London 2' },
  { block: '12B', freqHz: 225_648_000, ukHint: 'BBC National' },
  { block: '12C', freqHz: 227_360_000, ukHint: 'London 1' },
  { block: '12D', freqHz: 229_072_000 },
];

export const UK_LONDON_DAB_PRESETS: readonly DabChannelEntry[] = [
  { block: '12B', freqHz: 225_648_000, ukHint: 'BBC National' },
  { block: '11D', freqHz: 222_064_000, ukHint: 'D1 National' },
  { block: '11A', freqHz: 216_928_000, ukHint: 'SDL National' },
  { block: '12C', freqHz: 227_360_000, ukHint: 'London 1' },
  { block: '12A', freqHz: 223_936_000, ukHint: 'London 2' },
  { block: '11B', freqHz: 218_640_000, ukHint: 'London 3' },
];

// ETSI EN 300 401 Table 22: h_i(j) phase reference base sequences
const H_TABLES: readonly (readonly number[])[] = [
  [
    0, 2, 0, 0, 0, 0, 1, 1, 2, 0, 0, 0, 2, 2, 1, 1,
    0, 2, 0, 0, 0, 0, 1, 1, 2, 0, 0, 0, 2, 2, 1, 1,
  ],
  [
    0, 3, 2, 3, 0, 1, 3, 0, 2, 1, 2, 3, 2, 3, 3, 0,
    0, 3, 2, 3, 0, 1, 3, 0, 2, 1, 2, 3, 2, 3, 3, 0,
  ],
  [
    0, 0, 0, 2, 0, 2, 1, 3, 2, 2, 0, 2, 2, 0, 1, 3,
    0, 0, 0, 2, 0, 2, 1, 3, 2, 2, 0, 2, 2, 0, 1, 3,
  ],
  [
    0, 1, 2, 1, 0, 3, 3, 2, 2, 3, 2, 1, 2, 1, 3, 2,
    0, 1, 2, 1, 0, 3, 3, 2, 2, 3, 2, 1, 2, 1, 3, 2,
  ],
];

// ETSI EN 300 401 Table 23: Mode I carrier blocks [kMin, kMax, i, n]
const MODE1_PHASE_BLOCKS: readonly [number, number, number, number][] = [
  [-768, -737, 0, 1],
  [-736, -705, 1, 2],
  [-704, -673, 2, 0],
  [-672, -641, 3, 1],
  [-640, -609, 0, 3],
  [-608, -577, 1, 2],
  [-576, -545, 2, 2],
  [-544, -513, 3, 3],
  [-512, -481, 0, 2],
  [-480, -449, 1, 1],
  [-448, -417, 2, 2],
  [-416, -385, 3, 3],
  [-384, -353, 0, 1],
  [-352, -321, 1, 2],
  [-320, -289, 2, 3],
  [-288, -257, 3, 3],
  [-256, -225, 0, 2],
  [-224, -193, 1, 2],
  [-192, -161, 2, 2],
  [-160, -129, 3, 1],
  [-128, -97, 0, 1],
  [-96, -65, 1, 3],
  [-64, -33, 2, 1],
  [-32, -1, 3, 2],
  [1, 32, 0, 3],
  [33, 64, 3, 1],
  [65, 96, 2, 1],
  [97, 128, 1, 1],
  [129, 160, 0, 2],
  [161, 192, 3, 2],
  [193, 224, 2, 1],
  [225, 256, 1, 0],
  [257, 288, 0, 2],
  [289, 320, 3, 2],
  [321, 352, 2, 3],
  [353, 384, 1, 3],
  [385, 416, 0, 0],
  [417, 448, 3, 2],
  [449, 480, 2, 1],
  [481, 512, 1, 3],
  [513, 544, 0, 3],
  [545, 576, 3, 3],
  [577, 608, 2, 3],
  [609, 640, 1, 0],
  [641, 672, 0, 3],
  [673, 704, 3, 0],
  [705, 736, 2, 1],
  [737, 768, 1, 1],
];

/**
 * Builds the 2048-bin Mode I Phase Reference Symbol (PRS) frequency-domain table:
 *   refRe[bin], refIm[bin] = exp(j * phi_k), with bin = (k >= 0 ? k : 2048 + k).
 */
export function buildMode1PrsTable(): { refRe: Float32Array; refIm: Float32Array } {
  const refRe = new Float32Array(DAB_MODE1_TU);
  const refIm = new Float32Array(DAB_MODE1_TU);

  for (const [kMin, kMax, i, n] of MODE1_PHASE_BLOCKS) {
    const h = H_TABLES[i];
    for (let k = kMin; k <= kMax; k++) {
      const quad = (h[k - kMin] + n) & 3;
      const bin = k >= 0 ? k : DAB_MODE1_TU + k;
      // cos(quad * pi/2), sin(quad * pi/2)
      if (quad === 0) {
        refRe[bin] = 1;
        refIm[bin] = 0;
      } else if (quad === 1) {
        refRe[bin] = 0;
        refIm[bin] = 1;
      } else if (quad === 2) {
        refRe[bin] = -1;
        refIm[bin] = 0;
      } else {
        refRe[bin] = 0;
        refIm[bin] = -1;
      }
    }
  }

  return { refRe, refIm };
}

/**
 * Builds the Mode I frequency de-interleaver mapping `n ∈ [0..1535] -> FFT bin ∈ [0..2047]`
 * per ETSI EN 300 401 Section 14.6.1.
 */
export function buildMode1FreqDeinterleaver(): Uint16Array {
  const map = new Uint16Array(DAB_MODE1_K);
  let pi = 0;
  let outIdx = 0;
  for (let i = 0; i < DAB_MODE1_TU; i++) {
    if (i > 0) {
      pi = (13 * pi + 511) & 2047;
    }
    if (pi === 1024 || pi < 256 || pi > 1792) continue;
    const carrier = pi - 1024; // [-768..-1, +1..+768]
    map[outIdx++] = carrier >= 0 ? carrier : DAB_MODE1_TU + carrier;
  }
  return map;
}

// ETSI EN 300 401 Table 29: Puncturing vectors PI_15, PI_16, and tail PI_X for FIC
export const PI_15 = new Uint8Array([
  1, 1, 1, 0, 1, 1, 1, 0, 1, 1, 1, 0, 1, 1, 1, 0,
  1, 1, 1, 0, 1, 1, 1, 0, 1, 1, 1, 0, 1, 1, 0, 0,
]);

export const PI_16 = new Uint8Array([
  1, 1, 1, 0, 1, 1, 1, 0, 1, 1, 1, 0, 1, 1, 1, 0,
  1, 1, 1, 0, 1, 1, 1, 0, 1, 1, 1, 0, 1, 1, 1, 0,
]);

export const PI_X = new Uint8Array([
  1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0,
  1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0,
]);

/**
 * ETSI EN 300 401 Table 29: All 24 puncturing vectors PI_1..PI_24 (0-indexed: DAB_P_CODES[pi - 1]).
 */
export const DAB_P_CODES: readonly Uint8Array[] = [
  new Uint8Array([1, 1, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]), // PI_1
  new Uint8Array([1, 1, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]), // PI_2
  new Uint8Array([1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]), // PI_3
  new Uint8Array([1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0]), // PI_4
  new Uint8Array([1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0]), // PI_5
  new Uint8Array([1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0]), // PI_6
  new Uint8Array([1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0]), // PI_7
  new Uint8Array([1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0]), // PI_8
  new Uint8Array([1, 1, 1, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0]), // PI_9
  new Uint8Array([1, 1, 1, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 1, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0]), // PI_10
  new Uint8Array([1, 1, 1, 0, 1, 1, 0, 0, 1, 1, 1, 0, 1, 1, 0, 0, 1, 1, 1, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0]), // PI_11
  new Uint8Array([1, 1, 1, 0, 1, 1, 0, 0, 1, 1, 1, 0, 1, 1, 0, 0, 1, 1, 1, 0, 1, 1, 0, 0, 1, 1, 1, 0, 1, 1, 0, 0]), // PI_12
  new Uint8Array([1, 1, 1, 0, 1, 1, 1, 0, 1, 1, 1, 0, 1, 1, 0, 0, 1, 1, 1, 0, 1, 1, 0, 0, 1, 1, 1, 0, 1, 1, 0, 0]), // PI_13
  new Uint8Array([1, 1, 1, 0, 1, 1, 1, 0, 1, 1, 1, 0, 1, 1, 0, 0, 1, 1, 1, 0, 1, 1, 1, 0, 1, 1, 1, 0, 1, 1, 0, 0]), // PI_14
  PI_15, // PI_15
  PI_16, // PI_16
  new Uint8Array([1, 1, 1, 1, 1, 1, 1, 0, 1, 1, 1, 0, 1, 1, 1, 0, 1, 1, 1, 0, 1, 1, 1, 0, 1, 1, 1, 0, 1, 1, 1, 0]), // PI_17
  new Uint8Array([1, 1, 1, 1, 1, 1, 1, 0, 1, 1, 1, 0, 1, 1, 1, 0, 1, 1, 1, 1, 1, 1, 1, 0, 1, 1, 1, 0, 1, 1, 1, 0]), // PI_18
  new Uint8Array([1, 1, 1, 1, 1, 1, 1, 0, 1, 1, 1, 1, 1, 1, 1, 0, 1, 1, 1, 1, 1, 1, 1, 0, 1, 1, 1, 0, 1, 1, 1, 0]), // PI_19
  new Uint8Array([1, 1, 1, 1, 1, 1, 1, 0, 1, 1, 1, 1, 1, 1, 1, 0, 1, 1, 1, 1, 1, 1, 1, 0, 1, 1, 1, 1, 1, 1, 1, 0]), // PI_20
  new Uint8Array([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 1, 1, 1, 1, 1, 1, 1, 0, 1, 1, 1, 1, 1, 1, 1, 0]), // PI_21
  new Uint8Array([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0]), // PI_22
  new Uint8Array([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0]), // PI_23
  new Uint8Array([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]), // PI_24
];

export interface UepProfileEntry {
  bitRate: number;
  protLevel: number;
  L1: number;
  L2: number;
  L3: number;
  L4: number;
  PI1: number;
  PI2: number;
  PI3: number;
  PI4: number; // -1 if L4 === 0
}

/**
 * ETSI EN 300 401 Chapter 11: UEP (Unequal Error Protection) puncturing profiles
 * for classic DAB MP2 audio subchannels.
 */
export const UEP_PROFILE_TABLE: readonly UepProfileEntry[] = [
  { bitRate: 32, protLevel: 5, L1: 3, L2: 4, L3: 17, L4: 0, PI1: 5, PI2: 3, PI3: 2, PI4: -1 },
  { bitRate: 32, protLevel: 4, L1: 3, L2: 3, L3: 18, L4: 0, PI1: 11, PI2: 6, PI3: 5, PI4: -1 },
  { bitRate: 32, protLevel: 3, L1: 3, L2: 4, L3: 14, L4: 3, PI1: 15, PI2: 9, PI3: 6, PI4: 8 },
  { bitRate: 32, protLevel: 2, L1: 3, L2: 4, L3: 14, L4: 3, PI1: 22, PI2: 13, PI3: 8, PI4: 13 },
  { bitRate: 32, protLevel: 1, L1: 3, L2: 5, L3: 13, L4: 3, PI1: 24, PI2: 17, PI3: 12, PI4: 17 },

  { bitRate: 48, protLevel: 5, L1: 4, L2: 3, L3: 26, L4: 3, PI1: 5, PI2: 4, PI3: 2, PI4: 3 },
  { bitRate: 48, protLevel: 4, L1: 3, L2: 4, L3: 26, L4: 3, PI1: 9, PI2: 6, PI3: 4, PI4: 6 },
  { bitRate: 48, protLevel: 3, L1: 3, L2: 4, L3: 26, L4: 3, PI1: 15, PI2: 10, PI3: 6, PI4: 9 },
  { bitRate: 48, protLevel: 2, L1: 3, L2: 4, L3: 26, L4: 3, PI1: 24, PI2: 14, PI3: 8, PI4: 15 },
  { bitRate: 48, protLevel: 1, L1: 3, L2: 5, L3: 25, L4: 3, PI1: 24, PI2: 18, PI3: 13, PI4: 18 },

  { bitRate: 56, protLevel: 5, L1: 6, L2: 10, L3: 23, L4: 3, PI1: 5, PI2: 4, PI3: 2, PI4: 3 },
  { bitRate: 56, protLevel: 4, L1: 6, L2: 10, L3: 23, L4: 3, PI1: 9, PI2: 6, PI3: 4, PI4: 5 },
  { bitRate: 56, protLevel: 3, L1: 6, L2: 12, L3: 21, L4: 3, PI1: 16, PI2: 7, PI3: 6, PI4: 9 },
  { bitRate: 56, protLevel: 2, L1: 6, L2: 10, L3: 23, L4: 3, PI1: 23, PI2: 13, PI3: 8, PI4: 13 },

  { bitRate: 64, protLevel: 5, L1: 6, L2: 9, L3: 31, L4: 2, PI1: 5, PI2: 3, PI3: 2, PI4: 3 },
  { bitRate: 64, protLevel: 4, L1: 6, L2: 9, L3: 33, L4: 0, PI1: 11, PI2: 6, PI3: 5, PI4: -1 },
  { bitRate: 64, protLevel: 3, L1: 6, L2: 12, L3: 27, L4: 3, PI1: 16, PI2: 8, PI3: 6, PI4: 9 },
  { bitRate: 64, protLevel: 2, L1: 6, L2: 10, L3: 29, L4: 3, PI1: 23, PI2: 13, PI3: 8, PI4: 13 },
  { bitRate: 64, protLevel: 1, L1: 6, L2: 11, L3: 28, L4: 3, PI1: 24, PI2: 18, PI3: 12, PI4: 18 },

  { bitRate: 80, protLevel: 5, L1: 6, L2: 10, L3: 41, L4: 3, PI1: 6, PI2: 3, PI3: 2, PI4: 3 },
  { bitRate: 80, protLevel: 4, L1: 6, L2: 10, L3: 41, L4: 3, PI1: 11, PI2: 6, PI3: 5, PI4: 6 },
  { bitRate: 80, protLevel: 3, L1: 6, L2: 11, L3: 40, L4: 3, PI1: 16, PI2: 8, PI3: 6, PI4: 7 },
  { bitRate: 80, protLevel: 2, L1: 6, L2: 10, L3: 41, L4: 3, PI1: 23, PI2: 13, PI3: 8, PI4: 13 },
  { bitRate: 80, protLevel: 1, L1: 6, L2: 10, L3: 41, L4: 3, PI1: 24, PI2: 7, PI3: 12, PI4: 18 },

  { bitRate: 96, protLevel: 5, L1: 7, L2: 9, L3: 53, L4: 3, PI1: 5, PI2: 4, PI3: 2, PI4: 4 },
  { bitRate: 96, protLevel: 4, L1: 7, L2: 10, L3: 52, L4: 3, PI1: 9, PI2: 6, PI3: 4, PI4: 6 },
  { bitRate: 96, protLevel: 3, L1: 6, L2: 12, L3: 51, L4: 3, PI1: 16, PI2: 9, PI3: 6, PI4: 10 },
  { bitRate: 96, protLevel: 2, L1: 6, L2: 10, L3: 53, L4: 3, PI1: 22, PI2: 12, PI3: 9, PI4: 12 },
  { bitRate: 96, protLevel: 1, L1: 6, L2: 13, L3: 50, L4: 3, PI1: 24, PI2: 18, PI3: 13, PI4: 19 },

  { bitRate: 112, protLevel: 5, L1: 14, L2: 17, L3: 50, L4: 3, PI1: 5, PI2: 4, PI3: 2, PI4: 5 },
  { bitRate: 112, protLevel: 4, L1: 11, L2: 21, L3: 49, L4: 3, PI1: 9, PI2: 6, PI3: 4, PI4: 8 },
  { bitRate: 112, protLevel: 3, L1: 11, L2: 23, L3: 47, L4: 3, PI1: 16, PI2: 8, PI3: 6, PI4: 9 },
  { bitRate: 112, protLevel: 2, L1: 11, L2: 21, L3: 49, L4: 3, PI1: 23, PI2: 12, PI3: 9, PI4: 14 },

  { bitRate: 128, protLevel: 5, L1: 12, L2: 19, L3: 62, L4: 3, PI1: 5, PI2: 3, PI3: 2, PI4: 4 },
  { bitRate: 128, protLevel: 4, L1: 11, L2: 21, L3: 61, L4: 3, PI1: 11, PI2: 6, PI3: 5, PI4: 7 },
  { bitRate: 128, protLevel: 3, L1: 11, L2: 22, L3: 60, L4: 3, PI1: 16, PI2: 9, PI3: 6, PI4: 10 },
  { bitRate: 128, protLevel: 2, L1: 11, L2: 21, L3: 61, L4: 3, PI1: 22, PI2: 12, PI3: 9, PI4: 14 },
  { bitRate: 128, protLevel: 1, L1: 11, L2: 20, L3: 62, L4: 3, PI1: 24, PI2: 17, PI3: 13, PI4: 19 },

  { bitRate: 160, protLevel: 5, L1: 11, L2: 19, L3: 87, L4: 3, PI1: 5, PI2: 4, PI3: 2, PI4: 4 },
  { bitRate: 160, protLevel: 4, L1: 11, L2: 23, L3: 83, L4: 3, PI1: 11, PI2: 6, PI3: 5, PI4: 9 },
  { bitRate: 160, protLevel: 3, L1: 11, L2: 24, L3: 82, L4: 3, PI1: 16, PI2: 8, PI3: 6, PI4: 11 },
  { bitRate: 160, protLevel: 2, L1: 11, L2: 21, L3: 85, L4: 3, PI1: 22, PI2: 11, PI3: 9, PI4: 13 },
  { bitRate: 160, protLevel: 1, L1: 11, L2: 22, L3: 84, L4: 3, PI1: 24, PI2: 18, PI3: 12, PI4: 19 },

  { bitRate: 192, protLevel: 5, L1: 11, L2: 20, L3: 110, L4: 3, PI1: 6, PI2: 4, PI3: 2, PI4: 5 },
  { bitRate: 192, protLevel: 4, L1: 11, L2: 22, L3: 108, L4: 3, PI1: 10, PI2: 6, PI3: 4, PI4: 9 },
  { bitRate: 192, protLevel: 3, L1: 11, L2: 24, L3: 106, L4: 3, PI1: 16, PI2: 10, PI3: 6, PI4: 11 },
  { bitRate: 192, protLevel: 2, L1: 11, L2: 20, L3: 110, L4: 3, PI1: 22, PI2: 13, PI3: 9, PI4: 13 },
  { bitRate: 192, protLevel: 1, L1: 11, L2: 21, L3: 109, L4: 3, PI1: 24, PI2: 20, PI3: 13, PI4: 24 },

  { bitRate: 224, protLevel: 5, L1: 12, L2: 22, L3: 131, L4: 3, PI1: 8, PI2: 6, PI3: 2, PI4: 6 },
  { bitRate: 224, protLevel: 4, L1: 12, L2: 26, L3: 127, L4: 3, PI1: 12, PI2: 8, PI3: 4, PI4: 11 },
  { bitRate: 224, protLevel: 3, L1: 11, L2: 20, L3: 134, L4: 3, PI1: 16, PI2: 10, PI3: 7, PI4: 9 },
  { bitRate: 224, protLevel: 2, L1: 11, L2: 22, L3: 132, L4: 3, PI1: 24, PI2: 16, PI3: 10, PI4: 15 },
  { bitRate: 224, protLevel: 1, L1: 11, L2: 24, L3: 130, L4: 3, PI1: 24, PI2: 20, PI3: 12, PI4: 20 },

  { bitRate: 256, protLevel: 5, L1: 11, L2: 24, L3: 154, L4: 3, PI1: 6, PI2: 5, PI3: 2, PI4: 5 },
  { bitRate: 256, protLevel: 4, L1: 11, L2: 24, L3: 154, L4: 3, PI1: 12, PI2: 9, PI3: 5, PI4: 10 },
  { bitRate: 256, protLevel: 3, L1: 11, L2: 27, L3: 151, L4: 3, PI1: 16, PI2: 10, PI3: 7, PI4: 10 },
  { bitRate: 256, protLevel: 2, L1: 11, L2: 22, L3: 156, L4: 3, PI1: 24, PI2: 14, PI3: 10, PI4: 13 },
  { bitRate: 256, protLevel: 1, L1: 11, L2: 26, L3: 152, L4: 3, PI1: 24, PI2: 19, PI3: 14, PI4: 18 },

  { bitRate: 320, protLevel: 5, L1: 11, L2: 26, L3: 200, L4: 3, PI1: 8, PI2: 5, PI3: 2, PI4: 6 },
  { bitRate: 320, protLevel: 4, L1: 11, L2: 25, L3: 201, L4: 3, PI1: 13, PI2: 9, PI3: 5, PI4: 10 },
  { bitRate: 320, protLevel: 2, L1: 11, L2: 26, L3: 200, L4: 3, PI1: 24, PI2: 17, PI3: 9, PI4: 17 },

  { bitRate: 384, protLevel: 5, L1: 11, L2: 27, L3: 247, L4: 3, PI1: 8, PI2: 6, PI3: 2, PI4: 7 },
  { bitRate: 384, protLevel: 3, L1: 11, L2: 24, L3: 250, L4: 3, PI1: 16, PI2: 9, PI3: 7, PI4: 10 },
  { bitRate: 384, protLevel: 1, L1: 12, L2: 28, L3: 245, L4: 3, PI1: 24, PI2: 20, PI3: 14, PI4: 23 },
];

/**
 * ETSI EN 300 401 Section 10 Energy Dispersal PRBS (x^9 + x^5 + 1, init all 1s).
 */
export function buildDabPrbs(numBits: number): Uint8Array {
  const out = new Uint8Array(numBits);
  const reg = new Uint8Array(9).fill(1);
  for (let i = 0; i < numBits; i++) {
    const bit = reg[8] ^ reg[4];
    out[i] = bit;
    for (let j = 8; j > 0; j--) {
      reg[j] = reg[j - 1];
    }
    reg[0] = bit;
  }
  return out;
}

export const DAB_FIC_PRBS = buildDabPrbs(768);

/**
 * ETSI EN 300 401 Table 7: Classic DAB UEP (Unequal Error Protection) table
 * indexed by 6-bit table index [0..63] -> [sizeCu, protectionLevel (1..5), bitrateKbps].
 */
export const UEP_TABLE: readonly [number, number, number][] = [
  [16, 5, 32], [21, 4, 32], [24, 3, 32], [29, 2, 32], [35, 1, 32],
  [24, 5, 48], [29, 4, 48], [35, 3, 48], [42, 2, 48], [52, 1, 48],
  [29, 5, 56], [35, 4, 56], [42, 3, 56], [52, 2, 56],
  [32, 5, 64], [42, 4, 64], [48, 3, 64], [58, 2, 64], [70, 1, 64],
  [40, 5, 80], [52, 4, 80], [58, 3, 80], [70, 2, 80], [84, 1, 80],
  [48, 5, 96], [58, 4, 96], [70, 3, 96], [84, 2, 96], [104, 1, 96],
  [58, 5, 112], [70, 4, 112], [84, 3, 112], [104, 2, 112],
  [64, 5, 128], [84, 4, 128], [96, 3, 128], [116, 2, 128], [140, 1, 128],
  [80, 5, 160], [104, 4, 160], [116, 3, 160], [140, 2, 160], [168, 1, 160],
  [96, 5, 192], [116, 4, 192], [140, 3, 192], [168, 2, 192], [208, 1, 192],
  [116, 5, 224], [140, 4, 224], [168, 3, 224], [208, 2, 224], [232, 1, 224],
  [128, 5, 256], [168, 4, 256], [192, 3, 256], [232, 2, 256], [280, 1, 256],
  [160, 5, 320], [208, 4, 320], [280, 2, 320],
  [192, 5, 384], [280, 3, 384], [416, 1, 384],
];

/** ETSI EN 300 401 Programme Type (PTy) international table (0..31). */
export const DAB_PTY_NAMES: readonly string[] = [
  'None', 'News', 'Current Affairs', 'Information', 'Sport', 'Education', 'Drama', 'Arts',
  'Science', 'Talk', 'Pop Music', 'Rock Music', 'Easy Listening', 'Light Classical',
  'Classical Music', 'Other Music', 'Weather', 'Finance', "Children's", 'Factual',
  'Religion', 'Phone In', 'Travel', 'Leisure', 'Jazz & Blues', 'Country', 'National Music',
  'Oldies', 'Folk Music', 'Documentary', 'Alarm Test', 'Alarm',
];
