import type { AdsbRawFrame } from '../types';

/**
 * Mode S / ADS-B 24-bit CRC generator polynomial (ICAO Annex 10): 0xFFF409
 * (with implicit x^24 term = 0x1FFF409).
 */
const MODE_S_CRC_POLY = 0xfff409;

/**
 * Precomputed 65,536-entry uint8 I/Q -> magnitude lookup table (dump1090 style).
 * Converts a raw RTL-SDR (I, Q) byte pair to magnitude in [0, ~180.3] in O(1) with zero Math.sqrt calls.
 */
const U8_IQ_MAG_LUT = new Float32Array(65536);
for (let i = 0; i < 256; i++) {
  const fi = i - 127.5;
  for (let q = 0; q < 256; q++) {
    const fq = q - 127.5;
    U8_IQ_MAG_LUT[(i << 8) | q] = Math.hypot(fi, fq);
  }
}

/**
 * Computes the 24-bit Mode S CRC over `numBytes` (typically 11 bytes for 112-bit DF17/18,
 * or 4 bytes for 56-bit DF11).
 */
export function computeModeSCrc24(bytes: Uint8Array, numBytes: number): number {
  let crc = 0;
  for (let i = 0; i < numBytes; i++) {
    crc ^= bytes[i] << 16;
    for (let b = 0; b < 8; b++) {
      if ((crc & 0x800000) !== 0) {
        crc = ((crc << 1) ^ MODE_S_CRC_POLY) & 0xffffff;
      } else {
        crc = (crc << 1) & 0xffffff;
      }
    }
  }
  return crc & 0xffffff;
}

/** Returns the 24-bit CRC syndrome (0 === valid frame!) for a 7-byte or 14-byte Mode S frame. */
export function checkModeSCrc24(frame: Uint8Array): number {
  if (frame.length !== 7 && frame.length !== 14) return -1;
  const dataLen = frame.length - 3;
  const calc = computeModeSCrc24(frame, dataLen);
  const rx = (frame[dataLen] << 16) | (frame[dataLen + 1] << 8) | frame[dataLen + 2];
  return (calc ^ rx) & 0xffffff;
}

/**
 * Real-time 1090 MHz Mode S / ADS-B PPM frame detector & demodulator.
 *
 * Designed to run directly on raw uint8 I/Q chunks inside the DSP Web Worker with
 * sub-millisecond overhead. Maintains a small 320-sample overlap tail across USB
 * chunk boundaries so frames straddling transfer boundaries are never dropped.
 */
export class AdsbPhyScanner {
  private sampleRateHz = 2_000_000;
  private includeDf11 = false;
  private minSnrDb = 3.5;

  // Overlap buffer preserving last ~320 magnitude samples across chunks
  private readonly overlapLen = 320;
  private magBuf = new Float32Array(0);
  private overlapTail = new Float32Array(320);
  private overlapFilled = 0;

  configure(sampleRateHz: number, includeDf11: boolean, minSnrDb = 3.5): void {
    if (sampleRateHz !== this.sampleRateHz) {
      this.sampleRateHz = sampleRateHz;
      this.reset();
    }
    this.includeDf11 = includeDf11;
    this.minSnrDb = Math.max(1.5, Math.min(20, minSnrDb));
  }

  reset(): void {
    this.overlapTail.fill(0);
    this.overlapFilled = 0;
  }

  /**
   * Scans a raw interleaved uint8 RTL-SDR I/Q chunk and returns all CRC-valid Mode S frames.
   */
  processU8Iq(rawU8Iq: Uint8Array, nowMs = Date.now()): AdsbRawFrame[] {
    // ADS-B requires >= 2.0 MSPS (0.5 µs chips -> 2 MHz chip rate)
    if (this.sampleRateHz < 1_950_000) return [];

    const numComplex = rawU8Iq.byteLength >> 1;
    if (numComplex < 16) return [];

    const prefix = this.overlapFilled;
    const totalLen = prefix + numComplex;
    if (this.magBuf.length < totalLen) {
      this.magBuf = new Float32Array(totalLen + 1024);
    }

    const mag = this.magBuf;
    if (prefix > 0) {
      mag.set(this.overlapTail.subarray(0, prefix), 0);
    }

    // Ultra-fast O(1) LUT magnitude conversion
    for (let n = 0; n < numComplex; n++) {
      const iByte = rawU8Iq[n * 2];
      const qByte = rawU8Iq[n * 2 + 1];
      mag[prefix + n] = U8_IQ_MAG_LUT[(iByte << 8) | qByte];
    }

    // Save tail for seamless next-chunk boundary detection
    const saveCount = Math.min(totalLen, this.overlapLen);
    this.overlapTail.set(mag.subarray(totalLen - saveCount, totalLen), 0);
    this.overlapFilled = saveCount;

    return this.scanMagnitude(mag, totalLen, nowMs);
  }

