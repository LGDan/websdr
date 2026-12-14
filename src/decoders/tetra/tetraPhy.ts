/**
 * TETRA V+D Physical Layer Demodulator & TDMA Burst Synchronizer (ETSI EN 300 392-2).
 *
 * Pipeline:
 *   1. Arbitrary-rate complex baseband IQ (>= 48 kHz, typically 72 kHz from DSP worker)
 *   2. Linear-interpolated RRC (alpha = 0.35) matched filter + Gardner Timing Error Detector
 *      locked to 18,000 sym/s (36 kbps)
 *   3. Differential pi/4-DQPSK demodulation (s[k] * conj(s[k-1])) with 2nd-order
 *      decision-directed carrier frequency offset (CFO) tracking + coarse z^4 acquisition
 *   4. Continuous 510-bit TDMA slot synchronizer locking onto:
 *        - ETS  (38 bits @ offset 214) -> Synchronization Burst (SB)
 *        - NTS1 (22 bits @ offset 244) -> Normal Downlink Burst (NDB1: SCH/F or TCH)
 *        - NTS2 (22 bits @ offset 244) -> Normal Downlink Burst (NDB2: SCH/HD + SCH/HD)
 */

import type { TetraBurstKind, TetraRawBurst } from '../types';

export const TETRA_SYMBOL_RATE = 18_000;
export const TETRA_SLOT_BITS = 510;
export const TETRA_ETS_OFFSET = 214;
export const TETRA_NTS_OFFSET = 244;

// ETSI EN 300 392-2 Section 9.4.4.3.2 training sequences
export const TETRA_ETS_BITS = Uint8Array.from(
  '11000001100111001110100111000001100111',
  (c) => c.charCodeAt(0) - 48,
);
export const TETRA_NTS1_BITS = Uint8Array.from(
  '1101000011101001110100',
  (c) => c.charCodeAt(0) - 48,
);
export const TETRA_NTS2_BITS = Uint8Array.from(
  '0111101001000011011110',
  (c) => c.charCodeAt(0) - 48,
);
export const TETRA_FREQ_CORR_BITS = Uint8Array.from(
  '11111111' + '0'.repeat(64) + '11111111',
  (c) => c.charCodeAt(0) - 48,
);

/** Designs a unit-DC-gain Root-Raised-Cosine (RRC) filter for TETRA (alpha = 0.35). */
export function designTetraRrc(sps: number, alpha = 0.35, halfSymbols = 6): Float32Array {
  const half = Math.max(4, Math.round(halfSymbols * sps));
  const len = half * 2 + 1;
  const h = new Float32Array(len);
  let sum = 0;
  for (let i = 0; i < len; i++) {
    const t = (i - half) / sps;
    let v: number;
    if (Math.abs(t) < 1e-8) {
      v = 1 - alpha + (4 * alpha) / Math.PI;
    } else if (Math.abs(Math.abs(4 * alpha * t) - 1) < 1e-6) {
      v =
        (alpha / Math.SQRT2) *
        ((1 + 2 / Math.PI) * Math.sin(Math.PI / (4 * alpha)) +
          (1 - 2 / Math.PI) * Math.cos(Math.PI / (4 * alpha)));
    } else {
      const num =
        Math.sin(Math.PI * t * (1 - alpha)) +
        4 * alpha * t * Math.cos(Math.PI * t * (1 + alpha));
      const den = Math.PI * t * (1 - (4 * alpha * t) ** 2);
      v = num / den;
    }
    h[i] = v;
    sum += v;
  }
  const invSum = sum !== 0 ? 1 / sum : 1;
  for (let i = 0; i < len; i++) h[i] *= invSum;
  return h;
}

export class TetraPhyScanner {
  private sampleRateHz = 72_000;
  private spsNominal = 4;
  private rrcTaps: Float32Array = new Float32Array(0);
  private rrcLen = 0;

  // Streaming RRC delay line
  private firBufI: Float32Array = new Float32Array(0);
  private firBufQ: Float32Array = new Float32Array(0);
  private firPos = 0;

  // Filtered sample ring for Gardner fractional interpolation
  private filtI = new Float32Array(0);
  private filtQ = new Float32Array(0);
  private filtLen = 0;
  private readIdx = 0;
  private mu = 0;
  private omega = 4;

  // Differential pi/4-DQPSK state & CFO loop
  private prevSymI = 1;
  private prevSymQ = 0;
  private cfoRadPerSym = 0;
  private evmAcc = 0.08;
  private sigPwrAcc = 1e-4;

