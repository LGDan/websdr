/**
 * Simultaneous POCSAG (512 / 1200 / 2400 bps) + Motorola FLEX (1600 / 3200 / 6400 bps)
 * Baseband FM-FSK Physical Layer Scanner.
 *
 * Operates on 16 kHz channelized complex baseband IQ at ~32 kHz sample rate:
 *  - Quadrature FM discriminator with automatic positive/negative FSK peak midpoint
 *    tracking (handles ±2.5 kHz carrier frequency offset automatically!)
 *  - Parallel POCSAG 512 / 1200 / 2400 bps zero-crossing PLL slicers (normal & inverted)
 *  - Motorola FLEX Sync 1 detector (`0x5555` + Mode A + `0xA6C6`) + FIW + Sync 2 +
 *    2-FSK / 4-FSK multi-phase block capture (up to 11 blocks per frame)
 */

import type { PagerRawEvent } from '../types';
import {
  decodeFlexFiw,
  FLEX_MODE_SPECS,
  FLEX_SYNC_B,
  type FlexFiwInfo,
  type FlexModeSpec,
} from './flexDecoder';
import { POCSAG_SYNC_WORD } from './pocsagDecoder';

function hamming16(a: number, b: number): number {
  let x = (a ^ b) & 0xffff;
  let c = 0;
  while (x) {
    x &= x - 1;
    c++;
  }
  return c;
}

function hamming32(a: number, b: number): number {
  let x = (a ^ b) >>> 0;
  let c = 0;
  while (x) {
    x &= x - 1;
    c++;
  }
  return c;
}

class MovingAverage {
  private buf: Float32Array;
  private pos = 0;
  private sum = 0;

  constructor(len: number) {
    this.buf = new Float32Array(Math.max(1, len));
  }

  reset(): void {
    this.buf.fill(0);
    this.pos = 0;
    this.sum = 0;
  }

  push(x: number): number {
    this.sum -= this.buf[this.pos];
    this.buf[this.pos] = x;
    this.sum += x;
    this.pos++;
    if (this.pos >= this.buf.length) this.pos = 0;
    return this.sum / this.buf.length;
  }
}

class PocsagBaudTracker {
  readonly baud: 512 | 1200 | 2400;
  private sps = 26.67;
  private ma: MovingAverage;
  private phase = 0;
  private prevSign = 0;
  private regNorm = 0;
  private regInv = 0;

  private synced = false;
  private inverted = false;
  private bitCount = 0;
  private curWord = 0;
  private batchWords = new Uint32Array(16);
  private wordIdx = 0;
  private expectingSync = false;
  private batches: Uint32Array[] = [];
  private batchStartSnr = 0;
  private batchCfoHz = 0;

  constructor(baud: 512 | 1200 | 2400, sampleRateHz: number) {
    this.baud = baud;
    this.ma = new MovingAverage(Math.max(2, Math.round((sampleRateHz / baud) * 0.65)));
    this.configure(sampleRateHz);
  }

  configure(sampleRateHz: number): void {
    this.sps = sampleRateHz / this.baud;
    this.ma = new MovingAverage(Math.max(2, Math.round(this.sps * 0.65)));
    this.reset();
  }

  reset(): void {
    this.ma.reset();
    this.phase = 0;
    this.prevSign = 0;
    this.regNorm = 0;
    this.regInv = 0;
    this.synced = false;
    this.inverted = false;
    this.bitCount = 0;
    this.curWord = 0;
    this.wordIdx = 0;
    this.expectingSync = false;
    this.batches = [];
  }

