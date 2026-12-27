import type { LteDecoderMode, LteRawDetection } from '../types';
import { generateLteGoldSeq } from './lteDissector';

/**
 * 4G LTE & NB-IoT OFDM Physical Layer Cell Scanner (3GPP TS 36.211).
 *
 * Two operating modes:
 *  1. `lte` (Standard 4G FDD LTE — 1.4 / 3 / 5 / 10 / 15 / 20 MHz):
 *     - Resamples wideband SDR IQ (~2.048 MSPS) cleanly to 1.92 MSPS (128-pt FFT, 15 kHz SCS).
 *     - Time-domain Zadoff-Chu PSS detector (u = 25, 29, 34 -> N_ID_2 + CFO/PPM).
 *     - Frequency-domain SSS m-sequence correlator (168 × 2 -> PCI 0..503 + SF0/SF5).
 *     - PBCH (Subframe 0, Slot 1, l=0..3 -> 480 QPSK soft bits -> 24-bit MIB).
 *
 *  2. `nbiot` (4G NB-IoT — 180 kHz single PRB, works at any sample rate >= 256 kHz):
 *     - Buffers ~780 ms directly at VFO baseband rate (~256 kHz -> low RAM & fast!) and
 *       interpolates exact 1.92 MSPS 128-pt OFDM symbols on demand for SF5/SF9/SF0.
 *     - Detects NPSS (CFO-invariant S(l) autocorrelation + exact CFO sweep + per-symbol
 *       Guard-band/In-band CP phase-step tracking `sym_rot[0..10]`!).
 *     - Locks exact NCellID (0..503) via combined SF0 NRS (Port 2000 & 2001) + SF9 NSSS
 *       (with 80 ms sub-block alignment `nf mod 8`).
 *     - Extracts 640 ms NPBCH (MIB-NB) using Rel-14 symbol-level descrambling (`c_f`)
 *       followed by per-frame 1-port / 2-port Alamouti SFBC combining across all 8 frames
 *       of each 80 ms sub-block -> emits >= 8 combined 200-bit sub-blocks for `lteDissector.ts`.
 */

const LTE_WORK_RATE_HZ = 1_920_000;
const LTE_NFFT = 128;
const LTE_CP0 = 10;
const LTE_CP = 9;
const LTE_SYM0_LEN = LTE_NFFT + LTE_CP0; // 138
const LTE_SYM_LEN = LTE_NFFT + LTE_CP; // 137
const LTE_SLOT_LEN = LTE_SYM0_LEN + 6 * LTE_SYM_LEN; // 960 (0.5 ms)
const LTE_SF_LEN = LTE_SLOT_LEN * 2; // 1920 (1.0 ms)
const LTE_HALF_FRAME_LEN = LTE_SF_LEN * 5; // 9600 (5.0 ms)
const LTE_FRAME_LEN = LTE_SF_LEN * 10; // 19200 (10.0 ms)

// ─── Minimal Fast Radix-2 Complex FFT (N = 128) ──────────────────────────────

const FFT128_REV = new Uint8Array(128);
for (let i = 0; i < 128; i++) {
  let x = i;
  let r = 0;
  for (let b = 0; b < 7; b++) {
    r = (r << 1) | (x & 1);
    x >>= 1;
  }
  FFT128_REV[i] = r;
}

const FFT128_COS = new Float32Array(64);
const FFT128_SIN = new Float32Array(64);
for (let k = 0; k < 64; k++) {
  const ang = (-2 * Math.PI * k) / 128;
  FFT128_COS[k] = Math.cos(ang);
  FFT128_SIN[k] = Math.sin(ang);
}

export function fft128(re: Float32Array, im: Float32Array, inverse = false): void {
  for (let i = 0; i < 128; i++) {
    const j = FFT128_REV[i];
    if (j > i) {
      const tr = re[i];
      const ti = im[i];
      re[i] = re[j];
      im[i] = im[j];
      re[j] = tr;
      im[j] = ti;
    }
  }
  const sign = inverse ? -1 : 1;
  for (let size = 2; size <= 128; size <<= 1) {
    const half = size >> 1;
    const step = 128 / size;
    for (let i = 0; i < 128; i += size) {
      for (let k = 0; k < half; k++) {
        const tw = k * step;
        const wr = FFT128_COS[tw];
        const wi = sign * FFT128_SIN[tw];
        const uIdx = i + k;
        const vIdx = uIdx + half;
        const vr = re[vIdx] * wr - im[vIdx] * wi;
        const vi = re[vIdx] * wi + im[vIdx] * wr;
        re[vIdx] = re[uIdx] - vr;
        im[vIdx] = im[uIdx] - vi;
        re[uIdx] += vr;
        im[uIdx] += vi;
      }
    }
  }
  if (inverse) {
    const inv = 1 / 128;
    for (let i = 0; i < 128; i++) {
      re[i] *= inv;
      im[i] *= inv;
    }
  }
}

// ─── Minimal Fast Radix-2 Complex FFT (N = 32, 480 kHz -> 15 kHz SCS for NB-IoT) ─

const FFT32_REV = new Uint8Array(32);
for (let i = 0; i < 32; i++) {
  let x = i;
  let r = 0;
  for (let b = 0; b < 5; b++) {
    r = (r << 1) | (x & 1);
    x >>= 1;
  }
  FFT32_REV[i] = r;
}

const FFT32_COS = new Float32Array(16);
const FFT32_SIN = new Float32Array(16);
for (let k = 0; k < 16; k++) {
  const ang = (-2 * Math.PI * k) / 32;
  FFT32_COS[k] = Math.cos(ang);
  FFT32_SIN[k] = Math.sin(ang);
}

function fft32(re: Float32Array, im: Float32Array): void {
  for (let i = 0; i < 32; i++) {
    const j = FFT32_REV[i];
    if (j > i) {
      const tr = re[i];
      const ti = im[i];
      re[i] = re[j];
      im[i] = im[j];
      re[j] = tr;
      im[j] = ti;
    }
  }
  for (let size = 2; size <= 32; size <<= 1) {
    const half = size >> 1;
    const step = 32 / size;
    for (let i = 0; i < 32; i += size) {
      for (let k = 0; k < half; k++) {
        const tw = k * step;
        const wr = FFT32_COS[tw];
        const wi = FFT32_SIN[tw];
        const uIdx = i + k;
        const vIdx = uIdx + half;
        const vr = re[vIdx] * wr - im[vIdx] * wi;
        const vi = re[vIdx] * wi + im[vIdx] * wr;
        re[vIdx] = re[uIdx] - vr;
        im[vIdx] = im[uIdx] - vi;
        re[uIdx] += vr;
        im[uIdx] += vi;
      }
    }
  }
}

// ─── 3GPP TS 36.211 §6.11.1 LTE PSS Zadoff-Chu Sequences (u = 25, 29, 34) ────

const PSS_ROOTS = [25, 29, 34] as const;
export const LTE_PSS_FREQ_RE: Float32Array[] = [];
export const LTE_PSS_FREQ_IM: Float32Array[] = [];
const LTE_PSS_TIME_RE: Float32Array[] = [];
const LTE_PSS_TIME_IM: Float32Array[] = [];

for (let id2 = 0; id2 < 3; id2++) {
  const u = PSS_ROOTS[id2];
  const fRe = new Float32Array(62);
  const fIm = new Float32Array(62);
  const xRe = new Float32Array(128);
  const xIm = new Float32Array(128);

  for (let n = 0; n < 62; n++) {
    const expArg =
      n < 31 ? (-Math.PI * u * n * (n + 1)) / 63 : (-Math.PI * u * (n + 1) * (n + 2)) / 63;
    const c = Math.cos(expArg);
    const s = Math.sin(expArg);
    fRe[n] = c;
    fIm[n] = s;
    const bin = n < 31 ? 128 - 31 + n : n - 31 + 1;
    xRe[bin] = c;
    xIm[bin] = s;
  }

  LTE_PSS_FREQ_RE.push(fRe);
  LTE_PSS_FREQ_IM.push(fIm);

  fft128(xRe, xIm, true);
  let norm = 0;
  for (let i = 0; i < 128; i++) norm += xRe[i] * xRe[i] + xIm[i] * xIm[i];
  const invNorm = 1 / Math.sqrt(norm);
  for (let i = 0; i < 128; i++) {
    xRe[i] *= invNorm;
    xIm[i] *= invNorm;
  }
  LTE_PSS_TIME_RE.push(xRe);
  LTE_PSS_TIME_IM.push(xIm);
}

// ─── 3GPP TS 36.211 §6.11.2 LTE SSS m-Sequence Tables (N_ID_1 = 0..167) ──────

const SSS_M0 = new Uint8Array(168);
const SSS_M1 = new Uint8Array(168);
for (let id1 = 0; id1 < 168; id1++) {
  const qPrime = Math.floor(id1 / 30);
  const q = Math.floor((id1 + (qPrime * (qPrime + 1)) / 2) / 30);
  const mPrime = id1 + (q * (q + 1)) / 2;
  const m0 = mPrime % 31;
  const m1 = (m0 + Math.floor(mPrime / 31) + 1) % 31;
  SSS_M0[id1] = m0;
  SSS_M1[id1] = m1;
}

function buildSssBaseSeqs(): {
  sTilde: Int8Array;
  cTilde: Int8Array;
  zTilde: Int8Array;
} {
  const xS = new Uint8Array(31);
  const xC = new Uint8Array(31);
  const xZ = new Uint8Array(31);
  xS[4] = 1;
  xC[4] = 1;
  xZ[4] = 1;
  for (let i = 0; i < 26; i++) {
    xS[i + 5] = (xS[i + 2] + xS[i]) & 1;
    xC[i + 5] = (xC[i + 3] + xC[i]) & 1;
    xZ[i + 5] = (xZ[i + 4] + xZ[i + 2] + xZ[i + 1] + xZ[i]) & 1;
  }
  const sTilde = new Int8Array(31);
  const cTilde = new Int8Array(31);
  const zTilde = new Int8Array(31);
  for (let i = 0; i < 31; i++) {
    sTilde[i] = 1 - 2 * xS[i];
    cTilde[i] = 1 - 2 * xC[i];
    zTilde[i] = 1 - 2 * xZ[i];
  }
  return { sTilde, cTilde, zTilde };
}

const { sTilde: SSS_S, cTilde: SSS_C, zTilde: SSS_Z } = buildSssBaseSeqs();

export function buildLteSssSequence(nId1: number, nId2: number, subframe: 0 | 5): Int8Array {
  const m0 = SSS_M0[nId1];
  const m1 = SSS_M1[nId1];
  const d = new Int8Array(62);
  for (let n = 0; n < 31; n++) {
    const s0m0 = SSS_S[(n + m0) % 31];
    const s1m1 = SSS_S[(n + m1) % 31];
    const c0 = SSS_C[(n + nId2) % 31];
    const c1 = SSS_C[(n + nId2 + 3) % 31];
    const z1m0 = SSS_Z[(n + (m0 % 8)) % 31];
    const z1m1 = SSS_Z[(n + (m1 % 8)) % 31];
    if (subframe === 0) {
      d[2 * n] = s0m0 * c0;
      d[2 * n + 1] = s1m1 * c1 * z1m0;
    } else {
      d[2 * n] = s1m1 * c0;
      d[2 * n + 1] = s0m0 * c1 * z1m1;
    }
  }
  return d;
}

const SSS_TABLE: Int8Array[][][] = [[], [], []];
for (let id2 = 0; id2 < 3; id2++) {
  for (let id1 = 0; id1 < 168; id1++) {
    SSS_TABLE[id2].push([buildLteSssSequence(id1, id2, 0), buildLteSssSequence(id1, id2, 5)]);
  }
}

// ─── NB-IoT NPSS, NSSS, NRS & Rel-14 NPBCH Constants (3GPP TS 36.211 §10.2) ──

export const NBIOT_NPSS_COVER = new Int8Array([1, 1, 1, 1, -1, -1, 1, 1, 1, -1, 1]);
export const NBIOT_NPSS_ZC_RE = new Float32Array(11);
export const NBIOT_NPSS_ZC_IM = new Float32Array(11);
for (let n = 0; n < 11; n++) {
  const ang = (-Math.PI * 5 * n * (n + 1)) / 11;
  NBIOT_NPSS_ZC_RE[n] = Math.cos(ang);
  NBIOT_NPSS_ZC_IM[n] = Math.sin(ang);
}

