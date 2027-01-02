import { describe, expect, it } from 'vitest';
import {
  applyLoopCrossfade,
  buildQuantisedLoopBuffer,
  cropSamples,
  encodeMonoWav,
  encodeStereoWav,
  findNearestZeroCrossing,
  normalizeSamples,
  reverseSamples,
  rotateSamplesCircular,
  wsolaTimeStretch,
} from '../src/dj/djAudioTools';
import { analyzeCapturedClip, analyzeTapeLookahead } from '../src/dj/djBeatEngine';
import { DjTapeRingBuffer } from '../src/dj/djRingBuffer';

function synthBeatTrack(bpm: number, durationSec: number, sampleRate = 48_000): Float32Array {
  const n = Math.round(durationSec * sampleRate);
  const out = new Float32Array(n);
  const beatPeriod = (60 / bpm) * sampleRate;

  for (let i = 0; i < n; i++) {
    const posInBeat = i % beatPeriod;
    const tBeat = posInBeat / sampleRate;
    // Punchy 65 Hz exponential-decay kick drum on every beat
    let s = 0;
    if (tBeat < 0.14) {
      const env = Math.exp(-tBeat * 28);
      const pitch = 55 + 95 * Math.exp(-tBeat * 45);
      s += Math.sin(2 * Math.PI * pitch * tBeat) * env * 0.85;
    }
    // Subtle rhythmic mid transient on off-beats
    const beatIdx = Math.floor(i / beatPeriod);
    if (beatIdx % 2 === 1 && tBeat < 0.06) {
      const env = Math.exp(-tBeat * 55);
      s += Math.sin(2 * Math.PI * 900 * tBeat) * env * 0.3;
    }
    out[i] = s;
  }
  return out;
}

