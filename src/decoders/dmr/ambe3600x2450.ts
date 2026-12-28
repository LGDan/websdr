/*
 * Pure-TypeScript AMBE+2 (3600x2450) DMR Speech Decoder & MBE Synthesizer.
 *
 * Ported from mbelib (ISC License):
 * Copyright (C) 2010 mbelib Author
 *
 * Permission to use, copy, modify, and/or distribute this software for any
 * purpose with or without fee is hereby granted, provided that the above
 * copyright notice and this permission notice appear in all copies.
 *
 * THE SOFTWARE IS PROVIDED "AS IS" AND ISC DISCLAIMS ALL WARRANTIES WITH
 * REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY
 * AND FITNESS.  IN NO EVENT SHALL ISC BE LIABLE FOR ANY SPECIAL, DIRECT,
 * INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
 * LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE
 * OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
 * PERFORMANCE OF THIS SOFTWARE.
 */

import {
  AMBE_DG_TABLE,
  AMBE_HOC_B5_FLAT,
  AMBE_HOC_B6_FLAT,
  AMBE_HOC_B7_FLAT,
  AMBE_HOC_B8_FLAT,
  AMBE_L_TABLE,
  AMBE_LMPRBL_FLAT,
  AMBE_PRBA24_FLAT,
  AMBE_PRBA58_FLAT,
  AMBE_VUV_FLAT,
  AMBE_W0_TABLE,
  GOLAY_GENERATOR,
  GOLAY_MATRIX,
  MBE_WS_8K,
} from './ambeTables';

/**
 * Standard DMR 36-dibit (72-bit) -> AMBE+2 4x24 frame bit deinterleave tables.
 * For dibit i in 0..35:
 *   MSB ((dibit >> 1) & 1) -> ambeFr[DMR_RW[i]][DMR_RX[i]]
 *   LSB (dibit & 1)        -> ambeFr[DMR_RY[i]][DMR_RZ[i]]
 */
const DMR_RW = [
  0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1,
  0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 2,
  0, 2, 0, 2, 0, 2, 0, 2, 0, 2, 0, 2,
] as const;

const DMR_RX = [
  23, 10, 22, 9, 21, 8, 20, 7, 19, 6, 18, 5,
  17, 4, 16, 3, 15, 2, 14, 1, 13, 0, 12, 10,
  11, 9, 10, 8, 9, 7, 8, 6, 7, 5, 6, 4,
] as const;

const DMR_RY = [
  0, 2, 0, 2, 0, 2, 0, 2, 0, 3, 0, 3,
  1, 3, 1, 3, 1, 3, 1, 3, 1, 3, 1, 3,
  1, 3, 1, 3, 1, 3, 1, 3, 1, 3, 1, 3,
] as const;

const DMR_RZ = [
  5, 3, 4, 2, 3, 1, 2, 0, 1, 13, 0, 12,
  22, 11, 21, 10, 20, 9, 19, 8, 18, 7, 17, 6,
  16, 5, 15, 4, 14, 3, 13, 2, 12, 1, 11, 0,
] as const;

export interface MbeParms {
  w0: number;
  L: number;
  K: number;
  Vl: Int32Array;
  Ml: Float32Array;
  log2Ml: Float32Array;
  PHIl: Float32Array;
  PSIl: Float32Array;
  gamma: number;
  repeat: number;
}

function createMbeParms(): MbeParms {
  return {
    w0: 0.09378,
    L: 30,
    K: 10,
    Vl: new Int32Array(58),
    Ml: new Float32Array(58),
    log2Ml: new Float32Array(58),
    PHIl: new Float32Array(58),
    PSIl: new Float32Array(58),
    gamma: 0,
    repeat: 0,
  };
}

function copyMbeParms(src: MbeParms, dst: MbeParms): void {
  dst.w0 = src.w0;
  dst.L = src.L;
  dst.K = src.K;
  dst.gamma = src.gamma;
  dst.repeat = src.repeat;
  dst.Ml.set(src.Ml);
  dst.Ml[0] = 0;
  dst.Vl.set(src.Vl);
  dst.log2Ml.set(src.log2Ml);
  dst.PHIl.set(src.PHIl);
  dst.PSIl.set(src.PSIl);
}