/** 3GPP TS 36.211 Table 10.2.7.2.1-1 binary scrambling sequences b_q(m) (length 128). */
export const NBIOT_NSSS_BQ: Int8Array[] = (() => {
  const b0 = new Int8Array(128).fill(1);
  const b1 = new Int8Array(128);
  const b2 = new Int8Array(128);
  const b3 = new Int8Array(128);
  const parity = (v: number): number => {
    let x = v;
    let p = 0;
    while (x) {
      p ^= x & 1;
      x >>= 1;
    }
    return p ? -1 : 1;
  };
  for (let m = 0; m < 128; m++) {
    b1[m] = parity(m & 0x7f);
    b2[m] = parity(m & 0x2a);
    b3[m] = parity(m & 0x55);
  }
  return [b0, b1, b2, b3];
})();

/** Symbol data start offsets (after CP) inside a 1920-sample subframe at 1.92 MSPS. */
const SF_SYM_DATA_OFFSETS: number[] = [];
{
  let pos = 0;
  for (let slot = 0; slot < 2; slot++) {
    for (let l = 0; l < 7; l++) {
      const cp = l === 0 ? LTE_CP0 : LTE_CP;
      SF_SYM_DATA_OFFSETS.push(pos + cp);
      pos += cp + LTE_NFFT;
    }
  }
}

/** Symbols in SF0 where CRS (l=4,7,8,11) or NRS (l=5,6,12,13) occupy k mod 3 == NCellID mod 3. */
const NPBCH_SKIP_RS_SYMBOLS = new Set([4, 5, 6, 7, 8, 11, 12, 13]);

/** Generates 3GPP TS 36.211 §10.2.4.4 Rel-14 NPBCH symbol-level scrambling phasors (00→+1, 01→-1, 10→+j, 11→-j). */
export function buildNbIotSymbolScramPhasors(
  ncellId: number,
  nfMod8: number,
): { re: Float32Array; im: Float32Array } {
  const j1 = (nfMod8 & 7) + 1;
  const cInit = (ncellId + 1) * (j1 * j1 * j1) * 512 + ncellId;
  const g = generateLteGoldSeq(cInit, 200);
  const re = new Float32Array(100);
  const im = new Float32Array(100);
  for (let m = 0; m < 100; m++) {
    const code = (g[2 * m] << 1) | g[2 * m + 1];
    if (code === 0) {
      re[m] = 1;
      im[m] = 0;
    } else if (code === 1) {
      re[m] = -1;
      im[m] = 0;
    } else if (code === 2) {
      re[m] = 0;
      im[m] = 1;
    } else {
      re[m] = 0;
      im[m] = -1;
    }
  }
  return { re, im };
}

/** Precomputed SF0 NRS pilot symbols (ns=0,1; l=5,6; m'=109,110) for a given NCellID. */
export interface NbIotSf0NrsRef {
  r0Re: Float32Array; // length 4: (ns=0,l=5), (ns=0,l=6), (ns=1,l=5), (ns=1,l=6)
  r0Im: Float32Array;
  r1Re: Float32Array;
  r1Im: Float32Array;
}

const NRS_SF0_SLOTS: ReadonlyArray<[number, number]> = [
  [0, 5],
  [0, 6],
  [1, 5],
  [1, 6],
];

export function buildNbIotSfNrsRef(ncellId: number, subframe: number): NbIotSf0NrsRef {
  const invSqrt2 = 0.70710678;
  const r0Re = new Float32Array(4);
  const r0Im = new Float32Array(4);
  const r1Re = new Float32Array(4);
  const r1Im = new Float32Array(4);
  const nsBase = subframe * 2;
  const slots: ReadonlyArray<[number, number]> = [
    [nsBase, 5],
    [nsBase, 6],
    [nsBase + 1, 5],
    [nsBase + 1, 6],
  ];
  for (let ri = 0; ri < 4; ri++) {
    const [ns, ls] = slots[ri];
    const cInit = (1 << 10) * (7 * (ns + 1) + ls + 1) * (2 * ncellId + 1) + 2 * ncellId + 1;
    const g = generateLteGoldSeq(cInit, 224);
    r0Re[ri] = (1 - 2 * g[218]) * invSqrt2;
    r0Im[ri] = (1 - 2 * g[219]) * invSqrt2;
    r1Re[ri] = (1 - 2 * g[220]) * invSqrt2;
    r1Im[ri] = (1 - 2 * g[221]) * invSqrt2;
  }
  return { r0Re, r0Im, r1Re, r1Im };
}

export function buildNbIotSf0NrsRef(ncellId: number): NbIotSf0NrsRef {
  return buildNbIotSfNrsRef(ncellId, 0);
}

// ─── Lazy-Cached Fast Lookup Tables (Zero Per-Scan Rebuilds!) ────────────────

const PSS_FFT_N = 4096;
let pssFftRev: Uint16Array | null = null;
let pssFftCos: Float32Array | null = null;
let pssFftSin: Float32Array | null = null;
let pssTemplatesFftRe: Float32Array[] | null = null;
let pssTemplatesFftIm: Float32Array[] | null = null;

function fft4096(re: Float32Array, im: Float32Array, inverse = false): void {
  if (!pssFftRev || !pssFftCos || !pssFftSin) {
    pssFftRev = new Uint16Array(PSS_FFT_N);
    for (let i = 0; i < PSS_FFT_N; i++) {
      let x = i;
      let r = 0;
      for (let b = 0; b < 12; b++) {
        r = (r << 1) | (x & 1);
        x >>= 1;
      }
      pssFftRev[i] = r;
    }
    pssFftCos = new Float32Array(PSS_FFT_N >> 1);
    pssFftSin = new Float32Array(PSS_FFT_N >> 1);
    for (let k = 0; k < (PSS_FFT_N >> 1); k++) {
      const ang = (-2 * Math.PI * k) / PSS_FFT_N;
      pssFftCos[k] = Math.cos(ang);
      pssFftSin[k] = Math.sin(ang);
    }
  }
  const rev = pssFftRev;
  const cosT = pssFftCos;
  const sinT = pssFftSin;
  for (let i = 0; i < PSS_FFT_N; i++) {
    const j = rev[i];
    if (j > i) {
      const tr = re[i];
      const ti = im[i];
      re[i] = re[j];
      im[i] = im[j];
      re[j] = tr;
      im[j] = ti;
    }
  }
  const sign = inverse ? -1 : 1;
  for (let size = 2; size <= PSS_FFT_N; size <<= 1) {
    const half = size >> 1;
    const step = PSS_FFT_N / size;
    for (let i = 0; i < PSS_FFT_N; i += size) {
      for (let k = 0; k < half; k++) {
        const tw = k * step;
        const wr = cosT[tw];
        const wi = sign * sinT[tw];
        const uIdx = i + k;
        const vIdx = uIdx + half;
        const vr = re[vIdx] * wr - im[vIdx] * wi;
        const vi = re[vIdx] * wi + im[vIdx] * wr;
        re[vIdx] = re[uIdx] - vr;
        im[vIdx] = im[uIdx] - vi;
        re[uIdx] += vr;
        im[uIdx] += vi;
      }
    }
  }
  if (inverse) {
    const inv = 1 / PSS_FFT_N;
    for (let i = 0; i < PSS_FFT_N; i++) {
      re[i] *= inv;
      im[i] *= inv;
    }
  }
}

function getLtePssFftTemplates(): { re: Float32Array[]; im: Float32Array[] } {
  if (!pssTemplatesFftRe || !pssTemplatesFftIm) {
    pssTemplatesFftRe = [];
    pssTemplatesFftIm = [];
    for (let id2 = 0; id2 < 3; id2++) {
      // Cross-correlation y[p] = sum_{k=0..127} x[p+k] * conj(t[k]) = IFFT(FFT(x) * conj(FFT(t)))
      const re = new Float32Array(PSS_FFT_N);
      const im = new Float32Array(PSS_FFT_N);
      re.set(LTE_PSS_TIME_RE[id2], 0);
      im.set(LTE_PSS_TIME_IM[id2], 0);
      fft4096(re, im, false);
      // Store conj(FFT(t)) so cross-correlation is simply FFT(x) * template
      for (let i = 0; i < PSS_FFT_N; i++) im[i] = -im[i];
      pssTemplatesFftRe.push(re);
      pssTemplatesFftIm.push(im);
    }
  }
  return { re: pssTemplatesFftRe, im: pssTemplatesFftIm };
}

interface NbIotAllSf0NrsTable {
  r0Re: Float32Array; // 504 * 4
  r0Im: Float32Array;
  r1Re: Float32Array;
  r1Im: Float32Array;
}
let nbAllSf0NrsCache: NbIotAllSf0NrsTable | null = null;

function getNbIotAllSf0NrsTable(): NbIotAllSf0NrsTable {
  if (!nbAllSf0NrsCache) {
    const r0Re = new Float32Array(504 * 4);
    const r0Im = new Float32Array(504 * 4);
    const r1Re = new Float32Array(504 * 4);
    const r1Im = new Float32Array(504 * 4);
    for (let ncid = 0; ncid < 504; ncid++) {
      const ref = buildNbIotSf0NrsRef(ncid);
      const base = ncid * 4;
      r0Re.set(ref.r0Re, base);
      r0Im.set(ref.r0Im, base);
      r1Re.set(ref.r1Re, base);
      r1Im.set(ref.r1Im, base);
    }
    nbAllSf0NrsCache = { r0Re, r0Im, r1Re, r1Im };
  }
  return nbAllSf0NrsCache;
}

interface NbIotNsssZcTable {
  cos: Float32Array; // 126 * 132
  sin: Float32Array;
}
let nbNsssZcCache: NbIotNsssZcTable | null = null;

function getNbIotNsssZcTable(): NbIotNsssZcTable {
  if (!nbNsssZcCache) {
    const cos = new Float32Array(126 * 132);
    const sin = new Float32Array(126 * 132);
    for (let ui = 0; ui < 126; ui++) {
      const u = ui + 3;
      const base = ui * 132;
      for (let n = 0; n < 132; n++) {
        const np = n % 131;
        const ang = (Math.PI * u * np * (np + 1)) / 131;
        cos[base + n] = Math.cos(ang);
        sin[base + n] = Math.sin(ang);
      }
    }
    nbNsssZcCache = { cos, sin };
  }
  return nbNsssZcCache;
}

// ─── LTE / NB-IoT PHY Scanner Class ──────────────────────────────────────────

export class LtePhyScanner {
  private mode: LteDecoderMode = 'lte';
  private inputRateHz = 2_048_000;
  private resampPhase = 0;
  private prevInI = 0;
  private prevInQ = 0;

  // Standard LTE 1.92 MSPS work buffer (~16 ms)
  private bufI = new Float32Array(0);
  private bufQ = new Float32Array(0);
  private bufLen = 0;

  // NB-IoT native-rate VFO buffer (~800 ms at ~256 kHz = ~205k samples, super lightweight!)
  private nbI = new Float32Array(0);
  private nbQ = new Float32Array(0);
  private nbLen = 0;

  private cooldownUntilMs = 0;
  private lastNbLock: { freqHz: number; k0: number; cfoHz: number } | null = null;
  private fftRe = new Float32Array(128);
  private fftIm = new Float32Array(128);
  private nbFft32Re = new Float32Array(32);
  private nbFft32Im = new Float32Array(32);
  private pssBlkRe = new Float32Array(PSS_FFT_N);
  private pssBlkIm = new Float32Array(PSS_FFT_N);
  private pssProdRe = new Float32Array(PSS_FFT_N);
  private pssProdIm = new Float32Array(PSS_FFT_N);

  configure(inputRateHz: number, mode: LteDecoderMode): void {
    const changed = this.mode !== mode || Math.abs(this.inputRateHz - inputRateHz) > 1000;
    this.mode = mode;
    this.inputRateHz = Math.max(192_000, inputRateHz);
    if (changed) {
      this.reset();
    }
  }

