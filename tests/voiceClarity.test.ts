import { describe, expect, it } from 'vitest';
import { SpectralDenoiser } from '../src/dsp/audioPost';
import {
  AdaptiveNotchFilter,
  ImpulseNoiseBlanker,
  VoiceClarityEq,
} from '../src/dsp/voiceClarity';

function rms(buf: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
  return Math.sqrt(sum / Math.max(1, buf.length));
}

describe('Classical SDR Voice Clarity DSP', () => {
  it('blanks sharp complex IQ impulses without disturbing normal signal amplitude', () => {
    const nb = new ImpulseNoiseBlanker();
    nb.configure(true, 10);

    const n = 2000;
    const iq = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      iq[2 * i] = 0.08 * Math.cos(0.1 * i);
      iq[2 * i + 1] = 0.08 * Math.sin(0.1 * i);
    }
    // Inject a massive impulse spike after avgPower has settled
    iq[2 * 1500] = 0.95;
    iq[2 * 1500 + 1] = 0.95;

    nb.processInPlace(iq, n);

    const blankedMag = Math.hypot(iq[2 * 1500], iq[2 * 1500 + 1]);
    expect(blankedMag).toBeLessThan(0.12);
    // Clean sample later remains intact
    const cleanMag = Math.hypot(iq[2 * 1800], iq[2 * 1800 + 1]);
    expect(cleanMag).toBeCloseTo(0.08, 2);
  });

  it('automatically notches out a steady heterodyne whistle by >20 dB via NLMS', () => {
    const notch = new AdaptiveNotchFilter();
    notch.configure(true);

    const fs = 48_000;
    const n = 14_400; // 300 ms
    const buf = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      buf[i] = 0.4 * Math.sin((2 * Math.PI * 1800 * i) / fs);
    }
    const inputRms = rms(buf.subarray(0, 2000));
    notch.processInPlace(buf, n);
    const residualRms = rms(buf.subarray(n - 2000));

    // > 20 dB cancellation (10x amplitude reduction)
    expect(residualRms).toBeLessThan(inputRms * 0.1);
  });

  it('attenuates sub-300 Hz rumble and >3 kHz hiss while boosting 2.2 kHz presence', () => {
    const fs = 48_000;
    const makeSine = (freqHz: number) => {
      const buf = new Float32Array(4800);
      for (let i = 0; i < buf.length; i++) {
        buf[i] = 0.5 * Math.sin((2 * Math.PI * freqHz * i) / fs);
      }
      return buf;
    };

    const measureGainDb = (freqHz: number) => {
      const eq = new VoiceClarityEq(fs);
      eq.configure(fs, true, 6.0);
      const buf = makeSine(freqHz);
      const inRms = rms(buf.subarray(2400));
      eq.processInPlace(buf, buf.length);
      const outRms = rms(buf.subarray(2400));
      return 20 * Math.log10(outRms / inRms);
    };

    // 80 Hz rumble & 8 kHz hiss heavily rejected (> 20 dB)
    expect(measureGainDb(80)).toBeLessThan(-20);
    expect(measureGainDb(8000)).toBeLessThan(-20);
    // 1 kHz midrange near unity
    const g1k = measureGainDb(1000);
    expect(g1k).toBeGreaterThan(-2);
    expect(g1k).toBeLessThan(2);
    // 2.2 kHz consonant presence boosted above 1 kHz
    expect(measureGainDb(2200)).toBeGreaterThan(g1k + 3.0);
  });

  it('keeps MMSE-LSA Wet/Dry blend phase-aligned with zero comb cancellation on a clean tone', () => {
    const nr = new SpectralDenoiser();
    nr.configure(true, 0.4, 0.5); // 50% wet / 50% dry

    const fs = 48_000;
    const n = 4096;
    const tone = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      tone[i] = 0.5 * Math.sin((2 * Math.PI * 1500 * i) / fs);
    }
    const inRms = rms(tone.subarray(2048));
    nr.processInPlace(tone, n);
    const outRms = rms(tone.subarray(2048));

    // If wet and dry were misaligned, 1500 Hz would suffer heavy phase cancellation.
    // Phase-aligned blend preserves amplitude cleanly.
    expect(outRms).toBeGreaterThan(inRms * 0.45);
  });
});
