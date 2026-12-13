import type { DeviceInfo, DirectSamplingMode } from '../../types/sdr';
import type { IQSource, IqChunkCallback } from '../iqSource';
import { R820T_GAINS_TENTHS_DB } from '../rtl2832u/r820t';

interface SimulatedStation {
  label: string;
  freqHz: number;
  kind: 'wfm' | 'am' | 'nfm' | 'ssb' | 'cw';
  amplitude: number;
  modFreqHz: number;
  deviationHz: number;
}

/**
 * Simulated wideband RF signals around 100 MHz FM broadcast band and 144 MHz 2m band
 * so you can develop, tune, zoom, and test the waterfall & demodulator pipeline without hardware.
 */
const SIMULATED_STATIONS: readonly SimulatedStation[] = [
  { label: 'WFM 99.5', freqHz: 99_500_000, kind: 'wfm', amplitude: 0.28, modFreqHz: 440, deviationHz: 75_000 },
  { label: 'WFM 100.1', freqHz: 100_100_000, kind: 'wfm', amplitude: 0.36, modFreqHz: 660, deviationHz: 75_000 },
  { label: 'AM 100.45', freqHz: 100_450_000, kind: 'am', amplitude: 0.22, modFreqHz: 1_000, deviationHz: 0 },
  { label: 'NFM 100.625', freqHz: 100_625_000, kind: 'nfm', amplitude: 0.20, modFreqHz: 800, deviationHz: 5_000 },
  { label: 'USB 99.85', freqHz: 99_850_000, kind: 'ssb', amplitude: 0.16, modFreqHz: 1_200, deviationHz: 0 },
  { label: 'CW Beacon', freqHz: 100_820_000, kind: 'cw', amplitude: 0.24, modFreqHz: 2, deviationHz: 0 },
  { label: '2m Repeater', freqHz: 146_520_000, kind: 'nfm', amplitude: 0.30, modFreqHz: 1_000, deviationHz: 5_000 },
  { label: 'Airband AM', freqHz: 121_500_000, kind: 'am', amplitude: 0.25, modFreqHz: 700, deviationHz: 0 },
];

/**
 * Synthetic I/Q generator implementing IQSource.
 * Generates realistic quantized 8-bit unsigned IQ buffers with AWGN noise floor,
 * DC spike, gain scaling, and live modulated carriers.
 */
export class SyntheticIqSource implements IQSource {
  readonly info: DeviceInfo = {
    source: 'synthetic',
    name: 'Synthetic RF Simulator (Demo)',
    manufacturer: 'WebSDR Virtual',
    tunerName: 'Virtual R820T2 (Simulated)',
    gainsTenthsDb: R820T_GAINS_TENTHS_DB,
    minFreqHz: 500_000,
    maxFreqHz: 1_766_000_000,
    supportsDirectSampling: true,
    supportsBiasTee: true,
  };

  private centerFreqHz = 100_000_000;
  private sampleRateHz = 2_048_000;
  private gainTenthsDb = 280;
  private autoGain = false;
  private ppmCorrection = 0;
  private _isStreaming = false;
  private timerId: ReturnType<typeof setInterval> | null = null;
  private sampleIndex = 0;
  private fmPhases = new Float64Array(SIMULATED_STATIONS.length);
  private rngState = 0x12345678;

  get isStreaming(): boolean {
    return this._isStreaming;
  }

  async setCenterFrequency(freqHz: number): Promise<number> {
    this.centerFreqHz = freqHz;
    return freqHz;
  }

  async setSampleRate(sampleRateHz: number): Promise<number> {
    this.sampleRateHz = sampleRateHz;
    return sampleRateHz;
  }

  async setGain(gainTenthsDb: number): Promise<number> {
    this.gainTenthsDb = gainTenthsDb;
    return gainTenthsDb;
  }

  async setAutoGain(enabled: boolean): Promise<void> {
    this.autoGain = enabled;
  }

  async setPpmCorrection(ppm: number): Promise<void> {
    this.ppmCorrection = ppm;
  }

  async setDirectSampling(_mode: DirectSamplingMode): Promise<void> {
    // No-op for simulator
  }

  async setBiasTee(_enabled: boolean): Promise<void> {
    // No-op for simulator
  }

