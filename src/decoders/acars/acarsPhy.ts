import { ChannelDecimator } from '../../dsp/decimator';
import { ComplexNco } from '../../dsp/nco';
import type { AcarsRawFrame } from '../types';

const ACARS_CHANNEL_TARGET_RATE_HZ = 12_500; // matches acarsdec INTRATE (12.5 kHz)
const ACARS_CHANNEL_BW_HZ = 12_500; // ±6.25 kHz RF passband (25 kHz VHF airband spacing)
const MFLTOVER = 12;
const MAX_ACARS_FRAME_BYTES = 248;
const MAX_PARITY_ERR = 3;

const CHAR_SYN = 0x16;
const CHAR_SYN_INV = ~CHAR_SYN & 0xff; // 0xE9 (180° carrier phase inversion)
const CHAR_SOH = 0x01;
const CHAR_STX = 0x02;
const CHAR_ETX_PAR = 0x83; // 0x03 with odd parity
const CHAR_ETB_PAR = 0x97; // 0x17 with odd parity
const CHAR_DEL = 0x7f;

// Precomputed CRC-16/KERMIT (reflected 0x8408) table — identical to acarsdec syndrom.h
const CRC_CCITT_TABLE = new Uint16Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let b = 0; b < 8; b++) {
    c = (c & 1) !== 0 ? (c >>> 1) ^ 0x8408 : c >>> 1;
  }
  CRC_CCITT_TABLE[i] = c & 0xffff;
}

// Precomputed bit-error CRC syndromes for up to (MAX_ACARS_FRAME_BYTES + 2) bytes from end
const SYNDROM_TABLE = new Uint16Array((MAX_ACARS_FRAME_BYTES + 4) * 8);
for (let bit = 0; bit < 8; bit++) {
  let s = CRC_CCITT_TABLE[1 << bit];
  SYNDROM_TABLE[bit] = s;
  for (let byteOff = 1; byteOff < MAX_ACARS_FRAME_BYTES + 4; byteOff++) {
    s = ((s >>> 8) ^ CRC_CCITT_TABLE[s & 0xff]) & 0xffff;
    SYNDROM_TABLE[byteOff * 8 + bit] = s;
  }
}

/**
 * Updates running ARINC 618 CRC-16/KERMIT (reflected polynomial 0x8408, init 0x0000).
 */
export function updateAcarsCrc16(crc: number, byte: number): number {
  return (((crc >>> 8) ^ CRC_CCITT_TABLE[(crc ^ byte) & 0xff]) & 0xffff);
}

/**
 * Computes ARINC 618 CRC-16 over a slice of raw 8-bit bytes (Mode through ETX/ETB inclusive).
 */
export function computeAcarsCrc16(bytes: Uint8Array, length = bytes.length): number {
  let crc = 0;
  for (let i = 0; i < length; i++) {
    crc = updateAcarsCrc16(crc, bytes[i]);
  }
  return crc;
}

/**
 * Applies odd parity to bit 7 of a 7-bit ASCII value.
 */
export function applyOddParity(ch7: number): number {
  const v = ch7 & 0x7f;
  let ones = 0;
  for (let b = 0; b < 7; b++) {
    if ((v & (1 << b)) !== 0) ones++;
  }
  return (ones & 1) === 0 ? v | 0x80 : v;
}

/**
 * Returns true if the 8-bit byte has valid odd parity.
 */
export function hasOddParity(byte: number): boolean {
  let x = byte & 0xff;
  x ^= x >> 4;
  x ^= x >> 2;
  x ^= x >> 1;
  return (x & 1) === 1;
}

