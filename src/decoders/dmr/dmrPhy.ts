/**
 * DMR (Digital Mobile Radio — ETSI TS 102 361) 4-FSK Physical Layer Demodulator.
 *
 * Pipeline (operates on channelized complex baseband IQ at ~48–64 kHz, 12.5 kHz passband):
 *  1. FM quadrature discriminator -> instantaneous frequency (Hz)
 *  2. Root-Raised Cosine (alpha = 0.2, 4800 sym/s) matched filter
 *  3. Zero-mean Pearson correlation against all standard 48-bit (24-symbol) DMR sync patterns
 *     (invariant to ±2.5 kHz carrier frequency offset and deviation scale!)
 *  4. Automatic Voice Superframe B..F scheduling (+288 symbols = +60 ms per burst) so
 *     embedded signalling (EMB + Embedded LC) is captured on both continuous BS and pulsed MS TDMA
 *  5. Optional CACH (24-bit) extraction on Base Station bursts for Timeslot 1/2 identification
 */

import type { DmrRawBurst, DmrSyncKind } from '../types';

export const DMR_SYMBOL_RATE_HZ = 4_800;
export const DMR_UNIT_DEV_HZ = 648; // 4-FSK levels: -3,-1,+1,+3 * 648 Hz = ±648, ±1944 Hz
export const DMR_BURST_SYMBOLS = 132; // 54 payload + 24 sync/EMB + 54 payload
export const DMR_FRAME_SYMBOLS = 288; // 60 ms full 2-slot TDMA frame (144 symbols per 30 ms slot)

/** ETSI TS 102 361-1 dibit -> 4-FSK symbol amplitude (in multiples of 648 Hz). */
export const DMR_DIBIT_TO_SYM = [1, 3, -1, -3] as const; // 00->+1, 01->+3, 10->-1, 11->-3

interface SyncDef {
  kind: DmrSyncKind;
  isVoice: boolean;
  isBs: boolean;
  fixedSlot: 1 | 2 | null;
  hexHi: number; // upper 24 bits of 48-bit sync
  hexLo: number; // lower 24 bits of 48-bit sync
  centered: Float32Array;
  mean: number;
  norm: number;
  dotSelf: number;
}

function makeSyncDef(
  kind: DmrSyncKind,
  isVoice: boolean,
  isBs: boolean,
  fixedSlot: 1 | 2 | null,
  hexStr: string,
): SyncDef {
  const hi = Number.parseInt(hexStr.slice(0, 6), 16);
  const lo = Number.parseInt(hexStr.slice(6, 12), 16);
  const raw = new Float32Array(24);
  for (let i = 0; i < 12; i++) {
    raw[i] = DMR_DIBIT_TO_SYM[(hi >>> (22 - i * 2)) & 3];
    raw[12 + i] = DMR_DIBIT_TO_SYM[(lo >>> (22 - i * 2)) & 3];
  }
  let sum = 0;
  for (let i = 0; i < 24; i++) sum += raw[i];
  const mean = sum / 24;
  const centered = new Float32Array(24);
  let dotSelf = 0;
  for (let i = 0; i < 24; i++) {
    centered[i] = raw[i] - mean;
    dotSelf += centered[i] * centered[i];
  }
  return {
    kind,
    isVoice,
    isBs,
    fixedSlot,
    hexHi: hi,
    hexLo: lo,
    centered,
    mean,
    norm: Math.sqrt(dotSelf),
    dotSelf,
  };
}

export const DMR_SYNC_DEFS: readonly SyncDef[] = [
  makeSyncDef('bs_voice', true, true, null, '755FD7DF75F7'),
  makeSyncDef('bs_data', false, true, null, 'DFF57D75DF5D'),
  makeSyncDef('ms_voice', true, false, null, '7F7D5DD57DFD'),
  makeSyncDef('ms_data', false, false, null, 'D5D7F77FD757'),
  makeSyncDef('direct_voice', true, false, null, '5D577F7757FF'),
  makeSyncDef('direct_data', false, false, null, 'F7FDD5DDFD55'),
  makeSyncDef('tdma1_voice', true, false, 1, '7DFFD5F55D5F'),
  makeSyncDef('tdma1_data', false, false, 1, 'D7557F5FF7F5'),
  makeSyncDef('tdma2_voice', true, false, 2, '5F77D5F7D75D'),
  makeSyncDef('tdma2_data', false, false, 2, 'F5DD755D7DF7'),
];

