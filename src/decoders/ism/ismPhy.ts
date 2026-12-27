import type { IsmPulseBurst } from '../types';

const MAX_BURST_PULSES = 512;
const MIN_BURST_PULSES = 14;
const BURST_END_GAP_US = 15_000; // 15 ms silence terminates an OOK transmission
const MIN_PULSE_US = 75;
const MIN_GAP_US = 55;

/**
 * Real-time OOK/ASK envelope pulse slicer running in the DSP Web Worker
 * on decimated ~250 kSPS complex baseband IQ (rtl_433 `pulse_detect` style).
 *
 * Emits compact `IsmPulseBurst` timing arrays (typically <500 bytes) instead of raw IQ.
 */
export class IsmOokSlicer {
  private enabled = false;
  private sampleRateHz = 256_000;
  private usPerSample = 1_000_000 / 256_000;
  private thresholdRatio = Math.pow(10, 9 / 20); // default +9 dB SNR trigger

  // 3-sample envelope smoothing ring (kills single-sample spikes without blurring 200+ µs pulses)
  private ma0 = 0;
  private ma1 = 0;
  private ma2 = 0;

  // Adaptive noise floor & burst peak envelope
  private noiseFloor = 0.01;
  private warmupSamples = 0;
  private warmupSum = 0;
  private burstPeak = 0;
  private inBurst = false;
  private isHigh = false;
  private highSamples = 0;
  private lowSamples = 0;

  // Accumulated pulse/gap durations (microseconds) for current burst
  private pulsesUs = new Uint16Array(MAX_BURST_PULSES);
  private gapsUs = new Uint16Array(MAX_BURST_PULSES);
  private count = 0;
  private burstSnrDb = 0;

  configure(enabled: boolean, sampleRateHz: number, thresholdDb: number): void {
    const rateChanged = Math.abs(sampleRateHz - this.sampleRateHz) > 1;
    this.enabled = enabled;
    this.sampleRateHz = Math.max(50_000, sampleRateHz);
    this.usPerSample = 1_000_000 / this.sampleRateHz;
    this.thresholdRatio = Math.pow(10, Math.max(4, Math.min(24, thresholdDb)) / 20);

    if (!enabled || rateChanged) {
      this.reset();
    }
  }

  reset(): void {
    this.ma0 = 0;
    this.ma1 = 0;
    this.ma2 = 0;
    this.noiseFloor = 0.01;
    this.warmupSamples = 0;
    this.warmupSum = 0;
    this.burstPeak = 0;
    this.inBurst = false;
    this.isHigh = false;
    this.highSamples = 0;
    this.lowSamples = 0;
    this.count = 0;
    this.burstSnrDb = 0;
  }

