import { describe, expect, it } from 'vitest';
import {
  computeVisibleSpanNorm,
  findHighestVisiblePeak,
  measureChannelPowerDb,
  MonitorScannerEngine,
} from '../src/sdr/monitorScanner';
import type { MonitorChannel, MonitorConfig } from '../src/types/sdr';

function makeSpectrum(
  size: number,
  centerFreqHz: number,
  sampleRateHz: number,
  noiseDb: number,
  peaks: { freqHz: number; db: number }[],
): Float32Array {
  const bins = new Float32Array(size).fill(noiseDb);
  for (const p of peaks) {
    const u = (p.freqHz - centerFreqHz) / sampleRateHz + 0.5;
    const idx = Math.round(u * (size - 1));
    if (idx >= 0 && idx < size) {
      bins[idx] = p.db;
    }
  }
  return bins;
}

const CH1: MonitorChannel = {
  id: 'ch1',
  label: 'TWR',
  freqHz: 118_500_000,
  mode: 'AM',
  bandwidthHz: 10_000,
  enabled: true,
};

const CH2: MonitorChannel = {
  id: 'ch2',
  label: 'APP',
  freqHz: 119_725_000,
  mode: 'AM',
  bandwidthHz: 10_000,
  enabled: true,
};

const OUT_CH: MonitorChannel = {
  id: 'out',
  label: 'FAR',
  freqHz: 135_000_000,
  mode: 'AM',
  bandwidthHz: 10_000,
  enabled: true,
};

const DEFAULT_CFG: MonitorConfig = {
  enabled: true,
  thresholdDb: -60,
  hangTimeMs: 1000,
  syncModeAndBandwidth: true,
};

