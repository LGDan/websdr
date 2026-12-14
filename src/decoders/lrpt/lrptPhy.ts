/**
 * Meteor-M2-4 LRPT 72 ksps OQPSK / QPSK Baseband PHY Demodulator & Modulator.
 *
 * Pipeline (running at ~256–288 kHz baseband IQ from the DSP channelizer):
 *   1. Fast Envelope AGC (normalizes symbols to unit radius)
 *   2. Root-Raised-Cosine (RRC, alpha=0.6) Matched Filter
 *   3. Exact Half-Symbol-Split OQPSK / QPSK Costas Carrier & Doppler Loop (±5 kHz)
 *   4. Exact OQPSK / QPSK Gardner Timing Error Detector with linear interpolation
 *   5. Soft-Bit Output (`Int8Array`, 2 soft bits/symbol) + Live Constellation Preview & SNR
 */

export const LRPT_SYMBOL_RATE_HZ = 72_000;

export type LrptModulationMode = 'oqpsk' | 'qpsk';

export interface LrptPhyChunkResult {
  softBits: Int8Array;
  snrDb: number;
  cfoHz: number;
  locked: boolean;
  /** Up to 128 interleaved (I, Q) normalized constellation points (-1.5..+1.5) for UI display. */
  constellation: Float32Array;
}

/** Designs a unit-DC-gain Root-Raised-Cosine (RRC) FIR filter (preserves AGC symbol amplitude at any sps). */
function designRrcFilter(numTaps: number, sps: number, alpha = 0.6): Float32Array {
  const taps = new Float32Array(numTaps);
  const mid = (numTaps - 1) / 2;
  let dcSum = 0;

  for (let i = 0; i < numTaps; i++) {
    const t = (i - mid) / sps;
    let h: number;
    if (Math.abs(t) < 1e-8) {
      h = 1 - alpha + (4 * alpha) / Math.PI;
    } else if (Math.abs(Math.abs(4 * alpha * t) - 1) < 1e-6) {
      h =
        (alpha / Math.SQRT2) *
        ((1 + 2 / Math.PI) * Math.sin(Math.PI / (4 * alpha)) +
          (1 - 2 / Math.PI) * Math.cos(Math.PI / (4 * alpha)));
    } else {
      const piT = Math.PI * t;
      const num = Math.sin(piT * (1 - alpha)) + 4 * alpha * t * Math.cos(piT * (1 + alpha));
      const den = piT * (1 - Math.pow(4 * alpha * t, 2));
      h = num / den;
    }
    taps[i] = h;
    dcSum += h;
  }

  const norm = Math.abs(dcSum) > 1e-6 ? dcSum : 1;
  for (let i = 0; i < numTaps; i++) taps[i] /= norm;
  return taps;
}

export class LrptOqpskDemodulator {
  private sampleRateHz = 256_000;
  private symbolRateHz = LRPT_SYMBOL_RATE_HZ;
  private sps = 256_000 / LRPT_SYMBOL_RATE_HZ;
  private modMode: LrptModulationMode = 'oqpsk';

  // RRC matched filter state
  private rrcTaps = designRrcFilter(29, 256_000 / LRPT_SYMBOL_RATE_HZ, 0.6);
  private rrcBufI = new Float32Array(29);
  private rrcBufQ = new Float32Array(29);
  private rrcIdx = 0;

  // AGC state
  private agcGain = 1.0;

  // Carrier Costas loop state (rad & rad/sample)
  private carrierPhase = 0;
  private carrierFreq = 0; // rad/sample
  private maxCarrierFreq = (2 * Math.PI * 5_500) / 256_000;
  private costasAlpha = 0.04;
  private costasBeta = 0.0005;

  // Fractional symbol timing interpolator & Gardner TED state
  // Keep 4 recent carrier-derotated RRC samples for clean linear interpolation
  private sI0 = 0;
  private sQ0 = 0;
  private sI1 = 0;
  private sQ1 = 0;
  private mu = 0; // sample countdown to next half-symbol instant
  private halfPhase = 0; // 0 = I-symbol instant (t_I), 1 = Q-symbol / midpoint instant (t_Q)
  private omega = 256_000 / LRPT_SYMBOL_RATE_HZ / 2; // samples per half-symbol
  private omegaNom = 256_000 / LRPT_SYMBOL_RATE_HZ / 2;

  // Stored half-symbol samples for Gardner TED + OQPSK/QPSK Costas
  private prevPeakI = 0;
  private prevPeakQ = 0;
  private midI = 0;
  private midQ = 0;
  private curPeakI = 0;
  private curQAtI = 0;

