/**
 * MPT-1327 1200 bps FFSK Physical Layer Demodulator & Modulator.
 *
 * Signal chain:
 *   1. Complex baseband IQ (e.g. 32 kHz from 12.5 kHz NFM ChannelDecimator)
 *   2. Quadrature FM discriminator + slow DC blocker (CFO-tolerant up to ±3 kHz)
 *   3. 1200 bps FFSK quadrature matched filter:
 *        Mark ('1')  = 1.0 cycle of 1200 Hz (833.3 us)
 *        Space ('0') = 1.5 cycles of 1800 Hz (833.3 us)
 *   4. Continuous early-late symbol timing recovery (tracks 1200.0 bps clock with zero drift)
 *   5. Dual-polarity 16-bit sync correlator (SYNT = 0xC4D7 control, SYND = 0x3B28 traffic)
 *      extracting BOTH the 64-bit CCSC (bits -48..+15 around sync -> SYSID) AND the following
 *      64-bit BCH(63,48)+1 Address/Data codewords.
 */

import type { Mpt1327RawFrame } from '../types';
import {
  buildMpt1327CcscCodeword,
  decodeMpt1327Codeword,
  encodeMpt1327Codeword,
  MPT1327_LET,
  MPT1327_SYND,
  MPT1327_SYNT,
} from './mpt1327Fec';

export const MPT1327_BAUD = 1200;

function popcount16(v: number): number {
  let x = v & 0xffff;
  let c = 0;
  while (x) {
    x &= x - 1;
    c++;
  }
  return c;
}

/**
 * Streaming MPT-1327 1200 bps FFSK demodulator operating on complex baseband IQ (~32 kHz).
 */
export class Mpt1327PhyScanner {
  private sampleRateHz = 32_000;
  private spb = 32_000 / MPT1327_BAUD;
  private winLen = 27;
  private cos12 = new Float32Array(0);
  private sin12 = new Float32Array(0);
  private cos18 = new Float32Array(0);
  private sin18 = new Float32Array(0);

  // FM discriminator state
  private prevI = 1;
  private prevQ = 0;
  private dcEst = 0;
  private prevFm1 = 0;
  private prevFm2 = 0;
  private audioSigPwr = 1e-4;
  private audioNoisePwr = 1e-5;

  // Audio ring + FFSK soft-bit slicer with continuous fractional timing
  private audioBuf = new Float32Array(0);
  private audioLen = 0;
  private bitPos = 0;

  // Rolling bit history (tracks both normal and inverted polarity simultaneously)
  private bitHistory: number[] = [];
  private scanIdx = 48; // First index where a complete 64-bit CCSC ending at [idx..idx+15] exists

  constructor(sampleRateHz = 32_000) {
    this.configure(sampleRateHz);
  }

  public configure(sampleRateHz: number): void {
    const safeRate = Math.max(12_000, sampleRateHz);
    if (this.winLen > 0 && Math.abs(safeRate - this.sampleRateHz) < 1 && this.cos12.length > 0) {
      return;
    }
    this.sampleRateHz = safeRate;
    this.spb = safeRate / MPT1327_BAUD;
    this.winLen = Math.max(8, Math.round(this.spb));
    this.cos12 = new Float32Array(this.winLen);
    this.sin12 = new Float32Array(this.winLen);
    this.cos18 = new Float32Array(this.winLen);
    this.sin18 = new Float32Array(this.winLen);
    for (let k = 0; k < this.winLen; k++) {
      const t = k / safeRate;
      this.cos12[k] = Math.cos(2 * Math.PI * 1200 * t);
      this.sin12[k] = Math.sin(2 * Math.PI * 1200 * t);
      this.cos18[k] = Math.cos(2 * Math.PI * 1800 * t);
      this.sin18[k] = Math.sin(2 * Math.PI * 1800 * t);
    }
    this.reset();
  }

  public reset(): void {
    this.prevI = 1;
    this.prevQ = 0;
    this.dcEst = 0;
    this.prevFm1 = 0;
    this.prevFm2 = 0;
    this.audioSigPwr = 1e-4;
    this.audioNoisePwr = 1e-5;
    this.audioLen = 0;
    this.bitPos = 0;
    this.bitHistory.length = 0;
    this.scanIdx = 48;
  }

  /** Evaluates 1200 Hz and 1800 Hz matched-filter tone amplitudes starting at `startIdx`. */
  private evalTonesAt(startIdx: number): { e12: number; e18: number } {
    const n = this.winLen;
    const buf = this.audioBuf;
    const c12 = this.cos12;
    const s12 = this.sin12;
    const c18 = this.cos18;
    const s18 = this.sin18;
    let re12 = 0;
    let im12 = 0;
    let re18 = 0;
    let im18 = 0;
    for (let k = 0; k < n; k++) {
      const v = buf[startIdx + k];
      re12 += v * c12[k];
      im12 += v * s12[k];
      re18 += v * c18[k];
      im18 += v * s18[k];
    }
    return { e12: Math.hypot(re12, im12), e18: Math.hypot(re18, im18) };
  }

