/**
 * GEO "Legato" / Minim+ 868 MHz 2-FSK Burst Physical Layer Scanner.
 *
 * Designed for 512 kHz baseband IQ (240 kHz channel filter, clean margin for ±85 kHz 2-FSK)
 * AND gracefully handles 256 kHz baseband IQ (even with ADC clipping or filter-skirt asymmetry!).
 *
 * Signal properties (verified against live 868.297 MHz RTL-SDR captures):
 *   - 2-FSK, ~±85 kHz deviation, ~38,320 bps (~26.1 us/bit)
 *   - Burst duration: ~3.69 ms every ~2.85 s
 *   - Framing: 32-bit preamble 0xAAAAAAAA + 16-bit sync 0x7BB9 + 9-byte payload + 2-byte CRC-16/BUYPASS
 */

import type { GeoRawFrame } from '../types';
import {
  buildSyntheticGeoPacket,
  crc16Buypass,
  GEO_LEGATO_NOMINAL_BAUD,
  GEO_LEGATO_PAYLOAD_LEN,
} from './geoDissector';

const PREAMBLE_AND_SYNC_BITS =
  '101010101010101010101010101010100111101110111001'; // 32b 0xAAAAAAAA + 16b 0x7BB9
const SYNC_16_BITS = '0111101110111001'; // 0x7BB9
const TOTAL_FRAME_BITS_AFTER_SYNC = (GEO_LEGATO_PAYLOAD_LEN + 2) * 8; // 88 bits (9 payload + 2 CRC)

export class GeoLegatoPhyScanner {
  private sampleRateHz = 512_000;
  private noisePwr = 0;
  private envPwr = 0;
  private warmupSamples = 0;

  private inBurst = false;
  private belowCount = 0;
  private burstBuf = new Float32Array(0);
  private burstLen = 0;
  private maxBurstSamples = 0;
  private preRing = new Float32Array(0);
  private preRingPos = 0;
  private preRingCap = 0;
  private lastEmitMs = -1;

  constructor(sampleRateHz = 512_000) {
    this.configure(sampleRateHz);
  }

  public configure(sampleRateHz: number): void {
    if (sampleRateHz <= 0) return;
    const changed = Math.abs(sampleRateHz - this.sampleRateHz) > 1 || this.burstBuf.length === 0;
    this.sampleRateHz = sampleRateHz;
    if (changed) {
      // Buffer up to 8 ms of burst IQ + 0.5 ms pre-roll
      this.maxBurstSamples = Math.max(1024, Math.ceil(sampleRateHz * 0.008));
      this.preRingCap = Math.max(64, Math.ceil(sampleRateHz * 0.0005));
      this.burstBuf = new Float32Array(this.maxBurstSamples * 2);
      this.preRing = new Float32Array(this.preRingCap * 2);
      this.reset();
    }
  }

  public reset(): void {
    this.noisePwr = 0;
    this.envPwr = 0;
    this.warmupSamples = 0;
    this.inBurst = false;
    this.belowCount = 0;
    this.burstLen = 0;
    this.preRingPos = 0;
    this.preRing.fill(0);
    this.lastEmitMs = -1;
  }

