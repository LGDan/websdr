/**
 * APRS / AX.25 1200 bps Bell 202 AFSK Physical Layer Demodulator & Modulator.
 *
 * Signal chain:
 *   1. Complex baseband IQ (~32 kHz from 12.5 kHz NFM ChannelDecimator)
 *   2. Quadrature FM discriminator + slow DC blocker (CFO-tolerant up to ±3 kHz)
 *   3. 1200 Hz (Mark) / 2200 Hz (Space) quadrature matched filter bank
 *   4. Three parallel twist-compensated slicers (-3 dB, 0 dB, +3 dB de-emphasis compensation)
 *      each with its own transition-edge DPLL, NRZI decoder, HDLC 0x7E deframer, bit-destuffer,
 *      and AX.25 CRC-16-CCITT (0x8408 reflected) verifier.
 *   5. Cross-slicer frame deduplication so every packet is emitted once cleanly.
 */

import type { AprsRawFrame } from '../types';

export const APRS_BAUD = 1200;
export const APRS_MARK_HZ = 1200;
export const APRS_SPACE_HZ = 2200;

/** AX.25 / HDLC CRC-16-CCITT (reflected 0x8408, init 0xFFFF, final XOR 0xFFFF). */
export function computeAx25Crc16(bytes: Uint8Array, len = bytes.length): number {
  let crc = 0xffff;
  for (let i = 0; i < len; i++) {
    crc ^= bytes[i];
    for (let b = 0; b < 8; b++) {
      crc = crc & 1 ? (crc >>> 1) ^ 0x8408 : crc >>> 1;
    }
  }
  return (~crc) & 0xffff;
}

class Bell202SlicerChannel {
  private readonly spaceWeight: number;
  private pllPhase = 0; // Normalized symbol phase in [0, 1); sample at wrap >= 1
  private prevSoftSign = 1;
  private prevTone = 1;
  private onesCount = 0;
  private inFrame = false;
  private curByte = 0;
  private curBits = 0;
  private frameBytes: number[] = [];

  constructor(spaceWeight: number) {
    this.spaceWeight = spaceWeight;
  }

  public reset(): void {
    this.pllPhase = 0;
    this.prevSoftSign = 1;
    this.prevTone = 1;
    this.onesCount = 0;
    this.inFrame = false;
    this.curByte = 0;
    this.curBits = 0;
    this.frameBytes.length = 0;
  }

  /** Feeds one baseband audio sample's (e1200, e2200) matched-filter magnitudes. */
  public pushSample(e12: number, e22: number, invSpb: number, outFrames: Uint8Array[]): void {
    const soft = e12 - e22 * this.spaceWeight;
    const sign = soft >= 0 ? 1 : 0;

    // On tone transition, nudge PLL phase toward 0.5 (so sampling at 1.0 hits the bit center!)
    if (sign !== this.prevSoftSign) {
      this.prevSoftSign = sign;
      // Ideal transition occurs at pllPhase === 0.5 (halfway between symbol centers)
      const err = 0.5 - this.pllPhase;
      const gain = this.inFrame ? 0.22 : 0.38;
      this.pllPhase += err * gain;
    }

    this.pllPhase += invSpb;
    if (this.pllPhase >= 1.0) {
      this.pllPhase -= 1.0;
      // NRZI decode: same tone as previous bit = '1', tone transition = '0'
      const bit = sign === this.prevTone ? 1 : 0;
      this.prevTone = sign;
      this.pushBit(bit, outFrames);
    }
  }