  private evalSoftAt(startIdx: number): number {
    const { e12, e18 } = this.evalTonesAt(startIdx);
    return e12 - e18;
  }

  public processBasebandIq(
    iq: Float32Array,
    nComplex: number,
    freqHz: number,
    timestampMs = Date.now(),
  ): Mpt1327RawFrame[] {
    if (nComplex <= 0) return [];

    // 1. Append FM-discriminated audio samples
    const needed = this.audioLen + nComplex + 8;
    if (this.audioBuf.length < needed) {
      const next = new Float32Array(Math.max(needed, this.audioBuf.length * 2, 8192));
      if (this.audioLen > 0) next.set(this.audioBuf.subarray(0, this.audioLen), 0);
      this.audioBuf = next;
    }

    let pI = this.prevI;
    let pQ = this.prevQ;
    let dc = this.dcEst;
    for (let i = 0; i < nComplex; i++) {
      const cI = iq[i * 2];
      const cQ = iq[i * 2 + 1];
      const re = cI * pI + cQ * pQ;
      const im = cQ * pI - cI * pQ;
      const fm = Math.atan2(im, re);
      dc = dc * 0.998 + fm * 0.002;
      const audio = fm - dc;
      this.audioBuf[this.audioLen++] = audio;

      // Estimate continuous-carrier FM audio SNR via 2nd-difference out-of-band noise energy
      const hp = (audio - 2 * this.prevFm1 + this.prevFm2) * 0.40825; // 1/sqrt(6) unit-noise gain
      this.prevFm2 = this.prevFm1;
      this.prevFm1 = audio;
      this.audioSigPwr = this.audioSigPwr * 0.996 + audio * audio * 0.004;
      this.audioNoisePwr = this.audioNoisePwr * 0.996 + hp * hp * 0.004;

      pI = cI;
      pQ = cQ;
    }
    this.prevI = pI;
    this.prevQ = pQ;
    this.dcEst = dc;

    // 2. Slice 1200 bps FFSK bits with early-late timing tracking
    const spb = this.spb;
    const halfStep = Math.max(1, Math.round(spb * 0.15));
    const margin = this.winLen + halfStep + 2;

    while (this.bitPos + margin < this.audioLen) {
      const idx = Math.round(this.bitPos);
      const { e12, e18 } = this.evalTonesAt(idx);
      const bit = e12 >= e18 ? 1 : 0;
      this.bitHistory.push(bit);

      // Early-late envelope peak nudger (maximizes |soft| eye opening without polarity dependence)
      if (idx >= halfStep) {
        const early = Math.abs(this.evalSoftAt(idx - halfStep));
        const late = Math.abs(this.evalSoftAt(idx + halfStep));
        const denom = early + late + 1e-6;
        const err = (late - early) / denom; // >0 means eye peak is later -> nudge forward
        this.bitPos += spb + err * (spb * 0.08);
      } else {
        this.bitPos += spb;
      }
    }

    // Compact consumed audio samples
    const consumeAudio = Math.max(0, Math.floor(this.bitPos) - halfStep - 4);
    if (consumeAudio > 2048) {
      const rem = this.audioLen - consumeAudio;
      this.audioBuf.copyWithin(0, consumeAudio, this.audioLen);
      this.audioLen = rem;
      this.bitPos -= consumeAudio;
    }

    // 3. Scan bitHistory for MPT-1327 CCSC + Address/Data codewords (needs at least 16 sync + 64 payload)
    const frames: Mpt1327RawFrame[] = [];
    const cfoHz = Math.round((this.dcEst * this.sampleRateHz) / (2 * Math.PI));
    const snrDb = Number(
      Math.min(35, Math.max(0, 10 * Math.log10(this.audioSigPwr / Math.max(1e-10, this.audioNoisePwr)))).toFixed(1),
    );

    const bits = this.bitHistory;
    const minTailBits = 16 + 64; // 16-bit sync + at least one 64-bit codeword

    while (this.scanIdx + minTailBits <= bits.length) {
      let w16 = 0;
      for (let k = 0; k < 16; k++) w16 = (w16 << 1) | bits[this.scanIdx + k];

      // Check both control-channel sync (0xC4D7) and traffic-channel sync (0x3B28)
      // Note: 0x3B28 is the exact bitwise complement of 0xC4D7, so we check the preceding
      // 16-bit LET preamble (0xAAAA) + BCH validity of the 64-bit CCSC to disambiguate!
      const distSynt = popcount16(w16 ^ MPT1327_SYNT);
      const distSynd = popcount16(w16 ^ MPT1327_SYND);

      if (distSynt <= 1 || distSynd <= 1) {
        const inv = distSynd <= 1 ? 1 : 0;
        // Check if preceding 16 bits match LET (0xAAAA) under normal vs inverted polarity
        let prev16 = 0;
        for (let k = 0; k < 16; k++) prev16 = (prev16 << 1) | bits[this.scanIdx - 16 + k];
        const prevNormOk = popcount16(prev16 ^ MPT1327_LET) <= 2;
        const prevInvOk = popcount16((prev16 ^ 0xffff) ^ MPT1327_LET) <= 2;

        // Try the most likely polarity first:
        //   - If w16 ≈ 0xC4D7 and prev16 ≈ 0xAAAA -> normal polarity, Control Channel (SYNT)
        //   - If w16 ≈ 0x3B28 and prev16 ≈ 0x5555 -> inverted polarity, Control Channel (SYNT)!
        //   - If w16 ≈ 0x3B28 and prev16 ≈ 0xAAAA -> normal polarity, Traffic Channel (SYND)
        const candidates: Array<{ polarity: 0 | 1; isTraffic: boolean }> = [];
        if (distSynt <= 1) {
          if (prevNormOk) candidates.push({ polarity: 0, isTraffic: false });
          if (prevInvOk) candidates.push({ polarity: 1, isTraffic: true });
          if (!prevNormOk && !prevInvOk) candidates.push({ polarity: 0, isTraffic: false });
        } else {
          if (prevInvOk) candidates.push({ polarity: 1, isTraffic: false });
          if (prevNormOk) candidates.push({ polarity: 0, isTraffic: true });
          if (!prevInvOk && !prevNormOk) candidates.push({ polarity: inv as 0 | 1, isTraffic: false });
        }

        let matched = false;
        for (const cand of candidates) {
          const pol = cand.polarity;
          // Verify preceding 64-bit CCSC: bits[scanIdx - 48 .. scanIdx + 15]
          const ccscBits = new Uint8Array(64);
          for (let k = 0; k < 64; k++) ccscBits[k] = bits[this.scanIdx - 48 + k] ^ pol;
          const ccscRes = decodeMpt1327Codeword(ccscBits);

          // Verify first 64-bit codeword right after sync: bits[scanIdx + 16 .. scanIdx + 79]
          const cw0Bits = new Uint8Array(64);
          for (let k = 0; k < 64; k++) cw0Bits[k] = bits[this.scanIdx + 16 + k] ^ pol;
          const cw0Res = decodeMpt1327Codeword(cw0Bits);

          // Require at least one of CCSC or CW0 to be BCH-valid (prevents false sync on random noise)
          if (!ccscRes.valid && !cw0Res.valid) continue;

          // If CCSC is valid, extract 15-bit SYSID (bits 1..15, with bit 0 === 0 and bytes 4..5 === 0xAAAA)
          let sysId: number | null = null;
          let ccscValid = false;
          if (
            ccscRes.valid &&
            (ccscRes.info6[0] & 0x80) === 0 &&
            ccscRes.info6[4] === 0xaa &&
            ccscRes.info6[5] === 0xaa
          ) {
            sysId = ((ccscRes.info6[0] & 0x7f) << 8) | ccscRes.info6[1];
            ccscValid = true;
          }

          const codewords: Uint8Array[] = [];
          let bchCorrected = (ccscRes.valid && ccscRes.corrected ? 1 : 0);
          let bchFailed = 0;
          if (cw0Res.valid) {
            codewords.push(cw0Res.info6);
            if (cw0Res.corrected) bchCorrected++;
          } else {
            bchFailed++;
          }

          // Check if additional 64-bit Data Codewords follow before the next CCSC (multi-codeword slot)
          let cursor = this.scanIdx + 16 + 64;
          for (let extra = 0; extra < 4 && cursor + 64 <= bits.length; extra++) {
            // Stop if this 64-bit block is the next CCSC (ends with SYNT/SYND and has 0xAAAA at +32..+47)
            let nextTail16 = 0;
            let nextLet16 = 0;
            for (let k = 0; k < 16; k++) {
              nextLet16 = (nextLet16 << 1) | (bits[cursor + 32 + k] ^ pol);
              nextTail16 = (nextTail16 << 1) | (bits[cursor + 48 + k] ^ pol);
            }
            const nextSync = cand.isTraffic ? MPT1327_SYND : MPT1327_SYNT;
            if (
              popcount16(nextLet16 ^ MPT1327_LET) <= 2 &&
              popcount16(nextTail16 ^ nextSync) <= 1
            ) {
              break;
            }
            const extraBits = new Uint8Array(64);
            for (let k = 0; k < 64; k++) extraBits[k] = bits[cursor + k] ^ pol;
            const extraRes = decodeMpt1327Codeword(extraBits);
            if (!extraRes.valid) break;
            // Only absorb appended Data Codewords (bit 0 === 0) or chained Address Codewords
            if ((extraRes.info6[0] & 0x80) === 0 && extraRes.info6[4] === 0xaa && extraRes.info6[5] === 0xaa) {
              break;
            }
            codewords.push(extraRes.info6);
            if (extraRes.corrected) bchCorrected++;
            cursor += 64;
          }

          if (ccscValid || codewords.length > 0) {
            frames.push({
              timestampMs,
              freqHz,
              snrDb,
              cfoHz,
              isTrafficChannel: cand.isTraffic,
              sysId,
              ccscValid,
              codewords,
              bchCorrected,
              bchFailed,
            });
            // Advance past all consumed codewords (right up to the next CCSC's LET/SYNT)
            this.scanIdx = cursor + 48;
            matched = true;
            break;
          }
        }
        if (matched) continue;
      }
      this.scanIdx++;
    }

    // Compact consumed bit history while keeping 48 bits behind scanIdx for CCSC lookback
    const dropBits = Math.max(0, this.scanIdx - 64);
    if (dropBits > 1024) {
      this.bitHistory.splice(0, dropBits);
      this.scanIdx -= dropBits;
    }

    return frames;
  }
}