function fixParityErrors(
  buf: Uint8Array,
  len: number,
  crc: number,
  errPositions: number[],
  idx: number,
): boolean {
  if (idx < errPositions.length) {
    const pos = errPositions[idx];
    const base = 8 * (len - pos + 1);
    for (let b = 0; b < 8; b++) {
      if (fixParityErrors(buf, len, crc ^ SYNDROM_TABLE[base + b], errPositions, idx + 1)) {
        buf[pos] ^= 1 << b;
        return true;
      }
    }
    return false;
  }

  if (crc === 0) return true;
  // Remaining single-bit error inside the 2-byte BCS
  for (let i = 0; i < 16; i++) {
    if (SYNDROM_TABLE[i] === crc) return true;
  }
  return false;
}

function fixDoubleBitOrCrcError(buf: Uint8Array, len: number, crc: number): boolean {
  // Single-bit error inside the 2-byte BCS
  for (let i = 0; i < 16; i++) {
    if (SYNDROM_TABLE[i] === crc) return true;
  }
  // Two-bit error in the same byte (preserves odd parity!)
  for (let k = 0; k < len; k++) {
    const bo = 8 * (len - k + 1);
    for (let i = 0; i < 8; i++) {
      const si = crc ^ SYNDROM_TABLE[bo + i];
      for (let j = i + 1; j < 8; j++) {
        if ((si ^ SYNDROM_TABLE[bo + j]) === 0) {
          buf[k] ^= (1 << i) | (1 << j);
          return true;
        }
      }
    }
  }
  return false;
}

/**
 * Single-channel VHF ACARS coherent OQPSK-MSK demodulator & ARINC 618 framer
 * following Thierry Leconte's reference `acarsdec` architecture:
 *
 *   Decimated complex IQ -> AM envelope |I+jQ| ->
 *   1800 Hz VCO mixer -> 12x oversampled half-sine matched filter (cos(2π·600·t)) ->
 *   2400 bps Costas PLL (`MskClk` / `MskDf` / `MskS`) ->
 *   SYN / ~SYN polarity-resolving ARINC 618 framer ->
 *   CRC-16/KERMIT verification + up-to-3-bit parity/double-bit syndrome FEC.
 */
export class AcarsChannelDemodulator {
  readonly freqHz: number;
  private sampleRateHz = ACARS_CHANNEL_TARGET_RATE_HZ;
  private baseStep = (1800 / ACARS_CHANNEL_TARGET_RATE_HZ) * 2 * Math.PI;
  private pllGain = 38e-4;
  private readonly pllCoeff = 0.52;
  private maxDf = (2 * Math.PI * 120) / ACARS_CHANNEL_TARGET_RATE_HZ;

  // Half-sine matched filter bank (12x oversampled over 2 bit periods)
  private flen = 11;
  private h: Float32Array = new Float32Array(0);
  private inbRe: Float32Array = new Float32Array(11);
  private inbIm: Float32Array = new Float32Array(11);
  private idx = 0;

  // Coherent MSK Costas PLL state
  private mskPhi = 0;
  private mskClk = 0;
  private mskDf = 0;
  private mskS = 0;

  // Ambient noise & burst SNR tracking
  private noisePower = 1e-6;
  private burstPeakPower = 1e-6;
  private hasPower = false;
  private activeBurstSnrDb = 0;

  // ARINC 618 byte framer state
  private state: 'wsyn' | 'syn2' | 'soh1' | 'txt' | 'crc1' | 'crc2' | 'end' = 'wsyn';
  private outbits = 0;
  private nbits = 8;
  private frameBuf = new Uint8Array(MAX_ACARS_FRAME_BYTES);
  private frameLen = 0;
  private parityErrCount = 0;
  private bcs0 = 0;
  private bcs1 = 0;

  constructor(freqHz: number, sampleRateHz: number) {
    this.freqHz = freqHz;
    this.configure(sampleRateHz);
  }

