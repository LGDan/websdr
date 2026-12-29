import { describe, expect, it } from 'vitest';
import {
  computeSweepBinWidthHz,
  createSweepSnapshot,
  estimateSweepDurationMs,
  extractSweepPeaks,
  formatDurationShort,
  planSweepHops,
  RTL_MAX_FREQ_HZ,
  RTL_MIN_FREQ_HZ,
  sampleSnapshotMaxDbAt,
  serializeSweepPeaksCsv,
  serializeSweepSnapshotJson,
  stitchHopIntoSnapshot,
  summarizeSweepBands,
  SWEEP_USABLE_SPAN_FRACTION,
} from '../src/sdr/sweepEngine';

function makeFlatHopFft(fftSize: number, floorDb: number): Float32Array {
  const arr = new Float32Array(fftSize);
  arr.fill(floorDb);
  return arr;
}

function injectSignalInHop(
  fft: Float32Array,
  centerFreqHz: number,
  sampleRateHz: number,
  sigFreqHz: number,
  sigHalfBwHz: number,
  peakDb: number,
): void {
  const fftSize = fft.length;
  const binHz = sampleRateHz / fftSize;
  const fMin = centerFreqHz - sampleRateHz * 0.5;
  for (let i = 0; i < fftSize; i++) {
    const f = fMin + (i + 0.5) * binHz;
    const df = Math.abs(f - sigFreqHz);
    if (df <= sigHalfBwHz * 2.5) {
      // Smooth Gaussian-like skirt so -6 dB width closely matches 2 * sigHalfBwHz
      const ratio = df / Math.max(binHz * 0.5, sigHalfBwHz);
      const dropDb = 6 * ratio * ratio;
      const val = peakDb - dropDb;
      if (val > fft[i]) fft[i] = val;
    }
  }
}

describe('Sweep Engine - Planning & ETA', () => {
  it('selects 10 kHz bins for full RTL-SDR range and finer steps for narrower spans', () => {
    expect(computeSweepBinWidthHz(RTL_MIN_FREQ_HZ, RTL_MAX_FREQ_HZ)).toBe(10_000);
    expect(computeSweepBinWidthHz(800_000_000, 1_100_000_000)).toBe(5_000);
    expect(computeSweepBinWidthHz(87_500_000, 137_000_000)).toBe(2_500);
    expect(computeSweepBinWidthHz(144_000_000, 148_000_000)).toBe(1_250);
  });

  it('plans contiguous center-75% hops across the requested span', () => {
    const fs = 2_048_000;
    const hops = planSweepHops(87_500_000, 108_000_000, fs);
    expect(hops.length).toBeGreaterThan(10);
    expect(hops[0].usableStartHz).toBe(87_500_000);
    expect(hops[hops.length - 1].usableEndHz).toBe(108_000_000);

    const maxUsableSpan = Math.round(fs * SWEEP_USABLE_SPAN_FRACTION);
    for (let i = 0; i < hops.length; i++) {
      const h = hops[i];
      expect(h.usableEndHz - h.usableStartHz).toBeLessThan(maxUsableSpan + 2);
      if (i > 0) {
        expect(h.usableStartHz).toBe(hops[i - 1].usableEndHz);
      }
    }

    const fullHops = planSweepHops(RTL_MIN_FREQ_HZ, RTL_MAX_FREQ_HZ, fs);
    expect(fullHops.length).toBeGreaterThan(1000);
    expect(fullHops.length).toBeLessThan(1250);
  });

  it('estimates duration from dwell time and formats short durations cleanly', () => {
    const dFast = estimateSweepDurationMs(100, 50, 50);
    const dSlow = estimateSweepDurationMs(100, 1000, 50);
    expect(dFast).toBe(10_000);
    expect(dSlow).toBe(105_000);
    expect(estimateSweepDurationMs(0, 500)).toBe(0);

    expect(formatDurationShort(12_400)).toBe('12s');
    expect(formatDurationShort(135_000)).toBe('2m 15s');
    expect(formatDurationShort(3_840_000)).toBe('1h 04m');
  });
});