/** Designs an ETSI TS 102 361-1 Root-Raised Cosine (alpha = 0.2) matched filter. */
function designDmrRrc(sps: number, alpha = 0.2, spanSymbols = 6): Float32Array {
  const n = Math.max(15, Math.round(spanSymbols * sps) | 1);
  const taps = new Float32Array(n);
  const mid = (n - 1) / 2;
  let sum = 0;

  for (let i = 0; i < n; i++) {
    const x = (i - mid) / sps;
    let h: number;
    if (Math.abs(x) < 1e-8) {
      h = 1 - alpha + (4 * alpha) / Math.PI;
    } else if (Math.abs(Math.abs(x) - 1 / (4 * alpha)) < 1e-5) {
      h =
        (alpha / Math.SQRT2) *
        ((1 + 2 / Math.PI) * Math.sin(Math.PI / (4 * alpha)) +
          (1 - 2 / Math.PI) * Math.cos(Math.PI / (4 * alpha)));
    } else {
      h =
        (Math.sin(Math.PI * x * (1 - alpha)) +
          4 * alpha * x * Math.cos(Math.PI * x * (1 + alpha))) /
        (Math.PI * x * (1 - (4 * alpha * x) ** 2));
    }
    taps[i] = h;
    sum += h;
  }

  if (sum !== 0) {
    for (let i = 0; i < n; i++) taps[i] /= sum;
  }
  return taps;
}

function quantizeDibit(normSym: number): number {
  if (normSym >= 2.0) return 0b01; // +3
  if (normSym >= 0.0) return 0b00; // +1
  if (normSym >= -2.0) return 0b10; // -1
  return 0b11; // -3
}

interface PendingFollowup {
  /** Absolute sample index of the middle 24-symbol EMB/sync region start. */
  syncStartSample: number;
  burstIndex: number; // 1..5 (Voice B..F)
  syncKind: DmrSyncKind;
  isBs: boolean;
  fixedSlot: 1 | 2 | null;
  cfoHz: number;
  unitHz: number;
  corr: number;
  /** RF carrier power measured during Voice A sync burst (used to detect unkeying). */
  refPwr: number;
}

interface PendingSyncBurst {
  syncStartSample: number;
  syncDef: SyncDef;
  cfoHz: number;
  unitHz: number;
  corr: number;
}

export class DmrPhyScanner {
  private sampleRateHz = 48_000;
  private sps = 10; // sampleRateHz / 4800
  private rrcTaps: Float32Array = new Float32Array(61);
  private rrcDelay: Float32Array = new Float32Array(61);
  private rrcPos = 0;

  // Quadrature discriminator state
  private prevI = 1;
  private prevQ = 0;
  private fmGain = 1;

  // Ring buffer of matched-filtered FM & signal power (holds >= 4000 samples = ~80 ms)
  private readonly ringSize = 8192;
  private readonly ringMask = 8191;
  private readonly fmRing = new Float32Array(8192);
  private readonly pwrRing = new Float32Array(8192);
  private totalSamples = 0;

  // Noise floor tracker (power)
  private noisePwr = 1e-5;
  private lastScanSample = 0;
  private lastSyncEmitSample = -100_000;

  // Queues for burst extraction once trailing 54 symbols arrive in ring buffer
  private pendingSyncBursts: PendingSyncBurst[] = [];
  private pendingFollowups: PendingFollowup[] = [];

  // Scratch 24-symbol window for correlation
  private readonly win24 = new Float32Array(24);

