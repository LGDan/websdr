/**
 * SSTV Mode Specifications (VIS codes, exact millisecond scan timings, and color encodings).
 * Covers the major active amateur & ISS SSTV formats:
 *   - PD120 (ISS ARISS standard), PD180, PD90
 *   - Martin M1, Martin M2
 *   - Scottie S1, Scottie S2
 *   - Robot 36 Color, Robot 72 Color
 */

export type SstvModeId =
  | 'pd120'
  | 'pd180'
  | 'pd90'
  | 'martin1'
  | 'martin2'
  | 'scottie1'
  | 'scottie2'
  | 'robot36'
  | 'robot72';

export type SstvColorFormat = 'gbr' | 'pd_ycrcb' | 'robot36' | 'robot72';

export interface SstvModeSpec {
  id: SstvModeId;
  name: string;
  visCode: number; // 7-bit VIS mode code (bits 0..6)
  width: number;
  height: number;
  /** Number of transmitted scanlines (height/2 for PD modes, height for others). */
  scanLines: number;
  /** Number of output image rows produced per transmitted scanline (2 for PD, 1 for others). */
  rowsPerScanLine: 1 | 2;
  /** Total duration of one transmitted scanline in milliseconds. */
  lineMs: number;
  /** Sync pulse duration in milliseconds. */
  syncMs: number;
  /** Offset from start of scanline to start of sync pulse in milliseconds (0 except Scottie). */
  syncOffsetMs: number;
  /** Initial sync pulse before line 0 (Scottie transmits a 9 ms starting sync before line 0). */
  initialSyncMs: number;
  colorFormat: SstvColorFormat;
  /** Channel timing segments within one scanline (all offsets relative to start of scanline in ms). */
  segments: {
    /** For GBR: [G, B, R]. For PD: [Y0, Cr, Cb, Y1]. For Robot36: [Y, Chroma]. For Robot72: [Y, Cr, Cb]. */
    startsMs: readonly number[];
    durationsMs: readonly number[];
  };
}