  /**
   * Scans a pre-computed magnitude array (also callable directly from unit tests / loopback).
   */
  scanMagnitude(mag: Float32Array, length: number, nowMs = Date.now()): AdsbRawFrame[] {
    const spc = this.sampleRateHz / 2_000_000; // samples per 0.5 µs chip (1.0 at 2.0 MSPS)
    const frameSamples112 = Math.ceil(240 * spc);
    const maxStart = length - frameSamples112 - 2;
    if (maxStart <= 0) return [];

    const frames: AdsbRawFrame[] = [];
    const bytes14 = new Uint8Array(14);
    const bytes7 = new Uint8Array(7);
    const minRatio = Math.pow(10, this.minSnrDb / 20);
    const isExact2Msps = Math.abs(spc - 1.0) < 0.002;

    const sampleAt = (base: number, chip: number): number => {
      if (isExact2Msps) return mag[base + chip];
      const pos = base + chip * spc;
      return mag[Math.round(pos)];
    };

    for (let i = 0; i < maxStart; i++) {
      // Fast-reject first 4 chips of 8 µs Mode S preamble (pulses at 0, 2; quiet at 1, 3)
      const m0 = sampleAt(i, 0);
      const m1 = sampleAt(i, 1);
      if (m0 <= m1) continue;
      const m2 = sampleAt(i, 2);
      if (m1 >= m2) continue;
      const m3 = sampleAt(i, 3);
      if (m2 <= m3 || m3 >= m0) continue;

      // Second pulse pair at chips 7, 9 (3.5 µs, 4.5 µs)
      const m6 = sampleAt(i, 6);
      const m7 = sampleAt(i, 7);
      const m8 = sampleAt(i, 8);
      const m9 = sampleAt(i, 9);
      const m10 = sampleAt(i, 10);
      if (m7 <= m6 || m7 <= m8 || m9 <= m8 || m9 <= m10) continue;

      const high = (m0 + m2 + m7 + m9) * 0.25;
      if (high < 4.0) continue;

      // Verify quiet gaps (chips 4, 5 and 11..14) sit well below pulse amplitude
      const m4 = sampleAt(i, 4);
      const m5 = sampleAt(i, 5);
      const m11 = sampleAt(i, 11);
      const m12 = sampleAt(i, 12);
      const m13 = sampleAt(i, 13);
      const m14 = sampleAt(i, 14);
      const quietLimit = high * 0.65;
      if (
        m4 > quietLimit ||
        m5 > quietLimit ||
        m11 > quietLimit ||
        m12 > quietLimit ||
        m13 > quietLimit ||
        m14 > quietLimit
      ) {
        continue;
      }

      const noiseFloor = (m1 + m3 + m4 + m5 + m6 + m8 + m10 + m11 + m12 + m13 + m14) / 11;
      if (high < Math.max(noiseFloor, 0.25) * minRatio) {
        continue;
      }

      // Extract first byte to inspect Downlink Format (DF = top 5 bits)
      let b0 = 0;
      for (let bit = 0; bit < 8; bit++) {
        const p0 = sampleAt(i, 16 + bit * 2);
        const p1 = sampleAt(i, 16 + bit * 2 + 1);
        b0 = (b0 << 1) | (p0 > p1 ? 1 : 0);
      }
      const df = (b0 >> 3) & 0x1f;

      if (df === 17 || df === 18) {
        // 112-bit Extended Squitter (14 bytes)
        bytes14[0] = b0;
        let bitIdx = 8;
        for (let byteIdx = 1; byteIdx < 14; byteIdx++) {
          let val = 0;
          for (let b = 0; b < 8; b++) {
            const p0 = sampleAt(i, 16 + bitIdx * 2);
            const p1 = sampleAt(i, 16 + bitIdx * 2 + 1);
            val = (val << 1) | (p0 > p1 ? 1 : 0);
            bitIdx++;
          }
          bytes14[byteIdx] = val;
        }

        if (checkModeSCrc24(bytes14) === 0) {
          const snrDb = 20 * Math.log10(high / Math.max(noiseFloor, 0.25));
          frames.push({
            timestampMs: nowMs,
            bytes: new Uint8Array(bytes14),
            snrDb: Number(snrDb.toFixed(1)),
          });
          // Skip past this frame so we don't re-trigger inside its payload
          i += Math.floor(236 * spc);
        }
      } else if (df === 11 && this.includeDf11) {
        // 56-bit All-Call Reply (7 bytes)
        bytes7[0] = b0;
        let bitIdx = 8;
        for (let byteIdx = 1; byteIdx < 7; byteIdx++) {
          let val = 0;
          for (let b = 0; b < 8; b++) {
            const p0 = sampleAt(i, 16 + bitIdx * 2);
            const p1 = sampleAt(i, 16 + bitIdx * 2 + 1);
            val = (val << 1) | (p0 > p1 ? 1 : 0);
            bitIdx++;
          }
          bytes7[byteIdx] = val;
        }

        if (checkModeSCrc24(bytes7) === 0) {
          const snrDb = 20 * Math.log10(high / Math.max(noiseFloor, 0.25));
          frames.push({
            timestampMs: nowMs,
            bytes: new Uint8Array(bytes7),
            snrDb: Number(snrDb.toFixed(1)),
          });
          i += Math.floor(124 * spc);
        }
      }
    }

    return frames;
  }
}

