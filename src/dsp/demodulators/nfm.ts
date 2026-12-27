import type { DemodulatorMetadata } from '../../types/sdr';
import { DcBlocker, OnePoleLowPass, RealAudioResampler } from '../resampler';
import type { Demodulator } from './types';

/**
 * NFM (Narrowband FM) quadrature polar discriminator.
 *
 * Pipeline:
 *  1. Polar discriminator: arg(z[n] * conj(z[n-1])) normalized to nominal ±5 kHz deviation
 *  2. Voice-band anti-aliasing LPF + fractional resampling to audioSampleRateHz
 *  3. 530 µs voice de-emphasis + 250 Hz CTCSS/DC high-pass filter
 */
export class NfmDemodulator implements Demodulator {
  readonly meta: DemodulatorMetadata = {
    id: 'NFM',
    label: 'NFM',
    description: 'Narrowband FM (VHF/UHF repeaters, NOAA weather, FRS/GMRS) — quadrature polar discriminator',
    defaultBandwidthHz: 12_500,
    minBandwidthHz: 4_000,
    maxBandwidthHz: 30_000,
    sideband: 'symmetric',
    implemented: true,
  };

  private prevI = 1;
  private prevQ = 0;
  private gain = 1;
  private resampler = new RealAudioResampler(48_000, 48_000, 3_500);
  private deEmphasis = new OnePoleLowPass(530e-6, 48_000);
  private highPass = new DcBlocker(250, 48_000);
  private discScratch = new Float32Array(0);

  getPreferredInputRateHz(audioSampleRateHz: number): number {
    return audioSampleRateHz;
  }

  configure(inputSampleRateHz: number, bandwidthHz: number, audioSampleRateHz: number): void {
    // Deviation scales with channel width: ~2.5 kHz for narrow 6.25 kHz, ~5 kHz for standard 12.5 kHz
    const maxDevHz = Math.max(2_500, Math.min(7_500, bandwidthHz * 0.4));
    this.gain = inputSampleRateHz / (2 * Math.PI * maxDevHz);
    const voiceCutoff = Math.min(4_500, Math.max(2_400, bandwidthHz * 0.35));
    this.resampler = new RealAudioResampler(inputSampleRateHz, audioSampleRateHz, voiceCutoff);
    this.deEmphasis = new OnePoleLowPass(530e-6, audioSampleRateHz);
    this.highPass = new DcBlocker(250, audioSampleRateHz);
  }

  reset(): void {
    this.prevI = 1;
    this.prevQ = 0;
    this.resampler.reset();
    this.deEmphasis.reset();
    this.highPass.reset();
  }

  process(basebandIq: Float32Array, numComplexSamples: number, audioOut: Float32Array): number {
    if (this.discScratch.length < numComplexSamples) {
      this.discScratch = new Float32Array(numComplexSamples);
    }

    const disc = this.discScratch;
    const gain = this.gain;
    let pI = this.prevI;
    let pQ = this.prevQ;

    for (let n = 0; n < numComplexSamples; n++) {
      const i = basebandIq[n * 2];
      const q = basebandIq[n * 2 + 1];
      // z[n] * conj(z[n-1])
      const re = i * pI + q * pQ;
      const im = q * pI - i * pQ;
      pI = i;
      pQ = q;
      disc[n] = (re === 0 && im === 0) ? 0 : Math.atan2(im, re) * gain;
    }

    this.prevI = pI;
    this.prevQ = pQ;

    const outCount = this.resampler.process(disc, numComplexSamples, audioOut);
    this.deEmphasis.processInPlace(audioOut, outCount);
    this.highPass.processInPlace(audioOut, outCount);

    for (let i = 0; i < outCount; i++) {
      audioOut[i] *= 0.65;
    }
    return outCount;
  }
}