  constructor(sampleRateHz = 48_000) {
    this.configure(sampleRateHz);
  }

  configure(sampleRateHz: number): void {
    this.sampleRateHz = Math.max(24_000, sampleRateHz);
    this.sps = this.sampleRateHz / DMR_SYMBOL_RATE_HZ;
    this.fmGain = this.sampleRateHz / (2 * Math.PI);
    this.rrcTaps = designDmrRrc(this.sps, 0.2, 6);
    this.rrcDelay = new Float32Array(this.rrcTaps.length);
    this.reset();
  }

  reset(): void {
    this.rrcDelay.fill(0);
    this.rrcPos = 0;
    this.prevI = 1;
    this.prevQ = 0;
    this.fmRing.fill(0);
    this.pwrRing.fill(0);
    this.totalSamples = 0;
    this.noisePwr = 1e-5;
    this.lastScanSample = 0;
    this.lastSyncEmitSample = -100_000;
    this.pendingSyncBursts = [];
    this.pendingFollowups = [];
  }

  private sampleRing(buf: Float32Array, absIdx: number): number {
    const i0 = Math.floor(absIdx);
    const frac = absIdx - i0;
    const v0 = buf[i0 & this.ringMask];
    const v1 = buf[(i0 + 1) & this.ringMask];
    return v0 + (v1 - v0) * frac;
  }

  private correlateSyncAt(absSyncStart: number): {
    def: SyncDef;
    corr: number;
    cfoHz: number;
    unitHz: number;
  } | null {
    const sps = this.sps;
    let sum = 0;
    for (let k = 0; k < 24; k++) {
      const v = this.sampleRing(this.fmRing, absSyncStart + k * sps);
      this.win24[k] = v;
      sum += v;
    }
    const mean = sum / 24;
    let energy = 0;
    for (let k = 0; k < 24; k++) {
      const d = this.win24[k] - mean;
      this.win24[k] = d;
      energy += d * d;
    }
    if (energy < 1e4) return null; // Flat/silent signal cannot be ±1944 Hz 4-FSK
    const wNorm = Math.sqrt(energy);

    let bestCorr = 0;
    let bestDef: SyncDef | null = null;
    let bestDot = 0;

    for (let s = 0; s < DMR_SYNC_DEFS.length; s++) {
      const def = DMR_SYNC_DEFS[s];
      const sv = def.centered;
      let dot = 0;
      for (let k = 0; k < 24; k++) {
        dot += this.win24[k] * sv[k];
      }
      const corr = dot / (wNorm * def.norm);
      if (corr > bestCorr) {
        bestCorr = corr;
        bestDef = def;
        bestDot = dot;
      }
    }

    if (!bestDef || bestCorr < 0.87) return null;

    // Estimated unit deviation (nominal 648 Hz; reject out-of-range false hits)
    const unitHz = bestDot / bestDef.dotSelf;
    if (unitHz < 380 || unitHz > 980) return null;

    const cfoHz = mean - unitHz * bestDef.mean;
    if (Math.abs(cfoHz) > 3_500) return null;

    return { def: bestDef, corr: bestCorr, cfoHz, unitHz };
  }

