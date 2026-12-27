import type { DabTiiTransmitter } from '../types';

/**
 * ETSI EN 300 401 Table 45: All 70 Mode I TII 8-bit comb patterns (weight 4, C(8,4) = 70),
 * indexed by MainId (0..69). Matches welle.io `tii-decoder.cpp`.
 */
export const DAB_TII_PATTERNS: readonly (readonly number[])[] = [
  [0, 0, 0, 0, 1, 1, 1, 1], [0, 0, 0, 1, 0, 1, 1, 1], [0, 0, 0, 1, 1, 0, 1, 1],
  [0, 0, 0, 1, 1, 1, 0, 1], [0, 0, 0, 1, 1, 1, 1, 0], [0, 0, 1, 0, 0, 1, 1, 1],
  [0, 0, 1, 0, 1, 0, 1, 1], [0, 0, 1, 0, 1, 1, 0, 1], [0, 0, 1, 0, 1, 1, 1, 0],
  [0, 0, 1, 1, 0, 0, 1, 1], [0, 0, 1, 1, 0, 1, 0, 1], [0, 0, 1, 1, 0, 1, 1, 0],
  [0, 0, 1, 1, 1, 0, 0, 1], [0, 0, 1, 1, 1, 0, 1, 0], [0, 0, 1, 1, 1, 1, 0, 0],
  [0, 1, 0, 0, 0, 1, 1, 1], [0, 1, 0, 0, 1, 0, 1, 1], [0, 1, 0, 0, 1, 1, 0, 1],
  [0, 1, 0, 0, 1, 1, 1, 0], [0, 1, 0, 1, 0, 0, 1, 1], [0, 1, 0, 1, 0, 1, 0, 1],
  [0, 1, 0, 1, 0, 1, 1, 0], [0, 1, 0, 1, 1, 0, 0, 1], [0, 1, 0, 1, 1, 0, 1, 0],
  [0, 1, 0, 1, 1, 1, 0, 0], [0, 1, 1, 0, 0, 0, 1, 1], [0, 1, 1, 0, 0, 1, 0, 1],
  [0, 1, 1, 0, 0, 1, 1, 0], [0, 1, 1, 0, 1, 0, 0, 1], [0, 1, 1, 0, 1, 0, 1, 0],
  [0, 1, 1, 0, 1, 1, 0, 0], [0, 1, 1, 1, 0, 0, 0, 1], [0, 1, 1, 1, 0, 0, 1, 0],
  [0, 1, 1, 1, 0, 1, 0, 0], [0, 1, 1, 1, 1, 0, 0, 0], [1, 0, 0, 0, 0, 1, 1, 1],
  [1, 0, 0, 0, 1, 0, 1, 1], [1, 0, 0, 0, 1, 1, 0, 1], [1, 0, 0, 0, 1, 1, 1, 0],
  [1, 0, 0, 1, 0, 0, 1, 1], [1, 0, 0, 1, 0, 1, 0, 1], [1, 0, 0, 1, 0, 1, 1, 0],
  [1, 0, 0, 1, 1, 0, 0, 1], [1, 0, 0, 1, 1, 0, 1, 0], [1, 0, 0, 1, 1, 1, 0, 0],
  [1, 0, 1, 0, 0, 0, 1, 1], [1, 0, 1, 0, 0, 1, 0, 1], [1, 0, 1, 0, 0, 1, 1, 0],
  [1, 0, 1, 0, 1, 0, 0, 1], [1, 0, 1, 0, 1, 0, 1, 0], [1, 0, 1, 0, 1, 1, 0, 0],
  [1, 0, 1, 1, 0, 0, 0, 1], [1, 0, 1, 1, 0, 0, 1, 0], [1, 0, 1, 1, 0, 1, 0, 0],
  [1, 0, 1, 1, 1, 0, 0, 0], [1, 1, 0, 0, 0, 0, 1, 1], [1, 1, 0, 0, 0, 1, 0, 1],
  [1, 1, 0, 0, 0, 1, 1, 0], [1, 1, 0, 0, 1, 0, 0, 1], [1, 1, 0, 0, 1, 0, 1, 0],
  [1, 1, 0, 0, 1, 1, 0, 0], [1, 1, 0, 1, 0, 0, 0, 1], [1, 1, 0, 1, 0, 0, 1, 0],
  [1, 1, 0, 1, 0, 1, 0, 0], [1, 1, 0, 1, 1, 0, 0, 0], [1, 1, 1, 0, 0, 0, 0, 1],
  [1, 1, 1, 0, 0, 0, 1, 0], [1, 1, 1, 0, 0, 1, 0, 0], [1, 1, 1, 0, 1, 0, 0, 0],
  [1, 1, 1, 1, 0, 0, 0, 0],
];