function golay2312(inp: Uint8Array, out: Uint8Array): number {
  let block = 0;
  for (let i = 22; i >= 0; i--) {
    block = (block << 1) | (inp[i] & 1);
  }

  let mask = 0x400000;
  let eccExpected = 0;
  for (let i = 0; i < 12; i++) {
    if ((block & mask) !== 0) {
      eccExpected ^= GOLAY_GENERATOR[i];
    }
    mask >>>= 1;
  }
  const eccBits = block & 0x7ff;
  const syndrome = eccExpected ^ eccBits;
  let dataBits = ((block >>> 11) ^ GOLAY_MATRIX[syndrome]) & 0xfff;

  for (let i = 22; i >= 11; i--) {
    out[i] = (dataBits >>> 11) & 1;
    dataBits = (dataBits << 1) & 0xfff;
  }
  for (let i = 10; i >= 0; i--) {
    out[i] = inp[i] & 1;
  }

  let errs = 0;
  for (let i = 22; i >= 11; i--) {
    if (out[i] !== (inp[i] & 1)) errs++;
  }
  return errs;
}

export interface AmbeFrameResult {
  /** 160 mono PCM float samples at 8000 Hz (20 ms), normalized approximately [-1, +1]. */
  pcm8k: Float32Array;
  /** Golay ECC errors in C0. */
  errsC0: number;
  /** Total Golay ECC errors (C0 + C1). */
  errsTotal: number;
  /** True if frame was decoded as valid speech (not erasure/muted). */
  valid: boolean;
}

/**
 * Stateful AMBE+2 (3600x2450) voice decoder for one DMR Timeslot.
 * Decodes 36-dibit AMBE frames -> 160-sample (20 ms @ 8 kHz) speech PCM
 * and includes a clean linear/cubic upsampler to any target audio rate (e.g. 48 kHz).
 */
export class Ambe3600x2450Decoder {
  private readonly curMp = createMbeParms();
  private readonly prevMp = createMbeParms();
  private readonly prevMpEnhanced = createMbeParms();

  // Reusable scratch buffers
  private readonly ambeFr: [Uint8Array, Uint8Array, Uint8Array, Uint8Array] = [
    new Uint8Array(24),
    new Uint8Array(24),
    new Uint8Array(24),
    new Uint8Array(24),
  ];
  private readonly ambeD = new Uint8Array(49);
  private readonly golayIn = new Uint8Array(23);
  private readonly golayOut = new Uint8Array(23);
  private readonly pr = new Uint16Array(24);
  private readonly cik = [
    new Float32Array(18),
    new Float32Array(18),
    new Float32Array(18),
    new Float32Array(18),
    new Float32Array(18),
  ];
  private readonly gm = new Float32Array(9);
  private readonly ri = new Float32Array(9);
  private readonly tl = new Float32Array(57);
  private readonly flokl = new Float32Array(57);
  private readonly intkl = new Int32Array(57);
  private readonly deltal = new Float32Array(57);
  private readonly wl = new Float32Array(57);
  private readonly rphase = new Float32Array(64);
  private readonly rphase2 = new Float32Array(64);
  private readonly raw8k = new Float32Array(160);
  private readonly frameDibits = new Uint8Array(36);

  // Fast deterministic PRNG for unvoiced synthesis
  private randState = 0x13579bdf;
  // Upsampler & speech conditioning state (8 kHz -> target audio sample rate)
  private hist8k = new Float32Array(3); // [s[-3], s[-2], s[-1]] for cubic Catmull-Rom
  private lpStage1 = 0;
  private lpStage2 = 0;
  private dcPrevIn = 0;
  private dcPrevOut = 0;
  private agcGain = 2.2;

  constructor() {
    this.reset();
  }

  reset(): void {
    this.initMbeParms();
    this.hist8k.fill(0);
    this.lpStage1 = 0;
    this.lpStage2 = 0;
    this.dcPrevIn = 0;
    this.dcPrevOut = 0;
    this.agcGain = 2.2;
  }

