import type { DemodulatorMetadata } from '../../types/sdr';
import { DcBlocker, RealAudioResampler } from '../resampler';
import type { Demodulator } from './types';

/**
 * AM (Amplitude Modulation) envelope demodulator.
 *
 * Pipeline:
 *  1. Envelope detection: |I + jQ| = sqrt(I² + Q²)
 *  2. Low-pass anti-alias + audio bandwidth shaping & fractional resampling to audioSampleRateHz
 *  3. 35 Hz DC-blocking high-pass filter to strip unmodulated carrier DC
 */
export class AmDemodulator implements Demodulator {
  readonly meta: DemodulatorMetadata = {
    id: 'AM',
    label: 'AM',
    description: 'Amplitude Modulation (airband, broadcast, shortwave) — envelope detector with DC blocker',
    defaultBandwidthHz: 10_000,
    minBandwidthHz: 2_000,
    maxBandwidthHz: 24_000,
    sideband: 'symmetric',
    implemented: true,
  };

  private resampler = new RealAudioResampler(48_000, 48_000, 5_000);
  private dcBlocker = new DcBlocker(35, 48_000);
  private envScratch = new Float32Array(0);

  getPreferredInputRateHz(audioSampleRateHz: number): number {
    return audioSampleRateHz;
  }

  configure(inputSampleRateHz: number, bandwidthHz: number, audioSampleRateHz: number): void {
    const audioCutoff = Math.min(audioSampleRateHz * 0.42, Math.max(1_000, bandwidthHz * 0.5));
    this.resampler = new RealAudioResampler(inputSampleRateHz, audioSampleRateHz, audioCutoff);
    this.dcBlocker = new DcBlocker(35, audioSampleRateHz);
  }

  reset(): void {
    this.resampler.reset();
    this.dcBlocker.reset();
  }

  process(basebandIq: Float32Array, numComplexSamples: number, audioOut: Float32Array): number {
    if (this.envScratch.length < numComplexSamples) {
      this.envScratch = new Float32Array(numComplexSamples);
    }

    const env = this.envScratch;
    for (let n = 0; n < numComplexSamples; n++) {
      const i = basebandIq[n * 2];
      const q = basebandIq[n * 2 + 1];
      env[n] = Math.sqrt(i * i + q * q);
    }

    const outCount = this.resampler.process(env, numComplexSamples, audioOut);
    this.dcBlocker.processInPlace(audioOut, outCount);

    // Gentle nominal gain boost so typical AM modulation depth sits comfortably in [-0.5, 0.5]
    for (let i = 0; i < outCount; i++) {
      audioOut[i] *= 2.0;
    }
    return outCount;
  }
}
