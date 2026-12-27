import { ComplexFft } from '../../dsp/fft';
import type { LoraSpreadFactor } from '../types';
import {
  applyLoraWhitening,
  computeLoraPayloadCrc16,
  decodeExplicitHeaderNibbles,
  grayEncode,
  hammingDecodeNibble,
  isLdroActive,
  loraDeinterleave,
} from './loraCodes';

export interface LoraPhyFrame {
  sf: LoraSpreadFactor;
  bandwidthHz: number;
  codingRate: number; // 1..4
  syncWord: number;
  hasCrc: boolean;
  crcValid: boolean | null;
  snrDb: number;
  cfoHz: number;
  payload: Uint8Array;
}

const fftCache = new Map<number, ComplexFft>();
const downChirpCache = new Map<number, Float32Array>();
const upChirpCache = new Map<number, Float32Array>();

function getFft(n: number): ComplexFft {
  let f = fftCache.get(n);
  if (!f) {
    f = new ComplexFft(n);
    fftCache.set(n, f);
  }
  return f;
}

/** Reference 1x-BW down-chirp = conj(up-chirp) for de-chirping up-chirps. */
function getBaseDownChirp(sf: number): Float32Array {
  let c = downChirpCache.get(sf);
  if (!c) {
    const n = 1 << sf;
    c = new Float32Array(n * 2);
    const twoPi = Math.PI * 2;
    for (let k = 0; k < n; k++) {
      const ph = -twoPi * ((k * k) / (2 * n) - 0.5 * k);
      c[k * 2] = Math.cos(ph);
      c[k * 2 + 1] = Math.sin(ph);
    }
    downChirpCache.set(sf, c);
  }
  return c;
}

/** Reference 1x-BW up-chirp = conj(down-chirp) for de-chirping SFD down-chirps. */
function getBaseUpChirp(sf: number): Float32Array {
  let c = upChirpCache.get(sf);
  if (!c) {
    const n = 1 << sf;
    c = new Float32Array(n * 2);
    const twoPi = Math.PI * 2;
    for (let k = 0; k < n; k++) {
      const ph = twoPi * ((k * k) / (2 * n) - 0.5 * k);
      c[k * 2] = Math.cos(ph);
      c[k * 2 + 1] = Math.sin(ph);
    }
    upChirpCache.set(sf, c);
  }
  return c;
}

/**
 * Runs an unwindowed N-point complex FFT via Cooley-Tukey directly on interleaved IQ
 * and returns the peak bin (0..N-1), peak power, median/avg noise floor, and quadratic
 * parabolic sub-bin interpolation offset (-0.5..+0.5).
 */
function dechirpPeak(
  iq: Float32Array,
  startSample: number,
  stride: number,
  sf: number,
  refChirp: Float32Array,
  scratchDechirped: Float32Array,
  scratchBinsDb: Float32Array,
): { bin: number; fracBin: number; peakDb: number; snrDb: number } {
  const n = 1 << sf;
  const maxSamples = iq.length >> 1;

  for (let k = 0; k < n; k++) {
    const sIdx = startSample + k * stride;
    if (sIdx < 0 || sIdx >= maxSamples) {
      scratchDechirped[k * 2] = 0;
      scratchDechirped[k * 2 + 1] = 0;
    } else {
      const i = iq[sIdx * 2];
      const q = iq[sIdx * 2 + 1];
      const ri = refChirp[k * 2];
      const rq = refChirp[k * 2 + 1];
      scratchDechirped[k * 2] = i * ri - q * rq;
      scratchDechirped[k * 2 + 1] = i * rq + q * ri;
    }
  }

  // Note: ComplexFft outputs FFT-shifted bins: bin 0 is -Fs/2, bin N/2 is DC (bin 0 unshifted)
  const fft = getFft(n);
  fft.computePowerSpectrumDb(scratchDechirped, 0, scratchBinsDb);

  const halfN = n >> 1;
  let peakShifted = 0;
  let peakDb = -Infinity;
  let sumDb = 0;

  for (let i = 0; i < n; i++) {
    const v = scratchBinsDb[i];
    sumDb += v;
    if (v > peakDb) {
      peakDb = v;
      peakShifted = i;
    }
  }

  const avgDb = (sumDb - peakDb) / Math.max(1, n - 1);
  const snrDb = peakDb - avgDb;

  // Parabolic interpolation around peak for fractional bin accuracy
  const leftDb = scratchBinsDb[(peakShifted - 1 + n) & (n - 1)];
  const rightDb = scratchBinsDb[(peakShifted + 1) & (n - 1)];
  const denom = leftDb - 2 * peakDb + rightDb;
  const delta = Math.abs(denom) > 1e-6 ? Math.max(-0.5, Math.min(0.5, (0.5 * (leftDb - rightDb)) / denom)) : 0;

  // Unshift DC back to bin 0 (0 .. N-1)
  const unshiftedBin = (peakShifted - halfN + n) & (n - 1);
  const fracBin = (unshiftedBin + delta + n) % n;

  return { bin: unshiftedBin, fracBin, peakDb, snrDb };
}