  processSample(
    fmCentered: number,
    snrDb: number,
    cfoHz: number,
    freqHz: number,
    out: PagerRawEvent[],
  ): void {
    const f = this.ma.push(fmCentered);
    const sign = f >= 0 ? 1 : -1;

    // Gentle zero-crossing PLL nudges phase toward symbol edge (0.0)
    if (sign !== this.prevSign && this.prevSign !== 0) {
      if (this.phase < 0.5) {
        this.phase -= this.phase * 0.22;
      } else {
        this.phase += (1.0 - this.phase) * 0.22;
      }
    }
    this.prevSign = sign;

    const prevPhase = this.phase;
    this.phase += 1.0 / this.sps;

    // Sample right at the center of the bit (phase crosses 0.5)
    if (prevPhase < 0.5 && this.phase >= 0.5) {
      this.pushBit(f >= 0 ? 1 : 0, snrDb, cfoHz, freqHz, out);
    }
    if (this.phase >= 1.0) {
      this.phase -= 1.0;
    }
  }

  private pushBit(
    bit: number,
    snrDb: number,
    cfoHz: number,
    freqHz: number,
    out: PagerRawEvent[],
  ): void {
    if (!this.synced) {
      this.regNorm = ((this.regNorm << 1) | bit) >>> 0;
      this.regInv = ((this.regInv << 1) | (bit ^ 1)) >>> 0;

      if (hamming32(this.regNorm, POCSAG_SYNC_WORD) <= 1) {
        this.synced = true;
        this.inverted = false;
        this.startCapture(snrDb, cfoHz);
      } else if (hamming32(this.regInv, POCSAG_SYNC_WORD) <= 1) {
        this.synced = true;
        this.inverted = true;
        this.startCapture(snrDb, cfoHz);
      }
      return;
    }

    const b = this.inverted ? bit ^ 1 : bit;
    this.curWord = ((this.curWord << 1) | b) >>> 0;
    this.bitCount++;
    if (this.bitCount < 32) return;
    this.bitCount = 0;

    if (this.expectingSync) {
      if (hamming32(this.curWord, POCSAG_SYNC_WORD) <= 2 && this.batches.length < 32) {
        this.expectingSync = false;
        this.wordIdx = 0;
      } else {
        // End of POCSAG transmission
        this.flushBatches(freqHz, out);
        this.synced = false;
        this.regNorm = 0;
        this.regInv = 0;
      }
      return;
    }

    this.batchWords[this.wordIdx++] = this.curWord;
    if (this.wordIdx >= 16) {
      this.batches.push(new Uint32Array(this.batchWords));
      this.wordIdx = 0;
      this.expectingSync = true;
    }
  }

  private startCapture(snrDb: number, cfoHz: number): void {
    this.bitCount = 0;
    this.curWord = 0;
    this.wordIdx = 0;
    this.expectingSync = false;
    this.batches = [];
    this.batchStartSnr = snrDb;
    this.batchCfoHz = cfoHz;
  }

  private flushBatches(freqHz: number, out: PagerRawEvent[]): void {
    if (this.batches.length === 0) return;
    out.push({
      kind: 'pocsag',
      timestampMs: Date.now(),
      freqHz: Math.round(freqHz + this.batchCfoHz),
      cfoHz: Math.round(this.batchCfoHz),
      snrDb: Number(Math.max(0, this.batchStartSnr).toFixed(1)),
      baud: this.baud,
      batches: this.batches,
    });
    this.batches = [];
  }
}

class FlexPhyTracker {
  private sampleRateHz = 32_000;
  private sps1600 = 20;
  private ma1600: MovingAverage;
  private maData: MovingAverage;
  private phase = 0;
  private prevSign = 0;

  // 64-bit shift history for Sync 1 (~B=0x5939 + BS2=0x5555 + A + B=0xA6C6) in both polarities
  private wBnNorm = 0;
  private wPrevNorm = 0;
  private wANorm = 0;
  private wBNorm = 0;
  private wBnInv = 0;
  private wPrevInv = 0;
  private wAInv = 0;
  private wBInv = 0;

  private state: 'sync' | 'fiw' | 'sync2' | 'blocks' = 'sync';
  private inverted = false;
  private activeMode: FlexModeSpec = FLEX_MODE_SPECS[0];
  private activeFiw: FlexFiwInfo | null = null;
  private lockedCfoHz = 0;
  private lockedDevHz = 3200;
  private lockedSnrDb = 0;