  reset(): void {
    this.resampPhase = 0;
    this.prevInI = 0;
    this.prevInQ = 0;
    this.bufLen = 0;
    this.nbLen = 0;
    this.cooldownUntilMs = 0;
    this.lastNbLock = null;
  }

  /** Returns true while the scanner is idling between snapshots so DspPipeline can skip NCO/decimation. */
  isCoolingDown(nowMs: number): boolean {
    return this.cooldownUntilMs > 0 && nowMs < this.cooldownUntilMs;
  }

  processIq(
    iq: Float32Array,
    numComplex: number,
    freqHz: number,
    nowMs = Date.now(),
  ): LteRawDetection[] {
    if (numComplex < 16) return [];

    // Respect time-based cooldown on live streaming chunks (never block one-shot replays/tests)
    if (numComplex < 65_536 && this.isCoolingDown(nowMs)) {
      return [];
    }

    if (this.mode === 'nbiot') {
      return this.ingestNbIotIq(iq, numComplex, freqHz, nowMs);
    }

    // Standard 4G LTE: resample wideband IQ -> 1.92 MSPS
    const step = this.inputRateHz / LTE_WORK_RATE_HZ;
    const estOut = Math.ceil(numComplex / step) + 8;
    const targetLen = LTE_FRAME_LEN + LTE_HALF_FRAME_LEN + 2048;

    if (this.bufI.length < this.bufLen + estOut) {
      const cap = Math.max(targetLen + 4096, this.bufLen + estOut + 2048);
      const nI = new Float32Array(cap);
      const nQ = new Float32Array(cap);
      nI.set(this.bufI.subarray(0, this.bufLen));
      nQ.set(this.bufQ.subarray(0, this.bufLen));
      this.bufI = nI;
      this.bufQ = nQ;
    }

    let pos = this.resampPhase;
    let outIdx = this.bufLen;
    while (pos < numComplex - 1) {
      const i0 = Math.floor(pos);
      const frac = pos - i0;
      const re0 = i0 < 0 ? this.prevInI : iq[i0 * 2];
      const im0 = i0 < 0 ? this.prevInQ : iq[i0 * 2 + 1];
      const i1 = i0 + 1;
      const re1 = iq[i1 * 2];
      const im1 = iq[i1 * 2 + 1];
      this.bufI[outIdx] = re0 + frac * (re1 - re0);
      this.bufQ[outIdx] = im0 + frac * (im1 - im0);
      outIdx++;
      pos += step;
    }
    this.resampPhase = pos - numComplex;
    this.prevInI = iq[(numComplex - 1) * 2];
    this.prevInQ = iq[(numComplex - 1) * 2 + 1];
    this.bufLen = outIdx;

    if (this.bufLen < targetLen) return [];

    const detections = this.scanStandardLte(freqHz, nowMs);
    this.bufLen = 0;
    // Wait 450 ms between live 16 ms snapshots (~2.2 full updates/sec, ~8x lower CPU!)
    this.cooldownUntilMs = nowMs + 450;
    return detections;
  }

  /**
   * Standard 4G LTE PSS + SSS + PBCH frame search on `this.bufI/bufQ` (1.92 MSPS).
   * Uses O(N log N) 4096-pt overlap-save FFT cross-correlation + O(1) sliding energy for all 3 PSS roots.
   */
  private scanStandardLte(freqHz: number, nowMs: number): LteRawDetection[] {
    const searchStart = 200;
    const searchLen = LTE_HALF_FRAME_LEN;
    const searchEnd = searchStart + searchLen;
    const I = this.bufI;
    const Q = this.bufQ;

    // 1. O(1) sliding 128-sample signal energy across searchStart..searchEnd
    const invSqrtE = new Float32Array(searchLen);
    let winE = 1e-9;
    for (let k = 0; k < 128; k++) {
      const r = I[searchStart + k];
      const im = Q[searchStart + k];
      winE += r * r + im * im;
    }
    invSqrtE[0] = 1 / Math.sqrt(winE);
    for (let p = 1; p < searchLen; p++) {
      const oldIdx = searchStart + p - 1;
      const newIdx = searchStart + p + 127;
      winE +=
        I[newIdx] * I[newIdx] +
        Q[newIdx] * Q[newIdx] -
        (I[oldIdx] * I[oldIdx] + Q[oldIdx] * Q[oldIdx]);
      if (winE < 1e-9) winE = 1e-9;
      invSqrtE[p] = 1 / Math.sqrt(winE);
    }

    // 2. Overlap-save 4096-pt FFT PSS cross-correlation for all 3 roots at full 1-sample resolution!
    const templates = getLtePssFftTemplates();
    const blkRe = this.pssBlkRe;
    const blkIm = this.pssBlkIm;
    const prodRe = this.pssProdRe;
    const prodIm = this.pssProdIm;
    const validHop = PSS_FFT_N - 128; // 3968 valid lag outputs per 4096-pt block

    let bestScore = 0;
    let bestId2 = 0;
    let bestPos = searchStart;
    let sumScore = 0;
    let scoreCount = 0;

    for (let blkStart = searchStart; blkStart < searchEnd; blkStart += validHop) {
      const copyLen = Math.min(PSS_FFT_N, this.bufLen - blkStart);
      if (copyLen < 128) break;
      blkRe.set(I.subarray(blkStart, blkStart + copyLen), 0);
      blkIm.set(Q.subarray(blkStart, blkStart + copyLen), 0);
      if (copyLen < PSS_FFT_N) {
        blkRe.fill(0, copyLen);
        blkIm.fill(0, copyLen);
      }
      fft4096(blkRe, blkIm, false);

      const maxValid = Math.min(validHop, searchEnd - blkStart, copyLen - 128);
      for (let id2 = 0; id2 < 3; id2++) {
        const tFRe = templates.re[id2];
        const tFIm = templates.im[id2];
        for (let k = 0; k < PSS_FFT_N; k++) {
          const ar = blkRe[k];
          const ai = blkIm[k];
          const br = tFRe[k];
          const bi = tFIm[k];
          prodRe[k] = ar * br - ai * bi;
          prodIm[k] = ar * bi + ai * br;
        }
        fft4096(prodRe, prodIm, true);

        const relBase = blkStart - searchStart;
        for (let j = 0; j < maxValid; j++) {
          const r = prodRe[j];
          const im = prodIm[j];
          const mag = Math.sqrt(r * r + im * im) * invSqrtE[relBase + j];
          sumScore += mag;
          scoreCount++;
          if (mag > bestScore) {
            bestScore = mag;
            bestId2 = id2;
            bestPos = blkStart + j;
          }
        }
      }
    }

    const avgScore = sumScore / Math.max(1, scoreCount);
    const pssPar = bestScore / Math.max(1e-6, avgScore);
    if (pssPar < 3.4 || bestScore < 0.28) return [];

    const finePos = bestPos;
    const finePeak = bestScore;
    const tRe = LTE_PSS_TIME_RE[bestId2];
    const tIm = LTE_PSS_TIME_IM[bestId2];

    let cpRe = 0;
    let cpIm = 0;
    const cpAnchors = [finePos, finePos - LTE_SYM_LEN];
    if (finePos + LTE_HALF_FRAME_LEN + 128 < this.bufLen) {
      cpAnchors.push(finePos + LTE_HALF_FRAME_LEN, finePos + LTE_HALF_FRAME_LEN - LTE_SYM_LEN);
    }
    for (const anchor of cpAnchors) {
      if (anchor - LTE_CP < 0 || anchor + 128 >= this.bufLen) continue;
      for (let k = 0; k < LTE_CP; k++) {
        const aRe = I[anchor - LTE_CP + k];
        const aIm = Q[anchor - LTE_CP + k];
        const bRe = I[anchor + 128 - LTE_CP + k];
        const bIm = Q[anchor + 128 - LTE_CP + k];
        cpRe += bRe * aRe + bIm * aIm;
        cpIm += bIm * aRe - bRe * aIm;
      }
    }
    const cfoCoarseHz = (Math.atan2(cpIm, cpRe) * 15_000) / (2 * Math.PI);

    let cfoHz = cfoCoarseHz;
    if (finePos + LTE_HALF_FRAME_LEN + 128 < this.bufLen) {
      let z0Re = 0;
      let z0Im = 0;
      let z1Re = 0;
      let z1Im = 0;
      for (let k = 0; k < 128; k++) {
        const s0r = I[finePos + k];
        const s0i = Q[finePos + k];
        z0Re += s0r * tRe[k] + s0i * tIm[k];
        z0Im += s0i * tRe[k] - s0r * tIm[k];

        const s1r = I[finePos + LTE_HALF_FRAME_LEN + k];
        const s1i = Q[finePos + LTE_HALF_FRAME_LEN + k];
        z1Re += s1r * tRe[k] + s1i * tIm[k];
        z1Im += s1i * tRe[k] - s1r * tIm[k];
      }
      const dRe = z1Re * z0Re + z1Im * z0Im;
      const dIm = z1Im * z0Re - z1Re * z0Im;
      const cfoMod200 = Math.atan2(dIm, dRe) / (2 * Math.PI * 0.005);
      const n200 = Math.round((cfoCoarseHz - cfoMod200) / 200);
      cfoHz = cfoMod200 + n200 * 200;
    }

    const pssSymRe = new Float32Array(128);
    const pssSymIm = new Float32Array(128);
    const sssSymRe = new Float32Array(128);
    const sssSymIm = new Float32Array(128);
    const sssPos = finePos - LTE_SYM_LEN;
    if (sssPos < 0) return [];

    const omega = (-2 * Math.PI * cfoHz) / LTE_WORK_RATE_HZ;
    for (let k = 0; k < 128; k++) {
      const angP = omega * (finePos + k);
      const cp = Math.cos(angP);
      const sp = Math.sin(angP);
      pssSymRe[k] = I[finePos + k] * cp - Q[finePos + k] * sp;
      pssSymIm[k] = I[finePos + k] * sp + Q[finePos + k] * cp;

      const angS = omega * (sssPos + k);
      const cs = Math.cos(angS);
      const ss = Math.sin(angS);
      sssSymRe[k] = I[sssPos + k] * cs - Q[sssPos + k] * ss;
      sssSymIm[k] = I[sssPos + k] * ss + Q[sssPos + k] * cs;
    }

    fft128(pssSymRe, pssSymIm, false);
    fft128(sssSymRe, sssSymIm, false);

    const pssRefRe = LTE_PSS_FREQ_RE[bestId2];
    const pssRefIm = LTE_PSS_FREQ_IM[bestId2];
    const hRe = new Float32Array(72);
    const hIm = new Float32Array(72);
    const sssEq = new Float32Array(62);

    for (let n = 0; n < 62; n++) {
      const bin = n < 31 ? 128 - 31 + n : n - 31 + 1;
      const hr = pssSymRe[bin] * pssRefRe[n] + pssSymIm[bin] * pssRefIm[n];
      const hi = pssSymIm[bin] * pssRefRe[n] - pssSymRe[bin] * pssRefIm[n];
      const hMag2 = hr * hr + hi * hi + 1e-9;
      hRe[n + 5] = hr / hMag2;
      hIm[n + 5] = -hi / hMag2;
      sssEq[n] = (sssSymRe[bin] * hr + sssSymIm[bin] * hi) / Math.sqrt(hMag2);
    }
    for (let i = 0; i < 5; i++) {
      hRe[i] = hRe[5];
      hIm[i] = hIm[5];
      hRe[67 + i] = hRe[66];
      hIm[67 + i] = hIm[66];
    }

    let bestSssScore = 0;
    let bestId1 = 0;
    let bestSf: 0 | 5 = 0;
    let sssSumAbs = 0;
    const candidates = SSS_TABLE[bestId2];

    for (let id1 = 0; id1 < 168; id1++) {
      for (let sfIdx = 0; sfIdx < 2; sfIdx++) {
        const ref = candidates[id1][sfIdx];
        let corr = 0;
        for (let n = 0; n < 62; n++) corr += sssEq[n] * ref[n];
        const absC = Math.abs(corr);
        sssSumAbs += absC;
        if (corr > bestSssScore) {
          bestSssScore = corr;
          bestId1 = id1;
          bestSf = sfIdx === 0 ? 0 : 5;
        }
      }
    }

    const sssMeanAbs = sssSumAbs / 336;
    if (bestSssScore / Math.max(1e-6, sssMeanAbs) < 3.5) return [];

    const pci = 3 * bestId1 + bestId2;
    const snrDb = Math.max(
      0,
      Math.min(
        35,
        10 * Math.log10(Math.max(0.1, (finePeak * finePeak) / Math.max(0.004, 1 - finePeak * finePeak))) + 3,
      ),
    );
    const ppmError = freqHz > 1e6 ? (cfoHz / freqHz) * 1e6 : null;

    const sf0PssPos = bestSf === 0 ? finePos : finePos + LTE_HALF_FRAME_LEN;
    let pbchSoftBits: Int8Array | null = null;

    const slot1Start = sf0PssPos + 128;
    const pbchSymOffsets = [
      slot1Start + LTE_CP0,
      slot1Start + LTE_SYM0_LEN + LTE_CP,
      slot1Start + LTE_SYM0_LEN + LTE_SYM_LEN + LTE_CP,
      slot1Start + LTE_SYM0_LEN + 2 * LTE_SYM_LEN + LTE_CP,
    ];

    if (pbchSymOffsets[3] + 128 < this.bufLen) {
      if (bestSf === 5) {
        for (let k = 0; k < 128; k++) {
          const ang = omega * (sf0PssPos + k);
          const c = Math.cos(ang);
          const s = Math.sin(ang);
          pssSymRe[k] = I[sf0PssPos + k] * c - Q[sf0PssPos + k] * s;
          pssSymIm[k] = I[sf0PssPos + k] * s + Q[sf0PssPos + k] * c;
        }
        fft128(pssSymRe, pssSymIm, false);
        for (let n = 0; n < 62; n++) {
          const bin = n < 31 ? 128 - 31 + n : n - 31 + 1;
          const hr = pssSymRe[bin] * pssRefRe[n] + pssSymIm[bin] * pssRefIm[n];
          const hi = pssSymIm[bin] * pssRefRe[n] - pssSymRe[bin] * pssRefIm[n];
          const hMag2 = hr * hr + hi * hi + 1e-9;
          hRe[n + 5] = hr / hMag2;
          hIm[n + 5] = -hi / hMag2;
        }
        for (let i = 0; i < 5; i++) {
          hRe[i] = hRe[5];
          hIm[i] = hIm[5];
          hRe[67 + i] = hRe[66];
          hIm[67 + i] = hIm[66];
        }
      }

      const vShiftMod3 = pci % 3;
      const rawSoft = new Float32Array(480);
      let bitIdx = 0;

      for (let l = 0; l < 4; l++) {
        const sPos = pbchSymOffsets[l];
        for (let k = 0; k < 128; k++) {
          const ang = omega * (sPos + k);
          const c = Math.cos(ang);
          const s = Math.sin(ang);
          this.fftRe[k] = I[sPos + k] * c - Q[sPos + k] * s;
          this.fftIm[k] = I[sPos + k] * s + Q[sPos + k] * c;
        }
        fft128(this.fftRe, this.fftIm, false);

        for (let sc = 0; sc < 72; sc++) {
          if (l < 2 && sc % 3 === vShiftMod3) continue;
          const bin = sc < 36 ? 128 - 36 + sc : sc - 36 + 1;
          const yr = this.fftRe[bin];
          const yi = this.fftIm[bin];
          const eqRe = yr * hRe[sc] - yi * hIm[sc];
          const eqIm = yr * hIm[sc] + yi * hRe[sc];
          rawSoft[bitIdx++] = -eqRe;
          rawSoft[bitIdx++] = -eqIm;
        }
      }

      let rms = 1e-6;
      for (let i = 0; i < 480; i++) rms += rawSoft[i] * rawSoft[i];
      const scale = 64 / Math.sqrt(rms / 480);
      pbchSoftBits = new Int8Array(480);
      for (let i = 0; i < 480; i++) {
        pbchSoftBits[i] = Math.max(-127, Math.min(127, Math.round(rawSoft[i] * scale)));
      }
    }

    return [
      {
        timestampMs: nowMs,
        mode: 'lte',
        freqHz,
        pci,
        nId1: bestId1,
        nId2: bestId2,
        snrDb,
        cfoHz,
        ppmError,
        pbchSoftBits,
      },
    ];
  }