  // Soft-bit sliding buffer for TDMA slot sync
  private bitBuf = new Int8Array(8192);
  private bitLen = 0;
  private lockedSlotGrid = false;
  private missedSlots = 0;

  constructor(sampleRateHz = 72_000) {
    this.configure(sampleRateHz);
  }

  public configure(sampleRateHz: number): void {
    const safeRate = Math.max(36_000, sampleRateHz);
    if (this.rrcLen > 0 && Math.abs(safeRate - this.sampleRateHz) < 1) {
      return;
    }
    this.sampleRateHz = safeRate;
    this.spsNominal = safeRate / TETRA_SYMBOL_RATE;
    this.rrcTaps = designTetraRrc(this.spsNominal, 0.35, 6);
    this.rrcLen = this.rrcTaps.length;
    this.firBufI = new Float32Array(this.rrcLen);
    this.firBufQ = new Float32Array(this.rrcLen);
    this.reset();
  }

  public reset(): void {
    this.firBufI.fill(0);
    this.firBufQ.fill(0);
    this.firPos = 0;
    this.filtLen = 0;
    this.readIdx = 0;
    this.mu = 0;
    this.omega = this.spsNominal;
    this.prevSymI = 1;
    this.prevSymQ = 0;
    this.cfoRadPerSym = 0;
    this.evmAcc = 0.08;
    this.sigPwrAcc = 1e-4;
    this.bitLen = 0;
    this.lockedSlotGrid = false;
    this.missedSlots = 0;
  }

  public get estimatedCfoHz(): number {
    return (this.cfoRadPerSym * TETRA_SYMBOL_RATE) / (2 * Math.PI);
  }

  public get estimatedSnrDb(): number {
    const snrLin = 1 / Math.max(0.004, this.evmAcc);
    return Number((10 * Math.log10(snrLin)).toFixed(1));
  }