  private fiwWord = 0;
  private fiwBits = 0;
  private sync2RemainingSamples = 0;
  private dataSps = 20;
  private dataPhase = 0;
  private dataPrevSign = 0;
  private phaseBuffers: Uint8Array[] = [];
  private phaseBitPos = 0;
  private totalDataSymsTarget = 0;
  private dataSymsCollected = 0;
  private lowPwrStreak = 0;

  constructor(sampleRateHz: number) {
    this.ma1600 = new MovingAverage(12);
    this.maData = new MovingAverage(12);
    this.configure(sampleRateHz);
  }

  configure(sampleRateHz: number): void {
    this.sampleRateHz = sampleRateHz;
    this.sps1600 = sampleRateHz / 1600;
    this.ma1600 = new MovingAverage(Math.max(2, Math.round(this.sps1600 * 0.6)));
    this.maData = new MovingAverage(Math.max(2, Math.round(this.sps1600 * 0.6)));
    this.reset();
  }

  reset(): void {
    this.ma1600.reset();
    this.maData.reset();
    this.phase = 0;
    this.prevSign = 0;
    this.wBnNorm = 0;
    this.wPrevNorm = 0;
    this.wANorm = 0;
    this.wBNorm = 0;
    this.wBnInv = 0;
    this.wPrevInv = 0;
    this.wAInv = 0;
    this.wBInv = 0;
    this.state = 'sync';
    this.activeFiw = null;
    this.phaseBuffers = [];
    this.lowPwrStreak = 0;
  }

  private pushSyncWordBit(bit: number): void {
    const pushInto = (
      bn: number,
      prev: number,
      a: number,
      b: number,
      bitVal: number,
    ): [number, number, number, number] => {
      const carryB = (b >>> 15) & 1;
      const carryA = (a >>> 15) & 1;
      const carryP = (prev >>> 15) & 1;
      return [
        ((bn << 1) | carryP) & 0xffff,
        ((prev << 1) | carryA) & 0xffff,
        ((a << 1) | carryB) & 0xffff,
        ((b << 1) | bitVal) & 0xffff,
      ];
    };
    [this.wBnNorm, this.wPrevNorm, this.wANorm, this.wBNorm] = pushInto(
      this.wBnNorm,
      this.wPrevNorm,
      this.wANorm,
      this.wBNorm,
      bit,
    );
    [this.wBnInv, this.wPrevInv, this.wAInv, this.wBInv] = pushInto(
      this.wBnInv,
      this.wPrevInv,
      this.wAInv,
      this.wBInv,
      bit ^ 1,
    );
  }

  private matchSync1(
    wBn: number,
    wPrev: number,
    wA: number,
    wB: number,
  ): FlexModeSpec | null {
    if (hamming16(wB, FLEX_SYNC_B) > 1) return null;
    if (hamming16(wBn, 0x5939) > 2) return null;
    if (hamming16(wPrev, 0x5555) > 2) return null;
    for (let i = 0; i < FLEX_MODE_SPECS.length; i++) {
      if (hamming16(wA, FLEX_MODE_SPECS[i].codeA) <= 1) {
        return FLEX_MODE_SPECS[i];
      }
    }
    return null;
  }