  private pushBit(bit: number, outFrames: Uint8Array[]): void {
    if (bit === 1) {
      this.onesCount++;
      if (this.onesCount >= 7) {
        // Abort / idle line
        this.inFrame = false;
        this.frameBytes.length = 0;
        this.curByte = 0;
        this.curBits = 0;
        return;
      }
    } else {
      if (this.onesCount === 6) {
        // 0x7E HDLC Flag (preceding 0 + six 1s put 7 bits in curByte right before this closing 0)
        if (this.inFrame && this.frameBytes.length >= 16 && this.curBits === 7) {
          const raw = Uint8Array.from(this.frameBytes);
          const bodyLen = raw.length - 2;
          const expected = computeAx25Crc16(raw, bodyLen);
          const rx = raw[bodyLen] | (raw[bodyLen + 1] << 8);
          if (expected === rx) {
            outFrames.push(raw.subarray(0, bodyLen));
          }
        }
        this.inFrame = true;
        this.frameBytes.length = 0;
        this.curByte = 0;
        this.curBits = 0;
        this.onesCount = 0;
        return;
      }
      if (this.onesCount === 5) {
        // Stuffed zero -> discard
        this.onesCount = 0;
        return;
      }
      this.onesCount = 0;
    }

    if (this.inFrame) {
      this.curByte |= bit << this.curBits;
      this.curBits++;
      if (this.curBits === 8) {
        if (this.frameBytes.length < 340) {
          this.frameBytes.push(this.curByte);
        } else {
          // Runaway frame -> reset
          this.inFrame = false;
          this.frameBytes.length = 0;
        }
        this.curByte = 0;
        this.curBits = 0;
      }
    }
  }
}

/**
 * Streaming APRS 1200 bps Bell 202 AFSK demodulator operating on complex baseband IQ (~32 kHz).
 */
export class AprsPhyScanner {
  private sampleRateHz = 32_000;
  private invSpb = APRS_BAUD / 32_000;
  private winLen = 27;
  private cos12 = new Float32Array(0);
  private sin12 = new Float32Array(0);
  private cos22 = new Float32Array(0);
  private sin22 = new Float32Array(0);

  // FM discriminator state
  private prevI = 1;
  private prevQ = 0;
  private dcEst = 0;
  private sigPwr = 1e-5;
  private noisePwr = 1e-5;

  // Sliding audio window for O(winLen) matched filter
  private audioRing = new Float32Array(0);
  private audioPos = 0;

  // 3 parallel twist-compensated slicers (handles FM pre-emphasis / de-emphasis tilt!)
  private readonly slicers = [
    new Bell202SlicerChannel(1.0), // Flat
    new Bell202SlicerChannel(0.72), // Pre-emphasized (2200 Hz boosted)
    new Bell202SlicerChannel(1.38), // De-emphasized (2200 Hz attenuated)
  ];

  // Short-window deduplicator across the 3 parallel slicers
  private recentHashes: Array<{ hash: number; len: number; ts: number }> = [];

  constructor(sampleRateHz = 32_000) {
    this.configure(sampleRateHz);
  }