/**
 * Synthesizes a valid 14-byte DF17 frame into raw uint8 RTL-SDR I/Q samples at `sampleRateHz`
 * (for unit tests and the live UI "Test ADS-B" loopback verification).
 */
export function modulateAdsbFrameU8(
  frameBytes: Uint8Array,
  sampleRateHz = 2_000_000,
  amplitude = 75,
  noiseAmp = 6,
): Uint8Array {
  const spc = sampleRateHz / 2_000_000;
  const numBits = frameBytes.length * 8;
  const lead = 64;
  const trail = 64;
  const totalSamples = lead + Math.ceil((16 + numBits * 2) * spc) + trail;
  const iq = new Uint8Array(totalSamples * 2);

  // Fill background noise around 127.5
  let seed = 0x9e3779b9;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 0xffffffff) * 2 - 1;
  };
  for (let n = 0; n < totalSamples; n++) {
    iq[n * 2] = Math.max(0, Math.min(255, Math.round(127.5 + rand() * noiseAmp)));
    iq[n * 2 + 1] = Math.max(0, Math.min(255, Math.round(127.5 + rand() * noiseAmp)));
  }

  const writeChip = (chipIdx: number) => {
    const start = lead + Math.round(chipIdx * spc);
    const end = lead + Math.max(start - lead + 1, Math.round((chipIdx + 1) * spc));
    for (let s = start; s < end && s < totalSamples; s++) {
      const ph = s * 0.37;
      iq[s * 2] = Math.max(0, Math.min(255, Math.round(127.5 + Math.cos(ph) * amplitude)));
      iq[s * 2 + 1] = Math.max(0, Math.min(255, Math.round(127.5 + Math.sin(ph) * amplitude)));
    }
  };

  // Preamble pulses at chips 0, 2, 7, 9
  for (const c of [0, 2, 7, 9]) writeChip(c);

  // PPM data chips starting at chip 16
  for (let byteIdx = 0; byteIdx < frameBytes.length; byteIdx++) {
    const b = frameBytes[byteIdx];
    for (let bit = 0; bit < 8; bit++) {
      const val = (b >> (7 - bit)) & 1;
      const bitPos = byteIdx * 8 + bit;
      writeChip(16 + bitPos * 2 + (val === 1 ? 0 : 1));
    }
  }

  return iq;
}