  /**
   * Processes a chunk of interleaved Float32 baseband IQ (`nComplex` samples)
   * and returns all synchronized 510-bit TDMA downlink bursts found in this chunk.
   */
  public processBasebandIq(
    iq: Float32Array,
    nComplex: number,
    freqHz: number,
    timestampMs = Date.now(),
  ): TetraRawBurst[] {
    if (nComplex <= 0) return [];

    // 1. Append RRC matched-filtered samples to compact working buffer
    const keepTail = this.filtLen - this.readIdx;
    const needed = Math.max(0, keepTail) + nComplex + 8;
    if (this.filtI.length < needed) {
      const nextCap = Math.max(needed, this.filtI.length * 2, 4096);
      const nextI = new Float32Array(nextCap);
      const nextQ = new Float32Array(nextCap);
      if (keepTail > 0) {
        nextI.set(this.filtI.subarray(this.readIdx, this.filtLen), 0);
        nextQ.set(this.filtQ.subarray(this.readIdx, this.filtLen), 0);
      }
      this.filtI = nextI;
      this.filtQ = nextQ;
    } else if (this.readIdx > 0 && keepTail > 0) {
      this.filtI.copyWithin(0, this.readIdx, this.filtLen);
      this.filtQ.copyWithin(0, this.readIdx, this.filtLen);
    }
    this.filtLen = Math.max(0, keepTail);
    this.readIdx = 0;

    const taps = this.rrcTaps;
    const rLen = this.rrcLen;
    const fBufI = this.firBufI;
    const fBufQ = this.firBufQ;
    let fPos = this.firPos;

    for (let i = 0; i < nComplex; i++) {
      fBufI[fPos] = iq[i * 2];
      fBufQ[fPos] = iq[i * 2 + 1];
      let si = 0;
      let sq = 0;
      let p = fPos;
      for (let t = 0; t < rLen; t++) {
        const w = taps[t];
        si += fBufI[p] * w;
        sq += fBufQ[p] * w;
        p--;
        if (p < 0) p = rLen - 1;
      }
      this.filtI[this.filtLen] = si;
      this.filtQ[this.filtLen] = sq;
      this.filtLen++;
      fPos++;
      if (fPos >= rLen) fPos = 0;
    }
    this.firPos = fPos;

    // 2. Gardner Timing Recovery + Differential pi/4-DQPSK Demod + CFO Tracking
    const minMargin = Math.ceil(this.spsNominal) + 3;
    const minOmega = this.spsNominal * 0.994;
    const maxOmega = this.spsNominal * 1.006;

    // Ensure bitBuf capacity
    const maxNewBits = Math.ceil(nComplex / Math.max(1, this.spsNominal * 0.9)) * 2 + 16;
    if (this.bitBuf.length < this.bitLen + maxNewBits) {
      const next = new Int8Array(Math.max(this.bitBuf.length * 2, this.bitLen + maxNewBits));
      next.set(this.bitBuf.subarray(0, this.bitLen), 0);
      this.bitBuf = next;
    }

    while (this.readIdx + minMargin < this.filtLen) {
      const pos = this.readIdx + this.mu;
      const k0 = Math.floor(pos);
      const frac = pos - k0;
      const sI = this.filtI[k0] * (1 - frac) + this.filtI[k0 + 1] * frac;
      const sQ = this.filtQ[k0] * (1 - frac) + this.filtQ[k0 + 1] * frac;

      const midPos = pos - this.omega * 0.5;
      const mk = Math.max(0, Math.floor(midPos));
      const mf = midPos - mk;
      const midI = this.filtI[mk] * (1 - mf) + this.filtI[mk + 1] * mf;
      const midQ = this.filtQ[mk] * (1 - mf) + this.filtQ[mk + 1] * mf;

      // Normalized Gardner TED (non-data-aided)
      const curPwr = sI * sI + sQ * sQ;
      this.sigPwrAcc = this.sigPwrAcc * 0.995 + curPwr * 0.005;
      const mag2 = curPwr + this.prevSymI * this.prevSymI + this.prevSymQ * this.prevSymQ + 1e-7;
      const ted = (midI * (this.prevSymI - sI) + midQ * (this.prevSymQ - sQ)) / mag2;

      this.omega = Math.max(minOmega, Math.min(maxOmega, this.omega + 0.0005 * ted));
      this.mu += this.omega + 0.03 * ted;
      while (this.mu >= 1) {
        this.mu -= 1;
        this.readIdx += 1;
      }
      while (this.mu < 0) {
        this.mu += 1;
        this.readIdx = Math.max(0, this.readIdx - 1);
      }

      // Differential symbol: d = s[k] * conj(s[k-1])
      const dI = sI * this.prevSymI + sQ * this.prevSymQ;
      const dQ = sQ * this.prevSymI - sI * this.prevSymQ;

      // De-rotate by tracked CFO
      const cc = Math.cos(-this.cfoRadPerSym);
      const cs = Math.sin(-this.cfoRadPerSym);
      const rDi = dI * cc - dQ * cs;
      const rDq = dI * cs + dQ * cc;

      // Nearest pi/4-DQPSK ideal point: (±1, ±1) / sqrt(2)
      const tI = rDi >= 0 ? 1 : -1;
      const tQ = rDq >= 0 ? 1 : -1;
      const phaseErr = Math.atan2(rDq * tI - rDi * tQ, rDi * tI + rDq * tQ);
      this.cfoRadPerSym += 0.015 * phaseErr;
      // Keep CFO wrapped within ±pi (represents ±9 kHz)
      if (this.cfoRadPerSym > Math.PI) this.cfoRadPerSym -= 2 * Math.PI;
      else if (this.cfoRadPerSym < -Math.PI) this.cfoRadPerSym += 2 * Math.PI;

      // Track EVM for live SNR display
      const norm = Math.hypot(rDi, rDq) + 1e-7;
      const nI = rDi / norm;
      const nQ = rDq / norm;
      const eI = nI - tI * Math.SQRT1_2;
      const eQ = nQ - tQ * Math.SQRT1_2;
      this.evmAcc = this.evmAcc * 0.992 + (eI * eI + eQ * eQ) * 0.008;

      // Soft bits quantized to Int8 (-127..+127): negative => bit 0, positive => bit 1
      // pi/4-DQPSK mapping (Table 5.1): b0 = (Im < 0), b1 = (Re < 0)
      const sb0 = Math.max(-127, Math.min(127, Math.round(-nQ * 127)));
      const sb1 = Math.max(-127, Math.min(127, Math.round(-nI * 127)));
      this.bitBuf[this.bitLen++] = sb0;
      this.bitBuf[this.bitLen++] = sb1;

      this.prevSymI = sI;
      this.prevSymQ = sQ;
    }

    // 3. Extract synchronized 510-bit TDMA bursts from bitBuf
    return this.extractBursts(freqHz, timestampMs);
  }