/** Signed circular bin distance in [-N/2, +N/2). */
function signedBinDiff(a: number, b: number, n: number): number {
  let d = (a - b) % n;
  if (d >= n / 2) d -= n;
  if (d < -n / 2) d += n;
  return d;
}

/**
 * Resamples/decimates burst IQ cleanly to an exact integer oversampling factor
 * of `bandwidthHz` (1x or 2x BW) if the incoming burst rate differs.
 */
function resampleToExactRate(
  iq: Float32Array,
  inRateHz: number,
  targetRateHz: number,
): Float32Array {
  if (Math.abs(inRateHz - targetRateHz) / targetRateHz < 0.002) {
    return iq;
  }
  const inSamples = iq.length >> 1;
  const ratio = inRateHz / targetRateHz;
  const outSamples = Math.max(1, Math.floor(inSamples / ratio));
  const out = new Float32Array(outSamples * 2);

  for (let n = 0; n < outSamples; n++) {
    const srcPos = n * ratio;
    const i0 = Math.floor(srcPos);
    const i1 = Math.min(inSamples - 1, i0 + 1);
    const f = srcPos - i0;
    out[n * 2] = iq[i0 * 2] + (iq[i1 * 2] - iq[i0 * 2]) * f;
    out[n * 2 + 1] = iq[i0 * 2 + 1] + (iq[i1 * 2 + 1] - iq[i0 * 2 + 1]) * f;
  }
  return out;
}

/** Applies a frequency shift (-cfoHz) to complex IQ. */
function applyCfoCorrection(iq: Float32Array, cfoHz: number, sampleRateHz: number): Float32Array {
  if (Math.abs(cfoHz) < 0.5) return iq;
  const n = iq.length >> 1;
  const out = new Float32Array(iq.length);
  const inc = (-2 * Math.PI * cfoHz) / sampleRateHz;
  for (let k = 0; k < n; k++) {
    const c = Math.cos(inc * k);
    const s = Math.sin(inc * k);
    const re = iq[k * 2];
    const im = iq[k * 2 + 1];
    out[k * 2] = re * c - im * s;
    out[k * 2 + 1] = re * s + im * c;
  }
  return out;
}

export interface LoraPhyDiagnostic {
  stage: 'no_preamble' | 'no_sfd' | 'bad_header' | 'short_burst' | 'decoded';
  note: string;
  cfoHz?: number;
  syncWord?: number;
  preambleSnrDb?: number;
}

export interface LoraPhyAttemptResult {
  frame: LoraPhyFrame | null;
  diagnostic: LoraPhyDiagnostic;
}

/**
 * Attempts to synchronize and decode a LoRa packet at a single `(sf, bandwidthHz)`
 * from a captured baseband IQ burst, returning both the frame (if valid) and diagnostic info.
 */