  configure(sampleRateHz: number): void {
    this.sampleRateHz = Math.max(9_600, sampleRateHz);
    this.baseStep = (1800 / this.sampleRateHz) * 2 * Math.PI;
    // Scale PLL gain inversely with sampleRate so Hz/rad loop bandwidth matches acarsdec @ 12.5 kHz
    this.pllGain = 38e-4 * (12_500 / this.sampleRateHz);
    this.maxDf = (2 * Math.PI * 120) / this.sampleRateHz;

    this.flen = Math.floor(this.sampleRateHz / 1200) + 1;
    const fleno = this.flen * MFLTOVER + 1;
    this.h = new Float32Array(fleno);
    const half = (fleno - 1) / 2;
    const scale = (2 * Math.PI * 600) / this.sampleRateHz / MFLTOVER;
    for (let i = 0; i < fleno; i++) {
      const val = Math.cos(scale * (i - half));
      this.h[i] = val > 0 ? val : 0;
    }

    this.inbRe = new Float32Array(this.flen);
    this.inbIm = new Float32Array(this.flen);
    this.reset();
  }

  reset(): void {
    this.inbRe.fill(0);
    this.inbIm.fill(0);
    this.idx = 0;
    this.mskPhi = 0;
    this.mskClk = 0;
    this.mskDf = 0;
    this.mskS = 0;
    this.noisePower = 1e-6;
    this.burstPeakPower = 1e-6;
    this.hasPower = false;
    this.outbits = 0;
    this.nbits = 8;
    this.state = 'wsyn';
    this.frameLen = 0;
    this.parityErrCount = 0;
  }

  private resetAcars(): void {
    this.state = 'wsyn';
    this.mskDf = 0;
    this.nbits = 1;
    this.frameLen = 0;
    this.parityErrCount = 0;
  }

  /**
   * Processes decimated complex baseband IQ for this channel and returns any decoded frames.
   */
  processBasebandIq(
    iq: Float32Array,
    numComplex: number,
    timestampMs = Date.now(),
  ): AcarsRawFrame[] {
    const out: AcarsRawFrame[] = [];
    const flen = this.flen;
    const h = this.h;
    const inbRe = this.inbRe;
    const inbIm = this.inbIm;
    const twoPi = 2 * Math.PI;
    const bitPeriodRad = 1.5 * Math.PI; // 1800 Hz / 2400 bps = 3/4 cycle = 3π/2 rad

    let idx = this.idx;
    let p = this.mskPhi;

    for (let n = 0; n < numComplex; n++) {
      const re = iq[n * 2];
      const im = iq[n * 2 + 1];
      const pwr = re * re + im * im;
      const env = Math.sqrt(pwr);

      if (!this.hasPower) {
        this.noisePower = Math.max(1e-8, pwr);
        this.burstPeakPower = this.noisePower;
        this.hasPower = true;
      } else if (this.state === 'wsyn') {
        const nAlpha = pwr < this.noisePower ? 0.01 : 0.0004;
        this.noisePower += nAlpha * (pwr - this.noisePower);
        if (pwr > this.burstPeakPower) {
          this.burstPeakPower = pwr;
        } else {
          this.burstPeakPower += 0.008 * (pwr - this.burstPeakPower);
        }
      } else if (pwr > this.burstPeakPower) {
        this.burstPeakPower = pwr;
      }

      // 1800 Hz VCO
      const s = this.baseStep + this.mskDf;
      p += s;
      if (p >= twoPi) p -= twoPi;

      // Quadrature mixer: env * exp(-j * p)
      inbRe[idx] = env * Math.cos(p);
      inbIm[idx] = -env * Math.sin(p);
      idx++;
      if (idx >= flen) idx = 0;

      // 2400 bps symbol clock locked to 1800 Hz VCO
      this.mskClk += s;
      if (this.mskClk >= bitPeriodRad - s * 0.5) {
        this.mskClk -= bitPeriodRad;

        // 12x fractional-phase half-sine matched filter
        let o = Math.floor(MFLTOVER * (this.mskClk / s + 0.5));
        if (o < 0) o = 0;
        else if (o > MFLTOVER) o = MFLTOVER;

        let vRe = 0;
        let vIm = 0;
        let ring = idx;
        for (let j = 0; j < flen; j++, o += MFLTOVER) {
          const w = h[o];
          vRe += w * inbRe[ring];
          vIm += w * inbIm[ring];
          ring++;
          if (ring >= flen) ring = 0;
        }

        // Normalize phasor
        const lvl = Math.hypot(vRe, vIm) + 1e-8;
        vRe /= lvl;
        vIm /= lvl;

        let vo: number;
        let dphi: number;
        if ((this.mskS & 1) !== 0) {
          vo = vIm;
          dphi = vo >= 0 ? -vRe : vRe;
        } else {
          vo = vRe;
          dphi = vo >= 0 ? vIm : -vIm;
        }

        const bitVal = (this.mskS & 2) !== 0 ? -vo : vo;
        this.mskS = (this.mskS + 1) >>> 0;

        // Costas PLL loop filter (faster acquisition during pre-key/wsyn, tight tracking once synced)
        const activeGain = this.state === 'wsyn' ? this.pllGain * 2.2 : this.pllGain;
        this.mskDf = this.pllCoeff * this.mskDf + (1 - this.pllCoeff) * activeGain * dphi;
        if (this.mskDf > this.maxDf) this.mskDf = this.maxDf;
        else if (this.mskDf < -this.maxDf) this.mskDf = -this.maxDf;

        // Shift bit LSB-first into byte buffer
        this.outbits = (this.outbits >> 1) | (bitVal > 0 ? 0x80 : 0);
        this.nbits--;
        if (this.nbits <= 0) {
          const frame = this.decodeByte(timestampMs);
          if (frame) out.push(frame);
        }
      }
    }

    this.idx = idx;
    this.mskPhi = p;
    return out;
  }