  processSample(
    fmRaw: number,
    cfoHz: number,
    devHz: number,
    snrDb: number,
    freqHz: number,
    out: PagerRawEvent[],
  ): void {
    if (this.state === 'sync' || this.state === 'fiw') {
      const f = this.ma1600.push(fmRaw - cfoHz);
      const sign = f >= 0 ? 1 : -1;
      if (sign !== this.prevSign && this.prevSign !== 0) {
        if (this.phase < 0.5) this.phase -= this.phase * 0.22;
        else this.phase += (1.0 - this.phase) * 0.22;
      }
      this.prevSign = sign;

      const prevPhase = this.phase;
      this.phase += 1.0 / this.sps1600;
      if (prevPhase < 0.5 && this.phase >= 0.5) {
        const bit = f >= 0 ? 1 : 0;
        if (this.state === 'sync') {
          this.pushSyncWordBit(bit);
          const mNorm = this.matchSync1(this.wBnNorm, this.wPrevNorm, this.wANorm, this.wBNorm);
          const mInv = mNorm
            ? null
            : this.matchSync1(this.wBnInv, this.wPrevInv, this.wAInv, this.wBInv);
          const matched = mNorm ?? mInv;
          if (matched) {
            this.inverted = mInv !== null;
            this.activeMode = matched;
            this.lockedCfoHz = cfoHz;
            this.lockedDevHz = Math.max(1_800, Math.min(5_500, devHz));
            this.lockedSnrDb = snrDb;
            this.fiwWord = 0;
            this.fiwBits = 0;
            this.state = 'fiw';
          }
        } else {
          // Reading 32-bit FIW immediately following 0xA6C6
          const b = this.inverted ? bit ^ 1 : bit;
          this.fiwWord = ((this.fiwWord << 1) | b) >>> 0;
          this.fiwBits++;
          if (this.fiwBits >= 32) {
            const fiw = decodeFlexFiw(this.fiwWord);
            if (!fiw.valid) {
              this.state = 'sync';
            } else {
              this.activeFiw = fiw;
              // At FIW bit #31 sampling instant, `this.phase` is ~0.5 inside FIW bit #31,
              // so `(1 - this.phase) * sps1600` samples remain in FIW bit #31 before Sync 2 (25 ms) starts.
              // Also compensate for the group-delay difference between ma1600 and maData!
              this.dataSps = this.sampleRateHz / this.activeMode.symbolRate;
              const ma1600Win = Math.max(2, Math.round(this.sps1600 * 0.6));
              const maDataWin = Math.max(2, Math.round(this.dataSps * 0.6));
              const groupDelayDiff = 0.5 * (ma1600Win - maDataWin);
              const remFiwSamples = Math.max(0, 1.0 - this.phase) * this.sps1600;
              this.sync2RemainingSamples = Math.max(
                1,
                Math.round(remFiwSamples + this.sampleRateHz * 0.025 - groupDelayDiff),
              );
              this.maData = new MovingAverage(maDataWin);
              this.dataPhase = 0;
              this.dataPrevSign = 0;
              this.phaseBuffers = Array.from(
                { length: this.activeMode.phases },
                () => new Uint8Array(11 * 256),
              );
              this.phaseBitPos = 0;
              // Total data symbols across 11 blocks:
              //  1600/2-FSK: 11 * 256 = 2816 syms (1.76 s)
              //  1600/4-FSK: 11 * 256 = 2816 syms (2 bits/sym -> 2 phases)
              //  3200/2-FSK: 11 * 512 = 5632 syms (alternating Phase A/B)
              //  3200/4-FSK & 6400/4-FSK: 11 * 512 = 5632 syms (2 bits/sym alternating A+B / C+D)
              this.totalDataSymsTarget =
                this.activeMode.symbolRate === 1600 ? 11 * 256 : 11 * 512;
              this.dataSymsCollected = 0;
              this.lowPwrStreak = 0;
              this.state = 'sync2';
            }
          }
        }
      }
      if (this.phase >= 1.0) this.phase -= 1.0;
      return;
    }

    if (this.state === 'sync2') {
      this.maData.push(fmRaw - this.lockedCfoHz);
      this.sync2RemainingSamples--;
      if (this.sync2RemainingSamples <= 0) {
        this.state = 'blocks';
      }
      return;
    }

    // state === 'blocks': capture data symbols until 11 blocks complete or transmitter drops carrier
    const f = this.maData.push(fmRaw - this.lockedCfoHz);
    if (snrDb < 2.5) {
      this.lowPwrStreak++;
      if (this.lowPwrStreak >= Math.round(this.sampleRateHz * 0.04)) {
        // Carrier dropped early (typical for idle FLEX sync beacons!)
        this.emitFlexFrame(freqHz, out);
        return;
      }
    } else {
      this.lowPwrStreak = 0;
    }

    const sign = f >= 0 ? 1 : -1;
    if (sign !== this.dataPrevSign && this.dataPrevSign !== 0) {
      if (this.dataPhase < 0.5) this.dataPhase -= this.dataPhase * 0.15;
      else this.dataPhase += (1.0 - this.dataPhase) * 0.15;
    }
    this.dataPrevSign = sign;

    const prevPhase = this.dataPhase;
    this.dataPhase += 1.0 / this.dataSps;
    if (prevPhase < 0.5 && this.dataPhase >= 0.5) {
      const signedF = this.inverted ? -f : f;
      this.recordDataSymbol(signedF);
      this.dataSymsCollected++;
      if (this.dataSymsCollected >= this.totalDataSymsTarget) {
        this.emitFlexFrame(freqHz, out);
        return;
      }
    }
    if (this.dataPhase >= 1.0) this.dataPhase -= 1.0;
  }