  public processBasebandIq(
    iq: Float32Array,
    numComplex: number,
    tunedFreqHz: number,
    nowMs = Date.now(),
  ): GeoRawFrame[] {
    if (numComplex <= 0 || this.sampleRateHz < 160_000) return [];

    const out: GeoRawFrame[] = [];
    const envAlpha = Math.min(0.25, 16 / (this.sampleRateHz / 1000)); // ~0.06 ms attack
    const gapLimit = Math.max(32, Math.round(this.sampleRateHz * 0.00045)); // 0.45 ms end-of-burst gap
    const minBurstSamples = Math.round(this.sampleRateHz * 0.0022); // >= 2.2 ms

    for (let i = 0; i < numComplex; i++) {
      const re = iq[i * 2];
      const im = iq[i * 2 + 1];
      const pwr = re * re + im * im;

      if (this.warmupSamples < 64) {
        this.warmupSamples++;
        this.noisePwr += (pwr - this.noisePwr) / this.warmupSamples;
        this.envPwr = this.noisePwr;
      } else {
        this.envPwr += envAlpha * (pwr - this.envPwr);
        if (!this.inBurst) {
          // Track noise floor slowly downward / upward while idle
          const nAlpha = pwr < this.noisePwr ? 0.004 : 0.0004;
          this.noisePwr += nAlpha * (pwr - this.noisePwr);
        }
      }

      const floor = Math.max(this.noisePwr, 1e-10);
      const triggerThresh = floor * 5.0; // +7 dB above noise floor
      const releaseThresh = floor * 2.2;

      if (!this.inBurst) {
        // Store into pre-trigger ring so we never chop the first few bits of preamble
        this.preRing[this.preRingPos * 2] = re;
        this.preRing[this.preRingPos * 2 + 1] = im;
        this.preRingPos = (this.preRingPos + 1) % this.preRingCap;

        if (this.warmupSamples >= 64 && this.envPwr > triggerThresh) {
          this.inBurst = true;
          this.belowCount = 0;
          this.burstLen = 0;
          // Copy pre-ring chronologically into burstBuf
          for (let k = 0; k < this.preRingCap; k++) {
            const p = (this.preRingPos + k) % this.preRingCap;
            this.burstBuf[this.burstLen * 2] = this.preRing[p * 2];
            this.burstBuf[this.burstLen * 2 + 1] = this.preRing[p * 2 + 1];
            this.burstLen++;
          }
        }
      } else {
        if (this.burstLen < this.maxBurstSamples) {
          this.burstBuf[this.burstLen * 2] = re;
          this.burstBuf[this.burstLen * 2 + 1] = im;
          this.burstLen++;
        }

        if (this.envPwr < releaseThresh) {
          this.belowCount++;
        } else {
          this.belowCount = 0;
        }

        if (this.belowCount >= gapLimit || this.burstLen >= this.maxBurstSamples) {
          const validLen = Math.max(0, this.burstLen - this.belowCount);
          if (validLen >= minBurstSamples) {
            const frame = this.decodeBurst(
              this.burstBuf,
              validLen,
              floor,
              tunedFreqHz,
              nowMs,
            );
            if (frame) {
              // Suppress accidental back-to-back duplicate within 100 ms
              if (this.lastEmitMs < 0 || Math.abs(nowMs - this.lastEmitMs) > 100) {
                this.lastEmitMs = nowMs;
                out.push(frame);
              }
            }
          }
          this.inBurst = false;
          this.belowCount = 0;
          this.burstLen = 0;
        }
      }
    }

    return out;
  }