  /**
   * Processes decimated complex baseband IQ samples (~48–64 kHz) and returns
   * any complete 132-dibit DMR bursts (sync bursts + Voice B..F follow-up bursts).
   */
  processBasebandIq(
    iq: Float32Array,
    numComplexSamples: number,
    freqHz: number,
  ): DmrRawBurst[] {
    if (numComplexSamples <= 0) return [];

    const out: DmrRawBurst[] = [];
    const taps = this.rrcTaps;
    const nTaps = taps.length;
    const delay = this.rrcDelay;
    const fmGain = this.fmGain;
    const sps = this.sps;

    let pI = this.prevI;
    let pQ = this.prevQ;
    let rPos = this.rrcPos;

    // Scan step (~half a symbol so we never miss a sync peak)
    const scanStep = Math.max(2, Math.round(sps * 0.45));
    const minNeededTrailing = Math.ceil(58 * sps) + 2;
    const syncSpanSamples = Math.ceil(24 * sps) + 2;

    for (let n = 0; n < numComplexSamples; n++) {
      const i = iq[n * 2];
      const q = iq[n * 2 + 1];
      const pwr = i * i + q * q;

      // Track quiet floor slowly
      if (pwr < this.noisePwr) {
        this.noisePwr = 0.99 * this.noisePwr + 0.01 * pwr;
      } else {
        this.noisePwr = 0.9999 * this.noisePwr + 0.0001 * pwr;
      }

      const re = i * pI + q * pQ;
      const im = q * pI - i * pQ;
      pI = i;
      pQ = q;

      let fm = re === 0 && im === 0 ? 0 : Math.atan2(im, re) * fmGain;
      if (fm > 5_500) fm = 5_500;
      else if (fm < -5_500) fm = -5_500;

      // RRC matched filter
      delay[rPos] = fm;
      rPos++;
      if (rPos >= nTaps) rPos = 0;

      let acc = 0;
      let idx = rPos;
      for (let k = 0; k < nTaps; k++) {
        acc += delay[idx] * taps[k];
        idx++;
        if (idx >= nTaps) idx = 0;
      }

      const wIdx = this.totalSamples & this.ringMask;
      this.fmRing[wIdx] = acc;
      this.pwrRing[wIdx] = pwr;
      this.totalSamples++;

      // 1. Scan for DMR sync words (lagging behind head by syncSpanSamples + 1 symbol)
      if (
        this.totalSamples >= Math.ceil(90 * sps) &&
        this.totalSamples - this.lastScanSample >= scanStep
      ) {
        this.lastScanSample = this.totalSamples;
        const candStart = this.totalSamples - syncSpanSamples - Math.ceil(sps);

        // Refractory period: minimum 100 symbols between distinct bursts (slot spacing is 144 symbols)
        if (candStart - this.lastSyncEmitSample >= 100 * sps) {
          const hit = this.correlateSyncAt(candStart);
          if (hit) {
            // Refine peak timing over ±0.7 * sps in 0.25-sample steps for dead-center 4-FSK eye sampling
            let bestStart = candStart;
            let bestHit = hit;
            const searchSpan = Math.ceil(sps * 0.7);
            for (let delta = -searchSpan; delta <= searchSpan; delta += 0.25) {
              const t = candStart + delta;
              if (t + 24 * sps >= this.totalSamples - 2) continue;
              const h2 = this.correlateSyncAt(t);
              if (h2 && h2.corr > bestHit.corr) {
                bestHit = h2;
                bestStart = t;
              }
            }

            if (bestHit.corr >= 0.89) {
              this.lastSyncEmitSample = bestStart;
              this.pendingSyncBursts.push({
                syncStartSample: bestStart,
                syncDef: bestHit.def,
                cfoHz: bestHit.cfoHz,
                unitHz: bestHit.unitHz,
                corr: bestHit.corr,
              });

              // Remove any pending follow-ups that collide with this fresh sync burst
              // (e.g., Terminator with LC arriving right on Burst B..F or next Voice A!)
              this.pendingFollowups = this.pendingFollowups.filter(
                (f) => Math.abs(f.syncStartSample - bestStart) > 40 * sps,
              );

              // On Base Station (continuous TDMA), TS1 and TS2 share one master symbol clock
              // spaced by exactly 144 symbols (30 ms). If a USB sample drop or oscillator drift
              // shifts the frame grid, re-anchor pending BS Voice B..F follow-ups to the live BS sync!
              if (bestHit.def.isBs && bestHit.corr >= 0.93 && this.pendingFollowups.length > 0) {
                const slotSamples = (DMR_FRAME_SYMBOLS / 2) * sps; // 144 symbols
                const frameSamples = DMR_FRAME_SYMBOLS * sps; // 288 symbols
                for (const f of this.pendingFollowups) {
                  if (!f.isBs) continue;
                  const diff = f.syncStartSample - bestStart;
                  if (diff <= 0) continue;
                  const m = Math.round((diff - slotSamples) / frameSamples);
                  if (m < 0) continue;
                  const expected = bestStart + slotSamples + m * frameSamples;
                  const errSyms = Math.abs(f.syncStartSample - expected) / sps;
                  if (errSyms > 0.15 && errSyms < 45) {
                    f.syncStartSample = expected;
                    f.cfoHz = bestHit.cfoHz;
                    f.unitHz = bestHit.unitHz;
                  }
                }
                this.pendingFollowups.sort((a, b) => a.syncStartSample - b.syncStartSample);
              }

              // If this is a Voice Sync (Burst A), schedule Bursts B..F (+1..+5 frames = +288 syms each)
              if (bestHit.def.isVoice) {
                let refPwrSum = 0;
                for (let s = 0; s < 24; s += 2) {
                  refPwrSum += this.sampleRing(this.pwrRing, bestStart + s * sps);
                }
                const refPwr = refPwrSum / 12;

                // For BS voice bursts, decode Voice A's own 0-error CACH slot so B..F stay
                // locked to the same timeslot even if a single follow-up CACH is hit by noise/drop.
                let inheritedSlot = bestHit.def.fixedSlot;
                const voiceABurstStart = bestStart - 54 * sps;
                if (
                  inheritedSlot === null &&
                  bestHit.def.isBs &&
                  this.totalSamples - (voiceABurstStart - 12 * sps) < this.ringSize - 16
                ) {
                  const invUnit = 1 / bestHit.unitHz;
                  const cBits = new Uint8Array(24);
                  for (let ck = 0; ck < 12; ck++) {
                    const fmVal = this.sampleRing(this.fmRing, voiceABurstStart - (12 - ck) * sps);
                    const d = quantizeDibit((fmVal - bestHit.cfoHz) * invUnit);
                    cBits[ck * 2] = (d >>> 1) & 1;
                    cBits[ck * 2 + 1] = d & 1;
                  }
                  const s0 = cBits[0] ^ cBits[4] ^ cBits[8] ^ cBits[14];
                  const s1 = cBits[4] ^ cBits[8] ^ cBits[12] ^ cBits[18];
                  const s2 = cBits[0] ^ cBits[4] ^ cBits[12] ^ cBits[22];
                  if (s0 === 0 && s1 === 0 && s2 === 0) {
                    inheritedSlot = cBits[4] === 0 ? 1 : 2;
                  }
                }

                for (let k = 1; k <= 5; k++) {
                  this.pendingFollowups.push({
                    syncStartSample: bestStart + k * DMR_FRAME_SYMBOLS * sps,
                    burstIndex: k,
                    syncKind: bestHit.def.kind,
                    isBs: bestHit.def.isBs,
                    fixedSlot: inheritedSlot,
                    cfoHz: bestHit.cfoHz,
                    unitHz: bestHit.unitHz,
                    corr: bestHit.corr,
                    refPwr,
                  });
                }
                // Keep chronological order so simultaneous TS1 + TS2 calls never block each other
                this.pendingFollowups.sort((a, b) => a.syncStartSample - b.syncStartSample);
              }
            }
          }
        }
      }

      // 2. Drain ready Sync Bursts once 54 trailing symbols are in the ring buffer
      while (
        this.pendingSyncBursts.length > 0 &&
        this.totalSamples >= this.pendingSyncBursts[0].syncStartSample + 24 * sps + minNeededTrailing
      ) {
        const job = this.pendingSyncBursts.shift()!;
        const burst = this.extractBurst(
          job.syncStartSample,
          job.syncDef.kind,
          job.syncDef.isVoice ? 0 : -1,
          job.syncDef.isBs,
          job.syncDef.fixedSlot,
          job.cfoHz,
          job.unitHz,
          job.corr,
          0,
          freqHz,
        );
        if (burst) out.push(burst);
      }

      // 3. Drain ready Voice B..F Follow-up Bursts
      while (
        this.pendingFollowups.length > 0 &&
        this.totalSamples >= this.pendingFollowups[0].syncStartSample + 24 * sps + minNeededTrailing
      ) {
        const job = this.pendingFollowups.shift()!;
        const burst = this.extractBurst(
          job.syncStartSample,
          job.syncKind,
          job.burstIndex,
          job.isBs,
          job.fixedSlot,
          job.cfoHz,
          job.unitHz,
          job.corr,
          job.refPwr,
          freqHz,
        );
        if (burst) out.push(burst);
      }
    }

    this.prevI = pI;
    this.prevQ = pQ;
    this.rrcPos = rPos;
    return out;
  }