  private initMbeParms(): void {
    this.prevMp.w0 = 0.09378;
    this.prevMp.L = 30;
    this.prevMp.K = 10;
    this.prevMp.gamma = 0;
    this.prevMp.repeat = 0;
    this.prevMp.Ml.fill(0);
    this.prevMp.Vl.fill(0);
    this.prevMp.log2Ml.fill(0);
    this.prevMp.PHIl.fill(0);
    this.prevMp.PSIl.fill(Math.PI * 0.5);
    copyMbeParms(this.prevMp, this.curMp);
    copyMbeParms(this.prevMp, this.prevMpEnhanced);
  }

  private nextRand01(): number {
    // xorshift32 -> [0, 1]
    let x = this.randState;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.randState = x >>> 0;
    return (this.randState & 0xffffff) / 0x1000000;
  }

  private nextRandPhase(): number {
    return this.nextRand01() * Math.PI * 2 - Math.PI;
  }

  /**
   * Extracts and decodes all 3 AMBE+2 frames (60 ms = 480 samples @ 8 kHz)
   * from a single 132-dibit DMR voice burst, returning resampled float PCM at `targetRateHz`.
   */
  decodeDmrVoiceBurst(
    burstDibits132: Uint8Array,
    targetRateHz: number,
  ): { pcm: Float32Array; totalErrors: number; validFrames: number } {
    const pcm8kAll = new Float32Array(480);
    let totalErrors = 0;
    let validFrames = 0;

    // Frame 0: dibits[0..35]
    this.frameDibits.set(burstDibits132.subarray(0, 36), 0);
    const r0 = this.decodeAmbe36Dibits(this.frameDibits);
    pcm8kAll.set(r0.pcm8k, 0);
    totalErrors += r0.errsTotal;
    if (r0.valid) validFrames++;

    // Frame 1: dibits[36..53] + dibits[78..95] (split around 24-dibit sync/EMB!)
    this.frameDibits.set(burstDibits132.subarray(36, 54), 0);
    this.frameDibits.set(burstDibits132.subarray(78, 96), 18);
    const r1 = this.decodeAmbe36Dibits(this.frameDibits);
    pcm8kAll.set(r1.pcm8k, 160);
    totalErrors += r1.errsTotal;
    if (r1.valid) validFrames++;

    // Frame 2: dibits[96..131]
    this.frameDibits.set(burstDibits132.subarray(96, 132), 0);
    const r2 = this.decodeAmbe36Dibits(this.frameDibits);
    pcm8kAll.set(r2.pcm8k, 320);
    totalErrors += r2.errsTotal;
    if (r2.valid) validFrames++;

    return {
      pcm: this.upsample8k(pcm8kAll, targetRateHz),
      totalErrors,
      validFrames,
    };
  }