  // Signal quality / EVM telemetry
  private evmAvg = 0.5;
  private snrDb = 0;

  configure(sampleRateHz: number, modMode: LrptModulationMode = 'oqpsk'): void {
    const rateChanged = Math.abs(sampleRateHz - this.sampleRateHz) > 1;
    const modeChanged = modMode !== this.modMode;
    this.modMode = modMode;
    if (rateChanged) {
      this.sampleRateHz = sampleRateHz;
      this.sps = sampleRateHz / this.symbolRateHz;
      let taps = Math.max(19, Math.round(this.sps * 7));
      if ((taps & 1) === 0) taps++;
      this.rrcTaps = designRrcFilter(taps, this.sps, 0.6);
      this.rrcBufI = new Float32Array(taps);
      this.rrcBufQ = new Float32Array(taps);
      this.maxCarrierFreq = (2 * Math.PI * 5_500) / sampleRateHz;
      this.omegaNom = this.sps * 0.5;
      this.reset();
    } else if (modeChanged) {
      this.reset();
    }
  }

  reset(): void {
    this.rrcBufI.fill(0);
    this.rrcBufQ.fill(0);
    this.rrcIdx = 0;
    this.agcGain = 1.0;
    this.carrierPhase = 0;
    this.carrierFreq = 0;
    this.sI0 = 0;
    this.sQ0 = 0;
    this.sI1 = 0;
    this.sQ1 = 0;
    this.mu = this.omegaNom;
    this.halfPhase = 0;
    this.omega = this.omegaNom;
    this.prevPeakI = 0;
    this.prevPeakQ = 0;
    this.midI = 0;
    this.midQ = 0;
    this.curPeakI = 0;
    this.curQAtI = 0;
    this.evmAvg = 0.5;
    this.snrDb = 0;
  }

