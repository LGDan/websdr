import { describe, expect, it } from 'vitest';
import { measureChannelPowerDb, MonitorScannerEngine } from '../src/sdr/monitorScanner';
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
});