  /** Decodes a single 36-dibit (72-bit) DMR AMBE+2 frame into 160 float samples at 8 kHz. */
  decodeAmbe36Dibits(dibits36: Uint8Array, uvQuality = 3): AmbeFrameResult {
    const fr = this.ambeFr;
    fr[0].fill(0);
    fr[1].fill(0);
    fr[2].fill(0);
    fr[3].fill(0);

    // 1. Deinterleave 36 dibits -> ambe_fr[4][24]
    for (let i = 0; i < 36; i++) {
      const d = dibits36[i] & 3;
      fr[DMR_RW[i]][DMR_RX[i]] = (d >>> 1) & 1;
      fr[DMR_RY[i]][DMR_RZ[i]] = d & 1;
    }

    // 2. Golay(23,12) ECC on C0 (bits 1..23 of fr[0])
    for (let j = 0; j < 23; j++) this.golayIn[j] = fr[0][j + 1];
    const errsC0 = golay2312(this.golayIn, this.golayOut);
    for (let j = 0; j < 23; j++) fr[0][j + 1] = this.golayOut[j];

    // 3. Un-whiten C1 using C0-seeded LCG PRNG
    let foo = 0;
    for (let i = 23; i >= 12; i--) {
      foo = (foo << 1) | fr[0][i];
    }
    this.pr[0] = (16 * foo) & 0xffff;
    for (let i = 1; i < 24; i++) {
      this.pr[i] = (173 * this.pr[i - 1] + 13849) & 0xffff;
    }
    let k = 1;
    for (let j = 22; j >= 0; j--) {
      fr[1][j] ^= (this.pr[k] >>> 15) & 1;
      k++;
    }

    // 4. Pack 49 data bits (C0[23..12], ECC(C1)[22..11], C2[10..0], C3[13..0])
    const ambeD = this.ambeD;
    let p = 0;
    for (let j = 23; j > 11; j--) ambeD[p++] = fr[0][j];

    for (let j = 0; j < 23; j++) this.golayIn[j] = fr[1][j];
    const errsC1 = golay2312(this.golayIn, this.golayOut);
    for (let j = 22; j > 10; j--) ambeD[p++] = this.golayOut[j];

    for (let j = 10; j >= 0; j--) ambeD[p++] = fr[2][j];
    for (let j = 13; j >= 0; j--) ambeD[p++] = fr[3][j];

    const errsTotal = errsC0 + errsC1;

    // 5. Decode MBE parameters & synthesize 160 samples @ 8 kHz
    const bad = this.decodeAmbe2450Parms(ambeD);
    if (bad === 2 || bad === 3 || errsTotal > 3) {
      // Smooth error/erasure concealment: repeat previous frame with gentle amplitude decay
      // instead of abruptly injecting 20 ms hard-zero holes!
      copyMbeParms(this.prevMp, this.curMp);
      this.curMp.repeat = this.prevMp.repeat + 1;
      const decay = bad === 3 ? 0.55 : 0.72;
      for (let l = 1; l <= this.curMp.L; l++) {
        this.curMp.Ml[l] *= decay;
      }
    } else {
      this.curMp.repeat = 0;
    }

    const out = new Float32Array(160);
    let valid = false;

    if (this.curMp.repeat <= 4) {
      copyMbeParms(this.curMp, this.prevMp);
      this.spectralAmpEnhance(this.curMp);
      this.synthesizeSpeech(this.raw8k, uvQuality);
      copyMbeParms(this.curMp, this.prevMpEnhanced);

      // Scale mbelib float amplitude and apply gentle voice AGC + soft limiting
      // so clean AMBE speech sits comfortably around -14 dBFS without clipping spikes.
      const baseScale = 7 / 32768;
      let frameSumSq = 0;
      for (let n = 0; n < 160; n++) {
        const s = Number.isFinite(this.raw8k[n]) ? this.raw8k[n] * baseScale : 0;
        frameSumSq += s * s;
      }
      const frameRms = Math.sqrt(frameSumSq / 160);
      if (frameRms > 0.008) {
        const targetGain = Math.max(0.8, Math.min(3.4, 0.16 / frameRms));
        const rate = targetGain < this.agcGain ? 0.35 : 0.08;
        this.agcGain += (targetGain - this.agcGain) * rate;
      }
      const gain = baseScale * this.agcGain;
      for (let n = 0; n < 160; n++) {
        let s = Number.isFinite(this.raw8k[n]) ? this.raw8k[n] * gain : 0;
        // Gentle DC blocker (~75 Hz @ 8 kHz)
        const hp = s - this.dcPrevIn + 0.94 * this.dcPrevOut;
        this.dcPrevIn = s;
        this.dcPrevOut = hp;
        // Soft-knee limiter above 0.75 to avoid harsh digital clipping
        if (Math.abs(hp) > 0.75) {
          s = Math.tanh(hp * 1.15) * 0.94;
        } else {
          s = hp;
        }
        out[n] = s;
      }
      valid = bad === 0 && this.curMp.repeat === 0;
    } else {
      this.initMbeParms();
    }

    return { pcm8k: out, errsC0, errsTotal, valid };
  }