describe('Radio DJ 60s Ring Buffer, Beat Engine & Audio Tools', () => {
  it('writes, wraps across 60s boundary, stamps frequencies, freezes, and extracts exact slices', () => {
    const sr = 8_000;
    const ring = new DjTapeRingBuffer(sr, 60);

    // Push 70 seconds in 1s chunks so buffer wraps 10s past 60s capacity
    for (let sec = 0; sec < 70; sec++) {
      const chunk = new Float32Array(sr);
      for (let i = 0; i < sr; i++) chunk[i] = (sec * sr + i) / 1_000_000;
      const freq = sec < 40 ? 100_100_000 : 118_500_000;
      const mode = sec < 40 ? 'WFM' : 'AM';
      ring.push(chunk, freq, mode);
    }

    expect(ring.totalSamplesWritten).toBe(70 * sr);
    expect(ring.oldestSampleAbs).toBe(10 * sr);
    expect(ring.bufferedSeconds).toBe(60);
    expect(ring.lookaheadReadyRatio).toBe(1);

    // Extract across the physical ring wrap point (58s..62s)
    const slice = ring.extractSlice(58 * sr, 62 * sr);
    expect(slice.length).toBe(4 * sr);
    expect(Math.abs(slice[0] - (58 * sr) / 1_000_000)).toBeLessThan(1e-5);
    expect(Math.abs(slice[4 * sr - 1] - (62 * sr - 1) / 1_000_000)).toBeLessThan(1e-5);

    // Verify frequency retune stamps
    expect(ring.getStationAt(30 * sr)?.freqHz).toBe(100_100_000);
    expect(ring.getStationAt(50 * sr)?.freqHz).toBe(118_500_000);
    expect(ring.getStationAt(50 * sr)?.mode).toBe('AM');

    // Freeze prevents overwrite
    ring.setFrozen(true);
    ring.push(new Float32Array(5 * sr), 145_500_000, 'NFM');
    expect(ring.totalSamplesWritten).toBe(70 * sr);
    expect(ring.oldestSampleAbs).toBe(10 * sr);
  });

  it('detects BPM accurately from the 20-second lookahead window and on captured clips', () => {
    const sr = 12_000;
    const ring = new DjTapeRingBuffer(sr, 60);
    const track = synthBeatTrack(124, 24, sr);

    // Push in realistic 1024-sample chunks
    for (let off = 0; off < track.length; off += 1024) {
      ring.push(track.subarray(off, Math.min(track.length, off + 1024)), 100_100_000, 'WFM');
    }

    const playhead = ring.totalSamplesWritten - 20 * sr;
    const res = analyzeTapeLookahead(ring, playhead, null);
    expect(res.confidence).toBeGreaterThan(0.35);
    expect(Math.abs(res.bpm - 124)).toBeLessThan(1.5);
    expect(res.onsetsAbs.length).toBeGreaterThan(10);

    // Standalone clip analysis
    const clipRes = analyzeCapturedClip(track.subarray(0, 8 * sr), sr);
    expect(Math.abs(clipRes.bpm - 124)).toBeLessThan(1.5);
    expect(clipRes.transientSamples.length).toBeGreaterThan(6);
  });

  it('snaps zero-crossings, time-stretches while preserving pitch, quantises bars, and encodes WAV', () => {
    const sr = 48_000;
    const n = sr * 2; // 2 seconds of 440 Hz sine
    const sine = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      sine[i] = 0.4 * Math.sin((2 * Math.PI * 440 * i) / sr);
    }

    // Zero-crossing snap
    const zc = findNearestZeroCrossing(sine, 12_345, 300);
    expect(sine[zc - 1] <= 0).toBe(true);
    expect(sine[zc]).toBeGreaterThan(0);

    // Normalize & reverse & crop
    const norm = normalizeSamples(sine, 0.92);
    let maxNorm = 0;
    for (let i = 0; i < norm.length; i++) maxNorm = Math.max(maxNorm, Math.abs(norm[i]));
    expect(Math.abs(maxNorm - 0.92)).toBeLessThan(0.01);

    const rev = reverseSamples(cropSamples(sine, 0, 1000));
    expect(rev.length).toBe(1000);
    expect(Math.abs(rev[0] - sine[999])).toBeLessThan(1e-6);

    // Equal-power crossfade keeps finite samples
    const xf = applyLoopCrossfade(sine.subarray(0, 24_000), 15, sr);
    expect(xf.length).toBe(24_000);

    // WSOLA time-stretch 1.25x faster -> duration shrinks by 0.8x, pitch stays ~440 Hz
    const stretched = wsolaTimeStretch(sine, 1.25, sr);
    expect(Math.abs(stretched.length / sr - 1.6)).toBeLessThan(0.05);

    // Measure pitch of stretched signal around center via simple DFT correlation
    const testFreqs = [360, 400, 440, 480, 550];
    let bestFreq = 0;
    let bestMag = 0;
    const midStart = Math.floor(stretched.length * 0.3);
    const winN = 4096;
    for (const f of testFreqs) {
      let re = 0;
      let im = 0;
      for (let i = 0; i < winN; i++) {
        const ang = (2 * Math.PI * f * i) / sr;
        re += stretched[midStart + i] * Math.cos(ang);
        im += stretched[midStart + i] * Math.sin(ang);
      }
      const mag = Math.hypot(re, im);
      if (mag > bestMag) {
        bestMag = mag;
        bestFreq = f;
      }
    }
    expect(bestFreq).toBe(440);

    // Quantised loop build (4 beats @ 120 BPM = exact 2.000s = 96,000 samples in stretch mode)
    const built = buildQuantisedLoopBuffer({
      rawSamples: sine,
      sampleRate: sr,
      trimStart: 0,
      trimEnd: Math.round(sr * 1.85),
      fadeMs: 12,
      zeroCrossSnap: true,
      targetBeats: 4,
      masterBpm: 120,
      warpMode: 'stretch',
    });
    expect(built.samples.length).toBe(96_000);
    expect(built.playbackRate).toBe(1);

    // WAV headers
    const monoWav = encodeMonoWav(sine.subarray(0, 1000), sr);
    expect(monoWav.byteLength).toBe(44 + 2000);
    const stereoWav = encodeStereoWav(sine.subarray(0, 1000), sine.subarray(0, 1000), sr);
    expect(stereoWav.byteLength).toBe(44 + 4000);
  });

  it('locks BPM cleanly on dense compressed FM-style audio without beat clustering, and rotates loops circularly', () => {
    const sr = 12_000;
    const ring = new DjTapeRingBuffer(sr, 60);
    const base = synthBeatTrack(128, 24, sr);
    const fmCompressed = new Float32Array(base.length);
    const sixteenthSamples = Math.round(((60 / 128) / 4) * sr);
    for (let i = 0; i < base.length; i++) {
      // Add dense sustained synth pad + fast 16th hi-hats + broadcast FM limiter compression
      const pad = 0.28 * Math.sin((2 * Math.PI * 520 * i) / sr) + 0.18 * Math.sin((2 * Math.PI * 780 * i) / sr);
      const hat = i % sixteenthSamples < 60 ? 0.25 * Math.sin((2 * Math.PI * 4100 * i) / sr) : 0;
      fmCompressed[i] = Math.tanh((base[i] + pad + hat) * 2.8);
    }

    for (let off = 0; off < fmCompressed.length; off += 1024) {
      ring.push(fmCompressed.subarray(off, Math.min(fmCompressed.length, off + 1024)), 98_800_000, 'WFM');
    }

    const playhead = ring.totalSamplesWritten - 20 * sr;
    const res = analyzeTapeLookahead(ring, playhead, null);
    expect(res.confidence).toBeGreaterThan(0.28);
    expect(Math.abs(res.bpm - 128)).toBeLessThan(1.5);
    // 20s @ 128 BPM ≈ 42.7 beats; verify no dense double/triple clustering!
    expect(res.onsetsAbs.length).toBeGreaterThan(34);
    expect(res.onsetsAbs.length).toBeLessThan(50);
    for (let i = 1; i < res.onsetsAbs.length; i++) {
      const gapSec = (res.onsetsAbs[i] - res.onsetsAbs[i - 1]) / sr;
      expect(gapSec).toBeGreaterThan(0.32);
    }

    // Circular sample rotation (+0.25 moves last quarter to front; -0.25 moves first quarter to end)
    const ramp = new Float32Array(4000);
    for (let i = 0; i < ramp.length; i++) ramp[i] = i / 4000;
    const rotPos = rotateSamplesCircular(ramp, 0.25);
    expect(Math.abs(rotPos[500] - ramp[3500])).toBeLessThan(1e-5);
    expect(Math.abs(rotPos[1500] - ramp[500])).toBeLessThan(1e-5);

    const rotNeg = rotateSamplesCircular(ramp, -0.25);
    expect(Math.abs(rotNeg[500] - ramp[1500])).toBeLessThan(1e-5);
    expect(Math.abs(rotNeg[3500] - ramp[500])).toBeLessThan(1e-5);
  });
});
