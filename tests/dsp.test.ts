import { describe, expect, it } from 'vitest';
import { AudioAgc, SpectralDenoiser, SquelchGate } from '../src/dsp/audioPost';
import { ChannelDecimator, designLowPassFir } from '../src/dsp/decimator';
import { AmDemodulator } from '../src/dsp/demodulators/am';
import { NfmDemodulator } from '../src/dsp/demodulators/nfm';
import { defaultDemodulatorRegistry } from '../src/dsp/demodulators/registry';
import { WfmDemodulator } from '../src/dsp/demodulators/wfm';
import { ComplexFft } from '../src/dsp/fft';
import { ComplexNco } from '../src/dsp/nco';
import { DspPipeline, type DspPipelineConfig } from '../src/dsp/pipeline';

/** Helper: measures the Goertzel magnitude of a real audio buffer at a target frequency. */
function measureToneMagnitude(samples: Float32Array, sampleRateHz: number, targetHz: number): number {
  const n = samples.length;
  let re = 0;
  let im = 0;
  const w = (2 * Math.PI * targetHz) / sampleRateHz;
  for (let i = 0; i < n; i++) {
    re += samples[i] * Math.cos(w * i);
    im -= samples[i] * Math.sin(w * i);
  }
  return (2 * Math.hypot(re, im)) / n;
}

function makeBaseConfig(overrides: Partial<DspPipelineConfig> = {}): DspPipelineConfig {
  return {
    centerFreqHz: 100_000_000,
    sampleRateHz: 1_024_000,
    audioSampleRateHz: 48_000,
    fftSize: 1024,
    fftSmoothing: 0.5,
    dcRemoval: true,
    vfoOffsetHz: 100_000,
    mode: 'NFM',
    bandwidthHz: 12_500,
    demodPlaying: true,
    squelchEnabled: true,
    squelchDb: -80,
    audioAgc: 'medium',
    clarityBypass: false,
    noiseBlankerEnabled: false,
    noiseBlankerThreshold: 10,
    autoNotchEnabled: false,
    voiceEqEnabled: false,
    voiceEqPresenceDb: 4.5,
    denoiseEngine: 'off',
    denoiseStrength: 0.5,
    denoiseMix: 0.85,
    loraDecoderEnabled: false,
    loraBandwidthHz: 125_000,
    loraBurstThresholdDb: 7,
    adsbDecoderEnabled: false,
    adsbIncludeDf11: false,
    adsbMinSnrDb: 3.5,
    ...overrides,
  };
}

describe('ComplexFft', () => {
  it('places a positive complex tone at the exact expected FFT-shifted bin', () => {
    const fftSize = 1024;
    const sampleRate = 1_024_000;
    const toneFreq = 128_000; // +Fs/8 -> bin 512 + 128 = 640
    const iq = new Float32Array(fftSize * 2);

    for (let n = 0; n < fftSize; n++) {
      const ph = (2 * Math.PI * toneFreq * n) / sampleRate;
      iq[2 * n] = Math.cos(ph);
      iq[2 * n + 1] = Math.sin(ph);
    }

    const fft = new ComplexFft(fftSize);
    const bins = new Float32Array(fftSize);
    fft.computePowerSpectrumDb(iq, 0, bins);

    let peakBin = 0;
    for (let i = 1; i < fftSize; i++) {
      if (bins[i] > bins[peakBin]) peakBin = i;
    }

    expect(peakBin).toBe(640);
    expect(bins[peakBin]).toBeGreaterThan(-1);
    expect(bins[peakBin]).toBeLessThan(0.5);
  });

  it('places a negative complex tone in the lower half of the shifted spectrum', () => {
    const fftSize = 512;
    const toneBinOffset = -64; // -Fs/8 -> bin 256 - 64 = 192
    const iq = new Float32Array(fftSize * 2);
    for (let n = 0; n < fftSize; n++) {
      const ph = (2 * Math.PI * toneBinOffset * n) / fftSize;
      iq[2 * n] = Math.cos(ph);
      iq[2 * n + 1] = Math.sin(ph);
    }

    const fft = new ComplexFft(fftSize);
    const bins = new Float32Array(fftSize);
    fft.computePowerSpectrumDb(iq, 0, bins);

    let peakBin = 0;
    for (let i = 1; i < fftSize; i++) {
      if (bins[i] > bins[peakBin]) peakBin = i;
    }
    expect(peakBin).toBe(192);
  });
});