  /**
   * Processes interleaved Float32 baseband IQ (`numComplex` samples at `sampleRateHz`)
   * into soft bits (`Int8Array`) plus SNR/CFO/constellation telemetry.
   */
  processBasebandIq(iq: Float32Array, numComplex: number): LrptPhyChunkResult {
    const maxSyms = Math.ceil(numComplex / Math.max(1.5, this.sps)) + 16;
    const softOut = new Int8Array(maxSyms * 2);
    let softPos = 0;

    const constMax = 128;
    const constellation = new Float32Array(constMax * 2);
    let constCount = 0;
    const constStep = Math.max(1, Math.floor(maxSyms / constMax));
    let symCounter = 0;

    const taps = this.rrcTaps;
    const numTaps = taps.length;
    const bufI = this.rrcBufI;
    const bufQ = this.rrcBufQ;
    const isOqpsk = this.modMode === 'oqpsk';

    for (let n = 0; n < numComplex; n++) {
      // 1. AGC
      const rawI = iq[n * 2] * this.agcGain;
      const rawQ = iq[n * 2 + 1] * this.agcGain;
      const mag = Math.hypot(rawI, rawQ);
      this.agcGain += (1.0 - mag) * 0.008 * this.agcGain;
      if (this.agcGain < 0.01) this.agcGain = 0.01;
      else if (this.agcGain > 500) this.agcGain = 500;

      // 2. Carrier NCO derotation (before RRC so Doppler shift is centered in RRC passband!)
      const c = Math.cos(this.carrierPhase);
      const s = Math.sin(this.carrierPhase);
      const derotI = rawI * c + rawQ * s;
      const derotQ = rawQ * c - rawI * s;

      this.carrierPhase += this.carrierFreq;
      if (this.carrierPhase > Math.PI) this.carrierPhase -= 2 * Math.PI;
      else if (this.carrierPhase < -Math.PI) this.carrierPhase += 2 * Math.PI;

      // 3. RRC Matched Filter
      bufI[this.rrcIdx] = derotI;
      bufQ[this.rrcIdx] = derotQ;
      let fi = 0;
      let fq = 0;
      let kIdx = this.rrcIdx;
      for (let k = 0; k < numTaps; k++) {
        const h = taps[k];
        fi += bufI[kIdx] * h;
        fq += bufQ[kIdx] * h;
        kIdx--;
        if (kIdx < 0) kIdx = numTaps - 1;
      }
      this.rrcIdx++;
      if (this.rrcIdx >= numTaps) this.rrcIdx = 0;

      // Shift interpolation window [s0 (n-1), s1 (n)]
      this.sI0 = this.sI1;
      this.sQ0 = this.sQ1;
      this.sI1 = fi;
      this.sQ1 = fq;

      this.mu -= 1.0;
      while (this.mu <= 0) {
        // Interpolate at fractional offset (1 + mu) in [0..1]
        const frac = Math.max(0, Math.min(1, 1.0 + this.mu));
        const valI = this.sI0 + frac * (this.sI1 - this.sI0);
        const valQ = this.sQ0 + frac * (this.sQ1 - this.sQ0);

        if (this.halfPhase === 0) {
          // Half-symbol 0: I-symbol peak instant (for both QPSK and OQPSK)
          this.curPeakI = valI;
          this.curQAtI = valQ;

          if (isOqpsk) {
            // In OQPSK, valQ at t_I is the midpoint between prevPeakQ and nextPeakQ!
            // Complete Gardner TED on I using midI (sampled half-symbol earlier)
            const tedI = (valI - this.prevPeakI) * this.midI;
            this.applyTimingError(tedI);
            this.prevPeakI = valI;
          } else {
            // Standard QPSK: both I and Q peak here!
            const ted = (valI - this.prevPeakI) * this.midI + (valQ - this.prevPeakQ) * this.midQ;
            this.applyTimingError(ted);
            const err = (valI >= 0 ? 1 : -1) * valQ - (valQ >= 0 ? 1 : -1) * valI;
            this.applyCarrierError(err);

            this.prevPeakI = valI;
            this.prevPeakQ = valQ;
            this.emitSymbol(valI, valQ, softOut, softPos);
            softPos += 2;
            if (symCounter % constStep === 0 && constCount < constMax) {
              constellation[constCount * 2] = valI;
              constellation[constCount * 2 + 1] = valQ;
              constCount++;
            }
            symCounter++;
          }
          this.halfPhase = 1;
        } else {
          // Half-symbol 1: Midpoint for QPSK; Q-symbol peak instant for OQPSK!
          this.midI = valI;
          this.midQ = valQ;

          if (isOqpsk) {
            // In OQPSK, valQ is Q-symbol peak and curQAtI (half-symbol ago) was Q midpoint!
            const tedQ = (valQ - this.prevPeakQ) * this.curQAtI;
            this.applyTimingError(tedQ);

            // Exact OQPSK Costas phase error:
            //   At t_I: sign(I_peak) * Q_at_I  ≈ +sin(theta)
            //   At t_Q: -sign(Q_peak) * I_at_Q ≈ +sin(theta)
            const err =
              (this.curPeakI >= 0 ? 1 : -1) * this.curQAtI - (valQ >= 0 ? 1 : -1) * valI;
            this.applyCarrierError(err);

            this.prevPeakQ = valQ;
            this.emitSymbol(this.curPeakI, valQ, softOut, softPos);
            softPos += 2;
            if (symCounter % constStep === 0 && constCount < constMax) {
              constellation[constCount * 2] = this.curPeakI;
              constellation[constCount * 2 + 1] = valQ;
              constCount++;
            }
            symCounter++;
          }
          this.halfPhase = 0;
        }

        this.mu += this.omega;
      }
    }

    const cfoHz = Math.round((this.carrierFreq * this.sampleRateHz) / (2 * Math.PI));
    const locked = this.snrDb > 3.5;
    return {
      softBits: softOut.subarray(0, softPos),
      snrDb: this.snrDb,
      cfoHz,
      locked,
      constellation: constellation.subarray(0, constCount * 2),
    };
  }

  private applyCarrierError(rawErr: number): void {
    const err = rawErr > 1.5 ? 1.5 : rawErr < -1.5 ? -1.5 : rawErr;
    this.carrierFreq += this.costasBeta * err;
    if (this.carrierFreq > this.maxCarrierFreq) this.carrierFreq = this.maxCarrierFreq;
    else if (this.carrierFreq < -this.maxCarrierFreq) this.carrierFreq = -this.maxCarrierFreq;
    this.carrierPhase += this.costasAlpha * err;
  }

  private applyTimingError(rawTed: number): void {
    const ted = rawTed > 1.5 ? 1.5 : rawTed < -1.5 ? -1.5 : rawTed;
    // Positive Gardner TED = sampling too late -> decrease countdown `mu` to sample earlier!
    this.mu -= 0.04 * ted;
    this.omega -= 0.0004 * ted;
    const minOm = this.omegaNom * 0.992;
    const maxOm = this.omegaNom * 1.008;
    if (this.omega < minOm) this.omega = minOm;
    else if (this.omega > maxOm) this.omega = maxOm;
  }

