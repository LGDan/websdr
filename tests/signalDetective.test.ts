import { describe, expect, it } from 'vitest';
import { TempestRasterEngine } from '../src/decoders/tempest/tempestEngine';
import { analyzeIqSignal } from '../src/dsp/signalDetective';

function makeSeededRng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (1664525 * s + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function packIq(re: Float32Array, im: Float32Array): Int16Array {
  const out = new Int16Array(re.length * 2);
  for (let i = 0; i < re.length; i++) {
    out[i * 2] = Math.max(-32767, Math.min(32767, Math.round(re[i] * 32767)));
    out[i * 2 + 1] = Math.max(-32767, Math.min(32767, Math.round(im[i] * 32767)));
  }
  return out;
}

describe('Signal Detective - Expanded RF Forensics', () => {
  it('confirms Wideband FM Stereo Broadcast via 19.000 kHz pilot tone', () => {
    const fs = 256_000;
    const n = 256_000; // 1.0 s
    const rng = makeSeededRng(101);
    const re = new Float32Array(n);
    const im = new Float32Array(n);

    let ph = 0;
    for (let i = 0; i < n; i++) {
      const t = i / fs;
      // Audio program (1 kHz + 2.3 kHz) + 19.000 kHz stereo pilot
      const modHz =
        28_000 * Math.sin(2 * Math.PI * 1000 * t) +
        14_000 * Math.sin(2 * Math.PI * 2300 * t) +
        7_500 * Math.sin(2 * Math.PI * 19_000 * t);
      ph += (2 * Math.PI * modHz) / fs;
      const noiseI = (rng() - 0.5) * 0.04;
      const noiseQ = (rng() - 0.5) * 0.04;
      re[i] = 0.25 * Math.cos(ph) + noiseI;
      im[i] = 0.25 * Math.sin(ph) + noiseQ;
    }

    const rep = analyzeIqSignal({
      samplesI16: packIq(re, im),
      sampleRateHz: fs,
      tunedFreqHz: 98_500_000,
      regionId: 'uk',
    });

    expect(rep.verdictKind).toBe('confirmed');
    expect(rep.title).toContain('FM Stereo');
    expect(rep.pilot19kHzSnrDb).toBeDefined();
    expect(rep.pilot19kHzSnrDb as number).toBeGreaterThan(9.5);
    expect(rep.diagnostics.length).toBeGreaterThanOrEqual(8);
  });

  it('classifies broad 1/f wandering hump with embedded CW spur as SMPS / Electronics RFI', () => {
    const fs = 256_000;
    const n = 512_000; // 2.0 s
    const rng = makeSeededRng(202);
    const re = new Float32Array(n);
    const im = new Float32Array(n);

    // Build slow 1/f random-walk FM wander (±18 kHz) + slow centroid drift
    let walkHz = 0;
    let ph = 0;
    let cwPh = 0;
    for (let i = 0; i < n; i++) {
      const t = i / fs;
      const driftHz = 9_000 * Math.sin(2 * Math.PI * 0.7 * t);
      walkHz = walkHz * 0.996 + (rng() - 0.5) * 4_500;
      const instHz = Math.max(-42_000, Math.min(42_000, driftHz + walkHz));
      ph += (2 * Math.PI * instHz) / fs;
      // Add an embedded razor-sharp CW spur at -45 kHz
      cwPh += (2 * Math.PI * -45_000) / fs;
      const noiseI = (rng() - 0.5) * 0.08;
      const noiseQ = (rng() - 0.5) * 0.08;
      re[i] = 0.14 * Math.cos(ph) + 0.05 * Math.cos(cwPh) + noiseI;
      im[i] = 0.14 * Math.sin(ph) + 0.05 * Math.sin(cwPh) + noiseQ;
    }

    const rep = analyzeIqSignal({
      samplesI16: packIq(re, im),
      sampleRateHz: fs,
      tunedFreqHz: 250_000_000,
      regionId: 'uk',
    });

    expect(rep.verdictKind).toBe('rfi');
    expect(rep.title).toContain('SMPS');
    expect(rep.pilot19kHzSnrDb).toBeNull();
    expect(rep.fm1fSlopeDb).toBeGreaterThan(6.5);
    expect(rep.freqWanderKhz).toBeGreaterThan(3.5);
    expect(rep.embeddedCwFreqsHz.length).toBeGreaterThanOrEqual(1);
  });

  it('detects BPSK digital carrier via x² higher-order carrier recovery', () => {
    const fs = 256_000;
    const n = 256_000; // 1.0 s
    const rng = makeSeededRng(303);
    const re = new Float32Array(n);
    const im = new Float32Array(n);

    // 4000 sym/s BPSK modulated at +1200 Hz offset
    const symSamples = Math.round(fs / 4000);
    let sym = 1;
    let filt = 0;
    for (let i = 0; i < n; i++) {
      if (i % symSamples === 0) sym = rng() < 0.5 ? -1 : 1;
      filt += (sym - filt) * 0.18; // smooth pulse shaping
      const ph = (2 * Math.PI * 1_200 * i) / fs;
      const noiseI = (rng() - 0.5) * 0.03;
      const noiseQ = (rng() - 0.5) * 0.03;
      re[i] = 0.25 * filt * Math.cos(ph) + noiseI;
      im[i] = 0.25 * filt * Math.sin(ph) + noiseQ;
    }

    const rep = analyzeIqSignal({
      samplesI16: packIq(re, im),
      sampleRateHz: fs,
      tunedFreqHz: 436_500_000,
      regionId: 'uk',
    });

    expect(rep.bpskCarrierSnrDb).toBeDefined();
    expect(rep.bpskCarrierSnrDb as number).toBeGreaterThan(13.5);
    expect(rep.verdictKind).toBe('likely');
    expect(rep.title).toContain('BPSK');
  });

  it('identifies unmodulated crystal harmonic CW spur (HDMI 148.5 MHz)', () => {
    const fs = 256_000;
    const n = 131_072;
    const rng = makeSeededRng(404);
    const re = new Float32Array(n);
    const im = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const ph = (2 * Math.PI * 2_000 * i) / fs;
      re[i] = 0.2 * Math.cos(ph) + (rng() - 0.5) * 0.02;
      im[i] = 0.2 * Math.sin(ph) + (rng() - 0.5) * 0.02;
    }

    const rep = analyzeIqSignal({
      samplesI16: packIq(re, im),
      sampleRateHz: fs,
      tunedFreqHz: 148_498_000, // peak lands right at 148.500 MHz
      regionId: 'uk',
    });

    expect(rep.verdictKind).toBe('rfi');
    expect(rep.harmonicMatch).toBeDefined();
    expect(rep.title).toContain('HDMI');
  });

  it('flags dual-tone unmodulated CW clock spurs as RFI instead of false-flagging BPSK', () => {
    const fs = 256_000;
    const n = 262_144;
    const rng = makeSeededRng(505);
    const re = new Float32Array(n);
    const im = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const p1 = (2 * Math.PI * 1_500 * i) / fs;
      const p2 = (2 * Math.PI * 5_200 * i) / fs;
      re[i] = 0.08 * Math.cos(p1) + 0.05 * Math.cos(p2) + (rng() - 0.5) * 0.04;
      im[i] = 0.08 * Math.sin(p1) + 0.05 * Math.sin(p2) + (rng() - 0.5) * 0.04;
    }

    const rep = analyzeIqSignal({
      samplesI16: packIq(re, im),
      sampleRateHz: fs,
      tunedFreqHz: 211_000_000,
      regionId: 'uk',
    });

    expect(rep.verdictKind).toBe('rfi');
    expect(rep.bpskCarrierSnrDb).toBeNull();
    expect(rep.embeddedCwFreqsHz.length).toBeGreaterThanOrEqual(2);
  });

  it('confirms Analog NFM Voice / Repeater via standard CTCSS sub-audible tone (173.8 Hz)', () => {
    const fs = 256_000;
    const n = 512_000; // 2.0 s
    const rng = makeSeededRng(606);
    const re = new Float32Array(n);
    const im = new Float32Array(n);
    let ph = 0;
    for (let i = 0; i < n; i++) {
      const t = i / fs;
      // 173.8 Hz CTCSS (±250 Hz dev) + simulated speech-band tone (750 Hz)
      const modHz = 250 * Math.sin(2 * Math.PI * 173.8 * t) + 1_100 * Math.sin(2 * Math.PI * 750 * t);
      ph += (2 * Math.PI * modHz) / fs;
      re[i] = 0.25 * Math.cos(ph) + (rng() - 0.5) * 0.03;
      im[i] = 0.25 * Math.sin(ph) + (rng() - 0.5) * 0.03;
    }

    const rep = analyzeIqSignal({
      samplesI16: packIq(re, im),
      sampleRateHz: fs,
      tunedFreqHz: 455_525_000,
      regionId: 'uk',
    });

    expect(rep.verdictKind).toBe('confirmed');
    expect(rep.ctcssToneHz).toBe(173.8);
    expect(rep.title).toContain('CTCSS 173.8 Hz');
  });

  it('detects 1080p60 HDMI / Monitor Video EMI from ±67.5 kHz H-sync + 60 Hz V-sync sidebands', () => {
    const fs = 256_000;
    const n = 512_000; // 2.0 s
    const rng = makeSeededRng(707);
    const re = new Float32Array(n);
    const im = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const t = i / fs;
      // AM-modulated carrier with 67.5 kHz H-sync + 60 Hz V-sync
      const env =
        0.25 *
        (1 +
          0.12 * Math.cos(2 * Math.PI * 67_500 * t) +
          0.08 * Math.cos(2 * Math.PI * 60 * t) +
          0.05 * Math.cos(2 * Math.PI * 120 * t));
      const cPh = 2 * Math.PI * 1_000 * t;
      re[i] = env * Math.cos(cPh) + (rng() - 0.5) * 0.025;
      im[i] = env * Math.sin(cPh) + (rng() - 0.5) * 0.025;
    }

    const rep = analyzeIqSignal({
      samplesI16: packIq(re, im),
      sampleRateHz: fs,
      tunedFreqHz: 650_000_000,
      regionId: 'uk',
    });

    expect(rep.verdictKind).toBe('rfi');
    expect(rep.videoEmiMatch).toBeDefined();
    expect(rep.videoEmiMatch!.hSyncHz).toBe(67_500);
    expect(rep.recommendedDecoder).toBe('tempest');
  });

  it('reconstructs a synthetic 1080p60 half-white/half-black screen in TempestRasterEngine', () => {
    const fs = 2_048_000;
    const engine = new TempestRasterEngine();
    engine.configure(
      { enabled: true, presetId: '1080p60', integrationFrames: 4, demodMode: 'am', autoLevels: true },
      fs,
    );

    // Synthesize 4 full 1080p60 frames (~66.7 ms = 136,533 samples) where left half of each scanline is bright
    const totalSamples = Math.ceil((fs / 60) * 4.2);
    const u8 = new Uint8Array(totalSamples * 2);
    const spLine = fs / 67_500;
    for (let k = 0; k < totalSamples; k++) {
      const lineFrac = (k % spLine) / spLine;
      const amp = lineFrac < 0.5 ? 0.65 : 0.12;
      const ph = (2 * Math.PI * 250_000 * k) / fs;
      u8[k * 2] = Math.max(0, Math.min(255, Math.round(127.5 + amp * Math.cos(ph) * 120)));
      u8[k * 2 + 1] = Math.max(0, Math.min(255, Math.round(127.5 + amp * Math.sin(ph) * 120)));
    }

    const done = engine.processU8Chunk(u8, fs);
    expect(done).toBe(true);
    const frame = engine.exportFrame();
    expect(frame).toBeDefined();
    expect(frame!.framesIntegrated).toBeGreaterThanOrEqual(4);

    // Left quarter average pixel brightness should dramatically exceed right quarter
    let leftSum = 0;
    let rightSum = 0;
    let leftCnt = 0;
    let rightCnt = 0;
    const w = frame!.width;
    const h = frame!.height;
    for (let r = 10; r < h - 10; r++) {
      for (let c = 2; c < Math.floor(w * 0.4); c++) {
        leftSum += frame!.pixels[r * w + c];
        leftCnt++;
      }
      for (let c = Math.ceil(w * 0.6); c < w - 2; c++) {
        rightSum += frame!.pixels[r * w + c];
        rightCnt++;
      }
    }
    expect(leftSum / leftCnt).toBeGreaterThan(190);
    expect(rightSum / rightCnt).toBeLessThan(65);
  });
});