  private extractBurst(
    syncStartSample: number,
    syncKind: DmrSyncKind,
    voiceBurstIndex: number, // -1 for data, 0 for Voice A, 1..5 for Voice B..F
    isBs: boolean,
    fixedSlot: 1 | 2 | null,
    cfoHz: number,
    unitHz: number,
    corr: number,
    refPwr: number,
    freqHz: number,
  ): DmrRawBurst | null {
    const sps = this.sps;
    const burstStart = syncStartSample - 54 * sps;
    // Ensure entire burst (plus optional 12-symbol CACH) is still inside ring history
    if (this.totalSamples - burstStart > this.ringSize - 32) {
      return null;
    }

    // Measure burst RF power; for Voice B..F compare against Voice A carrier power (refPwr)
    // so continuous BS repeaters (where noisePwr rises to carrier level) NEVER drop Voice B..F!
    let pwrSum = 0;
    for (let k = 0; k < DMR_BURST_SYMBOLS; k += 4) {
      pwrSum += this.sampleRing(this.pwrRing, burstStart + k * sps);
    }
    const burstPwr = pwrSum / (DMR_BURST_SYMBOLS / 4);
    const snrDb = 10 * Math.log10((burstPwr + 1e-12) / (this.noisePwr + 1e-12));
    if (voiceBurstIndex > 0 && refPwr > 0 && burstPwr < refPwr * 0.12) {
      return null; // RF carrier dropped >9 dB below Voice A -> transmitter unkeyed
    }

    // Extract 132 dibits (54 left + 24 sync/EMB + 54 right)
    const dibits = new Uint8Array(DMR_BURST_SYMBOLS);
    const invUnit = 1 / unitHz;
    for (let k = 0; k < DMR_BURST_SYMBOLS; k++) {
      const fmVal = this.sampleRing(this.fmRing, burstStart + k * sps);
      dibits[k] = quantizeDibit((fmVal - cfoHz) * invUnit);
    }

    // Optional CACH (12 dibits = 24 bits immediately preceding burst on continuous BS transmissions)
    // Note: fmRing is delayed by the RRC filter group delay (rrcHalf) relative to pwrRing!
    let cachDibits: Uint8Array | null = null;
    if (isBs && this.totalSamples - (burstStart - 12 * sps) < this.ringSize - 16) {
      const rrcHalf = (this.rrcTaps.length - 1) * 0.5;
      let cachPwrSum = 0;
      for (let k = 0; k < 8; k += 2) {
        cachPwrSum += this.sampleRing(this.pwrRing, burstStart - rrcHalf - (11 - k) * sps);
      }
      if (cachPwrSum / 4 >= burstPwr * 0.4) {
        cachDibits = new Uint8Array(12);
        for (let k = 0; k < 12; k++) {
          const fmVal = this.sampleRing(this.fmRing, burstStart - (12 - k) * sps);
          cachDibits[k] = quantizeDibit((fmVal - cfoHz) * invUnit);
        }
      }
    }

    return {
      timestampMs: Date.now(),
      freqHz: Math.round(freqHz + cfoHz),
      cfoHz: Math.round(cfoHz),
      snrDb: Number(Math.max(0, snrDb).toFixed(1)),
      corr: Number(corr.toFixed(3)),
      syncKind,
      voiceBurstIndex,
      fixedSlot,
      dibits,
      cachDibits,
    };
  }
}