describe('ComplexNco and ChannelDecimator', () => {
  it('designs unity-DC-gain low-pass FIR filters', () => {
    const coeffs = designLowPassFir(0.15, 31);
    let sum = 0;
    for (let i = 0; i < coeffs.length; i++) sum += coeffs[i];
    expect(sum).toBeCloseTo(1.0, 5);
  });

  it('shifts an offset carrier to baseband DC and preserves in-band power after decimation', () => {
    const fs = 1_024_000;
    const offsetHz = 150_000;
    const numSamples = 4096;
    const iq = new Float32Array(numSamples * 2);
    for (let n = 0; n < numSamples; n++) {
      const ph = (2 * Math.PI * offsetHz * n) / fs;
      iq[2 * n] = Math.cos(ph);
      iq[2 * n + 1] = Math.sin(ph);
    }

    const nco = new ComplexNco();
    nco.configure(offsetHz, fs);
    const shifted = new Float32Array(numSamples * 2);
    nco.mix(iq, numSamples, shifted);

    const decimator = new ChannelDecimator(fs, 48_000, 12_500);
    const out = new Float32Array(numSamples * 2);
    const outCount = decimator.process(shifted, numSamples, out);

    expect(outCount).toBeGreaterThan(50);
    const tailIdx = (outCount - 1) * 2;
    const mag = Math.hypot(out[tailIdx], out[tailIdx + 1]);
    expect(mag).toBeGreaterThan(0.95);
    expect(mag).toBeLessThan(1.05);
  });
});