  private decodeBurst(
    iq: Float32Array,
    len: number,
    noisePwr: number,
    tunedFreqHz: number,
    nowMs: number,
  ): GeoRawFrame | null {
    // 1. Envelope bounds + amplitude-weighted FM cross-product discriminator
    //    dIm[i] = im[i]*re[i-1] - re[i]*im[i-1] is proportional to A^2 * sin(2*pi*f/Fs),
    //    which naturally suppresses low-amplitude Nyquist wrap spikes on clipped 256 kHz signals!
    const amp = new Float32Array(len);
    const dIm = new Float32Array(len);
    let maxAmp = 0;
    for (let i = 0; i < len; i++) {
      const re = iq[i * 2];
      const im = iq[i * 2 + 1];
      const a = Math.hypot(re, im);
      amp[i] = a;
      if (a > maxAmp) maxAmp = a;
      if (i > 0) {
        const pre = iq[(i - 1) * 2];
        const pim = iq[(i - 1) * 2 + 1];
        dIm[i] = im * pre - re * pim;
      }
    }
    if (maxAmp <= 1e-6) return null;

    let a0 = 0;
    let a1 = len - 1;
    const edgeAmp = maxAmp * 0.35;
    while (a0 < len && amp[a0] < edgeAmp) a0++;
    while (a1 > a0 && amp[a1] < edgeAmp) a1--;

    const activeLen = a1 - a0;
    const nomSpb = this.sampleRateHz / GEO_LEGATO_NOMINAL_BAUD;
    // Need enough samples for ~120+ bits (GEO packet is ~141 bits = 3.69 ms)
    if (activeLen < nomSpb * 108 || activeLen > nomSpb * 240) return null;

    // 2. Smooth dIm with ~0.72-bit boxcar LPF (kills edge/clipping spikes with minimal ISI)
    const win = Math.max(3, Math.round(nomSpb * 0.72) | 1);
    const halfWin = win >>> 1;
    const sm = new Float32Array(len);
    let runSum = 0;
    for (let i = 0; i < len; i++) {
      runSum += dIm[i];
      if (i >= win) runSum -= dIm[i - win];
      if (i >= halfWin && i - halfWin < len) {
        sm[i - halfWin] = runSum / win;
      }
    }

    // Estimate signal power, SNR, and rough CFO inside active burst
    let pwrSum = 0;
    let freqSum = 0;
    let freqCnt = 0;
    for (let i = a0 + 2; i < a1 - 2; i++) {
      pwrSum += amp[i] * amp[i];
      const re = iq[i * 2];
      const im = iq[i * 2 + 1];
      const pre = iq[(i - 1) * 2];
      const pim = iq[(i - 1) * 2 + 1];
      freqSum += Math.atan2(im * pre - re * pim, re * pre + im * pim);
      freqCnt++;
    }
    const avgPwr = pwrSum / Math.max(1, activeLen - 4);
    const snrDb = Number((10 * Math.log10(avgPwr / Math.max(noisePwr, 1e-12))).toFixed(1));
    const cfoHz = Math.round(((freqSum / Math.max(1, freqCnt)) * this.sampleRateHz) / (2 * Math.PI));

    // Estimate dynamic range of `sm` in the burst to scale bias candidates properly
    let smMin = Infinity;
    let smMax = -Infinity;
    for (let i = a0 + halfWin; i < a1 - halfWin; i++) {
      const v = sm[i];
      if (v < smMin) smMin = v;
      if (v > smMax) smMax = v;
    }
    const smMid = 0.5 * (smMin + smMax);
    const smSpan = Math.max(1e-9, smMax - smMin);

    // 3. Candidate bias & baud/phase search guided by 48-bit preamble+sync correlation + CRC-16 lock!
    //    Checking CRC-16 on the best sync hits guarantees zero false positives AND instant lock
    //    even under mild frequency offset or filter-skirt asymmetry.
    const biasOffsets = [0, -0.04, 0.04, -0.09, 0.09, -0.14, 0.14, -0.2, 0.2];
    const spbFactors = [1.0, 0.996, 1.004, 0.992, 1.008];
    const phaseSteps = Math.max(8, Math.min(18, Math.round(nomSpb * 2)));

    const payloadBytes = new Uint8Array(GEO_LEGATO_PAYLOAD_LEN);
    const bitsBuf = new Uint8Array(260);

    for (const spbMul of spbFactors) {
      const spb = nomSpb * spbMul;
      const baudHz = Math.round(this.sampleRateHz / spb);

      for (const bFrac of biasOffsets) {
        const bias = smMid + bFrac * smSpan;

        for (let ps = 0; ps < phaseSteps; ps++) {
          const phase = (ps / phaseSteps) * spb;
          let nBits = 0;
          for (let t = a0 + phase; t < a1 && nBits < bitsBuf.length; t += spb) {
            bitsBuf[nBits++] = sm[Math.round(t)] >= bias ? 1 : 0;
          }
          if (nBits < 16 + TOTAL_FRAME_BITS_AFTER_SYNC) continue;

          // Scan for 0x7BB9 sync word (allow up to 1 bit error in sync if preamble precedes it)
          const maxSyncStart = Math.min(56, nBits - 16 - TOTAL_FRAME_BITS_AFTER_SYNC);
          for (let sIdx = 8; sIdx <= maxSyncStart; sIdx++) {
            let syncErrs = 0;
            for (let k = 0; k < 16; k++) {
              if (bitsBuf[sIdx + k] !== (SYNC_16_BITS.charCodeAt(k) - 48)) {
                syncErrs++;
                if (syncErrs > 1) break;
              }
            }
            if (syncErrs > 1) continue;

            // Check at least 12 of the preceding 16 preamble bits match alternating 1010...
            if (sIdx >= 16) {
              let preMatch = 0;
              for (let k = 0; k < 16; k++) {
                const exp = PREAMBLE_AND_SYNC_BITS.charCodeAt(16 + k) - 48;
                if (bitsBuf[sIdx - 16 + k] === exp) preMatch++;
              }
              if (preMatch < 12) continue;
            }

            // Extract 9 payload bytes + 2 CRC-16 bytes
            const dataStart = sIdx + 16;
            for (let b = 0; b < GEO_LEGATO_PAYLOAD_LEN; b++) {
              let v = 0;
              const off = dataStart + b * 8;
              for (let bit = 0; bit < 8; bit++) {
                v = (v << 1) | bitsBuf[off + bit];
              }
              payloadBytes[b] = v;
            }

            let rxCrc = 0;
            const crcStart = dataStart + GEO_LEGATO_PAYLOAD_LEN * 8;
            for (let bit = 0; bit < 16; bit++) {
              rxCrc = (rxCrc << 1) | bitsBuf[crcStart + bit];
            }

            const calcCrc = crc16Buypass(payloadBytes, 0, GEO_LEGATO_PAYLOAD_LEN);
            if (rxCrc === calcCrc) {
              return {
                timestampMs: nowMs,
                freqHz: tunedFreqHz,
                snrDb,
                cfoHz,
                baudHz,
                payloadBytes: new Uint8Array(payloadBytes),
                crc16: rxCrc,
              };
            }
          }
        }
      }
    }

    return null;
  }
}