  private decodeAmbe2450Parms(ambeD: Uint8Array): number {
    const cur = this.curMp;
    const prev = this.prevMp;
    cur.repeat = prev.repeat;

    // Fundamental frequency index b0
    const b0 =
      (ambeD[0] << 6) |
      (ambeD[1] << 5) |
      (ambeD[2] << 4) |
      (ambeD[3] << 3) |
      (ambeD[37] << 2) |
      (ambeD[38] << 1) |
      ambeD[39];

    if (b0 >= 120 && b0 <= 123) return 2; // Erasure
    if (b0 === 126 || b0 === 127) return 3; // Tone

    let silence = false;
    let f0: number;
    let L: number;
    if (b0 === 124 || b0 === 125) {
      silence = true;
      f0 = 1 / 32;
      cur.w0 = (2 * Math.PI) / 32;
      L = 14;
      cur.L = 14;
      for (let l = 1; l <= L; l++) cur.Vl[l] = 0;
    } else {
      f0 = AMBE_W0_TABLE[b0];
      cur.w0 = f0 * 2 * Math.PI;
      L = Math.round(AMBE_L_TABLE[b0]);
      cur.L = L;
    }

    const unvc = 0.2046 / Math.sqrt(cur.w0);

    // Voiced / Unvoiced b1
    const b1 =
      (ambeD[4] << 4) | (ambeD[5] << 3) | (ambeD[6] << 2) | (ambeD[7] << 1) | ambeD[35];
    if (!silence) {
      for (let l = 1; l <= L; l++) {
        const jl = Math.min(7, Math.floor(l * 16.0 * f0));
        cur.Vl[l] = AMBE_VUV_FLAT[b1 * 8 + jl];
      }
    }

    // Gain b2
    const b2 =
      (ambeD[8] << 4) | (ambeD[9] << 3) | (ambeD[10] << 2) | (ambeD[11] << 1) | ambeD[36];
    cur.gamma = AMBE_DG_TABLE[b2] + 0.5 * prev.gamma;

    // PRBA vectors b3 & b4
    const Gm = this.gm;
    Gm[1] = 0;
    const b3 =
      (ambeD[12] << 8) |
      (ambeD[13] << 7) |
      (ambeD[14] << 6) |
      (ambeD[15] << 5) |
      (ambeD[16] << 4) |
      (ambeD[17] << 3) |
      (ambeD[18] << 2) |
      (ambeD[19] << 1) |
      ambeD[40];
    Gm[2] = AMBE_PRBA24_FLAT[b3 * 3];
    Gm[3] = AMBE_PRBA24_FLAT[b3 * 3 + 1];
    Gm[4] = AMBE_PRBA24_FLAT[b3 * 3 + 2];

    const b4 =
      (ambeD[20] << 6) |
      (ambeD[21] << 5) |
      (ambeD[22] << 4) |
      (ambeD[23] << 3) |
      (ambeD[41] << 2) |
      (ambeD[42] << 1) |
      ambeD[43];
    Gm[5] = AMBE_PRBA58_FLAT[b4 * 4];
    Gm[6] = AMBE_PRBA58_FLAT[b4 * 4 + 1];
    Gm[7] = AMBE_PRBA58_FLAT[b4 * 4 + 2];
    Gm[8] = AMBE_PRBA58_FLAT[b4 * 4 + 3];

    // Inverse DCT -> Ri[1..8]
    const Ri = this.ri;
    for (let i = 1; i <= 8; i++) {
      let sum = 0;
      for (let m = 1; m <= 8; m++) {
        const am = m === 1 ? 1 : 2;
        sum += am * Gm[m] * Math.cos((Math.PI * (m - 1) * (i - 0.5)) / 8);
      }
      Ri[i] = sum;
    }

    const rconst = 1 / (2 * Math.SQRT2);
    const Cik = this.cik;
    Cik[1][1] = 0.5 * (Ri[1] + Ri[2]);
    Cik[1][2] = rconst * (Ri[1] - Ri[2]);
    Cik[2][1] = 0.5 * (Ri[3] + Ri[4]);
    Cik[2][2] = rconst * (Ri[3] - Ri[4]);
    Cik[3][1] = 0.5 * (Ri[5] + Ri[6]);
    Cik[3][2] = rconst * (Ri[5] - Ri[6]);
    Cik[4][1] = 0.5 * (Ri[7] + Ri[8]);
    Cik[4][2] = rconst * (Ri[7] - Ri[8]);

    // Higher-order coefficients b5..b8
    const b5 =
      (ambeD[24] << 4) | (ambeD[25] << 3) | (ambeD[26] << 2) | (ambeD[27] << 1) | ambeD[44];
    const b6 = (ambeD[28] << 3) | (ambeD[29] << 2) | (ambeD[30] << 1) | ambeD[45];
    const b7 = (ambeD[31] << 3) | (ambeD[32] << 2) | (ambeD[33] << 1) | ambeD[46];
    const b8 = (ambeD[34] << 2) | (ambeD[47] << 1) | ambeD[48];

    const ji1 = AMBE_LMPRBL_FLAT[L * 4];
    const ji2 = AMBE_LMPRBL_FLAT[L * 4 + 1];
    const ji3 = AMBE_LMPRBL_FLAT[L * 4 + 2];
    const ji4 = AMBE_LMPRBL_FLAT[L * 4 + 3];
    const Ji = [0, ji1, ji2, ji3, ji4];

    for (let k = 3; k <= ji1; k++) Cik[1][k] = k > 6 ? 0 : AMBE_HOC_B5_FLAT[b5 * 4 + (k - 3)];
    for (let k = 3; k <= ji2; k++) Cik[2][k] = k > 6 ? 0 : AMBE_HOC_B6_FLAT[b6 * 4 + (k - 3)];
    for (let k = 3; k <= ji3; k++) Cik[3][k] = k > 6 ? 0 : AMBE_HOC_B7_FLAT[b7 * 4 + (k - 3)];
    for (let k = 3; k <= ji4; k++) Cik[4][k] = k > 6 ? 0 : AMBE_HOC_B8_FLAT[b8 * 4 + (k - 3)];

    // Inverse DCT each Cik block -> Tl[1..L]
    const Tl = this.tl;
    let lIdx = 1;
    for (let i = 1; i <= 4; i++) {
      const ji = Ji[i];
      for (let j = 1; j <= ji; j++) {
        let sum = 0;
        for (let k = 1; k <= ji; k++) {
          const ak = k === 1 ? 1 : 2;
          sum += ak * Cik[i][k] * Math.cos((Math.PI * (k - 1) * (j - 0.5)) / ji);
        }
        Tl[lIdx++] = sum;
      }
    }

    if (cur.L > prev.L) {
      for (let l = prev.L + 1; l <= cur.L; l++) {
        prev.Ml[l] = prev.Ml[prev.L];
        prev.log2Ml[l] = prev.log2Ml[prev.L];
      }
    }
    prev.log2Ml[0] = prev.log2Ml[1];
    prev.Ml[0] = prev.Ml[1];

    let sum43 = 0;
    for (let l = 1; l <= cur.L; l++) {
      this.flokl[l] = (prev.L / cur.L) * l;
      const ik = Math.min(56, Math.floor(this.flokl[l]));
      this.intkl[l] = ik;
      const dl = this.flokl[l] - ik;
      this.deltal[l] = dl;
      const ik1 = Math.min(56, ik + 1);
      sum43 += (1 - dl) * prev.log2Ml[ik] + dl * prev.log2Ml[ik1];
    }
    sum43 = (0.65 / cur.L) * sum43;

    let sum42 = 0;
    for (let l = 1; l <= cur.L; l++) sum42 += Tl[l];
    sum42 /= cur.L;
    const bigGamma = cur.gamma - 0.5 * Math.log2(cur.L) - sum42;

    for (let l = 1; l <= cur.L; l++) {
      const ik = this.intkl[l];
      const ik1 = Math.min(56, ik + 1);
      const dl = this.deltal[l];
      const c1 = 0.65 * (1 - dl) * prev.log2Ml[ik];
      const c2 = 0.65 * dl * prev.log2Ml[ik1];
      cur.log2Ml[l] = Tl[l] + c1 + c2 - sum43 + bigGamma;
      const amp = Math.exp(0.693 * cur.log2Ml[l]);
      cur.Ml[l] = cur.Vl[l] === 1 ? amp : unvc * amp;
    }

    return 0;
  }