describe('Demodulators (AM, NFM, WFM, LSB, USB)', () => {
  it('marks all five registered modes as implemented', () => {
    const modes = defaultDemodulatorRegistry.listModes();
    expect(modes.map((m) => m.id)).toEqual(expect.arrayContaining(['AM', 'NFM', 'WFM', 'LSB', 'USB']));
    for (const m of modes) {
      expect(m.implemented).toBe(true);
    }
  });

  it('demodulates a 1 kHz AM envelope signal and removes carrier DC', () => {
    const inRate = 64_000; // non-integer multiple of 48 kHz to exercise fractional resampler
    const audioRate = 48_000;
    const n = 6400; // 100 ms
    const iq = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      const env = 0.5 * (1 + 0.6 * Math.sin((2 * Math.PI * 1000 * i) / inRate));
      iq[2 * i] = env;
      iq[2 * i + 1] = 0;
    }

    const demod = new AmDemodulator();
    demod.configure(inRate, 10_000, audioRate);
    const audio = new Float32Array(n);
    const outCount = demod.process(iq, n, audio);

    expect(outCount).toBeGreaterThan(4500);
    // Analyze steady-state second half
    const steady = audio.subarray(Math.floor(outCount * 0.5), outCount);
    const mag1k = measureToneMagnitude(steady, audioRate, 1000);
    const mag2k = measureToneMagnitude(steady, audioRate, 2000);
    expect(mag1k).toBeGreaterThan(0.35);
    expect(mag1k / Math.max(1e-6, mag2k)).toBeGreaterThan(15);
  });

  it('demodulates a 1 kHz NFM signal via quadrature polar discriminator', () => {
    const inRate = 64_000;
    const audioRate = 48_000;
    const n = 6400;
    const iq = new Float32Array(n * 2);
    let ph = 0;
    for (let i = 0; i < n; i++) {
      const instFreq = 3500 * Math.sin((2 * Math.PI * 1000 * i) / inRate);
      ph += (2 * Math.PI * instFreq) / inRate;
      iq[2 * i] = 0.5 * Math.cos(ph);
      iq[2 * i + 1] = 0.5 * Math.sin(ph);
    }

    const demod = new NfmDemodulator();
    demod.configure(inRate, 12_500, audioRate);
    const audio = new Float32Array(n);
    const outCount = demod.process(iq, n, audio);

    const steady = audio.subarray(Math.floor(outCount * 0.5), outCount);
    const mag1k = measureToneMagnitude(steady, audioRate, 1000);
    const mag3k = measureToneMagnitude(steady, audioRate, 3000);
    expect(mag1k).toBeGreaterThan(0.1);
    expect(mag1k / Math.max(1e-6, mag3k)).toBeGreaterThan(10);
  });

  it('demodulates a 1 kHz WFM broadcast signal from 256 kHz baseband to exact 48 kHz audio', () => {
    const inRate = 256_000; // exact intermediate rate produced from 2.048 MSPS / 8
    const audioRate = 48_000;
    const n = 25_600; // 100 ms
    const iq = new Float32Array(n * 2);
    let ph = 0;
    for (let i = 0; i < n; i++) {
      const instFreq = 50_000 * Math.sin((2 * Math.PI * 1000 * i) / inRate);
      ph += (2 * Math.PI * instFreq) / inRate;
      iq[2 * i] = 0.6 * Math.cos(ph);
      iq[2 * i + 1] = 0.6 * Math.sin(ph);
    }

    const demod = new WfmDemodulator();
    demod.configure(inRate, 200_000, audioRate);
    const audio = new Float32Array(6000);
    const outCount = demod.process(iq, n, audio);

    // 100 ms at 48 kHz should produce ~4800 samples (not 5120!)
    expect(outCount).toBeGreaterThan(4750);
    expect(outCount).toBeLessThan(4850);

    const steady = audio.subarray(Math.floor(outCount * 0.4), outCount);
    const mag1k = measureToneMagnitude(steady, audioRate, 1000);
    const mag2k = measureToneMagnitude(steady, audioRate, 2000);
    expect(mag1k).toBeGreaterThan(0.25);
    expect(mag1k / Math.max(1e-6, mag2k)).toBeGreaterThan(20);
  });

  it('recovers USB and LSB tones at exact audio pitch through DspPipeline while rejecting opposite sideband', () => {
    const fs = 256_000;
    const audioRate = 48_000;
    const vfoOffsetHz = 20_000;
    const n = 32_768; // ~128 ms

    // Upper sideband tone at vfo + 1000 Hz, plus opposite-sideband interferer at vfo - 1600 Hz
    const rawUsb = new Uint8Array(n * 2);
    for (let i = 0; i < n; i++) {
      const phUsb = (2 * Math.PI * (vfoOffsetHz + 1000) * i) / fs;
      const phInt = (2 * Math.PI * (vfoOffsetHz - 1600) * i) / fs;
      const re = 0.35 * Math.cos(phUsb) + 0.35 * Math.cos(phInt);
      const im = 0.35 * Math.sin(phUsb) + 0.35 * Math.sin(phInt);
      rawUsb[2 * i] = Math.round(re * 127.5 + 127.5);
      rawUsb[2 * i + 1] = Math.round(im * 127.5 + 127.5);
    }

    const usbPipe = new DspPipeline(
      makeBaseConfig({
        sampleRateHz: fs,
        audioSampleRateHz: audioRate,
        vfoOffsetHz,
        mode: 'USB',
        bandwidthHz: 2_700,
        squelchEnabled: false,
        audioAgc: 'off',
      }),
    );

    const usbRes = usbPipe.processU8Chunk(rawUsb, fs);
    expect(usbRes.audioSamples).not.toBeNull();
    const usbAudio = usbRes.audioSamples!;
    const usbSteady = usbAudio.subarray(Math.floor(usbAudio.length * 0.4));
    const usbWant = measureToneMagnitude(usbSteady, audioRate, 1000);
    const usbReject = measureToneMagnitude(usbSteady, audioRate, 1600);
    expect(usbWant).toBeGreaterThan(0.15);
    expect(usbWant / Math.max(1e-6, usbReject)).toBeGreaterThan(10);

    // Same RF buffer tuned in LSB mode should recover the 1600 Hz lower sideband and reject 1000 Hz USB
    const lsbPipe = new DspPipeline(
      makeBaseConfig({
        sampleRateHz: fs,
        audioSampleRateHz: audioRate,
        vfoOffsetHz,
        mode: 'LSB',
        bandwidthHz: 2_700,
        squelchEnabled: false,
        audioAgc: 'off',
      }),
    );

    const lsbRes = lsbPipe.processU8Chunk(rawUsb, fs);
    const lsbAudio = lsbRes.audioSamples!;
    const lsbSteady = lsbAudio.subarray(Math.floor(lsbAudio.length * 0.4));
    const lsbWant = measureToneMagnitude(lsbSteady, audioRate, 1600);
    const lsbReject = measureToneMagnitude(lsbSteady, audioRate, 1000);
    expect(lsbWant).toBeGreaterThan(0.15);
    expect(lsbWant / Math.max(1e-6, lsbReject)).toBeGreaterThan(10);
  });
});

