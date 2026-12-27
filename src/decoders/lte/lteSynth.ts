import { buildLteMib24Bits, encodeLtePbch } from './lteDissector';
import {
  buildLteSssSequence,
  fft128,
  LTE_PSS_FREQ_IM,
  LTE_PSS_FREQ_RE,
  NBIOT_NPSS_COVER,
  NBIOT_NPSS_ZC_IM,
  NBIOT_NPSS_ZC_RE,
  NBIOT_NSSS_BQ,
} from './ltePhy';

/**
 * End-to-end 4G LTE & NB-IoT Synthetic OFDM RF Signal Generator.
 * Generates genuine 3GPP TS 36.211 waveforms (PSS + SSS + PBCH/MIB at 2.048 MSPS,
 * or NB-IoT NPSS + NSSS at 256 kHz) for loopback self-tests and Vitest verification.
 */

export interface SyntheticLteOptions {
  sampleRateHz?: number;
  pci?: number;
  dlBandwidthMhz?: 1.4 | 3 | 5 | 10 | 15 | 20;
  txPorts?: 1 | 2 | 4;
  sfn?: number;
  cfoHz?: number;
  snrDb?: number;
}

export interface SyntheticNbIotOptions {
  sampleRateHz?: number;
  ncellId?: number;
  cfoHz?: number;
  snrDb?: number;
}

function makePrng(seed: number): () => number {
  let rng = seed >>> 0;
  return () => {
    rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
    const u1 = Math.max(1e-7, rng / 4294967296);
    rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
    const u2 = rng / 4294967296;
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  };
}

/** Places one 128-pt IFFT symbol with CP into `outI/outQ` at `pos`, returning next position. */
function writeOfdmSym(
  fRe: Float32Array,
  fIm: Float32Array,
  cpLen: number,
  outI: Float32Array,
  outQ: Float32Array,
  pos: number,
): number {
  const tRe = new Float32Array(fRe);
  const tIm = new Float32Array(fIm);
  fft128(tRe, tIm, true);
  // Scale up so symbol RMS ~ 1.0
  const gain = 12;
  for (let k = 0; k < cpLen; k++) {
    const src = 128 - cpLen + k;
    outI[pos + k] = tRe[src] * gain;
    outQ[pos + k] = tIm[src] * gain;
  }
  for (let k = 0; k < 128; k++) {
    outI[pos + cpLen + k] = tRe[k] * gain;
    outQ[pos + cpLen + k] = tIm[k] * gain;
  }
  return pos + cpLen + 128;
}

/** Resamples 1.92 MSPS complex baseband to `targetRateHz` with CFO + AWGN. */
function finalizeResample(
  inI: Float32Array,
  inQ: Float32Array,
  targetRateHz: number,
  cfoHz: number,
  snrDb: number,
  seed: number,
): Float32Array {
  const step = 1_920_000 / targetRateHz;
  const outLen = Math.floor((inI.length - 2) / step);
  const out = new Float32Array(outLen * 2);

  // Measure active signal RMS
  let power = 0;
  let activeCnt = 0;
  for (let i = 0; i < inI.length; i++) {
    const p = inI[i] * inI[i] + inQ[i] * inQ[i];
    if (p > 1e-6) {
      power += p;
      activeCnt++;
    }
  }
  const sigRms = Math.sqrt(power / Math.max(1, activeCnt));
  const noiseAmp = sigRms * Math.pow(10, -snrDb / 20) * 0.7071;
  const nextGauss = makePrng(seed);
  const cfoInc = (2 * Math.PI * cfoHz) / targetRateHz;

  let phase = 0;
  for (let n = 0; n < outLen; n++) {
    const src = n * step;
    const i0 = Math.floor(src);
    const frac = src - i0;
    const re = inI[i0] + frac * (inI[i0 + 1] - inI[i0]);
    const im = inQ[i0] + frac * (inQ[i0 + 1] - inQ[i0]);
    const c = Math.cos(phase);
    const s = Math.sin(phase);
    out[n * 2] = re * c - im * s + noiseAmp * nextGauss();
    out[n * 2 + 1] = re * s + im * c + noiseAmp * nextGauss();
    phase += cfoInc;
  }
  return out;
}

