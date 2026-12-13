import type { LoraSpreadFactor } from '../types';
import {
  applyLoraWhitening,
  computeLoraPayloadCrc16,
  encodeExplicitHeaderNibbles,
  grayDecode,
  hammingEncodeNibble,
  isLdroActive,
  loraInterleave,
} from './loraCodes';

export interface LoraModulateOptions {
  payload: Uint8Array;
  sf: LoraSpreadFactor;
  bandwidthHz: number;
  codingRate: 1 | 2 | 3 | 4; // 1=4/5 .. 4=4/8
  syncWord: number; // e.g., 0x34 (LoRaWAN), 0x2B (Meshtastic), 0x12 (private)
  hasCrc?: boolean;
  preambleSymbols?: number;
  oversample?: number; // integer OSF >= 1 (default 2)
  cfoHz?: number;
  snrDb?: number;
  leadingSilenceSamples?: number;
  trailingSilenceSamples?: number;
}

/**
 * Generates one LoRa chirp symbol of length `N * osf` complex interleaved samples.
 * `isUp = true` produces an up-chirp shifted by `symbolValue` (0..N-1).
 * `isUp = false` produces a baseband down-chirp.
 */
export function generateChirp(
  sf: number,
  osf: number,
  symbolValue: number,
  isUp: boolean,
  lengthSamples?: number,
): Float32Array {
  const n = 1 << sf;
  const symLen = lengthSamples ?? n * osf;
  const out = new Float32Array(symLen * 2);
  const twoPi = Math.PI * 2;
  const invOsf = 1 / osf;

  for (let k = 0; k < symLen; k++) {
    const t = k * invOsf; // in [0, N)
    let phase: number;
    if (isUp) {
      // Cyclic frequency wrap at N
      const u = (t + symbolValue) % n;
      phase = twoPi * ((u * u) / (2 * n) - 0.5 * u);
    } else {
      phase = twoPi * (0.5 * t - (t * t) / (2 * n));
    }
    out[k * 2] = Math.cos(phase);
    out[k * 2 + 1] = Math.sin(phase);
  }
  return out;
}

/**
 * Encodes a payload byte array into raw LoRa symbol indices (0 .. 2^SF - 1)
 * using exact Semtech explicit header + whitening + Hamming + diagonal interleaving + Gray demapping.
 */
export function encodeLoraPayloadSymbols(
  payload: Uint8Array,
  sf: LoraSpreadFactor,
  bandwidthHz: number,
  cr: 1 | 2 | 3 | 4,
  hasCrc: boolean,
): number[] {
  const n = 1 << sf;
  const ldro = isLdroActive(sf, bandwidthHz);

  // 1. Explicit header nibbles (5 nibbles, NOT whitened)
  const headerNibbles = encodeExplicitHeaderNibbles(payload.length, cr, hasCrc);

  // 2. Whitened payload bytes -> nibbles (low nibble first, high nibble second)
  const whitened = applyLoraWhitening(payload);
  const dataNibbles: number[] = [];
  for (let i = 0; i < whitened.length; i++) {
    dataNibbles.push(whitened[i] & 0x0f);
    dataNibbles.push((whitened[i] >> 4) & 0x0f);
  }

  // 3. Append 2-byte CRC-16 (NOT whitened, little-endian bytes, low nibble first)
  if (hasCrc) {
    const crc = computeLoraPayloadCrc16(payload);
    const b0 = crc & 0xff;
    const b1 = (crc >> 8) & 0xff;
    dataNibbles.push(b0 & 0x0f, (b0 >> 4) & 0x0f, b1 & 0x0f, (b1 >> 4) & 0x0f);
  }

  const allNibbles = [...headerNibbles, ...dataNibbles];
  const symbols: number[] = [];

  // Block 0 (Header block): always ppm = SF - 2, CR = 4 (rdd = 8)
  const hdrPpm = sf - 2;
  const hdrCodewords = new Array<number>(hdrPpm).fill(0);
  for (let i = 0; i < hdrPpm; i++) {
    const nib = i < allNibbles.length ? allNibbles[i] : 0;
    hdrCodewords[i] = hammingEncodeNibble(nib, 4);
  }
  const hdrInterleaved = loraInterleave(hdrCodewords, hdrPpm, 8);
  for (const symVal of hdrInterleaved) {
    // Reduced-rate (SF - 2) symbols map onto multiples of 4 with +1 Semtech offset
    symbols.push((grayDecode(symVal) * 4 + 1) % n);
  }

  // Remaining payload blocks: ppm = ldro ? SF - 2 : SF, rdd = cr + 4
  const payPpm = ldro ? sf - 2 : sf;
  const rdd = cr + 4;
  let nibblePos = hdrPpm;

  while (nibblePos < allNibbles.length) {
    const cws = new Array<number>(payPpm).fill(0);
    for (let i = 0; i < payPpm; i++) {
      const nib = nibblePos < allNibbles.length ? allNibbles[nibblePos++] : 0;
      cws[i] = hammingEncodeNibble(nib, cr);
    }
    const interleaved = loraInterleave(cws, payPpm, rdd);
    for (const symVal of interleaved) {
      if (ldro) {
        symbols.push((grayDecode(symVal) * 4 + 1) % n);
      } else {
        symbols.push((grayDecode(symVal) + 1) % n);
      }
    }
  }

  return symbols;
}