  // ─── 4G NB-IoT NPSS + NSSS + NRS + NPBCH (MIB-NB) Scanner ──────────────────

  private ingestNbIotIq(
    iq: Float32Array,
    numComplex: number,
    freqHz: number,
    nowMs: number,
  ): LteRawDetection[] {
    // Buffer 1.32 s (~132 frames -> guarantees at least one full 640 ms TTI aligned to nf mod 64 == 0!)
    // At 256 kHz this is only ~338k samples (~2.7 MB) — lightweight & fast.
    // Also allow faster initial lock on shorter captures (e.g. unit tests with 76 frames = 0.76 s).
    const minFrames = 74; // 740 ms -> at least 8 full 80ms sub-blocks (640 ms) + margins
    const targetSamples = Math.ceil(this.inputRateHz * 0.76);

    if (this.nbI.length < this.nbLen + numComplex) {
      const cap = Math.max(targetSamples + 32_768, this.nbLen + numComplex + 16_384);
      const nI = new Float32Array(cap);
      const nQ = new Float32Array(cap);
      nI.set(this.nbI.subarray(0, this.nbLen));
      nQ.set(this.nbQ.subarray(0, this.nbLen));
      this.nbI = nI;
      this.nbQ = nQ;
    }

    for (let i = 0; i < numComplex; i++) {
      this.nbI[this.nbLen + i] = iq[i * 2];
      this.nbQ[this.nbLen + i] = iq[i * 2 + 1];
    }
    this.nbLen += numComplex;

    // Wait until we have >= 1.30 s on live stream (for 100% guaranteed TTI start capture) OR >= 740 ms if fed in one shot
    const haveFrames = Math.floor((this.nbLen / this.inputRateHz) * 100);
    if (haveFrames < minFrames) {
      return [];
    }
    // On streaming live chunks (small numComplex < 65k), accumulate 132 frames (1.32 s) so every pass
    // covers a complete 640 ms TTI regardless of where nf mod 64 falls!
    if (numComplex < 65_536 && haveFrames < 130) {
      return [];
    }

    const dets = this.scanNbIot(freqHz, nowMs, haveFrames);
    this.nbLen = 0;
    // Pause NCO/decimator/buffering between NB-IoT captures: 1.2s when locked, 500ms while searching
    this.cooldownUntilMs = nowMs + (dets.length > 0 ? 1200 : 500);
    return dets;
  }

  /**
   * Extracts one CFO-corrected OFDM symbol at 1.92 MSPS sample position `pos192`
   * using linear interpolation + complex phase-step recurrence.
   * For baseband rates <= 480 kHz (e.g. 256 kHz NB-IoT VFO), uses a 32-pt FFT at 480 kHz
   * (exact 15 kHz subcarrier spacing, ~5x faster than 128-pt @ 1.92 MSPS!) and maps bins
   * -16..+15 directly into `this.fftRe/fftIm` (0..15 & 112..127) with identical 128-pt scale.
   */
  private extractNbOfdmFft(pos192: number, cfoHz: number): void {
    const ratio = this.inputRateHz / LTE_WORK_RATE_HZ;
    const omega = (-2 * Math.PI * cfoHz) / LTE_WORK_RATE_HZ;
    const I = this.nbI;
    const Q = this.nbQ;
    const maxIdx = this.nbLen - 2;
    const fRe = this.fftRe;
    const fIm = this.fftIm;

    const ang0 = omega * pos192;
    let c = Math.cos(ang0);
    let s = Math.sin(ang0);
    let src = pos192 * ratio;

    if (this.inputRateHz <= 480_000) {
      const omega32 = omega * 4;
      const dc = Math.cos(omega32);
      const ds = Math.sin(omega32);
      const srcStep = ratio * 4;
      const tRe = this.nbFft32Re;
      const tIm = this.nbFft32Im;

      for (let k = 0; k < 32; k++) {
        let i0 = src | 0;
        if (i0 < 0) i0 = 0;
        else if (i0 > maxIdx) i0 = maxIdx;
        const frac = src - i0;
        const re = I[i0] + frac * (I[i0 + 1] - I[i0]);
        const im = Q[i0] + frac * (Q[i0 + 1] - Q[i0]);
        tRe[k] = re * c - im * s;
        tIm[k] = re * s + im * c;
        const nc = c * dc - s * ds;
        s = s * dc + c * ds;
        c = nc;
        src += srcStep;
      }
      fft32(tRe, tIm);
      for (let k = 0; k < 16; k++) {
        fRe[k] = tRe[k] * 4;
        fIm[k] = tIm[k] * 4;
        fRe[112 + k] = tRe[16 + k] * 4;
        fIm[112 + k] = tIm[16 + k] * 4;
      }
      return;
    }

    const dc = Math.cos(omega);
    const ds = Math.sin(omega);

    for (let k = 0; k < 128; k++) {
      let i0 = src | 0;
      if (i0 < 0) i0 = 0;
      else if (i0 > maxIdx) i0 = maxIdx;
      const frac = src - i0;
      const re = I[i0] + frac * (I[i0 + 1] - I[i0]);
      const im = Q[i0] + frac * (Q[i0 + 1] - Q[i0]);
      fRe[k] = re * c - im * s;
      fIm[k] = re * s + im * c;
      const nc = c * dc - s * ds;
      s = s * dc + c * ds;
      c = nc;
      src += ratio;
    }
    fft128(fRe, fIm, false);
  }