// Quarter-band starting FFT bin indices for the 4 repeated TII blocks in Mode I (TU = 2048)
const TII_BLOCK_STARTS = [2048 - 768, 2048 - 384, 1, 385] as const;

/**
 * Curated UK Greater London / South East transmitter hints keyed by `block:mainId-subId`
 * (BBC National 12B, D1 National 11D, SDL National 11A, London 1/2/3).
 */
const UK_LONDON_TII_HINTS: Record<string, string> = {
  // 12B BBC National (London & SE)
  '12B:2-1': 'Crystal Palace',
  '12B:2-2': 'Alexandra Palace',
  '12B:2-3': 'Guildford',
  '12B:2-4': 'Reigate',
  '12B:2-5': 'Hemel Hempstead',
  '12B:2-6': 'Bluebell Hill',
  '12B:2-7': 'Wrotham',
  '12B:2-8': 'Croydon',
  '12B:2-9': 'Otford',
  '12B:2-10': 'Poplar',
  '12B:2-11': 'Zouches Farm',
  '12B:2-12': 'Tunbridge Wells',
  '12B:2-13': 'High Wycombe',
  '12B:2-14': 'Woolwich',
  '12B:2-15': 'Reading / Hannington',
  // 11D D1 National (London & SE)
  '11D:19-1': 'Crystal Palace',
  '11D:19-2': 'Alexandra Palace',
  '11D:19-3': 'Reigate',
  '11D:19-4': 'Guildford',
  '11D:19-5': 'Hemel Hempstead',
  '11D:19-6': 'Bluebell Hill',
  '11D:19-7': 'Wrotham',
  '11D:19-8': 'Croydon',
  // 11A SDL National (London & SE)
  '11A:19-1': 'Crystal Palace',
  '11A:19-2': 'Alexandra Palace',
  '11A:19-3': 'Croydon',
  '11A:19-4': 'Guildford',
  '11A:19-5': 'Reigate',
  '11A:19-6': 'Bluebell Hill',
  // London 1 (12C), London 2 (12A), London 3 (11B)
  '12C:19-1': 'Crystal Palace',
  '12C:19-2': 'Alexandra Palace',
  '12C:19-3': 'Croydon',
  '12C:19-4': 'Guildford',
  '12C:19-5': 'Reigate',
  '12A:19-1': 'Crystal Palace',
  '12A:19-2': 'Alexandra Palace',
  '12A:19-3': 'Croydon',
  '11B:19-1': 'Crystal Palace',
  '11B:19-2': 'Alexandra Palace',
  '11B:19-3': 'Croydon',
};

const FREQ_TO_BLOCK = new Map<number, string>([
  [216_928_000, '11A'],
  [218_640_000, '11B'],
  [222_064_000, '11D'],
  [223_936_000, '12A'],
  [225_648_000, '12B'],
  [227_360_000, '12C'],
]);

export function lookupUkTiiSiteHint(
  freqHz: number,
  mainId: number,
  subId: number,
): string | null {
  const block = FREQ_TO_BLOCK.get(freqHz);
  if (!block) return null;
  return UK_LONDON_TII_HINTS[`${block}:${mainId}-${subId}`] ?? null;
}

/**
 * ETSI EN 300 401 Section 14.8 Mode I Null-Symbol TII (Transmitter Identification Information)
 * Detector.
 *
 * Accumulates adjacent-carrier differential pair correlation across the 4 repeated 384-carrier
 * blocks of the Null symbol over a short sliding frame window (handling Mode I alternating even/odd
 * TII transmission) and identifies active `(mainId, subId)` transmitter masts with relative dB strength.
 */
export class DabTiiDetector {
  private readonly pairMagAccum = new Float32Array(192);
  private readonly sortedScratch = new Float32Array(192);
  private frameCount = 0;
  private latest: DabTiiTransmitter[] = [];

  reset(): void {
    this.pairMagAccum.fill(0);
    this.frameCount = 0;
    this.latest = [];
  }

  get transmitters(): DabTiiTransmitter[] {
    return this.latest;
  }

  /**
   * Feeds the 2048-point FFT of a Mode I Null symbol (after skipping its 608-sample cyclic prefix)
   * and returns the updated list of detected transmitters every 6 frames (~0.58 s).
   */
  feedNullFft(nullRe: Float32Array, nullIm: Float32Array, freqHz: number): DabTiiTransmitter[] {
    // Accumulate magnitude of the 4-block coherent adjacent-carrier pair product:
    //   P[i] = sum_{q=0..3} N[k_q + 2*i] * conj(N[k_q + 2*i + 1])
    for (let i = 0; i < 192; i++) {
      let sumRe = 0;
      let sumIm = 0;
      for (let q = 0; q < 4; q++) {
        const b0 = TII_BLOCK_STARTS[q] + 2 * i;
        const b1 = b0 + 1;
        const r0 = nullRe[b0];
        const i0 = nullIm[b0];
        const r1 = nullRe[b1];
        const i1 = nullIm[b1];
        sumRe += r0 * r1 + i0 * i1;
        sumIm += i0 * r1 - r0 * i1;
      }
      this.pairMagAccum[i] += Math.hypot(sumRe, sumIm);
    }

    this.frameCount++;
    if (this.frameCount < 6) {
      return this.latest;
    }

    const detected = this.evaluateAccumulated(freqHz);
    this.latest = detected;
    this.pairMagAccum.fill(0);
    this.frameCount = 0;
    return detected;
  }