  private spectralAmpEnhance(cur: MbeParms): void {
    let rm0 = 0;
    let rm1 = 0;
    for (let l = 1; l <= cur.L; l++) {
      const m2 = cur.Ml[l] * cur.Ml[l];
      rm0 += m2;
      rm1 += m2 * Math.cos(cur.w0 * l);
    }

    const r2m0 = rm0 * rm0;
    const r2m1 = rm1 * rm1;
    const denomBase = cur.w0 * rm0 * (r2m0 - r2m1);

    if (denomBase > 1e-18) {
      for (let l = 1; l <= cur.L; l++) {
        if (cur.Ml[l] !== 0) {
          const inner = (0.96 * Math.PI * (r2m0 + r2m1 - 2 * rm0 * rm1 * Math.cos(cur.w0 * l))) / denomBase;
          if (inner > 0) {
            const w = Math.sqrt(Math.abs(cur.Ml[l])) * Math.pow(inner, 0.25);
            this.wl[l] = w;
            if (8 * l > cur.L) {
              if (w > 1.2) cur.Ml[l] *= 1.2;
              else if (w < 0.5) cur.Ml[l] *= 0.5;
              else cur.Ml[l] *= w;
            }
          }
        }
      }
    }

    let sum = 0;
    for (let l = 1; l <= cur.L; l++) {
      sum += cur.Ml[l] * cur.Ml[l];
    }
    const gamma = sum > 0 ? Math.sqrt(rm0 / sum) : 1.0;
    for (let l = 1; l <= cur.L; l++) {
      cur.Ml[l] *= gamma;
    }
  }