  private recordDataSymbol(signedF: number): void {
    const m = this.activeMode;
    if (m.levels === 2) {
      const bit = signedF >= 0 ? 1 : 0;
      if (m.phases === 1) {
        if (this.phaseBitPos < 2816) {
          this.phaseBuffers[0][this.phaseBitPos++] = bit;
        }
      } else {
        // 3200/2-FSK: alternating Phase A, Phase B
        const phaseIdx = this.dataSymsCollected & 1;
        const pos = this.dataSymsCollected >>> 1;
        if (pos < 2816) this.phaseBuffers[phaseIdx][pos] = bit;
      }
    } else {
      // 4-FSK Gray mapping: +3 -> (1,0), +1 -> (1,1), -1 -> (0,1), -3 -> (0,0)
      const thresh = this.lockedDevHz * 0.62;
      let b0: number;
      let b1: number;
      if (signedF >= thresh) {
        b0 = 1;
        b1 = 0;
      } else if (signedF >= 0) {
        b0 = 1;
        b1 = 1;
      } else if (signedF >= -thresh) {
        b0 = 0;
        b1 = 1;
      } else {
        b0 = 0;
        b1 = 0;
      }

      if (m.phases === 2) {
        if (this.phaseBitPos < 2816) {
          this.phaseBuffers[0][this.phaseBitPos] = b0;
          this.phaseBuffers[1][this.phaseBitPos] = b1;
          this.phaseBitPos++;
        }
      } else {
        // 4 phases: even sym -> Phase A & B, odd sym -> Phase C & D
        const pair = (this.dataSymsCollected & 1) * 2;
        const pos = this.dataSymsCollected >>> 1;
        if (pos < 2816) {
          this.phaseBuffers[pair][pos] = b0;
          this.phaseBuffers[pair + 1][pos] = b1;
        }
      }
    }
  }

  private emitFlexFrame(freqHz: number, out: PagerRawEvent[]): void {
    if (this.activeFiw) {
      const completeBits =
        this.activeMode.symbolRate === 1600
          ? this.dataSymsCollected
          : this.dataSymsCollected >>> 1;
      const trimmedPhases = this.phaseBuffers.map((buf) =>
        buf.slice(0, Math.min(buf.length, completeBits)),
      );
      out.push({
        kind: 'flex',
        timestampMs: Date.now(),
        freqHz: Math.round(freqHz + this.lockedCfoHz),
        cfoHz: Math.round(this.lockedCfoHz),
        snrDb: Number(Math.max(0, this.lockedSnrDb).toFixed(1)),
        mode: this.activeMode.name,
        fiw: this.activeFiw,
        phaseBits: trimmedPhases,
      });
    }
    this.state = 'sync';
    this.activeFiw = null;
    this.wBnNorm = 0;
    this.wPrevNorm = 0;
    this.wANorm = 0;
    this.wBNorm = 0;
    this.wBnInv = 0;
    this.wPrevInv = 0;
    this.wAInv = 0;
    this.wBInv = 0;
  }
}