export const SSTV_MODES: Record<SstvModeId, SstvModeSpec> = {
  pd120: {
    id: 'pd120',
    name: 'PD120 (ISS)',
    visCode: 95,
    width: 640,
    height: 496,
    scanLines: 248,
    rowsPerScanLine: 2,
    lineMs: 508.48,
    syncMs: 20.0,
    syncOffsetMs: 0,
    initialSyncMs: 0,
    colorFormat: 'pd_ycrcb',
    segments: {
      // Sync 20.0 + Porch 2.08 = 22.08; 4 x 121.60 ms
      startsMs: [22.08, 143.68, 265.28, 386.88],
      durationsMs: [121.6, 121.6, 121.6, 121.6],
    },
  },
  pd180: {
    id: 'pd180',
    name: 'PD180',
    visCode: 96,
    width: 640,
    height: 496,
    scanLines: 248,
    rowsPerScanLine: 2,
    lineMs: 754.24,
    syncMs: 20.0,
    syncOffsetMs: 0,
    initialSyncMs: 0,
    colorFormat: 'pd_ycrcb',
    segments: {
      // Sync 20.0 + Porch 2.08 = 22.08; 4 x 183.04 ms
      startsMs: [22.08, 205.12, 388.16, 571.2],
      durationsMs: [183.04, 183.04, 183.04, 183.04],
    },
  },
  pd90: {
    id: 'pd90',
    name: 'PD90',
    visCode: 99,
    width: 320,
    height: 256,
    scanLines: 128,
    rowsPerScanLine: 2,
    lineMs: 703.04,
    syncMs: 20.0,
    syncOffsetMs: 0,
    initialSyncMs: 0,
    colorFormat: 'pd_ycrcb',
    segments: {
      startsMs: [22.08, 192.32, 362.56, 532.8],
      durationsMs: [170.24, 170.24, 170.24, 170.24],
    },
  },
  martin1: {
    id: 'martin1',
    name: 'Martin M1',
    visCode: 44,
    width: 320,
    height: 256,
    scanLines: 256,
    rowsPerScanLine: 1,
    lineMs: 446.446,
    syncMs: 4.862,
    syncOffsetMs: 0,
    initialSyncMs: 0,
    colorFormat: 'gbr',
    segments: {
      // Sync 4.862 + Sep 0.572 = 5.434; G 146.432 + Sep 0.572 -> 152.438; B -> 299.442; R
      startsMs: [5.434, 152.438, 299.442],
      durationsMs: [146.432, 146.432, 146.432],
    },
  },
  martin2: {
    id: 'martin2',
    name: 'Martin M2',
    visCode: 40,
    width: 320,
    height: 256,
    scanLines: 256,
    rowsPerScanLine: 1,
    lineMs: 226.798,
    syncMs: 4.862,
    syncOffsetMs: 0,
    initialSyncMs: 0,
    colorFormat: 'gbr',
    segments: {
      startsMs: [5.434, 79.222, 153.01],
      durationsMs: [73.216, 73.216, 73.216],
    },
  },
  scottie1: {
    id: 'scottie1',
    name: 'Scottie S1',
    visCode: 60,
    width: 320,
    height: 256,
    scanLines: 256,
    rowsPerScanLine: 1,
    lineMs: 428.22,
    syncMs: 9.0,
    syncOffsetMs: 279.48, // Sep(1.5) + G(138.24) + Sep(1.5) + B(138.24)
    initialSyncMs: 9.0,
    colorFormat: 'gbr',
    segments: {
      // G: 1.5..139.74, B: 141.24..279.48, Sync: 279.48..288.48, Porch: 288.48..289.98, R: 289.98..428.22
      startsMs: [1.5, 141.24, 289.98],
      durationsMs: [138.24, 138.24, 138.24],
    },
  },
  scottie2: {
    id: 'scottie2',
    name: 'Scottie S2',
    visCode: 56,
    width: 320,
    height: 256,
    scanLines: 256,
    rowsPerScanLine: 1,
    lineMs: 277.692,
    syncMs: 9.0,
    syncOffsetMs: 179.128, // Sep(1.5) + G(88.064) + Sep(1.5) + B(88.064)
    initialSyncMs: 9.0,
    colorFormat: 'gbr',
    segments: {
      startsMs: [1.5, 91.064, 189.628],
      durationsMs: [88.064, 88.064, 88.064],
    },
  },
  robot36: {
    id: 'robot36',
    name: 'Robot 36',
    visCode: 8,
    width: 320,
    height: 240,
    scanLines: 240,
    rowsPerScanLine: 1,
    lineMs: 150.0,
    syncMs: 9.0,
    syncOffsetMs: 0,
    initialSyncMs: 0,
    colorFormat: 'robot36',
    segments: {
      // Sync 9 + Porch 3 = 12; Y 88 -> 100; Sep 4.5 + Porch 1.5 = 106; Cr/Cb 44
      startsMs: [12.0, 106.0],
      durationsMs: [88.0, 44.0],
    },
  },
  robot72: {
    id: 'robot72',
    name: 'Robot 72',
    visCode: 12,
    width: 320,
    height: 240,
    scanLines: 240,
    rowsPerScanLine: 1,
    lineMs: 300.0,
    syncMs: 9.0,
    syncOffsetMs: 0,
    initialSyncMs: 0,
    colorFormat: 'robot72',
    segments: {
      // Sync 9 + Porch 3 = 12; Y 138 -> 150; Sep 4.5 + Porch 1.5 = 156; Cr 69 -> 225; Sep 4.5 + Porch 1.5 = 231; Cb 69
      startsMs: [12.0, 156.0, 231.0],
      durationsMs: [138.0, 69.0, 69.0],
    },
  },
};

export const SSTV_MODE_LIST: readonly SstvModeSpec[] = [
  SSTV_MODES.pd120,
  SSTV_MODES.pd180,
  SSTV_MODES.pd90,
  SSTV_MODES.martin1,
  SSTV_MODES.martin2,
  SSTV_MODES.scottie1,
  SSTV_MODES.scottie2,
  SSTV_MODES.robot36,
  SSTV_MODES.robot72,
];

const VIS_TO_MODE = new Map<number, SstvModeSpec>();
for (const m of SSTV_MODE_LIST) {
  VIS_TO_MODE.set(m.visCode, m);
}

export function lookupSstvModeByVis(vis7Bit: number): SstvModeSpec | null {
  return VIS_TO_MODE.get(vis7Bit & 0x7f) ?? null;
}

/** Computes 8-bit VIS code (bits 0..6 = mode, bit 7 = even parity). */
export function encodeVis8(vis7Bit: number): number {
  const code = vis7Bit & 0x7f;
  let ones = 0;
  for (let i = 0; i < 7; i++) {
    if ((code >>> i) & 1) ones++;
  }
  const parity = ones & 1;
  return code | (parity << 7);
}