  private decodeByte(timestampMs: number): AcarsRawFrame | null {
    const r = this.outbits & 0xff;

    switch (this.state) {
      case 'wsyn':
        if (r === CHAR_SYN) {
          this.state = 'syn2';
          this.nbits = 8;
          return null;
        }
        if (r === CHAR_SYN_INV) {
          this.mskS ^= 2;
          this.state = 'syn2';
          this.nbits = 8;
          return null;
        }
        this.nbits = 1;
        return null;

      case 'syn2':
        if (r === CHAR_SYN) {
          this.state = 'soh1';
          this.nbits = 8;
          return null;
        }
        if (r === CHAR_SYN_INV) {
          this.mskS ^= 2;
          this.nbits = 8;
          return null;
        }
        this.resetAcars();
        return null;

      case 'soh1':
        if (r === CHAR_SOH) {
          this.state = 'txt';
          this.frameLen = 0;
          this.parityErrCount = 0;
          this.nbits = 8;
          this.activeBurstSnrDb = Math.max(
            0,
            10 * Math.log10((this.burstPeakPower + 1e-12) / (this.noisePower + 1e-12)),
          );
          return null;
        }
        this.resetAcars();
        return null;

      case 'txt':
        this.frameBuf[this.frameLen++] = r;
        if (!hasOddParity(r)) {
          this.parityErrCount++;
          if (this.parityErrCount > MAX_PARITY_ERR + 1) {
            this.resetAcars();
            return null;
          }
        }
        if (r === CHAR_ETX_PAR || r === CHAR_ETB_PAR) {
          this.state = 'crc1';
          this.nbits = 8;
          return null;
        }
        // Recover frame if ETX/ETB was corrupted and trailing DEL (0x7F) arrived
        if (this.frameLen > 20 && r === CHAR_DEL) {
          this.frameLen -= 3;
          this.bcs0 = this.frameBuf[this.frameLen];
          this.bcs1 = this.frameBuf[this.frameLen + 1];
          this.state = 'end';
          this.nbits = 8;
          return this.finalizeFrame(timestampMs);
        }
        if (this.frameLen >= 242) {
          this.resetAcars();
          return null;
        }
        this.nbits = 8;
        return null;

      case 'crc1':
        this.bcs0 = r;
        this.state = 'crc2';
        this.nbits = 8;
        return null;

      case 'crc2':
        this.bcs1 = r;
        this.state = 'end';
        this.nbits = 8;
        return this.finalizeFrame(timestampMs);

      case 'end':
        this.resetAcars();
        this.nbits = 8;
        return null;
    }
  }