  /**
   * Feeds decimated complex baseband IQ (~250 kSPS) and returns any completed OOK pulse bursts.
   */
  processBasebandIq(
    iq: Float32Array,
    numComplex: number,
    freqHz: number,
    timestampMs = Date.now(),
  ): IsmPulseBurst[] {
    if (!this.enabled || numComplex === 0) return [];

    const out: IsmPulseBurst[] = [];
    const usPerSample = this.usPerSample;
    const endGapSamples = Math.round(BURST_END_GAP_US / usPerSample);

    for (let n = 0; n < numComplex; n++) {
      const re = iq[n * 2];
      const im = iq[n * 2 + 1];
      const mag = Math.hypot(re, im);

      // 3-sample moving average
      this.ma0 = this.ma1;
      this.ma1 = this.ma2;
      this.ma2 = mag;
      const env = (this.ma0 + this.ma1 + this.ma2) * (1 / 3);

      // Warm up ambient noise floor over the first 128 samples (~0.5 ms) before arming
      if (this.warmupSamples < 128) {
        this.warmupSum += env;
        this.warmupSamples++;
        if (this.warmupSamples === 128) {
          this.noiseFloor = Math.max(1e-5, this.warmupSum / 128);
        }
        continue;
      }

      const triggerAmp = this.noiseFloor * this.thresholdRatio;

      if (!this.inBurst) {
        // Track true mean ambient envelope symmetrically so noise valleys cannot drag the floor down
        const alpha = 0.002;
        this.noiseFloor = Math.max(1e-5, this.noiseFloor + alpha * (env - this.noiseFloor));

        if (env > triggerAmp) {
          this.highSamples++;
          if (env > this.burstPeak) this.burstPeak = env;
          // Require a real carrier pulse (>= MIN_PULSE_US) before entering burst state,
          // rejecting brief 1-5 sample Gaussian noise spikes.
          if (this.highSamples * usPerSample >= MIN_PULSE_US) {
            this.inBurst = true;
            this.isHigh = true;
            this.lowSamples = 0;
            this.count = 0;
            this.burstSnrDb = 20 * Math.log10((this.burstPeak + 1e-9) / (this.noiseFloor + 1e-9));
          }
        } else {
          this.highSamples = 0;
          this.burstPeak = 0;
        }
        continue;
      }

      // Active burst state: track peak with very slow decay
      if (env > this.burstPeak) {
        this.burstPeak = env;
        const snr = 20 * Math.log10((env + 1e-9) / (this.noiseFloor + 1e-9));
        if (snr > this.burstSnrDb) this.burstSnrDb = snr;
      } else {
        this.burstPeak *= 0.99992;
      }

      const highThresh = Math.max(triggerAmp, this.burstPeak * 0.45);
      const lowThresh = Math.max(triggerAmp * 0.7, this.burstPeak * 0.28);

      if (this.isHigh) {
        if (env >= lowThresh) {
          this.highSamples++;
          // Guard against stuck continuous carriers (> 60 ms solid high)
          if (this.highSamples * usPerSample > 60_000) {
            this.finishBurst(out, freqHz, timestampMs);
          }
        } else {
          const pulseUs = Math.round(this.highSamples * usPerSample);
          if (pulseUs >= MIN_PULSE_US) {
            if (this.count < MAX_BURST_PULSES) {
              this.pulsesUs[this.count] = Math.min(65535, pulseUs);
              this.gapsUs[this.count] = 0;
              this.count++;
            }
            this.isHigh = false;
            this.lowSamples = 1;
          } else {
            // Short noise spike — ignore and return to low/idle
            if (this.count === 0) {
              this.inBurst = false;
              this.isHigh = false;
              this.highSamples = 0;
              this.lowSamples = 0;
            } else {
              this.isHigh = false;
              this.lowSamples += this.highSamples + 1;
              this.highSamples = 0;
            }
          }
        }
      } else {
        if (env > highThresh) {
          const gapUs = Math.round(this.lowSamples * usPerSample);
          if (gapUs < MIN_GAP_US && this.count > 0) {
            // Tiny dip inside a pulse — reopen the previous pulse so no 0-gap phantom entry is left
            this.count--;
            const mergedUs = this.pulsesUs[this.count] + gapUs;
            this.isHigh = true;
            this.highSamples = Math.round(mergedUs / usPerSample) + 1;
            this.lowSamples = 0;
          } else {
            if (this.count > 0) {
              this.gapsUs[this.count - 1] = Math.min(65535, gapUs);
            }
            if (this.count >= MAX_BURST_PULSES) {
              this.finishBurst(out, freqHz, timestampMs);
            } else {
              this.isHigh = true;
              this.highSamples = 1;
              this.lowSamples = 0;
            }
          }
        } else {
          this.lowSamples++;
          if (this.lowSamples >= endGapSamples) {
            if (this.count > 0) {
              this.gapsUs[this.count - 1] = Math.min(65535, Math.round(this.lowSamples * usPerSample));
            }
            this.finishBurst(out, freqHz, timestampMs);
          }
        }
      }
    }

    return out;
  }