describe('Sweep Engine - Stitching & DC Excision', () => {
  it('excises the center DC spike and preserves real off-center peaks across passes', () => {
    const fs = 2_048_000;
    const fftSize = 2048;
    const snap = createSweepSnapshot({
      startFreqHz: 144_000_000,
      endFreqHz: 146_000_000,
      sampleRateHz: fs,
      dwellMs: 150,
      gainTenthsDb: 297,
      autoGain: false,
      regionId: 'uk',
      binWidthHz: 2_500,
    });
    const hops = planSweepHops(144_000_000, 146_000_000, fs);
    const hop0 = hops[0];

    // Pass 1: flat -78 dB floor + huge DC spike at center + real peak at usableStart + 300 kHz
    const avg1 = makeFlatHopFft(fftSize, -78);
    const max1 = makeFlatHopFft(fftSize, -78);
    avg1[fftSize / 2] = -10; // DC spur must be excised
    max1[fftSize / 2] = -10;
    const sigFreq = hop0.usableStartHz + 300_000;
    injectSignalInHop(avg1, hop0.centerFreqHz, fs, sigFreq, 6_000, -48);
    injectSignalInHop(max1, hop0.centerFreqHz, fs, sigFreq, 6_000, -40); // bursty in pass 1

    stitchHopIntoSnapshot(snap, hop0, avg1, max1, 5, fs);

    // DC center frequency should remain near the -78 dB floor
    const dcBin = Math.floor((hop0.centerFreqHz - snap.startFreqHz) / snap.binWidthHz);
    expect(snap.maxDb[dcBin]).toBeLessThan(-70);

    // Pass 2: signal absent in pass 2 -> avg drops, max stays held at -40 dB
    const avg2 = makeFlatHopFft(fftSize, -78);
    const max2 = makeFlatHopFft(fftSize, -78);
    stitchHopIntoSnapshot(snap, hop0, avg2, max2, 5, fs);

    const sigBin = Math.floor((sigFreq - snap.startFreqHz) / snap.binWidthHz);
    expect(snap.maxDb[sigBin]).toBeGreaterThan(-43);
    expect(snap.avgDb[sigBin]).toBeLessThan(-58);
    expect(snap.sampleCounts[sigBin]).toBe(2);
    expect(snap.hitCounts[sigBin]).toBe(1);
  });
});