  private scanNbIot(freqHz: number, nowMs: number, totalFrames: number): LteRawDetection[] {
    const fs = this.inputRateHz;
    const ratio = fs / LTE_WORK_RATE_HZ;
    const I = this.nbI;
    const Q = this.nbQ;
    const pairSigns = [1, 1, 1, -1, 1, -1, 1, 1, -1, -1];
    const symData192 = SF_SYM_DATA_OFFSETS.slice(3, 14);

    // 1. Fast CFO-invariant NPSS subframe timing search directly at native rate (10 ms = 19,200 @ 1.92M)
    //    Fold across up to 16 frames at stride 32 (600 offsets -> < 1 ms!)
    const nFold = Math.min(16, totalFrames - 2);
    const frameStep = 32;
    const numPos = Math.floor(LTE_FRAME_LEN / frameStep);
    const metrics = new Float32Array(numPos);
    const symStepNative = Math.max(4, Math.round(LTE_SYM_LEN * ratio));
    const symWinNative = Math.max(4, Math.round(128 * ratio));

    for (let pIdx = 0; pIdx < numPos; pIdx++) {
      const pos192 = pIdx * frameStep;
      let accMag = 0;
      for (let f = 1; f <= nFold; f++) {
        const fBase192 = f * LTE_FRAME_LEN + pos192;
        let sRe = 0;
        let sIm = 0;
        for (let p = 0; p < 10; p++) {
          const sgn = pairSigns[p];
          const a0 = Math.floor((fBase192 + symData192[p]) * ratio);
          const b0 = a0 + symStepNative;
          if (b0 + symWinNative >= this.nbLen) continue;
          for (let k = 0; k < symWinNative; k += 2) {
            const ar = I[a0 + k];
            const ai = Q[a0 + k];
            const br = I[b0 + k];
            const bi = Q[b0 + k];
            sRe += sgn * (br * ar + bi * ai);
            sIm += sgn * (bi * ar - br * ai);
          }
        }
        accMag += Math.sqrt(sRe * sRe + sIm * sIm);
      }
      metrics[pIdx] = accMag;
    }

    let bestMetric = 0;
    let bestPosIdx = 0;
    let metricSum = 0;
    for (let i = 0; i < numPos; i++) {
      metricSum += metrics[i];
      if (metrics[i] > bestMetric) {
        bestMetric = metrics[i];
        bestPosIdx = i;
      }
    }
    const metricAvg = metricSum / Math.max(1, numPos);
    if (bestMetric < 1e-6 || bestMetric / Math.max(1e-9, metricAvg) < 2.6) {
      return [];
    }

    const coarsePos192 = bestPosIdx * frameStep;

    // 2. Joint coarse CFO (-7.5..+7.5 kHz) & integer subcarrier k0 (-7..-3) lock using per-symbol non-coherent ZC(u=5) energy!
    //    Because shifting k0 by ±1 shifts by ±15 kHz, [-7.5, +7.5] kHz covers every possible CFO up to ±35 kHz!
    //    Using sum_l |vdot(zc_npss, F_l)| is IMMUNE to host-LTE Guard-band/In-band CP phase steps (sym_rot).
    const zcRe = NBIOT_NPSS_ZC_RE;
    const zcIm = NBIOT_NPSS_ZC_IM;
    const testFrames = [1, 2, 3, 4].filter((f) => (f + 1) * LTE_FRAME_LEN < this.nbLen / ratio);

    let bestCfoHz = 0;
    let bestK0 = -6;
    let finePos = coarsePos192;
    let fineCfo = 0;
    let fastTracked = false;

    // Locked-cell fast track: if already locked at this frequency, verify previous (k0, cfoHz) first
    // to skip the expensive 13×3 coarse CFO grid and 21-step fine CFO grid!
    if (this.lastNbLock && Math.abs(this.lastNbLock.freqHz - freqHz) < 15_000) {
      const prevK0 = this.lastNbLock.k0;
      const prevCfo = this.lastNbLock.cfoHz;
      let fScore = 0;
      let fPos = coarsePos192;
      for (let dPos = -18; dPos <= 18; dPos += 2) {
        const pTry = (coarsePos192 + dPos + LTE_FRAME_LEN) % LTE_FRAME_LEN;
        let scTot = 0;
        for (const f of testFrames) {
          const base = f * LTE_FRAME_LEN + pTry;
          for (let li = 0; li < 11; li += 2) {
            this.extractNbOfdmFft(base + symData192[li], prevCfo);
            let cRe = 0;
            let cIm = 0;
            for (let sc = 0; sc < 11; sc++) {
              const bin = (prevK0 + sc + 128) & 127;
              const yr = this.fftRe[bin];
              const yi = this.fftIm[bin];
              cRe += yr * zcRe[sc] + yi * zcIm[sc];
              cIm += yi * zcRe[sc] - yr * zcIm[sc];
            }
            scTot += Math.sqrt(cRe * cRe + cIm * cIm);
          }
        }
        if (scTot > fScore) {
          fScore = scTot;
          fPos = pTry;
        }
      }
      // Quick normalized ZC check at prevK0/prevCfo
      let zCheck = 0;
      for (const f of testFrames) {
        this.extractNbOfdmFft(f * LTE_FRAME_LEN + fPos + symData192[0], prevCfo);
        let cRe = 0, cIm = 0, e = 1e-9;
        for (let sc = 0; sc < 11; sc++) {
          const bin = (prevK0 + sc + 128) & 127;
          const yr = this.fftRe[bin], yi = this.fftIm[bin];
          cRe += yr * zcRe[sc] + yi * zcIm[sc];
          cIm += yi * zcRe[sc] - yr * zcIm[sc];
          e += yr * yr + yi * yi;
        }
        zCheck += Math.sqrt(cRe * cRe + cIm * cIm) / Math.sqrt(e * 11);
      }
      if (testFrames.length > 0 && zCheck / testFrames.length >= 0.45) {
        bestK0 = prevK0;
        bestCfoHz = prevCfo;
        fineCfo = prevCfo;
        finePos = fPos;
        fastTracked = true;
      }
    }

    const maxFrame = Math.min(totalFrames - 2, Math.floor((this.nbLen / ratio - finePos - LTE_SF_LEN) / LTE_FRAME_LEN));
    if (maxFrame < 2) return [];

    if (!fastTracked) {
      let bestPos192 = coarsePos192;
      let bestScore = 0;

      for (let cfo = -7500; cfo <= 7500; cfo += 1250) {
        for (const posTry of [coarsePos192 - 16, coarsePos192, coarsePos192 + 16]) {
          const pWrap = (posTry + LTE_FRAME_LEN) % LTE_FRAME_LEN;
          const binScore = new Float32Array(5); // k0 = -7..-3
          for (const f of testFrames) {
            const base = f * LTE_FRAME_LEN + pWrap;
            for (let li = 0; li < 11; li += 2) {
              this.extractNbOfdmFft(base + symData192[li], cfo);
              for (let ki = 0; ki < 5; ki++) {
                const k0 = -7 + ki;
                let cRe = 0;
                let cIm = 0;
                for (let sc = 0; sc < 11; sc++) {
                  const bin = (k0 + sc + 128) & 127;
                  const yr = this.fftRe[bin];
                  const yi = this.fftIm[bin];
                  cRe += yr * zcRe[sc] + yi * zcIm[sc];
                  cIm += yi * zcRe[sc] - yr * zcIm[sc];
                }
                binScore[ki] += Math.sqrt(cRe * cRe + cIm * cIm);
              }
            }
          }
          for (let ki = 0; ki < 5; ki++) {
            if (binScore[ki] > bestScore) {
              bestScore = binScore[ki];
              bestCfoHz = cfo;
              bestK0 = -7 + ki;
              bestPos192 = pWrap;
            }
          }
        }
      }

      // Refine timing (±16 samples step 2) at coarse CFO
      let fineScore = 0;
      finePos = bestPos192;
      for (let dPos = -16; dPos <= 16; dPos += 2) {
        const pTry = (bestPos192 + dPos + LTE_FRAME_LEN) % LTE_FRAME_LEN;
        let scTot = 0;
        for (const f of testFrames) {
          const base = f * LTE_FRAME_LEN + pTry;
          for (let li = 0; li < 11; li += 2) {
            this.extractNbOfdmFft(base + symData192[li], bestCfoHz);
            let cRe = 0;
            let cIm = 0;
            for (let sc = 0; sc < 11; sc++) {
              const bin = (bestK0 + sc + 128) & 127;
              const yr = this.fftRe[bin];
              const yi = this.fftIm[bin];
              cRe += yr * zcRe[sc] + yi * zcIm[sc];
              cIm += yi * zcRe[sc] - yr * zcIm[sc];
            }
            scTot += Math.sqrt(cRe * cRe + cIm * cIm);
          }
        }
        if (scTot > fineScore) {
          fineScore = scTot;
          finePos = pTry;
        }
      }

      // Fine frequency-domain CFO lock using ONLY the 12 NB-IoT PRB subcarriers
      fineCfo = bestCfoHz;
      let bestNormCfoScore = -1;
      const cfoEvalFrames = [1, 2, 3, 4, 5, 6, 7, 8].filter((f) => f <= maxFrame);
      for (let cfo = bestCfoHz - 1000; cfo <= bestCfoHz + 1000; cfo += 100) {
        let scSum = 0;
        for (const f of cfoEvalFrames) {
          const base = f * LTE_FRAME_LEN + finePos;
          for (let li = 0; li < 11; li += 2) {
            this.extractNbOfdmFft(base + symData192[li], cfo);
            let cRe = 0;
            let cIm = 0;
            let prbE = 1e-9;
            for (let sc = 0; sc < 11; sc++) {
              const bin = (bestK0 + sc + 128) & 127;
              const yr = this.fftRe[bin];
              const yi = this.fftIm[bin];
              cRe += yr * zcRe[sc] + yi * zcIm[sc];
              cIm += yi * zcRe[sc] - yr * zcIm[sc];
              prbE += yr * yr + yi * yi;
            }
            const bin11 = (bestK0 + 11 + 128) & 127;
            prbE += this.fftRe[bin11] * this.fftRe[bin11] + this.fftIm[bin11] * this.fftIm[bin11];
            scSum += Math.sqrt(cRe * cRe + cIm * cIm) / Math.sqrt(prbE);
          }
        }
        if (scSum > bestNormCfoScore) {
          bestNormCfoScore = scSum;
          fineCfo = cfo;
        }
      }
    }

    // Ultra-fine 10 ms frame-to-frame CFO lock (< 0.5 Hz accuracy) + normalized ZC SNR verification!
    const nCfoFrames = Math.min(36, maxFrame);
    const frameZRe = new Float32Array(nCfoFrames);
    const frameZIm = new Float32Array(nCfoFrames);
    let zcNormSum = 0;
    let zcNormCnt = 0;

    for (let fi = 0; fi < nCfoFrames; fi++) {
      const base = (fi + 1) * LTE_FRAME_LEN + finePos;
      // Sum symbols l=3,5,7 (using non-zero ZC match at symbol l=3) for clean 10 ms phase advance
      this.extractNbOfdmFft(base + symData192[0], fineCfo);
      let cRe = 0;
      let cIm = 0;
      let e = 1e-9;
      for (let sc = 0; sc < 11; sc++) {
        const bin = (bestK0 + sc + 128) & 127;
        const yr = this.fftRe[bin];
        const yi = this.fftIm[bin];
        cRe += yr * zcRe[sc] + yi * zcIm[sc];
        cIm += yi * zcRe[sc] - yr * zcIm[sc];
        e += yr * yr + yi * yi;
      }
      frameZRe[fi] = cRe;
      frameZIm[fi] = cIm;
      zcNormSum += Math.sqrt(cRe * cRe + cIm * cIm) / Math.sqrt(e * 11);
      zcNormCnt++;
    }

    const avgZcNorm = zcNormSum / Math.max(1, zcNormCnt);
    if (avgZcNorm < 0.45) return [];

    // Refine residual CFO using 10 ms frame-to-frame phase (±50 Hz unambiguous; NPSS is always on port 2000!)
    // Falls back to 20 ms stride if 10 ms coherence is weak (e.g. non-standard TX switching).
    let dRe1 = 0;
    let dIm1 = 0;
    let powTot = 1e-9;
    for (let fi = 0; fi + 1 < nCfoFrames; fi++) {
      dRe1 += frameZRe[fi + 1] * frameZRe[fi] + frameZIm[fi + 1] * frameZIm[fi];
      dIm1 += frameZIm[fi + 1] * frameZRe[fi] - frameZRe[fi + 1] * frameZIm[fi];
      powTot += frameZRe[fi] * frameZRe[fi] + frameZIm[fi] * frameZIm[fi];
    }
    let cfoResHz = 0;
    if (Math.sqrt(dRe1 * dRe1 + dIm1 * dIm1) > powTot * 0.35) {
      cfoResHz = Math.atan2(dIm1, dRe1) / (2 * Math.PI * 0.01); // 10 ms -> ±50 Hz
    } else {
      let dRe2 = 0;
      let dIm2 = 0;
      for (let fi = 0; fi + 2 < nCfoFrames; fi++) {
        dRe2 += frameZRe[fi + 2] * frameZRe[fi] + frameZIm[fi + 2] * frameZIm[fi];
        dIm2 += frameZIm[fi + 2] * frameZRe[fi] - frameZRe[fi + 2] * frameZIm[fi];
      }
      cfoResHz = Math.atan2(dIm2, dRe2) / (2 * Math.PI * 0.02); // 20 ms -> ±25 Hz
    }
    const exactCfoHz = fineCfo + cfoResHz;

    // Measure exact per-symbol phase step `symRot[0..10]` & 12-SC channel `H_npss` from NPSS!
    // (Automatically handles Standalone, Guard-band, and In-band host-LTE CP phase steps!)
    const symRotRe = new Float32Array(11);
    const symRotIm = new Float32Array(11);
    // Pick stronger parity (even vs odd frames) in case 2-port TX switching has a fade on one parity
    let evenPow = 0;
    let oddPow = 0;
    for (let fi = 0; fi < nCfoFrames; fi++) {
      const p = frameZRe[fi] * frameZRe[fi] + frameZIm[fi] * frameZIm[fi];
      if ((fi + 1) % 2 === 0) evenPow += p;
      else oddPow += p;
    }
    const strongParity = oddPow >= evenPow ? 1 : 0;

    for (let li = 0; li < 11; li++) {
      const sgn = NBIOT_NPSS_COVER[li];
      let aRe = 0;
      let aIm = 0;
      for (let f = 1; f <= Math.min(40, maxFrame); f++) {
        if (f % 2 !== strongParity) continue;
        const base = f * LTE_FRAME_LEN + finePos;
        this.extractNbOfdmFft(base + symData192[li], exactCfoHz);
        for (let sc = 0; sc < 11; sc++) {
          const bin = (bestK0 + sc + 128) & 127;
          const yr = this.fftRe[bin];
          const yi = this.fftIm[bin];
          aRe += sgn * (yr * zcRe[sc] + yi * zcIm[sc]);
          aIm += sgn * (yi * zcRe[sc] - yr * zcIm[sc]);
        }
      }
      const invM = 1 / (Math.sqrt(aRe * aRe + aIm * aIm) + 1e-9);
      symRotRe[li] = aRe * invM;
      symRotIm[li] = aIm * invM;
    }

    // 3. Determine NCellID (0..503) using cached 504-cell SF0 NRS table first (< 0.05 ms!),
    //    and only run the heavier SF9 NSSS search as fallback when NRS isn't strongly locked!
    const sf0NrsRe = [new Float32Array(12), new Float32Array(12), new Float32Array(12), new Float32Array(12)];
    const sf0NrsIm = [new Float32Array(12), new Float32Array(12), new Float32Array(12), new Float32Array(12)];
    const nrsLs = [5, 6, 12, 13];
    let nrsFramesUsed = 0;

    for (let f = 1; f <= Math.min(40, maxFrame); f++) {
      const b0 = f * LTE_FRAME_LEN + finePos - 5 * LTE_SF_LEN;
      if (b0 < 0 || b0 + LTE_SF_LEN >= this.nbLen / ratio) continue;
      for (let ri = 0; ri < 4; ri++) {
        const l = nrsLs[ri];
        const li = l - 3;
        const srRe = symRotRe[li];
        const srIm = -symRotIm[li];
        this.extractNbOfdmFft(b0 + SF_SYM_DATA_OFFSETS[l], exactCfoHz);
        for (let sc = 0; sc < 12; sc++) {
          const bin = (bestK0 + sc + 128) & 127;
          const yr = this.fftRe[bin];
          const yi = this.fftIm[bin];
          sf0NrsRe[ri][sc] += yr * srRe - yi * srIm;
          sf0NrsIm[ri][sc] += yr * srIm + yi * srRe;
        }
      }
      nrsFramesUsed++;
    }

    let bestNrsId = -1;
    let bestNrsScore = 0;
    let nrsScoreSum = 0;
    if (nrsFramesUsed >= 4) {
      const allNrs = getNbIotAllSf0NrsTable();
      const tR0Re = allNrs.r0Re;
      const tR0Im = allNrs.r0Im;
      const tR1Re = allNrs.r1Re;
      const tR1Im = allNrs.r1Im;
      for (let ncid = 0; ncid < 504; ncid++) {
        const vs = ncid % 6;
        const base = ncid * 4;
        let c0Re = 0, c0Im = 0, c1Re = 0, c1Im = 0;
        for (let ri = 0; ri < 4; ri++) {
          const ls = NRS_SF0_SLOTS[ri][1];
          const v0 = ls === 5 ? 0 : 3;
          const v1 = ls === 5 ? 3 : 0;
          const k0a = (v0 + vs) % 6;
          const k0b = 6 + k0a;
          const k1a = (v1 + vs) % 6;
          const k1b = 6 + k1a;
          const idx = base + ri;
          const r0r = tR0Re[idx], r0i = tR0Im[idx];
          const r1r = tR1Re[idx], r1i = tR1Im[idx];

          c0Re += sf0NrsRe[ri][k0a] * r0r + sf0NrsIm[ri][k0a] * r0i + sf0NrsRe[ri][k0b] * r1r + sf0NrsIm[ri][k0b] * r1i;
          c0Im += sf0NrsIm[ri][k0a] * r0r - sf0NrsRe[ri][k0a] * r0i + sf0NrsIm[ri][k0b] * r1r - sf0NrsRe[ri][k0b] * r1i;
          c1Re += sf0NrsRe[ri][k1a] * r0r + sf0NrsIm[ri][k1a] * r0i + sf0NrsRe[ri][k1b] * r1r + sf0NrsIm[ri][k1b] * r1i;
          c1Im += sf0NrsIm[ri][k1a] * r0r - sf0NrsRe[ri][k1a] * r0i + sf0NrsIm[ri][k1b] * r1r - sf0NrsRe[ri][k1b] * r1i;
        }
        const sc = Math.sqrt(c0Re * c0Re + c0Im * c0Im) + Math.sqrt(c1Re * c1Re + c1Im * c1Im);
        nrsScoreSum += sc;
        if (sc > bestNrsScore) {
          bestNrsScore = sc;
          bestNrsId = ncid;
        }
      }
    }
    const nrsAvg = nrsScoreSum / 504;
    const nrsRatio = bestNrsScore / Math.max(1e-9, nrsAvg);
    const nrsConfident = bestNrsId >= 0 && nrsRatio >= 2.2;

    let finalNCellId = -1;
    if (nrsConfident && nrsRatio >= 2.6) {
      // Strong SF0 NRS lock -> skip expensive H_npss + SF9 NSSS 504-cell fallback!
      finalNCellId = bestNrsId;
    } else {
      // Fallback: compute H_npss and run cached 504-cell SF9 NSSS search
      const hNpssRe = new Float32Array(12);
      const hNpssIm = new Float32Array(12);
      for (let f = 1; f <= Math.min(30, maxFrame); f++) {
        if (f % 2 !== strongParity) continue;
        const base = f * LTE_FRAME_LEN + finePos;
        for (let li = 0; li < 11; li++) {
          const sgn = NBIOT_NPSS_COVER[li];
          const srRe = symRotRe[li];
          const srIm = -symRotIm[li];
          this.extractNbOfdmFft(base + symData192[li], exactCfoHz);
          for (let sc = 0; sc < 11; sc++) {
            const bin = (bestK0 + sc + 128) & 127;
            const yr = this.fftRe[bin];
            const yi = this.fftIm[bin];
            const dr = yr * srRe - yi * srIm;
            const di = yr * srIm + yi * srRe;
            hNpssRe[sc] += sgn * (dr * zcRe[sc] + di * zcIm[sc]);
            hNpssIm[sc] += sgn * (di * zcRe[sc] - dr * zcIm[sc]);
          }
        }
      }
      hNpssRe[11] = hNpssRe[10];
      hNpssIm[11] = hNpssIm[10];
      for (let sc = 0; sc < 12; sc++) {
        const invM = 1 / (Math.sqrt(hNpssRe[sc] * hNpssRe[sc] + hNpssIm[sc] * hNpssIm[sc]) + 1e-9);
        hNpssRe[sc] *= invM;
        hNpssIm[sc] = -hNpssIm[sc] * invM;
      }

      let sf9Pow0 = 0;
      let sf9Pow1 = 0;
      for (let f = 1; f <= Math.min(20, maxFrame - 1); f++) {
        const b9 = f * LTE_FRAME_LEN + finePos + 4 * LTE_SF_LEN;
        if (b9 + LTE_SF_LEN >= this.nbLen / ratio) continue;
        this.extractNbOfdmFft(b9 + symData192[0], exactCfoHz);
        let pw = 0;
        for (let sc = 0; sc < 12; sc++) {
          const bin = (bestK0 + sc + 128) & 127;
          pw += this.fftRe[bin] * this.fftRe[bin] + this.fftIm[bin] * this.fftIm[bin];
        }
        if (f % 2 === 0) sf9Pow0 += pw;
        else sf9Pow1 += pw;
      }
      const nsssParity = sf9Pow1 >= sf9Pow0 ? 1 : 0;

      const startNsssF = nsssParity === 1 ? 1 : 2;
      const gRe = new Float32Array(132);
      const gIm = new Float32Array(132);
      for (let f = startNsssF; f <= maxFrame; f += 8) {
        const b9 = f * LTE_FRAME_LEN + finePos + 4 * LTE_SF_LEN;
        if (b9 + LTE_SF_LEN >= this.nbLen / ratio) break;
        for (let li = 0; li < 11; li++) {
          const srRe = symRotRe[li];
          const srIm = -symRotIm[li];
          this.extractNbOfdmFft(b9 + symData192[li], exactCfoHz);
          for (let sc = 0; sc < 12; sc++) {
            const bin = (bestK0 + sc + 128) & 127;
            const yr = this.fftRe[bin];
            const yi = this.fftIm[bin];
            const dr = yr * srRe - yi * srIm;
            const di = yr * srIm + yi * srRe;
            const er = dr * hNpssRe[sc] - di * hNpssIm[sc];
            const ei = dr * hNpssIm[sc] + di * hNpssRe[sc];
            gRe[li * 12 + sc] += er;
            gIm[li * 12 + sc] += ei;
          }
        }
      }

      let gEnergy = 1e-9;
      for (let i = 0; i < 132; i++) gEnergy += gRe[i] * gRe[i] + gIm[i] * gIm[i];
      const invGNorm = 1 / Math.sqrt(gEnergy * 132);

      const nsssZc = getNbIotNsssZcTable();
      const zcCos = nsssZc.cos;
      const zcSin = nsssZc.sin;
      let bestNsssId = -1;
      let bestNsssScore = 0;
      let nsssSum = 0;
      const dRe = new Float32Array(132);
      const dIm = new Float32Array(132);

      for (let ui = 0; ui < 126; ui++) {
        const zBase = ui * 132;
        for (let n = 0; n < 132; n++) {
          const c = zcCos[zBase + n];
          const s = zcSin[zBase + n];
          dRe[n] = gRe[n] * c - gIm[n] * s;
          dIm[n] = gRe[n] * s + gIm[n] * c;
        }
        for (let q = 0; q < 4; q++) {
          const bq = NBIOT_NSSS_BQ[q];
          let r0 = 0, i0 = 0, r1 = 0, i1 = 0, r2 = 0, i2 = 0, r3 = 0, i3 = 0;
          for (let n = 0; n < 132; n++) {
            const sgn = bq[n & 127];
            const vr = sgn * dRe[n];
            const vi = sgn * dIm[n];
            r0 += vr; i0 += vi;
            const mod4 = n & 3;
            if (mod4 === 0) {
              r1 += vr; i1 += vi; r2 += vr; i2 += vi; r3 += vr; i3 += vi;
            } else if (mod4 === 1) {
              r1 -= vi; i1 += vr; r2 -= vr; i2 -= vi; r3 += vi; i3 -= vr;
            } else if (mod4 === 2) {
              r1 -= vr; i1 -= vi; r2 += vr; i2 += vi; r3 -= vr; i3 -= vi;
            } else {
              r1 += vi; i1 -= vr; r2 -= vr; i2 -= vi; r3 -= vi; i3 += vr;
            }
          }
          const m =
            Math.max(
              Math.sqrt(r0 * r0 + i0 * i0),
              Math.sqrt(r1 * r1 + i1 * i1),
              Math.sqrt(r2 * r2 + i2 * i2),
              Math.sqrt(r3 * r3 + i3 * i3),
            ) * invGNorm;
          nsssSum += m;
          if (m > bestNsssScore) {
            bestNsssScore = m;
            bestNsssId = q * 126 + ui;
          }
        }
      }

      const nsssAvg = nsssSum / 504;
      const nsssConfident = bestNsssId >= 0 && bestNsssScore >= 0.34 && bestNsssScore / Math.max(1e-9, nsssAvg) >= 2.6;
      if (nsssConfident) finalNCellId = bestNsssId;
      else if (nrsConfident) finalNCellId = bestNrsId;
    }

    if (finalNCellId < 0) {
      this.lastNbLock = null;
      return [];
    }

    // Cache locked (k0, exactCfoHz) for fast-tracking the next scan!
    this.lastNbLock = { freqHz, k0: bestK0, cfoHz: exactCfoHz };

    // 4. Extract 640 ms+ NPBCH (MIB-NB) 80 ms sub-blocks & Subframe 4 SIB1-NB equalized frames!
    const npbchRes = this.extractNbIotNpbchSubblocks(
      finalNCellId,
      finePos,
      bestK0,
      exactCfoHz,
      symRotRe,
      symRotIm,
      maxFrame,
    );

    const sf4Res =
      npbchRes !== null
        ? this.extractNbIotSf4Frames(
            finalNCellId,
            finePos,
            bestK0,
            exactCfoHz,
            symRotRe,
            symRotIm,
            maxFrame,
            npbchRes.anchorFrame,
            npbchRes.useTwoPortSfbc,
          )
        : null;

    const totalCfoHz = exactCfoHz + (bestK0 + 5.5) * 15_000;
    const snrDb = Math.max(
      0,
      Math.min(
        35,
        10 * Math.log10(Math.max(0.1, (avgZcNorm * avgZcNorm) / Math.max(0.005, 1 - avgZcNorm * avgZcNorm))) + 2,
      ),
    );
    const ppmError = freqHz > 1e6 ? (totalCfoHz / freqHz) * 1e6 : null;

    return [
      {
        timestampMs: nowMs,
        mode: 'nbiot',
        freqHz,
        pci: finalNCellId,
        nId1: Math.floor(finalNCellId / 3),
        nId2: finalNCellId % 3,
        snrDb,
        cfoHz: totalCfoHz,
        ppmError,
        pbchSoftBits: null,
        npbchSubblocks: npbchRes?.subblocks ?? null,
        nbSf4Frames: sf4Res?.frames ?? null,
        nbSf4FrameOffsets: sf4Res?.offsets ?? null,
      },
    ];
  }