  private emitSymbol(symI: number, symQ: number, out: Int8Array, pos: number): void {
    // Normalize soft bits around ±0.707 -> ±72 (leaves headroom against clipping)
    const si = Math.max(-127, Math.min(127, Math.round(symI * 96)));
    const sq = Math.max(-127, Math.min(127, Math.round(symQ * 96)));
    out[pos] = si;
    out[pos + 1] = sq;

    // Estimate constellation EVM -> SNR (target constellation points at ±0.707)
    const target = Math.SQRT1_2;
    const ei = Math.abs(symI) - target;
    const eq = Math.abs(symQ) - target;
    const errPwr = ei * ei + eq * eq;
    this.evmAvg = 0.985 * this.evmAvg + 0.015 * errPwr;
    this.snrDb = Math.max(-2, Math.min(25, 10 * Math.log10(1.0 / Math.max(0.003, this.evmAvg))));
  }
}

/**
 * Modulates a channel bitstream (`0/1` coded bits) into RRC-filtered 72 ksps OQPSK or QPSK
 * baseband IQ with Doppler/CFO and AWGN noise for loopback self-tests and unit tests.
 */
export function modulateMeteorLrptIq(options: {
  codedBits: Uint8Array;
  sampleRateHz?: number;
  modMode?: LrptModulationMode;
  cfoHz?: number;
  snrDb?: number;
}): { iq: Float32Array; sampleRateHz: number } {
  const sampleRateHz = options.sampleRateHz ?? 288_000; // exact 4 sps for clean OQPSK T/2 = 2 samples
  const modMode = options.modMode ?? 'oqpsk';
  const cfoHz = options.cfoHz ?? 0;
  const sps = Math.round(sampleRateHz / LRPT_SYMBOL_RATE_HZ);
  const halfSps = Math.round(sps / 2);

  // Add 160-symbol sync lead-in (alternating bits so AGC + Costas + Gardner lock cleanly before CADU 0)
  const leadSyms = 240;
  const trailSyms = 64;
  const dataSyms = Math.floor(options.codedBits.length / 2);
  const totalSyms = leadSyms + dataSyms + trailSyms;
  const totalSamples = totalSyms * sps + 64;

  const impI = new Float32Array(totalSamples);
  const impQ = new Float32Array(totalSamples);
  const qDelay = modMode === 'oqpsk' ? halfSps : 0;

  let prbs = 0x1a7f3c;
  for (let k = 0; k < totalSyms; k++) {
    let bI: number;
    let bQ: number;
    if (k < leadSyms || k >= leadSyms + dataSyms) {
      prbs = (prbs * 1664525 + 1013904223) >>> 0;
      bI = (prbs >>> 30) & 1 ? 1 : -1;
      bQ = (prbs >>> 29) & 1 ? 1 : -1;
    } else {
      const idx = (k - leadSyms) * 2;
      bI = options.codedBits[idx] ? 1 : -1;
      bQ = options.codedBits[idx + 1] ? 1 : -1;
    }
    const base = k * sps;
    impI[base] = bI * Math.SQRT1_2;
    if (base + qDelay < totalSamples) {
      impQ[base + qDelay] = bQ * Math.SQRT1_2;
    }
  }

  // Pulse-shape with RRC (alpha = 0.6)
  const taps = designRrcFilter(29, sps, 0.6);
  const halfTaps = (taps.length - 1) >>> 1;
  const iq = new Float32Array(totalSamples * 2);
  const cfoStep = (2 * Math.PI * cfoHz) / sampleRateHz;
  let phase = 0.45; // arbitrary non-zero initial carrier phase to prove Costas lock!

  const noiseStd = options.snrDb !== undefined ? Math.pow(10, -options.snrDb / 20) * 0.55 : 0;
  let seed = 0x91e10da5;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 0xffffffff) * 2 - 1;
  };

  for (let n = 0; n < totalSamples; n++) {
    let fi = 0;
    let fq = 0;
    for (let t = 0; t < taps.length; t++) {
      const idx = n + t - halfTaps;
      if (idx >= 0 && idx < totalSamples) {
        const h = taps[t];
        fi += impI[idx] * h;
        fq += impQ[idx] * h;
      }
    }
    const c = Math.cos(phase);
    const s = Math.sin(phase);
    phase += cfoStep;
    if (phase > Math.PI) phase -= 2 * Math.PI;
    else if (phase < -Math.PI) phase += 2 * Math.PI;

    iq[n * 2] = fi * c - fq * s + noiseStd * nextRand();
    iq[n * 2 + 1] = fi * s + fq * c + noiseStd * nextRand();
  }

  return { iq, sampleRateHz };
}