  private finalizeFrame(timestampMs: number): AcarsRawFrame | null {
    const len = this.frameLen;
    if (len < 13) return null;

    const buf = this.frameBuf;
    // Byte 12 is strictly STX (0x02) or ETX (0x83)
    buf[12] = (buf[12] & (CHAR_ETX_PAR | CHAR_STX)) | (CHAR_ETX_PAR & CHAR_STX);

    // Collect odd-parity error indices
    const errPositions: number[] = [];
    for (let i = 0; i < len; i++) {
      if (!hasOddParity(buf[i])) {
        errPositions.push(i);
      }
    }
    if (errPositions.length > MAX_PARITY_ERR) return null;

    let crc = computeAcarsCrc16(buf, len);
    crc = updateAcarsCrc16(crc, this.bcs0);
    crc = updateAcarsCrc16(crc, this.bcs1);

    let corrected = false;
    if (errPositions.length > 0) {
      if (!fixParityErrors(buf, len, crc, errPositions, 0)) {
        return null;
      }
      corrected = true;
    } else if (crc !== 0) {
      if (!fixDoubleBitOrCrcError(buf, len, crc)) {
        return null;
      }
      corrected = true;
    }

    // Final parity check and 7-bit ASCII extraction
    const payload = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      if (!hasOddParity(buf[i])) return null;
      payload[i] = buf[i] & 0x7f;
    }

    return {
      timestampMs,
      freqHz: this.freqHz,
      bytes: payload,
      crcValid: true,
      corrected,
      snrDb: Math.round(this.activeBurstSnrDb * 10) / 10,
    };
  }
}

interface ActiveAcarsChannel {
  freqHz: number;
  offsetHz: number;
  nco: ComplexNco;
  decimator: ChannelDecimator;
  demod: AcarsChannelDemodulator;
}

/**
 * Multi-channel wideband VHF ACARS scanner running inside the DSP Web Worker.
 * Automatically tracks all configured ACARS frequencies that fall within the
 * current SDR passband (±46% of sampleRateHz).
 */
export class AcarsMultiChannelScanner {
  private channels: ActiveAcarsChannel[] = [];
  private shiftedScratch = new Float32Array(0);
  private basebandScratch = new Float32Array(0);

  private centerFreqHz = 0;
  private sampleRateHz = 0;
  private targetFreqsHz: number[] = [];

  configure(centerFreqHz: number, sampleRateHz: number, freqsHz: readonly number[]): void {
    const sameCenter = centerFreqHz === this.centerFreqHz;
    const sameRate = sampleRateHz === this.sampleRateHz;
    const sameFreqs =
      freqsHz.length === this.targetFreqsHz.length &&
      freqsHz.every((f, i) => f === this.targetFreqsHz[i]);

    if (sameCenter && sameRate && sameFreqs) return;

    this.centerFreqHz = centerFreqHz;
    this.sampleRateHz = sampleRateHz;
    this.targetFreqsHz = [...freqsHz];

    const halfSpan = sampleRateHz * 0.46;
    const nextChannels: ActiveAcarsChannel[] = [];

    for (const freqHz of freqsHz) {
      const offsetHz = freqHz - centerFreqHz;
      if (Math.abs(offsetHz) > halfSpan) continue;

      const nco = new ComplexNco();
      nco.configure(offsetHz, sampleRateHz);

      const decimator = new ChannelDecimator(
        sampleRateHz,
        ACARS_CHANNEL_TARGET_RATE_HZ,
        ACARS_CHANNEL_BW_HZ,
      );
      const demod = new AcarsChannelDemodulator(freqHz, decimator.outputRateHz);
      nextChannels.push({ freqHz, offsetHz, nco, decimator, demod });
    }

    this.channels = nextChannels;
  }