  /**
   * Extracts combined 80 ms NPBCH sub-blocks (each 200 quantized Int8 soft bits) using:
   *  - Exact 80 ms boundary alignment (`off8 ∈ 0..7`) via Rel-14 symbol-level descrambling `c_f`
   *  - Per-frame SF0 NRS 2-port channel estimation (`H0`, `H1`)
   *  - Automatic 1-Port MRC or 2-Port Alamouti SFBC combining
   */
  private extractNbIotNpbchSubblocks(
    ncellId: number,
    finePos192: number,
    k0: number,
    cfoHz: number,
    symRotRe: Float32Array,
    symRotIm: Float32Array,
    maxFrame: number,
  ): { subblocks: Int8Array[]; anchorFrame: number; useTwoPortSfbc: boolean } | null {
    const ratio = this.inputRateHz / LTE_WORK_RATE_HZ;
    const vs = ncellId % 6;
    const vMod3 = ncellId % 3;
    const nrsRef = buildNbIotSf0NrsRef(ncellId);
    const phTables = Array.from({ length: 8 }, (_, j) => buildNbIotSymbolScramPhasors(ncellId, j));

    // Precompute the 100 data RE positions (li, sc) in increasing k then l order
    const reLi = new Uint8Array(100);
    const reSc = new Uint8Array(100);
    let rIdx = 0;
    for (let li = 0; li < 11; li++) {
      const l = li + 3;
      const skip = NPBCH_SKIP_RS_SYMBOLS.has(l);
      for (let sc = 0; sc < 12; sc++) {
        if (skip && sc % 3 === vMod3) continue;
        reLi[rIdx] = li;
        reSc[rIdx] = sc;
        rIdx++;
      }
    }

    // Extract SF0 data REs (100) + per-frame H0(0..11) & H1(0..11) for all available frames
    const frameDataRe: Float32Array[] = [];
    const frameDataIm: Float32Array[] = [];
    const frameH0Re: Float32Array[] = [];
    const frameH0Im: Float32Array[] = [];
    const frameH1Re: Float32Array[] = [];
    const frameH1Im: Float32Array[] = [];
    const frameIndices: number[] = [];
    let p0PowTot = 0;
    let p1PowTot = 0;

    for (let f = 0; f <= maxFrame; f++) {
      const b0 = f * LTE_FRAME_LEN + finePos192 - 5 * LTE_SF_LEN;
      if (b0 < 0 || b0 + LTE_SF_LEN >= this.nbLen / ratio) continue;

      const gridRe = new Float32Array(11 * 12);
      const gridIm = new Float32Array(11 * 12);
      for (let li = 0; li < 11; li++) {
        const l = li + 3;
        const srRe = symRotRe[li];
        const srIm = -symRotIm[li];
        this.extractNbOfdmFft(b0 + SF_SYM_DATA_OFFSETS[l], cfoHz);
        for (let sc = 0; sc < 12; sc++) {
          const bin = (k0 + sc + 128) & 127;
          const yr = this.fftRe[bin];
          const yi = this.fftIm[bin];
          gridRe[li * 12 + sc] = yr * srRe - yi * srIm;
          gridIm[li * 12 + sc] = yr * srIm + yi * srRe;
        }
      }

      // Per-frame NRS channel estimates at 4 pilot subcarriers -> linearly interpolated across 0..11
      const h0AccRe = new Float32Array(12);
      const h0AccIm = new Float32Array(12);
      const h1AccRe = new Float32Array(12);
      const h1AccIm = new Float32Array(12);
      const h0Has = new Uint8Array(12);
      const h1Has = new Uint8Array(12);
      const nrsLiIdx = [2, 3, 9, 10]; // l=5,6,12,13

      for (let ri = 0; ri < 4; ri++) {
        const li = nrsLiIdx[ri];
        const ls = NRS_SF0_SLOTS[ri][1];
        const v0 = ls === 5 ? 0 : 3;
        const v1 = ls === 5 ? 3 : 0;
        const k0a = (v0 + vs) % 6;
        const k0b = 6 + k0a;
        const k1a = (v1 + vs) % 6;
        const k1b = 6 + k1a;
        const r0r = nrsRef.r0Re[ri], r0i = nrsRef.r0Im[ri];
        const r1r = nrsRef.r1Re[ri], r1i = nrsRef.r1Im[ri];

        const addPilot = (accR: Float32Array, accI: Float32Array, has: Uint8Array, k: number, rr: number, riVal: number) => {
          const yr = gridRe[li * 12 + k];
          const yi = gridIm[li * 12 + k];
          accR[k] += yr * rr + yi * riVal;
          accI[k] += yi * rr - yr * riVal;
          has[k] = 1;
        };
        addPilot(h0AccRe, h0AccIm, h0Has, k0a, r0r, r0i);
        addPilot(h0AccRe, h0AccIm, h0Has, k0b, r1r, r1i);
        addPilot(h1AccRe, h1AccIm, h1Has, k1a, r0r, r0i);
        addPilot(h1AccRe, h1AccIm, h1Has, k1b, r1r, r1i);
      }

      const interp12 = (accR: Float32Array, accI: Float32Array, has: Uint8Array): [Float32Array, Float32Array, number] => {
        const ks: number[] = [];
        for (let k = 0; k < 12; k++) if (has[k]) ks.push(k);
        const outR = new Float32Array(12);
        const outI = new Float32Array(12);
        let pSum = 0;
        for (let k = 0; k < 12; k++) {
          let rVal = 0;
          let iVal = 0;
          if (k <= ks[0]) {
            rVal = accR[ks[0]];
            iVal = accI[ks[0]];
          } else if (k >= ks[ks.length - 1]) {
            rVal = accR[ks[ks.length - 1]];
            iVal = accI[ks[ks.length - 1]];
          } else {
            let j = 0;
            while (j + 1 < ks.length && ks[j + 1] < k) j++;
            const kL = ks[j];
            const kR = ks[j + 1];
            const t = (k - kL) / (kR - kL);
            rVal = accR[kL] + t * (accR[kR] - accR[kL]);
            iVal = accI[kL] + t * (accI[kR] - accI[kL]);
          }
          outR[k] = rVal;
          outI[k] = iVal;
          pSum += rVal * rVal + iVal * iVal;
        }
        return [outR, outI, pSum];
      };

      const [H0r, H0i, p0] = interp12(h0AccRe, h0AccIm, h0Has);
      const [H1r, H1i, p1] = interp12(h1AccRe, h1AccIm, h1Has);
      p0PowTot += p0;
      p1PowTot += p1;

      const dRe = new Float32Array(100);
      const dIm = new Float32Array(100);
      for (let m = 0; m < 100; m++) {
        const off = reLi[m] * 12 + reSc[m];
        dRe[m] = gridRe[off];
        dIm[m] = gridIm[off];
      }
      frameDataRe.push(dRe);
      frameDataIm.push(dIm);
      frameH0Re.push(H0r);
      frameH0Im.push(H0i);
      frameH1Re.push(H1r);
      frameH1Im.push(H1i);
      frameIndices.push(f);
    }

    const numFrames = frameDataRe.length;
    if (numFrames < 64) return null;

    // Detect 2-port vs 1-port NRS presence
    const useTwoPortSfbc = p1PowTot > p0PowTot * 0.18;

    // Find exact 80 ms sub-block alignment `off8 ∈ 0..7` by maximizing intra-80ms correlation
    // after undoing Rel-14 symbol scrambling `phTables[j]`!
    let bestOff8 = 0;
    let bestIntraCorr = -1;
    for (let off8 = 0; off8 < 8; off8++) {
      let cSum = 0;
      let cCnt = 0;
      const maxBlk = Math.min(8, Math.floor((numFrames - off8) / 8));
      for (let blk = 0; blk < maxBlk; blk++) {
        const f0 = off8 + blk * 8;
        for (let j = 0; j < 7; j++) {
          const aR = frameDataRe[f0 + j];
          const aI = frameDataIm[f0 + j];
          const bR = frameDataRe[f0 + j + 1];
          const bI = frameDataIm[f0 + j + 1];
          const paR = phTables[j].re;
          const paI = phTables[j].im;
          const pbR = phTables[j + 1].re;
          const pbI = phTables[j + 1].im;

          let dotR = 0;
          let dotI = 0;
          let ea = 1e-9;
          let eb = 1e-9;
          for (let m = 0; m < 100; m++) {
            // u_a = a * conj(pa), u_b = b * conj(pb)
            const uaR = aR[m] * paR[m] + aI[m] * paI[m];
            const uaI = aI[m] * paR[m] - aR[m] * paI[m];
            const ubR = bR[m] * pbR[m] + bI[m] * pbI[m];
            const ubI = bI[m] * pbR[m] - bR[m] * pbI[m];
            dotR += uaR * ubR + uaI * ubI;
            dotI += uaR * ubI - uaI * ubR;
            ea += uaR * uaR + uaI * uaI;
            eb += ubR * ubR + ubI * ubI;
          }
          cSum += Math.sqrt(dotR * dotR + dotI * dotI) / Math.sqrt(ea * eb);
          cCnt++;
        }
      }
      const avg = cSum / Math.max(1, cCnt);
      if (avg > bestIntraCorr) {
        bestIntraCorr = avg;
        bestOff8 = off8;
      }
    }

    // Combine each 8-frame (80 ms) sub-block into 200 quantized Int8 soft bits!
    const numBlocks = Math.floor((numFrames - bestOff8) / 8);
    if (numBlocks < 8) return null;

    const subblocks: Int8Array[] = [];
    for (let blk = 0; blk < numBlocks; blk++) {
      const f0 = bestOff8 + blk * 8;
      const accRe = new Float32Array(100);
      const accIm = new Float32Array(100);

      for (let j = 0; j < 8; j++) {
        const fi = f0 + j;
        const dR = frameDataRe[fi];
        const dI = frameDataIm[fi];
        const H0r = frameH0Re[fi];
        const H0i = frameH0Im[fi];
        const H1r = frameH1Re[fi];
        const H1i = frameH1Im[fi];
        const phR = phTables[j].re;
        const phI = phTables[j].im;

        if (useTwoPortSfbc) {
          for (let m = 0; m < 100; m += 2) {
            // Undo Rel-14 symbol scrambling BEFORE Alamouti 2-port SFBC combining
            const y0r = dR[m] * phR[m] + dI[m] * phI[m];
            const y0i = dI[m] * phR[m] - dR[m] * phI[m];
            const y1r = dR[m + 1] * phR[m + 1] + dI[m + 1] * phI[m + 1];
            const y1i = dI[m + 1] * phR[m + 1] - dR[m + 1] * phI[m + 1];

            const ka = reSc[m];
            const kb = reSc[m + 1];
            const h0ar = H0r[ka], h0ai = H0i[ka];
            const h1ar = H1r[ka], h1ai = H1i[ka];
            const h0br = H0r[kb], h0bi = H0i[kb];
            const h1br = H1r[kb], h1bi = H1i[kb];

            // s0 = conj(H0a)*y0 + H1b*conj(y1)
            accRe[m] += (h0ar * y0r + h0ai * y0i) + (h1br * y1r + h1bi * y1i);
            accIm[m] += (h0ar * y0i - h0ai * y0r) + (h1bi * y1r - h1br * y1i);
            // s1 = conj(H0b)*y1 - H1a*conj(y0)
            accRe[m + 1] += (h0br * y1r + h0bi * y1i) - (h1ar * y0r + h1ai * y0i);
            accIm[m + 1] += (h0br * y1i - h0bi * y1r) - (h1ai * y0r - h1ar * y0i);
          }
        } else {
          for (let m = 0; m < 100; m++) {
            const yr = dR[m] * phR[m] + dI[m] * phI[m];
            const yi = dI[m] * phR[m] - dR[m] * phI[m];
            const k = reSc[m];
            const h0r = H0r[k];
            const h0i = H0i[k];
            accRe[m] += h0r * yr + h0i * yi;
            accIm[m] += h0r * yi - h0i * yr;
          }
        }
      }

      const raw200 = new Float32Array(200);
      let rms = 1e-9;
      for (let m = 0; m < 100; m++) {
        raw200[2 * m] = -accRe[m];
        raw200[2 * m + 1] = -accIm[m];
        rms += accRe[m] * accRe[m] + accIm[m] * accIm[m];
      }
      const scale = 64 / Math.sqrt(rms / 200);
      const q200 = new Int8Array(200);
      for (let i = 0; i < 200; i++) {
        q200[i] = Math.max(-127, Math.min(127, Math.round(raw200[i] * scale)));
      }
      subblocks.push(q200);
    }

    return {
      subblocks,
      anchorFrame: frameIndices[bestOff8] ?? 0,
      useTwoPortSfbc,
    };
  }

