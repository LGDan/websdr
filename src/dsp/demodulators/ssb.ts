import type { DemodulatorMetadata } from '../../types/sdr';
import { DcBlocker, RealAudioResampler } from '../resampler';
import type { Demodulator } from './types';

/**
 * SSB (Single Sideband — LSB & USB) Weaver demodulator.
 *
 * Works in tandem with DspPipeline's sideband-centered channelizer:
 *  - For USB, DspPipeline shifts [0, +bw] -> [-bw/2, +bw/2] and LPF rejects LSB.
 *    We mix UP by +bw/2 and take the real part: Re(z * exp(+j*ph)) = I*cos - Q*sin.
 *  - For LSB, DspPipeline shifts [-bw, 0] -> [-bw/2, +bw/2] and LPF rejects USB.
 *    We mix DOWN by -bw/2 and take the real part: Re(z * exp(-j*ph)) = I*cos + Q*sin.
 *  - Followed by fractional resampling to audioSampleRateHz and a 200 Hz voice HPF.
 */
export class SsbDemodulator implements Demodulator {
  readonly meta: DemodulatorMetadata;

  private readonly mode: 'LSB' | 'USB';
  private bfoPhase = 0;
  private bfoInc = 0;
  private resampler = new RealAudioResampler(48_000, 48_000, 2_700);
  private highPass = new DcBlocker(200, 48_000);
  private audioScratch = new Float32Array(0);

  constructor(mode: 'LSB' | 'USB') {
    this.mode = mode;
    this.meta = {
      id: mode,
      label: mode,
      description:
        mode === 'USB'
          ? 'Upper Sideband (HF >10 MHz, VHF/UHF weak-signal, digital) — Weaver SSB demodulator'
          : 'Lower Sideband (HF <10 MHz amateur voice) — Weaver SSB demodulator',
      defaultBandwidthHz: 2_700,
      minBandwidthHz: 500,
      maxBandwidthHz: 6_000,
      sideband: mode === 'USB' ? 'upper' : 'lower',
      implemented: true,
    };
  }

  getPreferredInputRateHz(audioSampleRateHz: number): number {
    return audioSampleRateHz;
  }

  configure(inputSampleRateHz: number, bandwidthHz: number, audioSampleRateHz: number): void {
    const bfoFreqHz = bandwidthHz * 0.5;
    this.bfoInc = (2 * Math.PI * bfoFreqHz) / Math.max(1, inputSampleRateHz);
    const cutoffHz = Math.min(audioSampleRateHz * 0.42, Math.max(500, bandwidthHz + 200));
    this.resampler = new RealAudioResampler(inputSampleRateHz, audioSampleRateHz, cutoffHz);
    this.highPass = new DcBlocker(200, audioSampleRateHz);
  }

  reset(): void {
    this.bfoPhase = 0;
    this.resampler.reset();
    this.highPass.reset();
  }

  process(basebandIq: Float32Array, numComplexSamples: number, audioOut: Float32Array): number {
    if (this.audioScratch.length < numComplexSamples) {
      this.audioScratch = new Float32Array(numComplexSamples);
    }

    const scratch = this.audioScratch;
    let ph = this.bfoPhase;
    const inc = this.bfoInc;
    const twoPi = Math.PI * 2;
    const isUsb = this.mode === 'USB';

    for (let n = 0; n < numComplexSamples; n++) {
      const i = basebandIq[n * 2];
      const q = basebandIq[n * 2 + 1];
      const c = Math.cos(ph);
      const s = Math.sin(ph);
      // USB: Re((i + jq)(c + js)) = i*c - q*s
      // LSB: Re((i + jq)(c - js)) = i*c + q*s
      scratch[n] = isUsb ? i * c - q * s : i * c + q * s;
      ph += inc;
      if (ph > twoPi) ph -= twoPi;
    }
    this.bfoPhase = ph;

    const outCount = this.resampler.process(scratch, numComplexSamples, audioOut);
    this.highPass.processInPlace(audioOut, outCount);

    for (let i = 0; i < outCount; i++) {
      audioOut[i] *= 1.8;
    }
    return outCount;
  }
}