/**
 * Modulates one or more 132-dibit DMR bursts into complex baseband 4-FSK IQ
 * (with RRC alpha=0.2 pulse shaping, 30 ms / 60 ms TDMA spacing, and optional CFO/noise)
 * for loopback self-tests and unit tests.
 */
export function modulateDmrBurstsIq(options: {
  bursts: readonly { dibits: Uint8Array; offsetSymbols: number }[];
  sampleRateHz?: number;
  cfoHz?: number;
  snrDb?: number;
}): { iq: Float32Array; sampleRateHz: number } {
  const sampleRateHz = options.sampleRateHz ?? 48_000;
  const cfoHz = options.cfoHz ?? 0;
  const sps = sampleRateHz / DMR_SYMBOL_RATE_HZ;

  let maxSym = 0;
  for (const b of options.bursts) {
    maxSym = Math.max(maxSym, b.offsetSymbols + b.dibits.length + 24);
  }
  const totalSamples = Math.ceil((maxSym + 40) * sps);
  const symImpulse = new Float32Array(totalSamples);
  const activeMask = new Float32Array(totalSamples);

  for (const b of options.bursts) {
    const startIdx = Math.round((b.offsetSymbols + 16) * sps);
    const endIdx = Math.min(totalSamples, Math.round((b.offsetSymbols + 16 + b.dibits.length) * sps));
    for (let i = Math.max(0, startIdx - Math.round(sps)); i < Math.min(totalSamples, endIdx + Math.round(sps)); i++) {
      activeMask[i] = 1;
    }
    for (let k = 0; k < b.dibits.length; k++) {
      const pos = Math.round((b.offsetSymbols + 16 + k) * sps);
      if (pos >= 0 && pos < totalSamples) {
        symImpulse[pos] = DMR_DIBIT_TO_SYM[b.dibits[k] & 3] * DMR_UNIT_DEV_HZ;
      }
    }
  }

  // RRC pulse shaping
  const rrc = designDmrRrc(sps, 0.2, 6);
  const half = (rrc.length - 1) >> 1;
  // Scale impulse filter so symbol peak amplitude equals DMR_UNIT_DEV_HZ * sym
  let rrcPeak = 0;
  for (let i = 0; i < rrc.length; i++) rrcPeak += rrc[i] * rrc[i];
  // Impulse train at sps intervals has DC gain 1/sps, so normalize by sps
  const scale = sps;
  const freqHzArr = new Float32Array(totalSamples);
  for (let n = 0; n < totalSamples; n++) {
    let acc = 0;
    for (let k = 0; k < rrc.length; k++) {
      const idx = n - (k - half);
      if (idx >= 0 && idx < totalSamples) {
        acc += symImpulse[idx] * rrc[k];
      }
    }
    freqHzArr[n] = acc * scale + cfoHz;
  }

  const iq = new Float32Array(totalSamples * 2);
  let phase = 0;
  const twoPiOverFs = (2 * Math.PI) / sampleRateHz;
  const noiseStd =
    options.snrDb !== undefined ? Math.pow(10, -options.snrDb / 20) * 0.5 : 0;

  let seed = 0x12345678;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 0xffffffff) * 2 - 1;
  };

  for (let n = 0; n < totalSamples; n++) {
    phase += twoPiOverFs * freqHzArr[n];
    if (phase > Math.PI) phase -= 2 * Math.PI;
    else if (phase < -Math.PI) phase += 2 * Math.PI;
    const amp = activeMask[n] > 0 ? 0.7 : 0.0;
    iq[n * 2] = amp * Math.cos(phase) + noiseStd * nextRand();
    iq[n * 2 + 1] = amp * Math.sin(phase) + noiseStd * nextRand();
  }

  return { iq, sampleRateHz };
}