  public configure(sampleRateHz: number): void {
    const safeRate = Math.max(12_000, sampleRateHz);
    if (this.cos12.length > 0 && Math.abs(safeRate - this.sampleRateHz) < 1) return;
    this.sampleRateHz = safeRate;
    this.invSpb = APRS_BAUD / safeRate;
    this.winLen = Math.max(8, Math.round(safeRate / APRS_BAUD));
    this.cos12 = new Float32Array(this.winLen);
    this.sin12 = new Float32Array(this.winLen);
    this.cos22 = new Float32Array(this.winLen);
    this.sin22 = new Float32Array(this.winLen);
    // Hann-tapered matched filter reduces out-of-band FM noise and inter-tone leakage
    for (let k = 0; k < this.winLen; k++) {
      const t = k / safeRate;
      const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * k) / Math.max(1, this.winLen - 1));
      this.cos12[k] = Math.cos(2 * Math.PI * APRS_MARK_HZ * t) * w;
      this.sin12[k] = Math.sin(2 * Math.PI * APRS_MARK_HZ * t) * w;
      this.cos22[k] = Math.cos(2 * Math.PI * APRS_SPACE_HZ * t) * w;
      this.sin22[k] = Math.sin(2 * Math.PI * APRS_SPACE_HZ * t) * w;
    }
    this.audioRing = new Float32Array(this.winLen);
    this.reset();
  }

  public reset(): void {
    this.prevI = 1;
    this.prevQ = 0;
    this.dcEst = 0;
    this.sigPwr = 1e-5;
    this.noisePwr = 1e-5;
    this.audioRing.fill(0);
    this.audioPos = 0;
    this.recentHashes.length = 0;
    for (const s of this.slicers) s.reset();
  }

  private hashBytes(bytes: Uint8Array): number {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < bytes.length; i++) {
      h ^= bytes[i];
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h;
  }

  public processBasebandIq(
    iq: Float32Array,
    nComplex: number,
    freqHz: number,
    timestampMs = Date.now(),
  ): AprsRawFrame[] {
    if (nComplex <= 0) return [];
    const rawDecoded: Uint8Array[] = [];
    const ring = this.audioRing;
    const wLen = this.winLen;
    const c12 = this.cos12;
    const s12 = this.sin12;
    const c22 = this.cos22;
    const s22 = this.sin22;
    const invSpb = this.invSpb;

    let pI = this.prevI;
    let pQ = this.prevQ;
    let dc = this.dcEst;
    let pos = this.audioPos;
    let peakPwr = this.sigPwr;

    for (let i = 0; i < nComplex; i++) {
      const ci = iq[i * 2];
      const cq = iq[i * 2 + 1];
      const pwr = ci * ci + cq * cq;
      if (pwr > peakPwr) peakPwr = peakPwr * 0.85 + pwr * 0.15;
      else peakPwr = peakPwr * 0.998 + pwr * 0.002;
      if (pwr < this.noisePwr) {
        this.noisePwr = this.noisePwr * 0.96 + pwr * 0.04;
      } else if (pwr < this.noisePwr * 3) {
        this.noisePwr = this.noisePwr * 0.998 + pwr * 0.002;
      } else {
        this.noisePwr = this.noisePwr * 0.99995 + pwr * 0.00005;
      }
      if (this.noisePwr < 1e-11) this.noisePwr = 1e-11;

      const re = ci * pI + cq * pQ;
      const im = cq * pI - ci * pQ;
      const fm = Math.atan2(im, re);
      dc = dc * 0.998 + fm * 0.002;
      ring[pos] = fm - dc;
      pI = ci;
      pQ = cq;

      // Compute 1200 Hz & 2200 Hz quadrature matched filter outputs over sliding ring
      let r12 = 0;
      let i12 = 0;
      let r22 = 0;
      let i22 = 0;
      let idx = pos + 1;
      if (idx >= wLen) idx = 0;
      for (let k = 0; k < wLen; k++) {
        const v = ring[idx];
        r12 += v * c12[k];
        i12 += v * s12[k];
        r22 += v * c22[k];
        i22 += v * s22[k];
        idx++;
        if (idx >= wLen) idx = 0;
      }
      const e12 = Math.hypot(r12, i12);
      const e22 = Math.hypot(r22, i22);

      for (let s = 0; s < this.slicers.length; s++) {
        this.slicers[s].pushSample(e12, e22, invSpb, rawDecoded);
      }

      pos++;
      if (pos >= wLen) pos = 0;
    }

    this.prevI = pI;
    this.prevQ = pQ;
    this.dcEst = dc;
    this.audioPos = pos;
    this.sigPwr = peakPwr;

    if (rawDecoded.length === 0) return [];

    // Deduplicate frames caught by multiple twist slicers within a 250 ms window
    this.recentHashes = this.recentHashes.filter((e) => timestampMs - e.ts < 250);
    const cfoHz = Math.round((this.dcEst * this.sampleRateHz) / (2 * Math.PI));
    const snrDb = Number(
      Math.min(40, Math.max(0, 10 * Math.log10(peakPwr / Math.max(1e-10, this.noisePwr)))).toFixed(1),
    );

    const out: AprsRawFrame[] = [];
    for (const ax25Bytes of rawDecoded) {
      const h = this.hashBytes(ax25Bytes);
      const dup = this.recentHashes.some((e) => e.hash === h && e.len === ax25Bytes.length);
      if (dup) continue;
      this.recentHashes.push({ hash: h, len: ax25Bytes.length, ts: timestampMs });
      out.push({
        timestampMs,
        freqHz,
        snrDb,
        cfoHz,
        ax25Bytes,
      });
    }
    return out;
  }
}

/**
 * Synthesizes an NFM-modulated 1200 bps Bell 202 AFSK AX.25/APRS IQ burst
 * for unit tests and in-app loopback verification.
 */