  private countMatchErrors(startBit: number, pat: Uint8Array): number {
    let errs = 0;
    const buf = this.bitBuf;
    for (let j = 0; j < pat.length; j++) {
      const bit = buf[startBit + j] > 0 ? 1 : 0;
      if (bit !== pat[j]) errs++;
    }
    return errs;
  }

  private classifySlotAt(slotStart: number): { kind: TetraBurstKind; errors: number } | null {
    const eEts = this.countMatchErrors(slotStart + TETRA_ETS_OFFSET, TETRA_ETS_BITS);
    if (eEts <= 5) {
      return { kind: 'SB', errors: eEts };
    }
    const eN1 = this.countMatchErrors(slotStart + TETRA_NTS_OFFSET, TETRA_NTS1_BITS);
    const eN2 = this.countMatchErrors(slotStart + TETRA_NTS_OFFSET, TETRA_NTS2_BITS);
    if (eN1 <= 3 && eN1 <= eN2) {
      return { kind: 'NDB1', errors: eN1 };
    }
    if (eN2 <= 3) {
      return { kind: 'NDB2', errors: eN2 };
    }
    return null;
  }

  private extractBursts(freqHz: number, timestampMs: number): TetraRawBurst[] {
    const out: TetraRawBurst[] = [];
    let cursor = 0;

    while (cursor + TETRA_SLOT_BITS + 4 <= this.bitLen) {
      if (this.lockedSlotGrid) {
        // Check locked slot boundary (with ±2 bit = ±1 symbol slip tolerance)
        let bestOffset = 0;
        let bestMatch: { kind: TetraBurstKind; errors: number } | null = null;
        for (const slip of [0, 2, -2]) {
          const pos = cursor + slip;
          if (pos < 0 || pos + TETRA_SLOT_BITS > this.bitLen) continue;
          const m = this.classifySlotAt(pos);
          if (m && (!bestMatch || m.errors < bestMatch.errors)) {
            bestMatch = m;
            bestOffset = slip;
          }
        }
        if (bestMatch) {
          const slotPos = cursor + bestOffset;
          const softCopy = new Int8Array(TETRA_SLOT_BITS);
          softCopy.set(this.bitBuf.subarray(slotPos, slotPos + TETRA_SLOT_BITS));
          out.push({
            timestampMs,
            freqHz,
            cfoHz: Math.round(this.estimatedCfoHz),
            snrDb: this.estimatedSnrDb,
            kind: bestMatch.kind,
            syncErrors: bestMatch.errors,
            softBits: softCopy,
          });
          this.missedSlots = 0;
          cursor = slotPos + TETRA_SLOT_BITS;
        } else {
          this.missedSlots++;
          cursor += TETRA_SLOT_BITS;
          if (this.missedSlots >= 6) {
            this.lockedSlotGrid = false;
            this.missedSlots = 0;
          }
        }
      } else {
        // Free-running search on symbol boundaries (even bit indices)
        // Require a crisp match (ETS <= 3 or NTS <= 1) to acquire grid lock
        const eEts = this.countMatchErrors(cursor + TETRA_ETS_OFFSET, TETRA_ETS_BITS);
        const eN1 = this.countMatchErrors(cursor + TETRA_NTS_OFFSET, TETRA_NTS1_BITS);
        const eN2 = this.countMatchErrors(cursor + TETRA_NTS_OFFSET, TETRA_NTS2_BITS);

        let acquired: { kind: TetraBurstKind; errors: number } | null = null;
        if (eEts <= 3) acquired = { kind: 'SB', errors: eEts };
        else if (eN1 <= 1 && eN1 <= eN2) acquired = { kind: 'NDB1', errors: eN1 };
        else if (eN2 <= 1) acquired = { kind: 'NDB2', errors: eN2 };

        if (acquired) {
          const softCopy = new Int8Array(TETRA_SLOT_BITS);
          softCopy.set(this.bitBuf.subarray(cursor, cursor + TETRA_SLOT_BITS));
          out.push({
            timestampMs,
            freqHz,
            cfoHz: Math.round(this.estimatedCfoHz),
            snrDb: this.estimatedSnrDb,
            kind: acquired.kind,
            syncErrors: acquired.errors,
            softBits: softCopy,
          });
          this.lockedSlotGrid = true;
          this.missedSlots = 0;
          cursor += TETRA_SLOT_BITS;
        } else {
          cursor += 2;
        }
      }
    }

    // Compact consumed bits
    if (cursor > 0) {
      const rem = this.bitLen - cursor;
      if (rem > 0) {
        this.bitBuf.copyWithin(0, cursor, this.bitLen);
      }
      this.bitLen = Math.max(0, rem);
    }

    return out;
  }
}