  get activeChannelFreqsHz(): number[] {
    return this.channels.map((c) => c.freqHz);
  }

  reset(): void {
    for (const ch of this.channels) {
      ch.nco.reset();
      ch.decimator.reset();
      ch.demod.reset();
    }
  }

  processF32Iq(f32Iq: Float32Array, numComplex: number, timestampMs = Date.now()): AcarsRawFrame[] {
    if (this.channels.length === 0 || numComplex === 0) return [];

    if (this.shiftedScratch.length < numComplex * 2) {
      this.shiftedScratch = new Float32Array(numComplex * 2);
      this.basebandScratch = new Float32Array(numComplex * 2);
    }

    const frames: AcarsRawFrame[] = [];
    for (let i = 0; i < this.channels.length; i++) {
      const ch = this.channels[i];
      ch.nco.mix(f32Iq, numComplex, this.shiftedScratch);
      const decCount = ch.decimator.process(this.shiftedScratch, numComplex, this.basebandScratch);
      if (decCount > 0) {
        const rx = ch.demod.processBasebandIq(this.basebandScratch, decCount, timestampMs);
        for (let k = 0; k < rx.length; k++) {
          frames.push(rx[k]);
        }
      }
    }
    return frames;
  }
}

/**
 * Builds a complete ARINC 618 parity-encoded byte stream (excluding pre-key/sync/DEL)
 * from 7-bit ASCII header + body + ETX/ETB, appending the 2-byte CRC-16 BCS.
 */
export function buildAcarsWireBytes(ascii7WithTerminator: Uint8Array): Uint8Array {
  const n = ascii7WithTerminator.length;
  const parityBytes = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    parityBytes[i] = applyOddParity(ascii7WithTerminator[i]);
  }
  const crc = computeAcarsCrc16(parityBytes, n);
  const full = new Uint8Array(n + 2);
  full.set(parityBytes, 0);
  full[n] = crc & 0xff;
  full[n + 1] = (crc >> 8) & 0xff;
  return full;
}

/**
 * Modulates a valid ARINC 618 ACARS message using authentic OQPSK-MSK (NRZI)
 * into complex baseband F32 IQ:
 *   - No bit change (`bit === prevBit`, e.g. pre-key 0xFF): 2400 Hz (+π/2 baseband)
 *   - Bit change (`bit !== prevBit`, e.g. '+'/'*' clock sync): 1200 Hz (-π/2 baseband)
 */
export function modulateAcarsFrameIq(options: {
  asciiBodyWithTerminator: Uint8Array;
  sampleRateHz: number;
  freqOffsetHz?: number;
  snrDb?: number;
  modDepth?: number;
  prekeyBytes?: number;
  leadPadOffsetSamples?: number;
  invertPolarity?: boolean;
}): Float32Array {
  const {
    asciiBodyWithTerminator,
    sampleRateHz,
    freqOffsetHz = 0,
    snrDb = 24,
    modDepth = 0.85,
    prekeyBytes = 16,
    leadPadOffsetSamples = 0,
    invertPolarity = false,
  } = options;

  const wirePayload = buildAcarsWireBytes(asciiBodyWithTerminator);
  // Pre-key (0xFF) + '+' (0xAB) + '*' (0x2A) + SYN (0x16) + SYN (0x16) + SOH (0x01) + payload + DEL (0x7F)
  const fullBytes = new Uint8Array(prekeyBytes + 5 + wirePayload.length + 2);
  fullBytes.fill(0xff, 0, prekeyBytes);
  let p = prekeyBytes;
  fullBytes[p++] = applyOddParity(0x2b); // '+' = 0xAB
  fullBytes[p++] = applyOddParity(0x2a); // '*' = 0x2A
  fullBytes[p++] = applyOddParity(CHAR_SYN); // 0x16
  fullBytes[p++] = applyOddParity(CHAR_SYN); // 0x16
  fullBytes[p++] = applyOddParity(CHAR_SOH); // 0x01
  fullBytes.set(wirePayload, p);
  p += wirePayload.length;
  fullBytes[p++] = applyOddParity(CHAR_DEL); // 0x7F
  fullBytes[p++] = 0xff;

  return modulateRawAcarsWireBytesIq({
    fullBytes,
    sampleRateHz,
    freqOffsetHz,
    snrDb,
    modDepth,
    leadPadOffsetSamples,
    invertPolarity,
  });
}