  /**
   * Extracts equalized Subframe 4 NPDSCH soft bits (all 14 symbols, l=0..13) for SIB1-NB decoding.
   * Extrapolates host-LTE Guard-band/In-band CP phase steps backwards to l=0,1,2 from NPSS `symRot[3..13]`,
   * estimates per-frame SF4 NRS (ns=8,9; l=5,6) 1T/2T channel gains, and outputs quantized Int8 soft bits
   * (304 bits for 2T Alamouti SFBC, 320 bits for 1T MRC) on active SIB1-NB frame parities (`offset & 1 === ncellId & 1`).
   */
  private extractNbIotSf4Frames(
    ncellId: number,
    finePos192: number,
    k0: number,
    cfoHz: number,
    symRotRe: Float32Array,
    symRotIm: Float32Array,
    maxFrame: number,
    anchorFrame: number,
    useTwoPortSfbc: boolean,
  ): { frames: Int8Array[]; offsets: Int16Array } | null {
    const ratio = this.inputRateHz / LTE_WORK_RATE_HZ;
    const vs = ncellId % 6;
    const vMod3 = ncellId % 3;
    const sf4NrsRef = buildNbIotSfNrsRef(ncellId, 4);

    // Build full 14-symbol `symRot14[0..13]`: l=3..13 from NPSS, l=0..2 extrapolated via CP=9 phase step
    const sr14Re = new Float32Array(14);
    const sr14Im = new Float32Array(14);
    for (let li = 0; li < 11; li++) {
      sr14Re[li + 3] = symRotRe[li];
      sr14Im[li + 3] = symRotIm[li];
    }
    // Average unit step across all CP=9 symbol transitions in l=3..13 (skipping 6->7 which is CP=10)
    const step9Pairs = [3, 4, 5, 7, 8, 9, 10, 11, 12];
    let stRe = 0;
    let stIm = 0;
    for (const l of step9Pairs) {
      stRe += sr14Re[l + 1] * sr14Re[l] + sr14Im[l + 1] * sr14Im[l];
      stIm += sr14Im[l + 1] * sr14Re[l] - sr14Re[l + 1] * sr14Im[l];
    }
    const stInv = 1 / (Math.sqrt(stRe * stRe + stIm * stIm) + 1e-9);
    stRe *= stInv;
    stIm *= stInv;
    // Extrapolate backwards: sr[l-1] = sr[l] * conj(step9)
    for (let l = 2; l >= 0; l--) {
      sr14Re[l] = sr14Re[l + 1] * stRe + sr14Im[l + 1] * stIm;
      sr14Im[l] = sr14Im[l + 1] * stRe - sr14Re[l + 1] * stIm;
    }

    const nrsLs = [5, 6, 12, 13];
    const nrsLSet = new Set(nrsLs);
    const parityWanted = ncellId & 1;

    // Precompute data RE positions per symbol for 2T (152 REs = 304 bits) or 1T (160 REs = 320 bits)
    const numRes = useTwoPortSfbc ? 152 : 160;
    const bitsPerFrame = numRes * 2;
    const frames: Int8Array[] = [];
    const offsetList: number[] = [];

    const interp12 = (accR: Float32Array, accI: Float32Array, has: Uint8Array): [Float32Array, Float32Array] => {
      const ks: number[] = [];
      for (let k = 0; k < 12; k++) if (has[k]) ks.push(k);
      const outR = new Float32Array(12);
      const outI = new Float32Array(12);
      for (let k = 0; k < 12; k++) {
        if (k <= ks[0]) {
          outR[k] = accR[ks[0]];
          outI[k] = accI[ks[0]];
        } else if (k >= ks[ks.length - 1]) {
          outR[k] = accR[ks[ks.length - 1]];
          outI[k] = accI[ks[ks.length - 1]];
        } else {
          let j = 0;
          while (j + 1 < ks.length && ks[j + 1] < k) j++;
          const kL = ks[j];
          const kR = ks[j + 1];
          const t = (k - kL) / (kR - kL);
          outR[k] = accR[kL] + t * (accR[kR] - accR[kL]);
          outI[k] = accI[kL] + t * (accI[kR] - accI[kL]);
        }
      }
      return [outR, outI];
    };

    const gridRe = new Float32Array(14 * 12);
    const gridIm = new Float32Array(14 * 12);
    const rawBits = new Float32Array(bitsPerFrame);

    for (let f = 0; f <= maxFrame; f++) {
      const offset = f - anchorFrame;
      if ((offset & 1) !== parityWanted) continue;

      const b4 = f * LTE_FRAME_LEN + finePos192 - LTE_SF_LEN;
      if (b4 < 0 || b4 + LTE_SF_LEN >= this.nbLen / ratio) continue;

      for (let l = 0; l < 14; l++) {
        const srRe = sr14Re[l];
        const srIm = -sr14Im[l]; // conj(symRot14)
        this.extractNbOfdmFft(b4 + SF_SYM_DATA_OFFSETS[l], cfoHz);
        for (let sc = 0; sc < 12; sc++) {
          const bin = (k0 + sc + 128) & 127;
          const yr = this.fftRe[bin];
          const yi = this.fftIm[bin];
          gridRe[l * 12 + sc] = yr * srRe - yi * srIm;
          gridIm[l * 12 + sc] = yr * srIm + yi * srRe;
        }
      }

      const h0AccRe = new Float32Array(12);
      const h0AccIm = new Float32Array(12);
      const h1AccRe = new Float32Array(12);
      const h1AccIm = new Float32Array(12);
      const h0Has = new Uint8Array(12);
      const h1Has = new Uint8Array(12);

      for (let ri = 0; ri < 4; ri++) {
        const l = nrsLs[ri];
        const ls = l % 7;
        const v0 = ls === 5 ? 0 : 3;
        const v1 = ls === 5 ? 3 : 0;
        const k0a = (v0 + vs) % 6;
        const k0b = 6 + k0a;
        const k1a = (v1 + vs) % 6;
        const k1b = 6 + k1a;
        const r0r = sf4NrsRef.r0Re[ri], r0i = sf4NrsRef.r0Im[ri];
        const r1r = sf4NrsRef.r1Re[ri], r1i = sf4NrsRef.r1Im[ri];

        const addP = (ar: Float32Array, ai: Float32Array, has: Uint8Array, k: number, rr: number, riVal: number) => {
          const yr = gridRe[l * 12 + k];
          const yi = gridIm[l * 12 + k];
          ar[k] += yr * rr + yi * riVal;
          ai[k] += yi * rr - yr * riVal;
          has[k] = 1;
        };
        addP(h0AccRe, h0AccIm, h0Has, k0a, r0r, r0i);
        addP(h0AccRe, h0AccIm, h0Has, k0b, r1r, r1i);
        if (useTwoPortSfbc) {
          addP(h1AccRe, h1AccIm, h1Has, k1a, r0r, r0i);
          addP(h1AccRe, h1AccIm, h1Has, k1b, r1r, r1i);
        }
      }

      const [H0r, H0i] = interp12(h0AccRe, h0AccIm, h0Has);
      const [H1r, H1i] = useTwoPortSfbc
        ? interp12(h1AccRe, h1AccIm, h1Has)
        : [new Float32Array(12), new Float32Array(12)];

      let bIdx = 0;
      let rms = 1e-9;
      for (let l = 0; l < 14; l++) {
        const isNrsL = nrsLSet.has(l);
        const ls = l % 7;
        const k0Only = ((ls === 5 ? 0 : 3) + vs) % 6;
        const rowK: number[] = [];
        for (let sc = 0; sc < 12; sc++) {
          if (isNrsL) {
            if (useTwoPortSfbc) {
              if (sc % 3 === vMod3) continue;
            } else {
              if (sc % 6 === k0Only) continue;
            }
          }
          rowK.push(sc);
        }

        if (useTwoPortSfbc) {
          for (let pi = 0; pi < rowK.length; pi += 2) {
            const ka = rowK[pi];
            const kb = rowK[pi + 1];
            const y0r = gridRe[l * 12 + ka], y0i = gridIm[l * 12 + ka];
            const y1r = gridRe[l * 12 + kb], y1i = gridIm[l * 12 + kb];
            const s0r = (H0r[ka] * y0r + H0i[ka] * y0i) + (H1r[kb] * y1r + H1i[kb] * y1i);
            const s0i = (H0r[ka] * y0i - H0i[ka] * y0r) + (H1i[kb] * y1r - H1r[kb] * y1i);
            const s1r = (H0r[kb] * y1r + H0i[kb] * y1i) - (H1r[ka] * y0r + H1i[ka] * y0i);
            const s1i = (H0r[kb] * y1i - H0i[kb] * y1r) - (H1i[ka] * y0r - H1r[ka] * y0i);
            rawBits[bIdx] = -s0r;
            rawBits[bIdx + 1] = -s0i;
            rawBits[bIdx + 2] = -s1r;
            rawBits[bIdx + 3] = -s1i;
            rms += s0r * s0r + s0i * s0i + s1r * s1r + s1i * s1i;
            bIdx += 4;
          }
        } else {
          for (let pi = 0; pi < rowK.length; pi++) {
            const k = rowK[pi];
            const yr = gridRe[l * 12 + k], yi = gridIm[l * 12 + k];
            const sr = H0r[k] * yr + H0i[k] * yi;
            const si = H0r[k] * yi - H0i[k] * yr;
            rawBits[bIdx] = -sr;
            rawBits[bIdx + 1] = -si;
            rms += sr * sr + si * si;
            bIdx += 2;
          }
        }
      }

      const scale = 64 / Math.sqrt(rms / bitsPerFrame);
      const qFrame = new Int8Array(bitsPerFrame);
      for (let i = 0; i < bitsPerFrame; i++) {
        qFrame[i] = Math.max(-127, Math.min(127, Math.round(rawBits[i] * scale)));
      }
      frames.push(qFrame);
      offsetList.push(offset);
    }

    if (frames.length < 8) return null;
    return {
      frames,
      offsets: new Int16Array(offsetList),
    };
  }
}