  private synthesizeSpeech(aout: Float32Array, uvQuality: number): void {
    const cur = this.curMp;
    const prev = this.prevMpEnhanced;
    const N = 160;
    const uvThreshold = (2700 * Math.PI) / 4000;
    const uvSine = 1.3591409 * Math.E;
    const uvRand = 2.0;
    const uvq = Math.max(1, Math.min(16, uvQuality));
    const qFactor = uvq === 1 ? 1 / Math.E : Math.log(uvq) / uvq;
    const uvStep = 1 / uvq;
    const uvOffset = (uvStep * (uvq - 1)) * 0.5;

    let numUv = 0;
    for (let l = 1; l <= cur.L; l++) {
      if (cur.Vl[l] === 0) numUv++;
    }

    const cw0 = cur.w0;
    const pw0 = prev.w0;
    aout.fill(0);

    let maxL: number;
    if (cur.L > prev.L) {
      maxL = cur.L;
      for (let l = prev.L + 1; l <= maxL; l++) {
        prev.Ml[l] = 0;
        prev.Vl[l] = 1;
      }
    } else {
      maxL = prev.L;
      for (let l = cur.L + 1; l <= maxL; l++) {
        cur.Ml[l] = 0;
        cur.Vl[l] = 1;
      }
    }

    const lQuarter = Math.floor(cur.L / 4);
    for (let l = 1; l <= 56; l++) {
      cur.PSIl[l] = prev.PSIl[l] + (pw0 + cw0) * (l * N * 0.5);
      if (l <= lQuarter) {
        cur.PHIl[l] = cur.PSIl[l];
      } else {
        cur.PHIl[l] = cur.PSIl[l] + (numUv * this.nextRandPhase()) / cur.L;
      }
    }

    const Ws = MBE_WS_8K;
    const rphase = this.rphase;
    const rphase2 = this.rphase2;

    for (let l = 1; l <= maxL; l++) {
      const cw0l = cw0 * l;
      const pw0l = pw0 * l;
      const curV = cur.Vl[l];
      const prevV = prev.Vl[l];

      if (curV === 0 && prevV === 1) {
        for (let i = 0; i < uvq; i++) rphase[i] = this.nextRandPhase();
        const prevM = prev.Ml[l];
        const prevPhi = prev.PHIl[l];
        const curScale = uvSine * cur.Ml[l] * qFactor;
        for (let n = 0; n < N; n++) {
          const c1 = Ws[n + N] * prevM * Math.cos(pw0l * n + prevPhi);
          let c3 = 0;
          for (let i = 0; i < uvq; i++) {
            c3 += Math.cos(cw0 * n * (l + i * uvStep - uvOffset) + rphase[i]);
            if (cw0l > uvThreshold) {
              c3 += (cw0l - uvThreshold) * uvRand * this.nextRand01();
            }
          }
          aout[n] += c1 + c3 * Ws[n] * curScale;
        }
      } else if (curV === 1 && prevV === 0) {
        for (let i = 0; i < uvq; i++) rphase[i] = this.nextRandPhase();
        const curM = cur.Ml[l];
        const curPhi = cur.PHIl[l];
        const prevScale = uvSine * prev.Ml[l] * qFactor;
        for (let n = 0; n < N; n++) {
          const c1 = Ws[n] * curM * Math.cos(cw0l * (n - N) + curPhi);
          let c3 = 0;
          for (let i = 0; i < uvq; i++) {
            c3 += Math.cos(pw0 * n * (l + i * uvStep - uvOffset) + rphase[i]);
            if (pw0l > uvThreshold) {
              c3 += (pw0l - uvThreshold) * uvRand * this.nextRand01();
            }
          }
          aout[n] += c1 + c3 * Ws[n + N] * prevScale;
        }
      } else if (curV === 1 || prevV === 1) {
        const prevM = prev.Ml[l];
        const prevPhi = prev.PHIl[l];
        const curM = cur.Ml[l];
        const curPhi = cur.PHIl[l];
        for (let n = 0; n < N; n++) {
          const c1 = Ws[n + N] * prevM * Math.cos(pw0l * n + prevPhi);
          const c2 = Ws[n] * curM * Math.cos(cw0l * (n - N) + curPhi);
          aout[n] += c1 + c2;
        }
      } else {
        for (let i = 0; i < uvq; i++) {
          rphase[i] = this.nextRandPhase();
          rphase2[i] = this.nextRandPhase();
        }
        const prevScale = uvSine * prev.Ml[l] * qFactor;
        const curScale = uvSine * cur.Ml[l] * qFactor;
        for (let n = 0; n < N; n++) {
          let c3 = 0;
          let c4 = 0;
          for (let i = 0; i < uvq; i++) {
            c3 += Math.cos(pw0 * n * (l + i * uvStep - uvOffset) + rphase[i]);
            if (pw0l > uvThreshold) {
              c3 += (pw0l - uvThreshold) * uvRand * this.nextRand01();
            }
            c4 += Math.cos(cw0 * n * (l + i * uvStep - uvOffset) + rphase2[i]);
            if (cw0l > uvThreshold) {
              c4 += (cw0l - uvThreshold) * uvRand * this.nextRand01();
            }
          }
          aout[n] += c3 * Ws[n + N] * prevScale + c4 * Ws[n] * curScale;
        }
      }
    }
  }

