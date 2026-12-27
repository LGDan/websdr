import type { DemodulatorMetadata, RdsSnapshot } from '../../types/sdr';
import { RdsParser } from '../rds/rdsParser';
import { RdsPhy } from '../rds/rdsPhy';
import { DcBlocker, OnePoleLowPass, RealAudioResampler } from '../resampler';
import type { Demodulator } from './types';

/**
 * WFM (Wideband Broadcast FM) mono demodulator.
 *
 * Pipeline:
 *  1. Receive wideband intermediate baseband (~240–256 kHz)
 *  2. Quadrature polar discriminator normalized to ±75 kHz broadcast FM deviation
 *  3. 15 kHz mono audio LPF + exact fractional resampler to audioSampleRateHz (48 kHz)
 *  4. 75 µs broadcast FM de-emphasis IIR filter + 25 Hz DC blocker
 */
export class WfmDemodulator implements Demodulator {
  readonly meta: DemodulatorMetadata = {
    id: 'WFM',
    label: 'WFM',
    description: 'Wideband FM broadcast (88–108 MHz) — quadrature discriminator with 15 kHz LPF & 75 µs de-emphasis',
    defaultBandwidthHz: 200_000,
    minBandwidthHz: 80_000,
    maxBandwidthHz: 260_000,
    sideband: 'symmetric',
    implemented: true,
  };

  private prevI = 1;
  private prevQ = 0;
  private gain = 1;
  private lastInputRateHz = 240_000;
  private resampler = new RealAudioResampler(240_000, 48_000, 15_000);
  private deEmphasis = new OnePoleLowPass(75e-6, 48_000);
  private dcBlocker = new DcBlocker(25, 48_000);
  private mpxScratch = new Float32Array(0);
  private rdsPhy = new RdsPhy(240_000);
  private rdsParser = new RdsParser();
  private readonly onRdsBit = (bit: number) => {
    this.rdsParser.pushBit(bit);
  };

  getPreferredInputRateHz(audioSampleRateHz: number): number {
    // Keep ~240 kHz intermediate rate for full ±75 kHz FM deviation headroom
    return Math.max(240_000, audioSampleRateHz * 5);
  }

  configure(inputSampleRateHz: number, _bandwidthHz: number, audioSampleRateHz: number): void {
    const maxDevHz = 75_000;
    this.gain = inputSampleRateHz / (2 * Math.PI * maxDevHz);
    this.resampler = new RealAudioResampler(inputSampleRateHz, audioSampleRateHz, 15_000);
    // 75 µs de-emphasis (Americas standard; 50 µs for EU can be exposed as a future setting)
    this.deEmphasis = new OnePoleLowPass(75e-6, audioSampleRateHz);
    this.dcBlocker = new DcBlocker(25, audioSampleRateHz);
    if (Math.abs(inputSampleRateHz - this.lastInputRateHz) > 1) {
      this.lastInputRateHz = inputSampleRateHz;
      this.rdsPhy.configure(inputSampleRateHz);
    }
  }

  reset(): void {
    this.prevI = 1;
    this.prevQ = 0;
    this.resampler.reset();
    this.deEmphasis.reset();
    this.dcBlocker.reset();
    this.rdsPhy.reset();
    this.rdsParser.reset();
  }

  resetRds(): void {
    this.rdsPhy.reset();
    this.rdsParser.reset();
  }

  getRdsSnapshot(): RdsSnapshot {
    return this.rdsParser.getSnapshot(this.rdsPhy.stereoPilot);
  }

  process(basebandIq: Float32Array, numComplexSamples: number, audioOut: Float32Array): number {
    if (this.mpxScratch.length < numComplexSamples) {
      this.mpxScratch = new Float32Array(numComplexSamples);
    }

    const mpx = this.mpxScratch;
    const gain = this.gain;
    let pI = this.prevI;
    let pQ = this.prevQ;

    for (let n = 0; n < numComplexSamples; n++) {
      const i = basebandIq[n * 2];
      const q = basebandIq[n * 2 + 1];
      const re = i * pI + q * pQ;
      const im = q * pI - i * pQ;
      pI = i;
      pQ = q;
      mpx[n] = (re === 0 && im === 0) ? 0 : Math.atan2(im, re) * gain;
    }

    this.prevI = pI;
    this.prevQ = pQ;

    // Decode 57 kHz RDS subcarrier & 19 kHz stereo pilot from raw FM MPX baseband
    this.rdsPhy.processMpx(mpx, numComplexSamples, this.onRdsBit);

    const outCount = this.resampler.process(mpx, numComplexSamples, audioOut);
    this.deEmphasis.processInPlace(audioOut, outCount);
    this.dcBlocker.processInPlace(audioOut, outCount);

    for (let i = 0; i < outCount; i++) {
      audioOut[i] *= 0.65;
    }
    return outCount;
  }
}