describe('MonitorScannerEngine', () => {
  const centerFreq = 119_000_000;
  const fs = 2_048_000;

  it('measures in-span peak power and returns null for out-of-span channels', () => {
    const bins = makeSpectrum(2048, centerFreq, fs, -90, [
      { freqHz: CH1.freqHz, db: -42 },
    ]);
    expect(measureChannelPowerDb(bins, centerFreq, fs, CH1.freqHz, 10_000)).toBeCloseTo(-42, 4);
    expect(measureChannelPowerDb(bins, centerFreq, fs, CH2.freqHz, 10_000)).toBeCloseTo(-90, 4);
    expect(measureChannelPowerDb(bins, centerFreq, fs, OUT_CH.freqHz, 10_000)).toBeNull();
  });

  it('ignores single-frame noise spikes and locks after 2 consecutive frames above threshold', () => {
    const scanner = new MonitorScannerEngine();
    const spikeBins = makeSpectrum(2048, centerFreq, fs, -90, [{ freqHz: CH1.freqHz, db: -45 }]);
    const quietBins = makeSpectrum(2048, centerFreq, fs, -90, []);

    // Single spike frame -> debounced, no jump
    const r1 = scanner.evaluate(spikeBins, centerFreq, fs, 100, [CH1, CH2], DEFAULT_CFG);
    expect(r1.jumpToChannel).toBeNull();
    expect(r1.activeChannelId).toBeNull();

    // Followed by quiet -> counter resets
    const r2 = scanner.evaluate(quietBins, centerFreq, fs, 125, [CH1, CH2], DEFAULT_CFG);
    expect(r2.jumpToChannel).toBeNull();

    // Two consecutive active frames -> jumps to CH1
    const r3 = scanner.evaluate(spikeBins, centerFreq, fs, 150, [CH1, CH2], DEFAULT_CFG);
    expect(r3.jumpToChannel).toBeNull();
    const r4 = scanner.evaluate(spikeBins, centerFreq, fs, 175, [CH1, CH2], DEFAULT_CFG);
    expect(r4.jumpToChannel?.id).toBe('ch1');
    expect(r4.activeChannelId).toBe('ch1');
  });

  it('holds active speaker until unkey, then jumps immediately to replying channel', () => {
    const scanner = new MonitorScannerEngine();
    const ch1Tx = makeSpectrum(2048, centerFreq, fs, -90, [{ freqHz: CH1.freqHz, db: -40 }]);
    const bothTx = makeSpectrum(2048, centerFreq, fs, -90, [
      { freqHz: CH1.freqHz, db: -45 },
      { freqHz: CH2.freqHz, db: -35 },
    ]);
    const ch2Reply = makeSpectrum(2048, centerFreq, fs, -90, [{ freqHz: CH2.freqHz, db: -38 }]);
    const quiet = makeSpectrum(2048, centerFreq, fs, -90, []);

    // Lock onto CH1
    scanner.evaluate(ch1Tx, centerFreq, fs, 100, [CH1, CH2], DEFAULT_CFG);
    const lock1 = scanner.evaluate(ch1Tx, centerFreq, fs, 125, [CH1, CH2], DEFAULT_CFG);
    expect(lock1.jumpToChannel?.id).toBe('ch1');

    // CH2 keys up louder while CH1 is STILL talking -> hold CH1 (do not chop mid-sentence)
    const hold1 = scanner.evaluate(bothTx, centerFreq, fs, 150, [CH1, CH2], DEFAULT_CFG);
    const hold2 = scanner.evaluate(bothTx, centerFreq, fs, 175, [CH1, CH2], DEFAULT_CFG);
    expect(hold1.activeChannelId).toBe('ch1');
    expect(hold1.jumpToChannel).toBeNull();
    expect(hold2.activeChannelId).toBe('ch1');
    expect(hold2.jumpToChannel).toBeNull();

    // CH1 unkeys while CH2 is transmitting -> immediate handoff to CH2 (no hang delay!)
    const handoff = scanner.evaluate(ch2Reply, centerFreq, fs, 200, [CH1, CH2], DEFAULT_CFG);
    expect(handoff.jumpToChannel?.id).toBe('ch2');
    expect(handoff.activeChannelId).toBe('ch2');

    // Both go silent -> holds lock badge during hangTimeMs (1000 ms), then releases
    const hang = scanner.evaluate(quiet, centerFreq, fs, 600, [CH1, CH2], DEFAULT_CFG);
    expect(hang.activeChannelId).toBe('ch2');
    expect(hang.jumpToChannel).toBeNull();

    const released = scanner.evaluate(quiet, centerFreq, fs, 1300, [CH1, CH2], DEFAULT_CFG);
    expect(released.activeChannelId).toBeNull();
    expect(released.jumpToChannel).toBeNull();
  });

  it('Visible Peak mode finds and jumps to highest peak inside zoomed visible span while excluding DC & skips', () => {
    const scanner = new MonitorScannerEngine();
    const peakCfg: MonitorConfig = {
      enabled: true,
      mode: 'peak',
      thresholdDb: -60,
      hangTimeMs: 800,
      syncModeAndBandwidth: false,
      peakExcludeDc: true,
      peakIgnoredFreqsHz: [],
    };

    // Visible span zoomed 2x centered at 119.0 MHz -> visible [118.488 .. 119.512 MHz]
    const vis = computeVisibleSpanNorm(2, 0);
    const ctx = { ...vis, vfoBandwidthHz: 12_500 };

    // Put a huge out-of-view signal at 119.8 MHz (-20 dB), a DC spike at 119.0 MHz (-15 dB),
    // and two in-view signals: 118.7 MHz (-45 dB) and 119.3 MHz (-38 dB).
    const bins = makeSpectrum(2048, centerFreq, fs, -90, [
      { freqHz: 119_800_000, db: -20 }, // outside zoomed view
      { freqHz: 119_000_000, db: -15 }, // center DC spike -> ignored
      { freqHz: 118_700_000, db: -45 },
      { freqHz: 119_300_000, db: -38 }, // highest valid visible peak!
    ]);

    const found = findHighestVisiblePeak(bins, centerFreq, fs, {
      ...vis,
      excludeDc: true,
    });
    expect(found).not.toBeNull();
    expect(Math.abs(found!.freqHz - 119_300_000)).toBeLessThanOrEqual(1_000);

    // 2-frame debounce -> jumps to 119.3 MHz
    const r1 = scanner.evaluate(bins, centerFreq, fs, 100, [], peakCfg, ctx);
    expect(r1.jumpToFreqHz).toBeNull();
    const r2 = scanner.evaluate(bins, centerFreq, fs, 130, [], peakCfg, ctx);
    expect(r2.jumpToFreqHz).not.toBeNull();
    expect(Math.abs(r2.jumpToFreqHz! - 119_300_000)).toBeLessThanOrEqual(1_000);

    // Now skip 119.3 MHz -> should immediately unlock and jump to 118.7 MHz after debounce
    const skipCfg: MonitorConfig = { ...peakCfg, peakIgnoredFreqsHz: [119_300_000] };
    scanner.evaluate(bins, centerFreq, fs, 200, [], skipCfg, ctx);
    const r4 = scanner.evaluate(bins, centerFreq, fs, 230, [], skipCfg, ctx);
    expect(r4.jumpToFreqHz).not.toBeNull();
    expect(Math.abs(r4.jumpToFreqHz! - 118_700_000)).toBeLessThanOrEqual(1_000);

    // A decisively stronger peak (+10 dB) pops up at 119.15 MHz -> preempts after 3 frames
    const strongerBins = makeSpectrum(2048, centerFreq, fs, -90, [
      { freqHz: 118_700_000, db: -45 },
      { freqHz: 119_150_000, db: -30 },
    ]);
    expect(scanner.evaluate(strongerBins, centerFreq, fs, 300, [], skipCfg, ctx).jumpToFreqHz).toBeNull();
    expect(scanner.evaluate(strongerBins, centerFreq, fs, 330, [], skipCfg, ctx).jumpToFreqHz).toBeNull();
    const preempt = scanner.evaluate(strongerBins, centerFreq, fs, 360, [], skipCfg, ctx);
    expect(preempt.jumpToFreqHz).not.toBeNull();
    expect(Math.abs(preempt.jumpToFreqHz! - 119_150_000)).toBeLessThanOrEqual(1_000);
  });
});