  /**
   * Smoothly upsamples 8 kHz MBE speech to targetRateHz (e.g. 48 kHz) using
   * Catmull-Rom cubic interpolation + 2-stage 3.4 kHz reconstruction LPF.
   */
  private upsample8k(pcm8k: Float32Array, targetRateHz: number): Float32Array {
    if (Math.abs(targetRateHz - 8_000) < 10) return pcm8k;
    const nIn = pcm8k.length;
    const ratio = targetRateHz / 8_000;
    const outLen = Math.round(nIn * ratio);
    const out = new Float32Array(outLen);
    // 2-pole cascaded smoothing at ~3.4 kHz cleanly suppresses 8 kHz imaging without muffling speech
    const alpha = Math.min(1, (2 * Math.PI * 3_400) / (2 * Math.PI * 3_400 + targetRateHz));
    let lp1 = this.lpStage1;
    let lp2 = this.lpStage2;
    const h0 = this.hist8k[0];
    const h1 = this.hist8k[1];
    const h2 = this.hist8k[2];

    const getSample = (i: number): number => {
      if (i >= 0) return i < nIn ? pcm8k[i] : pcm8k[nIn - 1];
      if (i === -1) return h2;
      if (i === -2) return h1;
      return h0;
    };

    for (let i = 0; i < outLen; i++) {
      const pos = i / ratio;
      const idx = Math.floor(pos);
      const t = pos - idx;
      const p0 = getSample(idx - 2);
      const p1 = getSample(idx - 1);
      const p2 = getSample(idx);
      const p3 = getSample(idx + 1);
      // Catmull-Rom cubic spline interpolation
      const t2 = t * t;
      const t3 = t2 * t;
      const interp =
        0.5 *
        (2 * p1 +
          (-p0 + p2) * t +
          (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
          (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
      lp1 += alpha * (interp - lp1);
      lp2 += alpha * (lp1 - lp2);
      out[i] = lp2;
    }

    if (nIn >= 3) {
      this.hist8k[0] = pcm8k[nIn - 3];
      this.hist8k[1] = pcm8k[nIn - 2];
      this.hist8k[2] = pcm8k[nIn - 1];
    }
    this.lpStage1 = lp1;
    this.lpStage2 = lp2;
    return out;
  }
}