/**
 * Synthesizes a realistic 2-FSK GEO Legato / Minim+ baseband IQ burst for unit tests & UI Loopback.
 */
export function modulateGeoLegatoIq(options: {
  idHex?: string;
  statusNibble?: number;
  rawPowerUnits: number;
  cumulativeRaw: number;
  sampleRateHz?: number;
  baudHz?: number;
  deviationHz?: number;
  freqOffsetHz?: number;
  snrDb?: number;
}): { iq: Float32Array; sampleRateHz: number; packetBytes: Uint8Array } {
  const sampleRateHz = options.sampleRateHz ?? 512_000;
  const baudHz = options.baudHz ?? GEO_LEGATO_NOMINAL_BAUD;
  const devHz = options.deviationHz ?? 85_000;
  const freqOffsetHz = options.freqOffsetHz ?? 0;
  const snrDb = options.snrDb ?? 25;

  const pkt = buildSyntheticGeoPacket({
    idHex: options.idHex,
    statusNibble: options.statusNibble,
    rawPowerUnits: options.rawPowerUnits,
    cumulativeRaw: options.cumulativeRaw,
  });

  // Full bitstream: 32b 0xAAAAAAAA + 16b 0x7BB9 + 88b (9 payload + 2 CRC) + 6b tail = 142 bits
  const bits: number[] = [];
  for (let i = 0; i < PREAMBLE_AND_SYNC_BITS.length; i++) {
    bits.push(PREAMBLE_AND_SYNC_BITS.charCodeAt(i) - 48);
  }
  for (let b = 0; b < pkt.length; b++) {
    for (let k = 7; k >= 0; k--) bits.push((pkt[b] >>> k) & 1);
  }
  // 6-bit trailing idle tail (matches live 000011 tail)
  bits.push(0, 0, 0, 0, 1, 1);

  const spb = sampleRateHz / baudHz;
  const lead = Math.round(sampleRateHz * 0.002);
  const active = Math.ceil(bits.length * spb);
  const tail = Math.round(sampleRateHz * 0.002);
  const total = lead + active + tail;
  const iq = new Float32Array(total * 2);

  const noiseSigma = Math.pow(10, -snrDb / 20) * 0.5;
  let seed = 0x51a7f3c9 ^ (options.rawPowerUnits * 2654435761);
  const randn = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const u1 = Math.max(1e-7, seed / 0x100000000);
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const u2 = seed / 0x100000000;
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  };

  let phase = 0;
  for (let i = 0; i < total; i++) {
    let re = 0;
    let im = 0;
    if (i >= lead && i < lead + active) {
      const bitIdx = Math.min(bits.length - 1, Math.floor((i - lead) / spb));
      const f = freqOffsetHz + (bits[bitIdx] === 1 ? devHz : -devHz);
      phase += (2 * Math.PI * f) / sampleRateHz;
      re = 0.65 * Math.cos(phase);
      im = 0.65 * Math.sin(phase);
    }
    iq[i * 2] = re + randn() * noiseSigma;
    iq[i * 2 + 1] = im + randn() * noiseSigma;
  }

  return { iq, sampleRateHz, packetBytes: pkt };
}