/**
 * Generates 17 ms of genuine 4G LTE FDD downlink signal (Subframe 0 PSS/SSS/PBCH + Subframe 5 PSS/SSS)
 * resampled to `sampleRateHz` (default 2.048 MSPS).
 */
export function modulateSyntheticLteFrameIq(opts: SyntheticLteOptions = {}): Float32Array {
  const targetFs = opts.sampleRateHz ?? 2_048_000;
  const pci = (opts.pci ?? 347) % 504;
  const nId1 = Math.floor(pci / 3);
  const nId2 = pci % 3;
  const dlBandwidthMhz = opts.dlBandwidthMhz ?? 10;
  const txPorts = opts.txPorts ?? 2;
  const sfn = (opts.sfn ?? 516) & 0x3ff;
  const cfoHz = opts.cfoHz ?? -1_850;
  const snrDb = opts.snrDb ?? 16;

  // Build 18 ms at 1.92 MSPS (34,560 samples) with arbitrary 420-sample leading offset
  const total192 = 34_560;
  const bufI = new Float32Array(total192);
  const bufQ = new Float32Array(total192);

  const mib24 = buildLteMib24Bits({ dlBandwidthMhz, phichDuration: 'Normal', phichNg: '1', sfn });
  const pbch1920 = encodeLtePbch(mib24, pci, txPorts);
  const pbchPhase = sfn & 3;
  const pbch480 = pbch1920.subarray(pbchPhase * 480, (pbchPhase + 1) * 480);

  const pssRe = LTE_PSS_FREQ_RE[nId2];
  const pssIm = LTE_PSS_FREQ_IM[nId2];
  const sss0 = buildLteSssSequence(nId1, nId2, 0);
  const sss5 = buildLteSssSequence(nId1, nId2, 5);
  const vShiftMod3 = pci % 3;

  const populateSubframe = (sfStart: number, sfNum: 0 | 5): void => {
    const sss = sfNum === 0 ? sss0 : sss5;
    let pos = sfStart;
    let pbchBitIdx = 0;

    for (let slot = 0; slot < 2; slot++) {
      for (let l = 0; l < 7; l++) {
        const cp = l === 0 ? 10 : 9;
        const fRe = new Float32Array(128);
        const fIm = new Float32Array(128);

        if (slot === 0 && l === 5) {
          // SSS symbol
          for (let n = 0; n < 62; n++) {
            const bin = n < 31 ? 128 - 31 + n : n - 31 + 1;
            fRe[bin] = sss[n];
          }
        } else if (slot === 0 && l === 6) {
          // PSS symbol
          for (let n = 0; n < 62; n++) {
            const bin = n < 31 ? 128 - 31 + n : n - 31 + 1;
            fRe[bin] = pssRe[n];
            fIm[bin] = pssIm[n];
          }
        } else if (sfNum === 0 && slot === 1 && l < 4) {
          // PBCH symbols l=0..3 of Slot 1
          const invSqrt2 = 0.70710678;
          for (let sc = 0; sc < 72; sc++) {
            if (l < 2 && sc % 3 === vShiftMod3) continue; // CRS reserved
            const bin = sc < 36 ? 128 - 36 + sc : sc - 36 + 1;
            const b0 = pbch480[pbchBitIdx++];
            const b1 = pbch480[pbchBitIdx++];
            fRe[bin] = b0 ? -invSqrt2 : invSqrt2;
            fIm[bin] = b1 ? -invSqrt2 : invSqrt2;
          }
        }

        pos = writeOfdmSym(fRe, fIm, cp, bufI, bufQ, pos);
      }
    }
  };

  // Frame 0 starts at sample 600: SF0 (600), SF5 (10200), Frame 1 SF0 (19800)
  populateSubframe(600, 0);
  populateSubframe(600 + 9_600, 5);
  populateSubframe(600 + 19_200, 0);

  return finalizeResample(bufI, bufQ, targetFs, cfoHz, snrDb, 0x471e9a11);
}