export class PagerPhyScanner {
  private sampleRateHz = 32_000;
  private fmGain = 1;
  private prevI = 1;
  private prevQ = 0;
  private pocsagEnabled = true;
  private flexEnabled = true;

  // Power & filtered FSK peak midpoint trackers
  private noisePwr = 1e-5;
  private sigPwr = 1e-5;
  private fmTrackerMa = new MovingAverage(10);
  private hiPeak = 0;
  private loPeak = 0;
  private carrierActive = false;

  private pocsag512: PocsagBaudTracker;
  private pocsag1200: PocsagBaudTracker;
  private pocsag2400: PocsagBaudTracker;
  private flexTracker: FlexPhyTracker;

  constructor(sampleRateHz = 32_000) {
    this.pocsag512 = new PocsagBaudTracker(512, sampleRateHz);
    this.pocsag1200 = new PocsagBaudTracker(1200, sampleRateHz);
    this.pocsag2400 = new PocsagBaudTracker(2400, sampleRateHz);
    this.flexTracker = new FlexPhyTracker(sampleRateHz);
    this.configure(sampleRateHz, true, true);
  }

  configure(sampleRateHz: number, pocsagEnabled: boolean, flexEnabled: boolean): void {
    const rateChanged = Math.abs(sampleRateHz - this.sampleRateHz) > 1;
    this.pocsagEnabled = pocsagEnabled;
    this.flexEnabled = flexEnabled;
    if (rateChanged) {
      this.sampleRateHz = Math.max(16_000, sampleRateHz);
      this.fmGain = this.sampleRateHz / (2 * Math.PI);
      this.pocsag512.configure(this.sampleRateHz);
      this.pocsag1200.configure(this.sampleRateHz);
      this.pocsag2400.configure(this.sampleRateHz);
      this.flexTracker.configure(this.sampleRateHz);
      this.reset();
    } else {
      this.fmGain = this.sampleRateHz / (2 * Math.PI);
    }
  }

  reset(): void {
    this.prevI = 1;
    this.prevQ = 0;
    this.noisePwr = 1e-5;
    this.sigPwr = 1e-5;
    this.fmTrackerMa.reset();
    this.hiPeak = 0;
    this.loPeak = 0;
    this.carrierActive = false;
    this.pocsag512.reset();
    this.pocsag1200.reset();
    this.pocsag2400.reset();
    this.flexTracker.reset();
  }