  private finishBurst(out: IsmPulseBurst[], freqHz: number, timestampMs: number): void {
    if (this.count >= MIN_BURST_PULSES) {
      out.push({
        timestampMs,
        freqHz,
        snrDb: Math.round(this.burstSnrDb * 10) / 10,
        pulsesUs: this.pulsesUs.slice(0, this.count),
        gapsUs: this.gapsUs.slice(0, this.count),
      });
    }
    this.inBurst = false;
    this.isHigh = false;
    this.highSamples = 0;
    this.lowSamples = 0;
    this.count = 0;
    this.burstPeak = 0;
  }
}

/**
 * CRC-8 (poly 0x31, init 0x00) used by Fine Offset / Ecowitt WH2 & WH1080 weather sensors.
 */
export function computeFineOffsetCrc8(bytes: Uint8Array, length = bytes.length): number {
  let crc = 0;
  for (let i = 0; i < length; i++) {
    crc ^= bytes[i];
    for (let b = 0; b < 8; b++) {
      crc = (crc & 0x80) !== 0 ? ((crc << 1) ^ 0x31) & 0xff : (crc << 1) & 0xff;
    }
  }
  return crc;
}

/**
 * Encodes a Nexus / Rubicson / Prologue 36-bit OOK-PPM temperature & humidity sensor burst.
 */
export function encodeNexusWeatherPulses(options: {
  sensorId: number;
  batteryOk: boolean;
  channel: 1 | 2 | 3;
  tempC: number;
  humidityPct: number;
  repeats?: number;
}): { pulsesUs: number[]; gapsUs: number[] } {
  const { sensorId, batteryOk, channel, tempC, humidityPct, repeats = 4 } = options;
  const tempRaw = Math.round(tempC * 10) & 0xfff;
  const chBits = (channel - 1) & 0x03;
  const hum = Math.max(0, Math.min(100, Math.round(humidityPct))) & 0xff;

  const bits: number[] = [];
  for (let b = 7; b >= 0; b--) bits.push((sensorId >> b) & 1);
  bits.push(batteryOk ? 1 : 0);
  bits.push(0); // normal periodic TX
  bits.push((chBits >> 1) & 1, chBits & 1);
  for (let b = 11; b >= 0; b--) bits.push((tempRaw >> b) & 1);
  bits.push(1, 1, 1, 1); // fixed 0xF nibble
  for (let b = 7; b >= 0; b--) bits.push((hum >> b) & 1);

  const pulsesUs: number[] = [];
  const gapsUs: number[] = [];
  for (let r = 0; r < repeats; r++) {
    for (let i = 0; i < bits.length; i++) {
      pulsesUs.push(500);
      gapsUs.push(bits[i] === 1 ? 2000 : 1000);
    }
    pulsesUs.push(500);
    gapsUs.push(r === repeats - 1 ? 20_000 : 4000);
  }
  return { pulsesUs, gapsUs };
}

/**
 * Encodes a Fine Offset / Ecowitt WH2 (48-bit PWM with 0xFE preamble + CRC-8 0x31) burst.
 */
export function encodeFineOffsetWh2Pulses(options: {
  sensorId: number;
  tempC: number;
  humidityPct: number;
  repeats?: number;
}): { pulsesUs: number[]; gapsUs: number[] } {
  const { sensorId, tempC, humidityPct, repeats = 3 } = options;
  const absTenths = Math.min(0x7ff, Math.round(Math.abs(tempC) * 10));
  const temp12 = tempC < 0 ? 0x800 | absTenths : absTenths;

  const payload = new Uint8Array(5);
  payload[0] = 0x40 | ((sensorId >> 4) & 0x0f);
  payload[1] = ((sensorId & 0x0f) << 4) | ((temp12 >> 8) & 0x0f);
  payload[2] = temp12 & 0xff;
  payload[3] = Math.max(0, Math.min(100, Math.round(humidityPct))) & 0xff;
  payload[4] = computeFineOffsetCrc8(payload, 4);

  const frameBytes = new Uint8Array(6);
  frameBytes[0] = 0xfe; // sync preamble
  frameBytes.set(payload, 1);

  const pulsesUs: number[] = [];
  const gapsUs: number[] = [];
  for (let r = 0; r < repeats; r++) {
    for (let i = 0; i < frameBytes.length; i++) {
      for (let b = 7; b >= 0; b--) {
        const bit = (frameBytes[i] >> b) & 1;
        pulsesUs.push(bit === 1 ? 520 : 1480);
        const isLastBit = i === frameBytes.length - 1 && b === 0;
        gapsUs.push(isLastBit ? (r === repeats - 1 ? 20_000 : 8_000) : 1000);
      }
    }
  }
  return { pulsesUs, gapsUs };
}