/**
 * Generates 24 ms of genuine 4G NB-IoT downlink signal (NPSS in SF5 + NSSS in even-frame SF9)
 * at `sampleRateHz` (default 256 kHz).
 */
export function modulateSyntheticNbIotIq(opts: SyntheticNbIotOptions = {}): Float32Array {
  const targetFs = opts.sampleRateHz ?? 256_000;
  const ncellId = (opts.ncellId ?? 284) % 504;
  const cfoHz = opts.cfoHz ?? 1_420;
  const snrDb = opts.snrDb ?? 16;

  // 24 ms at 1.92 MSPS = 46,080 samples
  const total192 = 46_080;
  const bufI = new Float32Array(total192);
  const bufQ = new Float32Array(total192);

  const u = (ncellId % 126) + 3;
  const q = Math.floor(ncellId / 126);
  const bq = NBIOT_NSSS_BQ[q];
  const thetaF = 0.25; // nf mod 8 == 2
  const k0 = -6; // 12 subcarriers centered symmetrically around DC (-6..+5)

  const writeNpssSf = (sfStart: number): void => {
    let pos = sfStart;
    for (let slot = 0; slot < 2; slot++) {
      for (let l = 0; l < 7; l++) {
        const cp = l === 0 ? 10 : 9;
        const lTot = slot * 7 + l;
        const fRe = new Float32Array(128);
        const fIm = new Float32Array(128);
        if (lTot >= 3) {
          const sgn = NBIOT_NPSS_COVER[lTot - 3];
          for (let sc = 0; sc < 11; sc++) {
            const bin = (k0 + sc + 128) & 127;
            fRe[bin] = sgn * NBIOT_NPSS_ZC_RE[sc];
            fIm[bin] = sgn * NBIOT_NPSS_ZC_IM[sc];
          }
        }
        pos = writeOfdmSym(fRe, fIm, cp, bufI, bufQ, pos);
      }
    }
  };

  const writeNsssSf = (sfStart: number): void => {
    let pos = sfStart;
    for (let slot = 0; slot < 2; slot++) {
      for (let l = 0; l < 7; l++) {
        const cp = l === 0 ? 10 : 9;
        const lTot = slot * 7 + l;
        const fRe = new Float32Array(128);
        const fIm = new Float32Array(128);
        if (lTot >= 3) {
          const symIdx = lTot - 3;
          for (let sc = 0; sc < 12; sc++) {
            const n = symIdx * 12 + sc;
            const np = n % 131;
            const ang = -2 * Math.PI * thetaF * n - (Math.PI * u * np * (np + 1)) / 131;
            const sgn = bq[n & 127];
            const bin = (k0 + sc + 128) & 127;
            fRe[bin] = sgn * Math.cos(ang);
            fIm[bin] = sgn * Math.sin(ang);
          }
        }
        pos = writeOfdmSym(fRe, fIm, cp, bufI, bufQ, pos);
      }
    }
  };

  // Frame 0 (even): SF5 NPSS at 1000, SF9 NSSS at 1000 + 7680
  writeNpssSf(1000);
  writeNsssSf(1000 + 4 * 1920);
  // Frame 1 (odd): SF5 NPSS at 1000 + 19200
  writeNpssSf(1000 + 19_200);

  // Shift back by +7.5 kHz so subcarriers -6..+5 map cleanly with center at 0 Hz (or keep k0=-6 directly)
  return finalizeResample(bufI, bufQ, targetFs, cfoHz, snrDb, 0x9b107c43);
}