describe('Sweep Engine - Peak Extraction, RFI & Baseline Diff', () => {
  it('extracts peaks with bandwidth, burstiness, band plans, and baseline RFI classification', () => {
    const fs = 2_048_000;
    const fftSize = 2048;

    const makePass = (
      includeBaselineSpur: boolean,
      includeNewFm: boolean,
      includeNewAir: boolean,
    ) => {
      const snap = createSweepSnapshot({
        startFreqHz: 99_000_000,
        endFreqHz: 120_000_000,
        sampleRateHz: fs,
        dwellMs: 200,
        gainTenthsDb: 297,
        autoGain: false,
        regionId: 'uk',
        binWidthHz: 5_000,
      });
      const hops = planSweepHops(99_000_000, 120_000_000, fs);
      for (const hop of hops) {
        const avg = makeFlatHopFft(fftSize, -80);
        const max = makeFlatHopFft(fftSize, -80);

        if (includeBaselineSpur) {
          // Synthetic constant RFI spur at 105.000 MHz
          injectSignalInHop(avg, hop.centerFreqHz, fs, 105_000_000, 4_000, -45);
          injectSignalInHop(max, hop.centerFreqHz, fs, 105_000_000, 4_000, -45);
        }
        if (includeNewFm) {
          // Wideband FM broadcast at 100.200 MHz (~180 kHz wide)
          injectSignalInHop(avg, hop.centerFreqHz, fs, 100_200_000, 90_000, -35);
          injectSignalInHop(max, hop.centerFreqHz, fs, 100_200_000, 90_000, -34);
        }
        if (includeNewAir) {
          // Bursty Airband AM transmission at 118.600 MHz
          injectSignalInHop(avg, hop.centerFreqHz, fs, 118_600_000, 5_000, -64);
          injectSignalInHop(max, hop.centerFreqHz, fs, 118_600_000, 5_000, -42);
        }

        stitchHopIntoSnapshot(snap, hop, avg, max, 6, fs);
      }
      snap.passesCompleted = 1;
      snap.hopsCompleted = hops.length;
      return snap;
    };

    const baseline = makePass(true, false, false);
    const live = makePass(true, true, true);

    const sampledSpur = sampleSnapshotMaxDbAt(baseline, 105_000_000);
    expect(sampledSpur).toBeDefined();
    expect(sampledSpur as number).toBeGreaterThan(-50);

    const peaks = extractSweepPeaks(live, { minSnrDb: 8, baseline });
    expect(peaks.length).toBe(3);

    const fmPeak = peaks.find((p) => Math.abs(p.freqHz - 100_200_000) < 25_000);
    const spurPeak = peaks.find((p) => Math.abs(p.freqHz - 105_000_000) < 25_000);
    const airPeak = peaks.find((p) => Math.abs(p.freqHz - 118_600_000) < 25_000);

    expect(fmPeak).toBeDefined();
    expect(fmPeak!.suggestedMode).toBe('WFM');
    expect(fmPeak!.estBandwidthHz).toBeGreaterThan(100_000);
    expect(fmPeak!.baselineStatus).toBe('new');
    expect(fmPeak!.isSuspectedRfi).toBe(false);

    expect(spurPeak).toBeDefined();
    expect(spurPeak!.baselineStatus).toBe('baseline-rfi');
    expect(spurPeak!.isSuspectedRfi).toBe(true);

    expect(airPeak).toBeDefined();
    expect(airPeak!.suggestedMode).toBe('AM');
    expect(airPeak!.burstinessDb).toBeGreaterThan(15);
    expect(airPeak!.baselineStatus).toBe('new');

    // Band matrix summary should include FM Broadcast & Airband
    const bandSummaries = summarizeSweepBands(live, peaks, 'uk');
    expect(bandSummaries.length).toBeGreaterThan(1);
    const fmBand = bandSummaries.find((b) => b.band.startHz <= 100_200_000 && b.band.endHz >= 100_200_000);
    expect(fmBand).toBeDefined();
    expect(fmBand!.rfPeakCount).toBe(1);
    expect(fmBand!.sparkline.length).toBe(64);
  });

  it('serializes peaks to CSV and snapshots to rounded JSON', () => {
    const fs = 2_048_000;
    const snap = createSweepSnapshot({
      name: 'Test, "Band" Sweep',
      startFreqHz: 144_000_000,
      endFreqHz: 145_000_000,
      sampleRateHz: fs,
      dwellMs: 100,
      gainTenthsDb: 200,
      autoGain: false,
      regionId: 'uk',
      binWidthHz: 5_000,
    });
    const hop = planSweepHops(144_000_000, 145_000_000, fs)[0];
    const avg = makeFlatHopFft(1024, -82);
    const max = makeFlatHopFft(1024, -82);
    injectSignalInHop(avg, hop.centerFreqHz, fs, 144_700_000, 6_000, -50);
    injectSignalInHop(max, hop.centerFreqHz, fs, 144_700_000, 6_000, -50);
    stitchHopIntoSnapshot(snap, hop, avg, max, 4, fs);

    const peaks = extractSweepPeaks(snap, { minSnrDb: 8 });
    expect(peaks.length).toBe(1);

    const csv = serializeSweepPeaksCsv(peaks);
    const lines = csv.split('\n');
    expect(lines.length).toBe(2);
    expect(lines[0]).toContain('Frequency_MHz');
    expect(lines[1]).toContain('144.70');

    const json = serializeSweepSnapshotJson(snap, peaks);
    const parsed = JSON.parse(json) as {
      version: number;
      meta: { name: string; dwellMs: number };
      peaks: unknown[];
      maxDb: (number | null)[];
    };
    expect(parsed.version).toBe(1);
    expect(parsed.meta.name).toBe('Test, "Band" Sweep');
    expect(parsed.meta.dwellMs).toBe(100);
    expect(parsed.peaks.length).toBe(1);
    expect(parsed.maxDb.length).toBe(snap.numBins);
  });
});