/**
 * Synthesizes an NFM-modulated 1200 bps continuous-phase FFSK MPT-1327 control-channel IQ stream
 * for unit tests and in-app loopback testing.
 */
export function modulateMpt1327StreamIq(options: {
  sysId: number;
  slots: Uint8Array[][]; // Each slot is 1+ 6-byte (48-bit) codeword payloads following a CCSC
  sampleRateHz?: number;
  freqOffsetHz?: number;
  snrDb?: number;
  deviationHz?: number;
  seed?: number;
}): { iq: Float32Array; sampleRateHz: number } {
  const fs = options.sampleRateHz ?? 32_000;
  const freqOff = options.freqOffsetHz ?? 0;
  const snrDb = options.snrDb ?? 22;
  const devHz = options.deviationHz ?? 2500;

  // Build bitstream: 32-bit preamble + [CCSC (64b) + slot codewords (64b each)] * slots + tail CCSC
  const ccsc = buildMpt1327CcscCodeword(options.sysId, false);
  const allBits: number[] = [];
  for (let i = 0; i < 32; i++) allBits.push(i & 1 ? 0 : 1);
  for (const slotCws of options.slots) {
    for (let i = 0; i < 64; i++) allBits.push(ccsc[i]);
    for (const cw6 of slotCws) {
      const enc = encodeMpt1327Codeword(cw6);
      for (let i = 0; i < 64; i++) allBits.push(enc[i]);
    }
  }
  // Trailing CCSC so the final slot has a clean boundary
  for (let i = 0; i < 64; i++) allBits.push(ccsc[i]);

  const spb = fs / MPT1327_BAUD;
  const totalSamples = Math.ceil(allBits.length * spb) + Math.round(fs * 0.02);
  const iq = new Float32Array(totalSamples * 2);

  let seed = (options.seed ?? 0x1327cafe) >>> 0;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  const noiseStd = Math.pow(10, -snrDb / 20) * Math.SQRT1_2;

  let ffskPhase = 0;
  let rfPhase = 0;
  const wCfo = (2 * Math.PI * freqOff) / fs;
  const kFm = (2 * Math.PI * devHz) / fs;

  for (let n = 0; n < totalSamples; n++) {
    const bitIdx = Math.floor(n / spb);
    const bit = bitIdx < allBits.length ? allBits[bitIdx] : (bitIdx & 1);
    const toneHz = bit === 1 ? 1200 : 1800;
    ffskPhase += (2 * Math.PI * toneHz) / fs;
    if (ffskPhase > Math.PI * 2) ffskPhase -= Math.PI * 2;
    const audio = Math.sin(ffskPhase);

    rfPhase += wCfo + kFm * audio;
    const u1 = Math.max(1e-7, rand());
    const u2 = rand();
    const mag = Math.sqrt(-2 * Math.log(u1)) * noiseStd;
    iq[n * 2] = Math.cos(rfPhase) + mag * Math.cos(2 * Math.PI * u2);
    iq[n * 2 + 1] = Math.sin(rfPhase) + mag * Math.sin(2 * Math.PI * u2);
  }

  return { iq, sampleRateHz: fs };
}