  async startStreaming(onChunk: IqChunkCallback): Promise<void> {
    if (this._isStreaming) return;
    this._isStreaming = true;

    const frameIntervalMs = 25; // 40 chunks/sec
    this.timerId = setInterval(() => {
      if (!this._isStreaming) return;
      const numSamples = Math.min(32_768, Math.max(4096, Math.round((this.sampleRateHz * frameIntervalMs) / 1000)));
      const buf = this.generateChunk(numSamples);
      onChunk(buf);
    }, frameIntervalMs);
  }

  async stopStreaming(): Promise<void> {
    this._isStreaming = false;
    if (this.timerId !== null) {
      clearInterval(this.timerId);
      this.timerId = null;
    }
  }

  async close(): Promise<void> {
    await this.stopStreaming();
  }

  private nextFastUniform(): number {
    // Xorshift32 for deterministic, allocation-free noise
    let x = this.rngState;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rngState = x >>> 0;
    return (this.rngState / 0xffffffff) * 2 - 1;
  }

  private generateChunk(numSamples: number): Uint8Array {
    const out = new Uint8Array(numSamples * 2);
    const fs = this.sampleRateHz;
    const halfFs = fs * 0.48;
    const effectiveGainDb = this.autoGain ? 28 : this.gainTenthsDb / 10;
    const gainLinear = Math.pow(10, (effectiveGainDb - 28) / 20);
    const noiseAmp = Math.min(0.35, 0.045 * Math.sqrt(gainLinear));
    const ppmShift = 1 + this.ppmCorrection / 1_000_000;

    // Pre-filter stations currently inside the visible Nyquist bandwidth
    const visible: { station: SimulatedStation; index: number; offsetHz: number }[] = [];
    for (let s = 0; s < SIMULATED_STATIONS.length; s++) {
      const st = SIMULATED_STATIONS[s];
      const offsetHz = st.freqHz * ppmShift - this.centerFreqHz;
      if (Math.abs(offsetHz) < halfFs) {
        visible.push({ station: st, index: s, offsetHz });
      }
    }

    const twoPi = Math.PI * 2;
    const invFs = 1 / fs;

    for (let n = 0; n < numSamples; n++) {
      const t = (this.sampleIndex + n) * invFs;
      // Slight DC offset (realistic RTL2832U behavior) + broadband noise
      let re = 0.012 + (this.nextFastUniform() + this.nextFastUniform()) * 0.5 * noiseAmp;
      let im = -0.008 + (this.nextFastUniform() + this.nextFastUniform()) * 0.5 * noiseAmp;

      for (let v = 0; v < visible.length; v++) {
        const { station, index, offsetHz } = visible[v];
        const amp = Math.min(0.85, station.amplitude * gainLinear);

        if (station.kind === 'wfm' || station.kind === 'nfm') {
          const mod = Math.sin(twoPi * station.modFreqHz * t) + 0.35 * Math.sin(twoPi * (station.modFreqHz * 1.5) * t);
          const instFreq = offsetHz + station.deviationHz * mod;
          this.fmPhases[index] += twoPi * instFreq * invFs;
          if (this.fmPhases[index] > 1e6 || this.fmPhases[index] < -1e6) {
            this.fmPhases[index] %= twoPi;
          }
          const ph = this.fmPhases[index];
          re += amp * Math.cos(ph);
          im += amp * Math.sin(ph);
        } else if (station.kind === 'am') {
          const env = 1 + 0.65 * Math.sin(twoPi * station.modFreqHz * t);
          const ph = twoPi * offsetHz * t;
          re += amp * env * Math.cos(ph);
          im += amp * env * Math.sin(ph);
        } else if (station.kind === 'ssb') {
          // Single-sideband upper tone at offsetHz + modFreqHz
          const ph = twoPi * (offsetHz + station.modFreqHz) * t;
          re += amp * Math.cos(ph);
          im += amp * Math.sin(ph);
        } else if (station.kind === 'cw') {
          const key = Math.sin(twoPi * station.modFreqHz * t) > 0 ? 1 : 0;
          if (key > 0) {
            const ph = twoPi * offsetHz * t;
            re += amp * Math.cos(ph);
            im += amp * Math.sin(ph);
          }
        }
      }

      // Quantize [-1, +1] -> uint8 [0, 255] centered at 127.5
      const qi = Math.max(0, Math.min(255, Math.round(re * 127.5 + 127.5)));
      const qq = Math.max(0, Math.min(255, Math.round(im * 127.5 + 127.5)));
      out[2 * n] = qi;
      out[2 * n + 1] = qq;
    }

    this.sampleIndex += numSamples;
    return out;
  }
}