/**
 * Low-level ARINC 618 NRZI AM-MSK modulator taking an already framed byte buffer
 * (pre-key + sync + parity payload + BCS + DEL).
 */
export function modulateRawAcarsWireBytesIq(options: {
  fullBytes: Uint8Array;
  sampleRateHz: number;
  freqOffsetHz?: number;
  snrDb?: number;
  modDepth?: number;
  leadPadOffsetSamples?: number;
  invertPolarity?: boolean;
}): Float32Array {
  const {
    fullBytes,
    sampleRateHz,
    freqOffsetHz = 0,
    snrDb = 24,
    modDepth = 0.85,
    leadPadOffsetSamples = 0,
    invertPolarity = false,
  } = options;

  const totalBits = fullBytes.length * 8;
  // Precompute exact continuous-time phase at each bit boundary so bit transitions
  // have zero quantization phase walk at low baseband sample rates (e.g. 12.5 kHz).
  const cumPhase = new Float64Array(totalBits + 1);
  cumPhase[0] = invertPolarity ? Math.PI : 0;
  let prevBit = 1;
  for (let i = 0; i < totalBits; i++) {
    const b = (fullBytes[i >> 3] >> (i & 7)) & 1;
    // ARINC 618 NRZI: bit === prevBit -> 2400 Hz (2π rad/bit); bit !== prevBit -> 1200 Hz (π rad/bit)
    cumPhase[i + 1] = cumPhase[i] + (b === prevBit ? 2 * Math.PI : Math.PI);
    prevBit = b;
  }

  const samplesPerBit = sampleRateHz / 2400;
  const leadPad = Math.max(0, Math.round(sampleRateHz * 0.03) + leadPadOffsetSamples);
  const tailPad = Math.round(sampleRateHz * 0.02);
  const msgSamples = Math.ceil(totalBits * samplesPerBit);
  const totalSamples = leadPad + msgSamples + tailPad;
  const iq = new Float32Array(totalSamples * 2);

  const carrierAmp = 0.45;
  const noiseStd =
    snrDb < 80 ? carrierAmp / Math.pow(10, snrDb / 20) / Math.SQRT2 : 0;

  let seed = 0x51a7c0de;
  const randNormal = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    const u1 = Math.max(1e-7, ((t ^ (t >>> 14)) >>> 0) / 4294967296);
    seed = (seed + 0x6d2b79f5) | 0;
    t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    const u2 = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  };

  let rfPhase = 0;
  const rfStep = (2 * Math.PI * freqOffsetHz) / sampleRateHz;

  for (let n = 0; n < totalSamples; n++) {
    let re = 0;
    let im = 0;

    if (n >= leadPad && n < leadPad + msgSamples) {
      const bitPos = (n - leadPad) / samplesPerBit;
      const k = Math.min(totalBits - 1, Math.floor(bitPos));
      const frac = bitPos - k;
      const mskPhase = cumPhase[k] + frac * (cumPhase[k + 1] - cumPhase[k]);
      const amEnv = carrierAmp * (1 + modDepth * Math.cos(mskPhase));
      re = amEnv * Math.cos(rfPhase);
      im = amEnv * Math.sin(rfPhase);
    }

    rfPhase += rfStep;
    if (noiseStd > 0) {
      re += randNormal() * noiseStd;
      im += randNormal() * noiseStd;
    }
    iq[n * 2] = re;
    iq[n * 2 + 1] = im;
  }

  return iq;
}