export function modulateAprsPacketIq(options: {
  ax25Frames: Uint8Array[];
  sampleRateHz?: number;
  freqOffsetHz?: number;
  snrDb?: number;
  deviationHz?: number;
  preEmphasisTilt?: number; // e.g. 1.0 = flat, 1.35 = +2.6 dB 2200 Hz twist
  seed?: number;
}): { iq: Float32Array; sampleRateHz: number } {
  const fs = options.sampleRateHz ?? 32_000;
  const freqOff = options.freqOffsetHz ?? 0;
  const snrDb = options.snrDb ?? 20;
  const devHz = options.deviationHz ?? 3000;
  const tilt = options.preEmphasisTilt ?? 1.0;

  // Build HDLC bit stream: 25 leading 0x7E flags + [stuffed body + FCS + 3 flags] per frame
  const hdlcBits: number[] = [];
  const pushFlag = () => hdlcBits.push(0, 1, 1, 1, 1, 1, 1, 0);
  for (let i = 0; i < 25; i++) pushFlag();

  for (const body of options.ax25Frames) {
    const crc = computeAx25Crc16(body);
    const full = new Uint8Array(body.length + 2);
    full.set(body, 0);
    full[body.length] = crc & 0xff;
    full[body.length + 1] = (crc >>> 8) & 0xff;

    let ones = 0;
    for (let i = 0; i < full.length; i++) {
      const v = full[i];
      for (let k = 0; k < 8; k++) {
        const b = (v >>> k) & 1;
        hdlcBits.push(b);
        if (b === 1) {
          ones++;
          if (ones === 5) {
            hdlcBits.push(0);
            ones = 0;
          }
        } else {
          ones = 0;
        }
      }
    }
    for (let i = 0; i < 6; i++) pushFlag();
  }

  // NRZI encode: bit 0 -> toggle tone, bit 1 -> keep tone
  const nrziTones = new Uint8Array(hdlcBits.length);
  let curTone = 1; // 1 = 1200 Hz, 0 = 2200 Hz
  for (let i = 0; i < hdlcBits.length; i++) {
    if (hdlcBits[i] === 0) curTone ^= 1;
    nrziTones[i] = curTone;
  }

  const spb = fs / APRS_BAUD;
  const leadSamples = Math.round(fs * 0.02);
  const burstSamples = Math.ceil(nrziTones.length * spb);
  const tailSamples = Math.round(fs * 0.02);
  const totalSamples = leadSamples + burstSamples + tailSamples;
  const iq = new Float32Array(totalSamples * 2);

  let seed = (options.seed ?? 0x14480099) >>> 0;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  const noiseStd = Math.pow(10, -snrDb / 20) * Math.SQRT1_2;

  let afskPhase = 0;
  let rfPhase = 0;
  const wCfo = (2 * Math.PI * freqOff) / fs;
  const kFm = (2 * Math.PI * devHz) / fs;

  for (let n = 0; n < totalSamples; n++) {
    const u1 = Math.max(1e-7, rand());
    const u2 = rand();
    const mag = Math.sqrt(-2 * Math.log(u1)) * noiseStd;
    const nI = mag * Math.cos(2 * Math.PI * u2);
    const nQ = mag * Math.sin(2 * Math.PI * u2);

    if (n < leadSamples || n >= leadSamples + burstSamples) {
      iq[n * 2] = nI;
      iq[n * 2 + 1] = nQ;
      continue;
    }

    const bitIdx = Math.min(nrziTones.length - 1, Math.floor((n - leadSamples) / spb));
    const isMark = nrziTones[bitIdx] === 1;
    const toneHz = isMark ? APRS_MARK_HZ : APRS_SPACE_HZ;
    const amp = isMark ? 1.0 : tilt;
    afskPhase += (2 * Math.PI * toneHz) / fs;
    if (afskPhase > Math.PI * 2) afskPhase -= Math.PI * 2;
    const audio = Math.sin(afskPhase) * amp;

    rfPhase += wCfo + kFm * audio;
    iq[n * 2] = Math.cos(rfPhase) + nI;
    iq[n * 2 + 1] = Math.sin(rfPhase) + nQ;
  }

  return { iq, sampleRateHz: fs };
}