  processBasebandIq(
    iq: Float32Array,
    numComplexSamples: number,
    freqHz: number,
  ): PagerRawEvent[] {
    if (numComplexSamples <= 0 || (!this.pocsagEnabled && !this.flexEnabled)) return [];

    const out: PagerRawEvent[] = [];
    const fmGain = this.fmGain;
    let pI = this.prevI;
    let pQ = this.prevQ;

    for (let n = 0; n < numComplexSamples; n++) {
      const i = iq[n * 2];
      const q = iq[n * 2 + 1];
      const pwr = i * i + q * q;

      this.sigPwr = 0.96 * this.sigPwr + 0.04 * pwr;
      // Track average noise floor using smoothed sigPwr (never let strong bursts pull noise floor up!)
      if (this.sigPwr < this.noisePwr) {
        this.noisePwr = 0.985 * this.noisePwr + 0.015 * this.sigPwr;
      } else if (this.sigPwr < this.noisePwr * 2.5) {
        this.noisePwr = 0.9995 * this.noisePwr + 0.0005 * this.sigPwr;
      }
      const snrDb = 10 * Math.log10((this.sigPwr + 1e-12) / (this.noisePwr + 1e-12));

      const re = i * pI + q * pQ;
      const im = q * pI - i * pQ;
      pI = i;
      pQ = q;

      let fm = re === 0 && im === 0 ? 0 : Math.atan2(im, re) * fmGain;
      if (fm > 9_000) fm = 9_000;
      else if (fm < -9_000) fm = -9_000;

      // Track FSK positive/negative envelope peaks on smoothed FM to cancel CFO cleanly
      const fmSmooth = this.fmTrackerMa.push(fm);
      if (snrDb > 6.0) {
        if (!this.carrierActive) {
          this.carrierActive = true;
          this.hiPeak = fmSmooth;
          this.loPeak = fmSmooth;
        } else {
          if (fmSmooth > this.hiPeak) this.hiPeak = 0.75 * this.hiPeak + 0.25 * fmSmooth;
          else this.hiPeak = 0.996 * this.hiPeak + 0.004 * fmSmooth;
          if (fmSmooth < this.loPeak) this.loPeak = 0.75 * this.loPeak + 0.25 * fmSmooth;
          else this.loPeak = 0.996 * this.loPeak + 0.004 * fmSmooth;
        }
      } else if (snrDb < 3.0) {
        this.carrierActive = false;
      }

      const cfoHz = 0.5 * (this.hiPeak + this.loPeak);
      const devHz = Math.max(1_500, 0.5 * (this.hiPeak - this.loPeak));
      const fmCentered = fm - cfoHz;

      if (this.pocsagEnabled) {
        this.pocsag512.processSample(fmCentered, snrDb, cfoHz, freqHz, out);
        this.pocsag1200.processSample(fmCentered, snrDb, cfoHz, freqHz, out);
        this.pocsag2400.processSample(fmCentered, snrDb, cfoHz, freqHz, out);
      }

      if (this.flexEnabled) {
        this.flexTracker.processSample(fm, cfoHz, devHz, snrDb, freqHz, out);
      }
    }

    this.prevI = pI;
    this.prevQ = pQ;
    return out;
  }
}

/**
 * Modulates a 2-FSK bitstream (POCSAG or FLEX 1600/2-FSK) into complex baseband IQ
 * for loopback self-tests and unit tests.
 */
export function modulatePager2FskIq(options: {
  bits: Uint8Array;
  baud: number;
  deviationHz: number;
  sampleRateHz?: number;
  cfoHz?: number;
  snrDb?: number;
  inverted?: boolean;
}): { iq: Float32Array; sampleRateHz: number } {
  const sampleRateHz = options.sampleRateHz ?? 32_000;
  const cfoHz = options.cfoHz ?? 0;
  const sps = sampleRateHz / options.baud;
  const leadSamples = Math.round(sampleRateHz * 0.06);
  const trailSamples = Math.round(sampleRateHz * 0.08);
  const dataSamples = Math.ceil(options.bits.length * sps);
  const totalSamples = leadSamples + dataSamples + trailSamples;

  const iq = new Float32Array(totalSamples * 2);
  let phase = 0;
  const twoPiOverFs = (2 * Math.PI) / sampleRateHz;
  const noiseStd =
    options.snrDb !== undefined ? Math.pow(10, -options.snrDb / 20) * 0.45 : 0;

  let seed = 0x51a7f319;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 0xffffffff) * 2 - 1;
  };

  for (let n = 0; n < totalSamples; n++) {
    if (n < leadSamples || n >= leadSamples + dataSamples) {
      iq[n * 2] = noiseStd * nextRand();
      iq[n * 2 + 1] = noiseStd * nextRand();
      continue;
    }
    const bitIdx = Math.min(options.bits.length - 1, Math.floor((n - leadSamples) / sps));
    const rawBit = options.bits[bitIdx] & 1;
    const bit = options.inverted ? rawBit ^ 1 : rawBit;
    const freq = (bit === 1 ? options.deviationHz : -options.deviationHz) + cfoHz;
    phase += twoPiOverFs * freq;
    if (phase > Math.PI) phase -= 2 * Math.PI;
    else if (phase < -Math.PI) phase += 2 * Math.PI;
    iq[n * 2] = 0.7 * Math.cos(phase) + noiseStd * nextRand();
    iq[n * 2 + 1] = 0.7 * Math.sin(phase) + noiseStd * nextRand();
  }

  return { iq, sampleRateHz };
}