/**
 * Full synthetic LoRa baseband CSS transmitter (for deterministic unit tests & live UI Loopback Test).
 * Outputs interleaved Float32 complex IQ at `sampleRateHz = bandwidthHz * oversample`.
 */
export function modulateLoraPacket(opts: LoraModulateOptions): {
  iq: Float32Array;
  sampleRateHz: number;
  symbols: number[];
} {
  const osf = opts.oversample ?? 2;
  const preambleLen = opts.preambleSymbols ?? 8;
  const hasCrc = opts.hasCrc ?? true;
  const n = 1 << opts.sf;
  const symLen = n * osf;
  const sfdLen = Math.round(2.25 * symLen);
  const sampleRateHz = opts.bandwidthHz * osf;

  const dataSymbols = encodeLoraPayloadSymbols(
    opts.payload,
    opts.sf,
    opts.bandwidthHz,
    opts.codingRate,
    hasCrc,
  );

  // Semtech sync word encoding: 2 up-chirps at highNibble*8 and lowNibble*8
  const sw1 = ((opts.syncWord >> 4) & 0x0f) * 8;
  const sw2 = (opts.syncWord & 0x0f) * 8;

  const lead = opts.leadingSilenceSamples ?? Math.round(symLen * 1.5);
  const trail = opts.trailingSilenceSamples ?? Math.round(symLen * 1.5);

  const totalSamples =
    lead +
    preambleLen * symLen +
    2 * symLen +
    sfdLen +
    dataSymbols.length * symLen +
    trail;

  const iq = new Float32Array(totalSamples * 2);
  let cursor = lead;

  // 1. Preamble up-chirps (symbol 0)
  const baseUp = generateChirp(opts.sf, osf, 0, true);
  for (let i = 0; i < preambleLen; i++) {
    iq.set(baseUp, cursor * 2);
    cursor += symLen;
  }

  // 2. Sync word up-chirps
  iq.set(generateChirp(opts.sf, osf, sw1, true), cursor * 2);
  cursor += symLen;
  iq.set(generateChirp(opts.sf, osf, sw2, true), cursor * 2);
  cursor += symLen;

  // 3. SFD: 2.25 down-chirps (2 full + 0.25)
  const baseDown = generateChirp(opts.sf, osf, 0, false);
  iq.set(baseDown, cursor * 2);
  cursor += symLen;
  iq.set(baseDown, cursor * 2);
  cursor += symLen;
  const qtrDown = generateChirp(opts.sf, osf, 0, false, sfdLen - 2 * symLen);
  iq.set(qtrDown, cursor * 2);
  cursor += sfdLen - 2 * symLen;

  // 4. Encoded header + payload symbols
  for (const sym of dataSymbols) {
    iq.set(generateChirp(opts.sf, osf, sym, true), cursor * 2);
    cursor += symLen;
  }

  // 5. Optional Carrier Frequency Offset (CFO) & AWGN noise
  const cfoHz = opts.cfoHz ?? 0;
  if (cfoHz !== 0) {
    const inc = (2 * Math.PI * cfoHz) / sampleRateHz;
    for (let k = 0; k < totalSamples; k++) {
      const c = Math.cos(inc * k);
      const s = Math.sin(inc * k);
      const re = iq[k * 2];
      const im = iq[k * 2 + 1];
      iq[k * 2] = re * c - im * s;
      iq[k * 2 + 1] = re * s + im * c;
    }
  }

  if (opts.snrDb !== undefined) {
    // Signal power = 1.0 -> noise variance per I/Q component = 0.5 * 10^(-snrDb/10)
    const sigma = Math.sqrt(0.5 * Math.pow(10, -opts.snrDb / 10));
    let seed = 0x5f3759df;
    const randUniform = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return (seed + 1) / 4294967297;
    };
    for (let k = 0; k < totalSamples; k++) {
      // Box-Muller Gaussian noise
      const u1 = randUniform();
      const u2 = randUniform();
      const r = Math.sqrt(-2 * Math.log(u1)) * sigma;
      const theta = 2 * Math.PI * u2;
      iq[k * 2] += r * Math.cos(theta);
      iq[k * 2 + 1] += r * Math.sin(theta);
    }
  }

  return { iq, sampleRateHz, symbols: dataSymbols };
}