export function attemptDecodeLoraBurstForSf(
  rawIq: Float32Array,
  inputSampleRateHz: number,
  sf: LoraSpreadFactor,
  bandwidthHz: number,
): LoraPhyAttemptResult {
  const n = 1 << sf;
  const osf = inputSampleRateHz >= bandwidthHz * 1.8 ? 2 : 1;
  const targetRateHz = bandwidthHz * osf;
  const iq = resampleToExactRate(rawIq, inputSampleRateHz, targetRateHz);

  const totalSamples = iq.length >> 1;
  const symLen = n * osf;
  if (totalSamples < symLen * 12) {
    return {
      frame: null,
      diagnostic: {
        stage: 'short_burst',
        note: `Burst too short (${(totalSamples / targetRateHz * 1000).toFixed(0)} ms < 12 SF${sf} syms)`,
      },
    };
  }

  const downChirp = getBaseDownChirp(sf);
  const upChirp = getBaseUpChirp(sf);
  const scratchIq = new Float32Array(n * 2);
  const scratchDb = new Float32Array(n);

  // 1. Coarse Preamble Search: slide by 0.5 symbol and keep the STRONGEST 4-chirp preamble run
  // (avoids false-triggering on a weak DC/birdie spur inside the 60 ms pre-trigger buffer!)
  const halfSym = symLen >> 1;
  const maxCoarseSteps = Math.floor((totalSamples - symLen * 4) / halfSym);
  let bestPreambleSample = -1;
  let bestPreambleBin = 0;
  let bestPreambleSnr = 0;

  for (let step = 0; step < maxCoarseSteps; step++) {
    const pos = step * halfSym;
    const r0 = dechirpPeak(iq, pos, osf, sf, downChirp, scratchIq, scratchDb);
    if (r0.snrDb < 7.5 || r0.snrDb <= bestPreambleSnr * 0.8) continue;

    // Check 4 consecutive symbols spaced by symLen from `pos`
    let matches = 1;
    let snrSum = r0.snrDb;
    for (let m = 1; m < 4; m++) {
      const rm = dechirpPeak(iq, pos + m * symLen, osf, sf, downChirp, scratchIq, scratchDb);
      if (rm.snrDb >= 7.0 && Math.abs(signedBinDiff(rm.bin, r0.bin, n)) <= 3) {
        matches++;
        snrSum += rm.snrDb;
      } else {
        break;
      }
    }

    if (matches === 4) {
      const avgSnr = snrSum / 4;
      if (avgSnr > bestPreambleSnr) {
        bestPreambleSample = pos;
        bestPreambleBin = r0.fracBin;
        bestPreambleSnr = avgSnr;
      }
    }
  }

  if (bestPreambleSample < 0 || bestPreambleSnr < 6.5) {
    return {
      frame: null,
      diagnostic: {
        stage: 'no_preamble',
        note: `No SF${sf}/${bandwidthHz / 1000}k preamble up-chirps detected`,
      },
    };
  }

  // 2. Shift the coarse symbol grid so preamble up-chirps land near bin 0.
  const signedPreBin = signedBinDiff(bestPreambleBin, 0, n);
  let gridOrigin = bestPreambleSample + Math.round(-signedPreBin * osf);
  if (gridOrigin < 0) gridOrigin += symLen;

  // 3. Walk forward up to 40 symbols (Meshtastic uses 16-symbol preambles!) to find SFD down-chirps.
  // Require down-chirp SNR to clearly exceed up-chirp SNR so strong +50 dB up-chirps never false-trigger SFD.
  let sfdIdx = -1;
  let sfdDownPeak = { bin: 0, fracBin: 0, peakDb: -Infinity, snrDb: 0 };
  const maxGridSyms = Math.min(40, Math.floor((totalSamples - gridOrigin) / symLen) - 3);

  for (let w = 2; w <= maxGridSyms; w++) {
    const pos = gridOrigin + w * symLen;
    const d0 = dechirpPeak(iq, pos, osf, sf, upChirp, scratchIq, scratchDb);
    if (d0.snrDb < 9.0) continue;
    const u0 = dechirpPeak(iq, pos, osf, sf, downChirp, scratchIq, scratchDb);
    if (d0.snrDb <= u0.snrDb + 3.0) continue;

    const d1 = dechirpPeak(iq, pos + symLen, osf, sf, upChirp, scratchIq, scratchDb);
    const u1 = dechirpPeak(iq, pos + symLen, osf, sf, downChirp, scratchIq, scratchDb);
    if (
      d1.snrDb >= 9.0 &&
      d1.snrDb > u1.snrDb + 3.0 &&
      Math.abs(signedBinDiff(d1.bin, d0.bin, n)) <= 3
    ) {
      sfdIdx = w;
      sfdDownPeak = d0.snrDb >= d1.snrDb ? d0 : d1;
      break;
    }
  }

  if (sfdIdx < 0) {
    return {
      frame: null,
      diagnostic: {
        stage: 'no_sfd',
        preambleSnrDb: bestPreambleSnr,
        note: `Found SF${sf} preamble (+${bestPreambleSnr.toFixed(1)} dB) but no SFD down-chirps within ${maxGridSyms} syms`,
      },
    };
  }

  // 4. Measure clean preamble up-chirp right before the 2 sync-word chirps (sfdIdx - 3)
  const preRefIdx = Math.max(0, sfdIdx - 3);
  const upPeak = dechirpPeak(iq, gridOrigin + preRefIdx * symLen, osf, sf, downChirp, scratchIq, scratchDb);
  const signedUp = signedBinDiff(upPeak.fracBin, 0, n);
  const signedDown = signedBinDiff(sfdDownPeak.fracBin, 0, n);

  const cfoBins = (signedUp + signedDown) * 0.5;
  const stoBins = (signedDown - signedUp) * 0.5;
  const cfoHz = (cfoBins * bandwidthHz) / n;

  const corrIq = applyCfoCorrection(iq, cfoHz, targetRateHz);

  let alignedSfdStart = gridOrigin + sfdIdx * symLen + Math.round(stoBins * osf);

  if (alignedSfdStart >= symLen) {
    const prevDown = dechirpPeak(
      corrIq,
      alignedSfdStart - symLen,
      osf,
      sf,
      upChirp,
      scratchIq,
      scratchDb,
    );
    const prevUp = dechirpPeak(
      corrIq,
      alignedSfdStart - symLen,
      osf,
      sf,
      downChirp,
      scratchIq,
      scratchDb,
    );
    if (
      prevDown.snrDb >= 9.0 &&
      prevDown.snrDb > prevUp.snrDb + 3.0 &&
      Math.abs(signedBinDiff(prevDown.bin, 0, n)) <= 4
    ) {
      alignedSfdStart -= symLen;
    }
  }

  const finePreStart = alignedSfdStart - 3 * symLen;
  if (finePreStart >= 0) {
    const fineUp = dechirpPeak(corrIq, finePreStart, osf, sf, downChirp, scratchIq, scratchDb);
    const residualErr = signedBinDiff(fineUp.fracBin, 0, n);
    if (Math.abs(residualErr) <= 4) {
      alignedSfdStart -= Math.round(residualErr * osf);
    }
  }

  // 5. Extract Sync Word from the 2 up-chirps immediately preceding the SFD
  // Supports both SX127x unsigned (nibble * 8) and SX126x signed-wrapped (e.g. 0xB -> -5 * 8 = N - 40)
  const sw1Res = dechirpPeak(corrIq, alignedSfdStart - 2 * symLen, osf, sf, downChirp, scratchIq, scratchDb);
  const sw2Res = dechirpPeak(corrIq, alignedSfdStart - symLen, osf, sf, downChirp, scratchIq, scratchDb);
  const swHi = ((Math.round(signedBinDiff(sw1Res.bin, 0, n) / 8) % 16) + 16) & 0x0f;
  const swLo = ((Math.round(signedBinDiff(sw2Res.bin, 0, n) / 8) % 16) + 16) & 0x0f;
  const syncWord = (swHi << 4) | swLo;

  const payloadStart = alignedSfdStart + Math.round(2.25 * symLen);

  if (payloadStart + 8 * symLen > totalSamples) {
    return {
      frame: null,
      diagnostic: {
        stage: 'short_burst',
        cfoHz: Math.round(cfoHz),
        syncWord,
        note: `SFD locked (SW 0x${syncWord.toString(16).padStart(2, '0')}, CFO ${Math.round(cfoHz)} Hz) but burst ended before header`,
      },
    };
  }

  const hdrPpm = sf - 2;
  const hdrSymbols: number[] = [];
  let snrAccum = 0;
  let snrCount = 0;

  for (let s = 0; s < 8; s++) {
    const res = dechirpPeak(
      corrIq,
      payloadStart + s * symLen,
      osf,
      sf,
      downChirp,
      scratchIq,
      scratchDb,
    );
    snrAccum += res.snrDb;
    snrCount++;
    const raw = (res.bin - 1 + n) % n;
    const reduced = Math.round(raw / 4) % (1 << hdrPpm);
    hdrSymbols.push(grayEncode(reduced));
  }

  const hdrCodewords = loraDeinterleave(hdrSymbols, hdrPpm, 8);
  const hdrNibbles = hdrCodewords.map((cw) => hammingDecodeNibble(cw, 4).nibble);
  const header = decodeExplicitHeaderNibbles(hdrNibbles);

  if (!header.checksumValid) {
    return {
      frame: null,
      diagnostic: {
        stage: 'bad_header',
        cfoHz: Math.round(cfoHz),
        syncWord,
        preambleSnrDb: bestPreambleSnr,
        note: `SFD locked (SW 0x${syncWord.toString(16).padStart(2, '0')}, CFO ${Math.round(cfoHz)} Hz, SNR +${bestPreambleSnr.toFixed(1)} dB) but header checksum failed (len=${header.payloadLen}, cr=4/${header.cr + 4})`,
      },
    };
  }

  const ldro = isLdroActive(sf, bandwidthHz);
  const payPpm = ldro ? sf - 2 : sf;
  const rdd = header.cr + 4;
  const totalDataNibbles = header.payloadLen * 2 + (header.hasCrc ? 4 : 0);
  const nibblesInHdrBlock = Math.max(0, hdrPpm - 5);
  const remainingNibbles = Math.max(0, totalDataNibbles - nibblesInHdrBlock);
  const numPayBlocks = Math.ceil(remainingNibbles / payPpm);
  const totalPayloadSymbols = 8 + numPayBlocks * rdd;

  if (payloadStart + totalPayloadSymbols * symLen > totalSamples + symLen) {
    return {
      frame: null,
      diagnostic: {
        stage: 'short_burst',
        cfoHz: Math.round(cfoHz),
        syncWord,
        note: `Valid header (len=${header.payloadLen}, cr=4/${header.cr + 4}) but burst truncated (${totalSamples} samples)`,
      },
    };
  }

  const decodedNibbles: number[] = hdrNibbles.slice(5);

  let symIdx = 8;
  for (let b = 0; b < numPayBlocks; b++) {
    const blkSyms: number[] = [];
    for (let s = 0; s < rdd; s++) {
      const res = dechirpPeak(
        corrIq,
        payloadStart + symIdx * symLen,
        osf,
        sf,
        downChirp,
        scratchIq,
        scratchDb,
      );
      snrAccum += res.snrDb;
      snrCount++;
      symIdx++;

      const raw = (res.bin - 1 + n) % n;
      if (ldro) {
        const reduced = Math.round(raw / 4) % (1 << payPpm);
        blkSyms.push(grayEncode(reduced));
      } else {
        blkSyms.push(grayEncode(raw));
      }
    }
    const blkCws = loraDeinterleave(blkSyms, payPpm, rdd);
    for (const cw of blkCws) {
      decodedNibbles.push(hammingDecodeNibble(cw, header.cr).nibble);
    }
  }

  const whitenedPayload = new Uint8Array(header.payloadLen);
  for (let i = 0; i < header.payloadLen; i++) {
    const lo = decodedNibbles[i * 2] & 0x0f;
    const hi = decodedNibbles[i * 2 + 1] & 0x0f;
    whitenedPayload[i] = (hi << 4) | lo;
  }
  const payload = applyLoraWhitening(whitenedPayload);

  let crcValid: boolean | null = null;
  if (header.hasCrc) {
    const crcNibbleStart = header.payloadLen * 2;
    const crcLo =
      ((decodedNibbles[crcNibbleStart + 1] & 0x0f) << 4) |
      (decodedNibbles[crcNibbleStart] & 0x0f);
    const crcHi =
      ((decodedNibbles[crcNibbleStart + 3] & 0x0f) << 4) |
      (decodedNibbles[crcNibbleStart + 2] & 0x0f);
    const rxCrc = (crcHi << 8) | crcLo;
    const calcCrc = computeLoraPayloadCrc16(payload);
    crcValid = rxCrc === calcCrc;
  }

  const frame: LoraPhyFrame = {
    sf,
    bandwidthHz,
    codingRate: header.cr,
    syncWord,
    hasCrc: header.hasCrc,
    crcValid,
    snrDb: snrCount > 0 ? snrAccum / snrCount : 0,
    cfoHz,
    payload,
  };

  return {
    frame,
    diagnostic: {
      stage: 'decoded',
      cfoHz: Math.round(cfoHz),
      syncWord,
      preambleSnrDb: bestPreambleSnr,
      note: `Decoded SF${sf}/${bandwidthHz / 1000}k (${header.payloadLen}B, CRC ${crcValid ? 'OK' : 'BAD'})`,
    },
  };
}

export function decodeLoraBurstForSf(
  rawIq: Float32Array,
  inputSampleRateHz: number,
  sf: LoraSpreadFactor,
  bandwidthHz: number,
): LoraPhyFrame | null {
  return attemptDecodeLoraBurstForSf(rawIq, inputSampleRateHz, sf, bandwidthHz).frame;
}
