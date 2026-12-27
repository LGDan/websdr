import { describe, expect, it } from 'vitest';
import {
  AntennaPeakingTracker,
  computeDipoleGuidance,
  mapDeltaDbToToneHz,
  measureSpectrumVfo,
} from '../src/dsp/antennaTuner';

describe('Sonic Antenna Tuner DSP & Peaking Tracker', () => {
  it('computes accurate quarter-wave telescopic dipole element lengths', () => {
    const adsb = computeDipoleGuidance(1_090_000_000);
    expect(adsb.elementCm).toBeCloseTo(6.53, 1);
    expect(adsb.polarization).toContain('Vertical');

    const ism = computeDipoleGuidance(433_920_000);
    expect(ism.elementCm).toBeCloseTo(16.41, 1);

    const acars = computeDipoleGuidance(131_725_000);
    expect(acars.elementCm).toBeCloseTo(54.05, 1);

    const fm = computeDipoleGuidance(95_800_000);
    expect(fm.elementCm).toBeCloseTo(74.32, 1);
  });

  it('measures VFO signal power and SNR while ignoring the center DC spike', () => {
    const bins = new Float32Array(1024).fill(-85);
    // Inject a huge center DC spike at bin 512 (must be excluded from noise floor!)
    bins[511] = -20;
    bins[512] = -10;
    bins[513] = -20;

    // Inject a +25 dB signal at +200 kHz inside a 1.024 MSPS span
    const targetBin = Math.round((200_000 / 1_024_000 + 0.5) * 1023);
    bins[targetBin - 1] = -60;
    bins[targetBin] = -60;
    bins[targetBin + 1] = -60;

    const res = measureSpectrumVfo(bins, 1_024_000, 200_000, 25_000, 'symmetric');
    expect(res.noiseFloorDb).toBeCloseTo(-85, 1);
    expect(res.signalPowerDb).toBeCloseTo(-60, 1);
    expect(res.snrDb).toBeCloseTo(25, 1);
  });

  it('maps delta dB exponentially onto musical pitch (monotonic rising & falling)', () => {
    const low = mapDeltaDbToToneHz(-15, 15);
    const mid = mapDeltaDbToToneHz(0, 15);
    const high = mapDeltaDbToToneHz(15, 15);

    expect(low.toneFreqHz).toBeCloseTo(220, 0);
    expect(high.toneFreqHz).toBeCloseTo(1320, 0);
    expect(mid.normalized).toBeCloseTo(0.5, 4);
    expect(mid.toneFreqHz).toBeGreaterThan(low.toneFreqHz);
    expect(high.toneFreqHz).toBeGreaterThan(mid.toneFreqHz);
    // Geometric midpoint: sqrt(220 * 1320) ≈ 538.9 Hz
    expect(mid.toneFreqHz).toBeCloseTo(Math.sqrt(220 * 1320), 1);
  });

  it('tracks peaks, triggers debounced new-peak chimes, and holds intermittent bursts', () => {
    const tracker = new AntennaPeakingTracker();

    // Baseline reading at t=0: 15 dB SNR
    const m0 = tracker.update({
      signalPowerDb: -70,
      noiseFloorDb: -85,
      snrDb: 15,
      metric: 'snr',
      response: 'fast',
      halfSpanDb: 15,
      nowMs: 1000,
    });
    expect(m0.deltaFromBaselineDb).toBeCloseTo(0, 2);
    expect(m0.isNewPeak).toBe(false);

    // Stronger signal after cooldown (t=1800ms): triggers new peak chime & raises pitch
    const m1 = tracker.update({
      signalPowerDb: -60,
      noiseFloorDb: -85,
      snrDb: 25,
      metric: 'snr',
      response: 'fast',
      halfSpanDb: 15,
      nowMs: 1800,
    });
    expect(m1.smoothedDb).toBeGreaterThan(20);
    expect(m1.toneFreqHz).toBeGreaterThan(m0.toneFreqHz);
    expect(m1.isNewPeak).toBe(true);

    // Burst-hold mode: strong burst at t=2000ms stays held at t=2800ms even when signal drops
    const burstTracker = new AntennaPeakingTracker();
    burstTracker.update({
      signalPowerDb: -85,
      noiseFloorDb: -85,
      snrDb: 0,
      metric: 'snr',
      response: 'burst',
      halfSpanDb: 15,
      nowMs: 1000,
    });
    const burstHit = burstTracker.update({
      signalPowerDb: -55,
      noiseFloorDb: -85,
      snrDb: 30,
      metric: 'snr',
      response: 'burst',
      halfSpanDb: 15,
      nowMs: 2000,
    });
    const afterBurstSilence = burstTracker.update({
      signalPowerDb: -85,
      noiseFloorDb: -85,
      snrDb: 0,
      metric: 'snr',
      response: 'burst',
      halfSpanDb: 15,
      nowMs: 2800,
    });
    // Still inside the 2s burst window, so smoothed reading stays high instead of collapsing to 0
    expect(afterBurstSilence.smoothedDb).toBeGreaterThanOrEqual(burstHit.smoothedDb);
  });
});