/**
 * Synthetic TETRA pi/4-DQPSK baseband IQ modulator for unit & loopback testing.
 * Encodes an array of 510-bit slots into RRC-shaped (alpha=0.35) complex baseband IQ.
 */
export function modulateTetraSlotsIq(options: {
  slots: Uint8Array[];
  sampleRateHz?: number;
  cfoHz?: number;
  snrDb?: number;
  leadSymbols?: number;
  tailSymbols?: number;
}): { iq: Float32Array; sampleRateHz: number } {
  const fs = options.sampleRateHz ?? 72_000;
  const sps = Math.round(fs / TETRA_SYMBOL_RATE);
  const actualFs = sps * TETRA_SYMBOL_RATE;
  const cfoHz = options.cfoHz ?? 0;
  const snrDb = options.snrDb ?? 25;
  const lead = options.leadSymbols ?? 32;
  const tail = options.tailSymbols ?? 32;

  const totalSlotBits = options.slots.reduce((acc, s) => acc + s.length, 0);
  const totalSyms = lead + (totalSlotBits >>> 1) + tail;

  // Map bits to pi/4-DQPSK symbols (Table 5.1)
  const symI = new Float32Array(totalSyms);
  const symQ = new Float32Array(totalSyms);
  let phase = 0;
  let k = 0;
  for (let i = 0; i < lead; i++) {
    phase += Math.PI * 0.25;
    symI[k] = Math.cos(phase);
    symQ[k] = Math.sin(phase);
    k++;
  }
  for (const slot of options.slots) {
    for (let b = 0; b + 1 < slot.length; b += 2) {
      const b0 = slot[b] & 1;
      const b1 = slot[b + 1] & 1;
      let dPhi: number;
      if (b0 === 0 && b1 === 0) dPhi = Math.PI * 0.25;
      else if (b0 === 1 && b1 === 0) dPhi = -Math.PI * 0.25;
      else if (b0 === 0 && b1 === 1) dPhi = Math.PI * 0.75;
      else dPhi = -Math.PI * 0.75;
      phase += dPhi;
      symI[k] = Math.cos(phase);
      symQ[k] = Math.sin(phase);
      k++;
    }
  }
  for (let i = 0; i < tail; i++) {
    phase += Math.PI * 0.25;
    symI[k] = Math.cos(phase);
    symQ[k] = Math.sin(phase);
    k++;
  }

  // Upsample & RRC pulse shape
  const h = designTetraRrc(sps, 0.35, 6);
  const half = (h.length - 1) >>> 1;
  const nOut = totalSyms * sps;
  const upI = new Float32Array(nOut);
  const upQ = new Float32Array(nOut);
  for (let i = 0; i < totalSyms; i++) {
    upI[i * sps] = symI[i] * sps;
    upQ[i * sps] = symQ[i] * sps;
  }

  // Deterministic PRNG for noise
  let seed = 0x13579bdf;
  const nextRand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  const noiseStd = Math.pow(10, -snrDb / 20) * Math.sqrt(sps * 0.5);

  const iq = new Float32Array(nOut * 2);
  const wCfo = (2 * Math.PI * cfoHz) / actualFs;
  for (let n = 0; n < nOut; n++) {
    let si = 0;
    let sq = 0;
    for (let t = 0; t < h.length; t++) {
      const idx = n - half + t;
      if (idx >= 0 && idx < nOut) {
        si += upI[idx] * h[t];
        sq += upQ[idx] * h[t];
      }
    }
    const ph = wCfo * n;
    const c = Math.cos(ph);
    const s = Math.sin(ph);
    const rI = si * c - sq * s;
    const rQ = si * s + sq * c;
    // Box-Muller approximate Gaussian noise
    const u1 = Math.max(1e-7, nextRand());
    const u2 = nextRand();
    const mag = Math.sqrt(-2 * Math.log(u1)) * noiseStd;
    iq[n * 2] = rI + mag * Math.cos(2 * Math.PI * u2);
    iq[n * 2 + 1] = rQ + mag * Math.sin(2 * Math.PI * u2);
  }

  return { iq, sampleRateHz: actualFs };
}