describe('Audio Post-Processing (Squelch, Hang-AGC, Spectral Denoiser)', () => {
  it('mutes below squelch threshold and opens cleanly above threshold', () => {
    const sq = new SquelchGate(48_000);
    sq.configure(48_000, true, -70);

    const bufClosed = new Float32Array(2048).fill(0.5);
    const open1 = sq.processInPlace(bufClosed, bufClosed.length, -85);
    expect(open1).toBe(false);
    expect(bufClosed[2047]).toBe(0);

    const bufOpen = new Float32Array(2048).fill(0.5);
    const open2 = sq.processInPlace(bufOpen, bufOpen.length, -50);
    expect(open2).toBe(true);
    expect(bufOpen[2047]).toBeCloseTo(0.5, 4);
  });

  it('boosts weak audio and limits hot audio via Hang-AGC', () => {
    const agc = new AudioAgc(48_000, 'fast');
    const weak = new Float32Array(9600);
    for (let i = 0; i < weak.length; i++) {
      weak[i] = 0.03 * Math.sin((2 * Math.PI * 1000 * i) / 48_000);
    }
    agc.processInPlace(weak, weak.length);
    const tailPeakWeak = Math.max(...Array.from(weak.subarray(6000)).map(Math.abs));
    expect(tailPeakWeak).toBeGreaterThan(0.2);
    expect(agc.gainDb).toBeGreaterThan(10);

    const hot = new Float32Array(4800);
    for (let i = 0; i < hot.length; i++) {
      hot[i] = 2.5 * Math.sin((2 * Math.PI * 1000 * i) / 48_000);
    }
    agc.processInPlace(hot, hot.length);
    const tailPeakHot = Math.max(...Array.from(hot.subarray(3000)).map(Math.abs));
    expect(tailPeakHot).toBeLessThan(0.6);
  });

  it('attenuates broadband stationary noise while preserving a narrowband tone in SpectralDenoiser', () => {
    const nr = new SpectralDenoiser();
    nr.configure(true, 0.85);

    // Deterministic LCG broadband noise
    let seed = 42;
    const nextNoise = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return (seed / 0xffffffff - 0.5) * 0.25;
    };

    // Prime noise estimator with 4096 samples of pure noise
    const noiseOnly = new Float32Array(4096);
    for (let i = 0; i < noiseOnly.length; i++) noiseOnly[i] = nextNoise();
    const origNoisePower =
      noiseOnly.reduce((acc, v) => acc + v * v, 0) / noiseOnly.length;
    nr.processInPlace(noiseOnly, noiseOnly.length);
    const denoisedNoisePower =
      noiseOnly.subarray(2048).reduce((acc, v) => acc + v * v, 0) / 2048;

    // Noise floor power should drop substantially (> 8 dB reduction)
    expect(denoisedNoisePower).toBeLessThan(origNoisePower * 0.16);

    // Feed 1 kHz tone embedded in the same noise
    const mixed = new Float32Array(4096);
    for (let i = 0; i < mixed.length; i++) {
      mixed[i] = 0.45 * Math.sin((2 * Math.PI * 1000 * i) / 48_000) + nextNoise();
    }
    nr.processInPlace(mixed, mixed.length);
    const toneMag = measureToneMagnitude(mixed.subarray(1024), 48_000, 1000);
    expect(toneMag).toBeGreaterThan(0.32);
  });

  it('skips audio output while keeping waterfall spectrum running when demodPlaying is false', () => {
    const pipeline = new DspPipeline(makeBaseConfig({ demodPlaying: false }));
    const raw = new Uint8Array(4096 * 2).fill(128);
    const res = pipeline.processU8Chunk(raw, 1_024_000);
    expect(res.spectrumDb).not.toBeNull();
    expect(res.audioSamples).toBeNull();
    expect(res.telemetry.demodPlaying).toBe(false);
  });
});