/**
 * Encodes an EV1527 / PT2262 24-bit wireless remote / doorbell / sensor burst (1:3 PWM).
 */
export function encodeEv1527FobPulses(options: {
  address20: number;
  button4: number;
  shortUs?: number;
  repeats?: number;
}): { pulsesUs: number[]; gapsUs: number[] } {
  const { address20, button4, shortUs = 350, repeats = 4 } = options;
  const longUs = shortUs * 3;
  const word24 = ((address20 & 0xfffff) << 4) | (button4 & 0x0f);

  const pulsesUs: number[] = [];
  const gapsUs: number[] = [];
  for (let r = 0; r < repeats; r++) {
    for (let b = 23; b >= 0; b--) {
      const bit = (word24 >> b) & 1;
      pulsesUs.push(bit === 1 ? longUs : shortUs);
      gapsUs.push(bit === 1 ? shortUs : longUs);
    }
    // Sync pulse + long sync gap (~31 × shortUs)
    pulsesUs.push(shortUs);
    gapsUs.push(r === repeats - 1 ? 20_000 : shortUs * 28);
  }
  return { pulsesUs, gapsUs };
}

/**
 * Modulates an OOK pulse/gap sequence into complex baseband F32 IQ with AWGN
 * for deterministic unit tests and in-browser loopback verification.
 */
export function modulateIsmOokIq(options: {
  pulsesUs: readonly number[];
  gapsUs: readonly number[];
  sampleRateHz: number;
  freqOffsetHz?: number;
  snrDb?: number;
}): Float32Array {
  const { pulsesUs, gapsUs, sampleRateHz, freqOffsetHz = 0, snrDb = 22 } = options;
  const leadSamples = Math.round(sampleRateHz * 0.008); // 8 ms noise lead-in for floor estimation
  const tailSamples = Math.round(sampleRateHz * 0.02); // 20 ms silence to flush slicer

  let bodySamples = 0;
  for (let i = 0; i < pulsesUs.length; i++) {
    bodySamples += Math.round((pulsesUs[i] * sampleRateHz) / 1_000_000);
    bodySamples += Math.round(((gapsUs[i] ?? 0) * sampleRateHz) / 1_000_000);
  }

  const total = leadSamples + bodySamples + tailSamples;
  const iq = new Float32Array(total * 2);

  const amp = 0.5;
  const noiseStd = snrDb < 80 ? amp / Math.pow(10, snrDb / 20) / Math.SQRT2 : 0;

  let seed = 0x43392001;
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

  // Fill carrier envelope mask
  const mask = new Uint8Array(total);
  let cursor = leadSamples;
  for (let i = 0; i < pulsesUs.length; i++) {
    const pSamp = Math.round((pulsesUs[i] * sampleRateHz) / 1_000_000);
    const gSamp = Math.round(((gapsUs[i] ?? 0) * sampleRateHz) / 1_000_000);
    const endP = Math.min(total, cursor + pSamp);
    for (let k = cursor; k < endP; k++) mask[k] = 1;
    cursor = endP + gSamp;
  }

  let phase = 0;
  const phaseStep = (2 * Math.PI * freqOffsetHz) / sampleRateHz;
  for (let n = 0; n < total; n++) {
    let re = mask[n] ? amp * Math.cos(phase) : 0;
    let im = mask[n] ? amp * Math.sin(phase) : 0;
    phase += phaseStep;
    if (noiseStd > 0) {
      re += randNormal() * noiseStd;
      im += randNormal() * noiseStd;
    }
    iq[n * 2] = re;
    iq[n * 2 + 1] = im;
  }

  return iq;
}