  private evaluateAccumulated(freqHz: number): DabTiiTransmitter[] {
    const accum = this.pairMagAccum;
    this.sortedScratch.set(accum);
    this.sortedScratch.sort();

    // Noise floor = median of the 192 pair magnitudes (at most ~16–24 pairs are active TII)
    const noiseFloor = Math.max(1e-12, this.sortedScratch[96]);
    const activeThresh = noiseFloor * 3.8; // ~5.8 dB above median in pair-product space (~3 dB SNR)

    const found: DabTiiTransmitter[] = [];

    for (let subId = 0; subId < 24; subId++) {
      // Check how many of the 8 sub-blocks for this comb exceed threshold
      let strongCount = 0;
      for (let b = 0; b < 8; b++) {
        if (accum[subId + 24 * b] >= activeThresh) {
          strongCount++;
        }
      }
      if (strongCount < 4) continue;

      // Score all 70 valid 4-of-8 MainId patterns for this SubId
      let bestMain = -1;
      let bestScore = 0;
      let bestMinActive = 0;

      for (let mainId = 0; mainId < 70; mainId++) {
        const pat = DAB_TII_PATTERNS[mainId];
        let minActive = Infinity;
        let activeSum = 0;
        let inactiveSum = 0;
        let allAbove = true;

        for (let b = 0; b < 8; b++) {
          const val = accum[subId + 24 * b];
          if (pat[b] === 1) {
            if (val < activeThresh) {
              allAbove = false;
              break;
            }
            if (val < minActive) minActive = val;
            activeSum += val;
          } else {
            inactiveSum += val;
          }
        }

        if (!allAbove) continue;

        // Require the 4 active blocks to clearly dominate both noise floor and inactive blocks
        const score = activeSum / Math.max(noiseFloor * 4, inactiveSum);
        if (score > bestScore) {
          bestScore = score;
          bestMain = mainId;
          bestMinActive = minActive;
        }
      }

      if (bestMain >= 0 && bestScore >= 2.2) {
        // Pair product scales with power (amplitude^2), so 10*log10(minActive / noiseFloor) -> dB
        const strengthDb = Math.round(10 * Math.log10(bestMinActive / noiseFloor) * 10) / 10;
        found.push({
          mainId: bestMain,
          subId,
          strengthDb,
          siteHint: lookupUkTiiSiteHint(freqHz, bestMain, subId),
        });
      }
    }

    found.sort((a, b) => b.strengthDb - a.strengthDb);
    return found.slice(0, 6);
  }
}

/**
 * Synthesizes a Mode I Null symbol FFT carrying a specific `(mainId, subId)` TII comb
 * (with unit-amplitude carrier pairs + optional AWGN) for unit testing `DabTiiDetector`.
 */
export function synthesizeTiiNullFft(
  transmitters: Array<{ mainId: number; subId: number; amplitude?: number }>,
  noiseStd = 0.05,
): { re: Float32Array; im: Float32Array } {
  const re = new Float32Array(2048);
  const im = new Float32Array(2048);

  // Deterministic pseudo-random noise so tests are 100% reproducible
  let seed = 0x1234567;
  const randn = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const u1 = Math.max(1e-6, seed / 0xffffffff);
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const u2 = seed / 0xffffffff;
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  };

  for (let i = 0; i < 2048; i++) {
    re[i] = randn() * noiseStd;
    im[i] = randn() * noiseStd;
  }

  for (const tx of transmitters) {
    const pat = DAB_TII_PATTERNS[tx.mainId];
    const amp = tx.amplitude ?? 1.0;
    if (!pat) continue;
    for (let b = 0; b < 8; b++) {
      if (pat[b] !== 1) continue;
      const pairIdx = tx.subId + 24 * b;
      for (let q = 0; q < 4; q++) {
        const b0 = TII_BLOCK_STARTS[q] + 2 * pairIdx;
        const b1 = b0 + 1;
        // Both carriers in a TII pair share the exact same phase (ETSI EN 300 401 Section 14.8)
        const ang = ((q * 7 + b * 3 + tx.subId) & 3) * (Math.PI / 2);
        const c = Math.cos(ang) * amp;
        const s = Math.sin(ang) * amp;
        re[b0] += c;
        im[b0] += s;
        re[b1] += c;
        im[b1] += s;
      }
    }
  }

  return { re, im };
}
