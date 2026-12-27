import { describe, expect, it } from 'vitest';
import {
  AprsSessionTracker,
  buildSyntheticAx25AprsFrame,
} from '../src/decoders/aprs/aprsDissector';
import { modulateAprsPacketIq } from '../src/decoders/aprs/aprsPhy';
import { PreTriggerIqRingBuffer } from '../src/dsp/iqRingBuffer';
import { DspPipeline, type DspPipelineConfig } from '../src/dsp/pipeline';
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

describe('In-Worker Auto-Monitor & Pre-Trigger IQ Ring Buffer (Option A)', () => {
  it('PreTriggerIqRingBuffer preserves chronological order across wrap-around', () => {
    const ring = new PreTriggerIqRingBuffer(100_000, 50); // capacity = 10,000 bytes (50 ms)
    const c1 = Uint8Array.from({ length: 6_000 }, (_, i) => i & 0xff);
    const c2 = Uint8Array.from({ length: 6_000 }, (_, i) => (i + 100) & 0xff);
    ring.push(c1);
    ring.push(c2); // wraps around!

    const out = ring.extractLatest(50);
    expect(out.length).toBe(10_000);
    // First 4,000 bytes must be tail of c1 (c1[2000..5999]), last 6,000 bytes must be all of c2
    expect(out[0]).toBe(c1[2000]);
    expect(out[3999]).toBe(c1[5999]);
    expect(out[4000]).toBe(c2[0]);
    expect(out[9999]).toBe(c2[5999]);
  });

  it('auto-jumps synchronously in DspPipeline and decodes an offset APRS burst from sample 0 via pre-trigger rewind', () => {
    const fs = 1_024_000;
    const centerHz = 144_700_000;
    const targetFreqHz = 144_800_000; // +100 kHz offset from center

    const cfg: DspPipelineConfig = {
      centerFreqHz: centerHz,
      sampleRateHz: fs,
      audioSampleRateHz: 48_000,
      fftSize: 2048,
      fftSmoothing: 0.7,
      dcRemoval: true,
      vfoOffsetHz: -200_000, // Initially parked FAR AWAY on 144.500 MHz!
      mode: 'NFM',
      bandwidthHz: 12_500,
      demodPlaying: false,
      squelchEnabled: false,
      squelchDb: -80,
      audioAgc: 'medium',
      clarityBypass: true,
      noiseBlankerEnabled: false,
      noiseBlankerThreshold: 10,
      autoNotchEnabled: false,
      voiceEqEnabled: false,
      voiceEqPresenceDb: 0,
      denoiseEngine: 'off',
      denoiseStrength: 0,
      denoiseMix: 0,
      loraDecoderEnabled: false,
      loraBandwidthHz: 125_000,
      loraBurstThresholdDb: 8,
      adsbDecoderEnabled: false,
      adsbIncludeDf11: false,
      adsbMinSnrDb: 4,
      aprsDecoderEnabled: true,
    };

    const pipeline = new DspPipeline(cfg);
    const aprsCh: MonitorChannel = {
      id: 'aprs-eu',
      label: 'APRS',
      freqHz: targetFreqHz,
      mode: 'NFM',
      bandwidthHz: 12_500,
      enabled: true,
    };
    pipeline.setMonitorState(
      [aprsCh],
      {
        enabled: true,
        mode: 'channels',
        thresholdDb: -55,
        hangTimeMs: 1000,
        syncModeAndBandwidth: true,
      },
      0,
      1,
    );

    // Synthesize 50 ms of quiet noise + a real APRS packet frequency-shifted to +100 kHz at 1.024 MSPS
    const ax25 = buildSyntheticAx25AprsFrame({
      src: 'M0REW-9',
      dst: 'APRS',
      digis: ['WIDE1-1*'],
      info: '!5128.42N/00018.65W>Rewind Catch Test',
    });
    const mod = modulateAprsPacketIq({
      ax25Frames: [ax25],
      sampleRateHz: fs,
      freqOffsetHz: targetFreqHz - centerHz,
      snrDb: 24,
    });

    const leadSamples = Math.round(fs * 0.06); // 60 ms quiet noise before burst
    const burstComplex = mod.iq.length >>> 1;
    const totalComplex = leadSamples + burstComplex;
    const rawU8 = new Uint8Array(totalComplex * 2);

    // Fill lead with low-level thermal noise (-75 dBFS)
    let seed = 0x12345678;
    const rand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 0x100000000 - 0.5;
    };
    for (let i = 0; i < leadSamples * 2; i++) {
      rawU8[i] = Math.max(0, Math.min(255, Math.round(127.5 + rand() * 1.5)));
    }
    // Scale burst to ~-18 dBFS (well above -55 dB monitor threshold, no clipping)
    for (let i = 0; i < burstComplex * 2; i++) {
      rawU8[leadSamples * 2 + i] = Math.max(
        0,
        Math.min(255, Math.round(127.5 + mod.iq[i] * 36)),
      );
    }

    // Stream in realistic 16,384-complex-sample (16 ms) WebUSB chunks!
    const chunkBytes = 16_384 * 2;
    let jumpCount = 0;
    let replayedMs = 0;
    const decodedAprs: ReturnType<AprsSessionTracker['processFrame']>[] = [];
    const tracker = new AprsSessionTracker();

    for (let off = 0, t = 0; off < rawU8.byteLength; off += chunkBytes, t += 16) {
      const slice = rawU8.subarray(off, Math.min(rawU8.byteLength, off + chunkBytes));
      const res = pipeline.processU8Chunk(slice, fs, t);
      if (res.monitorUpdate?.jumped) {
        jumpCount++;
        replayedMs = res.monitorUpdate.jumped.replayedMs;
        expect(res.monitorUpdate.jumped.vfoOffsetHz).toBe(100_000);
      }
      for (const f of res.aprsFrames) {
        decodedAprs.push(tracker.processFrame(f));
      }
    }

    expect(jumpCount).toBe(1);
    expect(replayedMs).toBeGreaterThan(30);
    expect(decodedAprs.length).toBe(1);
    expect(decodedAprs[0]?.sourceLabel).toBe('M0REW-9');
    expect(decodedAprs[0]?.summary).toContain('Rewind Catch Test');
  });
});

describe('Parallel Multi-Channel Monitor Decoder Tap Bank (Option B)', () => {
  it('decodes two simultaneous overlapping APRS transmissions on two pinned channels with zero Main VFO duplicates', () => {
    const fs = 1_024_000;
    const centerHz = 144_700_000;
    const freqA = 144_580_000; // -120 kHz
    const freqB = 144_850_000; // +150 kHz

    const cfg: DspPipelineConfig = {
      centerFreqHz: centerHz,
      sampleRateHz: fs,
      audioSampleRateHz: 48_000,
      fftSize: 2048,
      fftSmoothing: 0.5,
      dcRemoval: true,
      vfoOffsetHz: freqA - centerHz, // Parked directly on Channel A -> must NOT duplicate!
      mode: 'NFM',
      bandwidthHz: 12_500,
      demodPlaying: false,
      squelchEnabled: false,
      squelchDb: -80,
      audioAgc: 'medium',
      clarityBypass: true,
      noiseBlankerEnabled: false,
      noiseBlankerThreshold: 10,
      autoNotchEnabled: false,
      voiceEqEnabled: false,
      voiceEqPresenceDb: 0,
      denoiseEngine: 'off',
      denoiseStrength: 0,
      denoiseMix: 0,
      loraDecoderEnabled: false,
      loraBandwidthHz: 125_000,
      loraBurstThresholdDb: 8,
      adsbDecoderEnabled: false,
      adsbIncludeDf11: false,
      adsbMinSnrDb: 4,
      aprsDecoderEnabled: true,
    };

    const pipeline = new DspPipeline(cfg);
    const channels: MonitorChannel[] = [
      { id: 'par-a', label: 'CH-A', freqHz: freqA, mode: 'NFM', bandwidthHz: 12_500, enabled: true },
      { id: 'par-b', label: 'CH-B', freqHz: freqB, mode: 'NFM', bandwidthHz: 12_500, enabled: true },
      { id: 'par-off', label: 'OFF', freqHz: 144_900_000, mode: 'NFM', bandwidthHz: 12_500, enabled: false },
      { id: 'par-out', label: 'FAR', freqHz: 146_000_000, mode: 'NFM', bandwidthHz: 12_500, enabled: true },
    ];

    // Auto-jump disabled, Parallel Decode enabled -> audio stays parked while all pins decode simultaneously!
    pipeline.setMonitorState(
      channels,
      {
        enabled: false,
        mode: 'channels',
        thresholdDb: -55,
        hangTimeMs: 1000,
        syncModeAndBandwidth: true,
        parallelDecode: true,
      },
      0,
      1,
    );

    const frameA = buildSyntheticAx25AprsFrame({
      src: 'G1AAA-1',
      dst: 'APRS',
      info: '!5130.00N/00007.00W-Channel A Simultaneous',
    });
    const frameB = buildSyntheticAx25AprsFrame({
      src: 'M7BBB-7',
      dst: 'APRS',
      info: '!5125.00N/00020.00W>Channel B Simultaneous',
    });

    const modA = modulateAprsPacketIq({
      ax25Frames: [frameA],
      sampleRateHz: fs,
      freqOffsetHz: freqA - centerHz,
      snrDb: 26,
    });
    const modB = modulateAprsPacketIq({
      ax25Frames: [frameB],
      sampleRateHz: fs,
      freqOffsetHz: freqB - centerHz,
      snrDb: 26,
    });

    // Superimpose both transmissions at the EXACT same sample offset
    const totalComplex = Math.max(modA.iq.length, modB.iq.length) >>> 1;
    const rawU8 = new Uint8Array(totalComplex * 2);
    for (let i = 0; i < totalComplex * 2; i++) {
      const sA = i < modA.iq.length ? modA.iq[i] : 0;
      const sB = i < modB.iq.length ? modB.iq[i] : 0;
      rawU8[i] = Math.max(0, Math.min(255, Math.round(127.5 + (sA + sB) * 28)));
    }

    const chunkBytes = 16_384 * 2;
    const tracker = new AprsSessionTracker();
    const decoded: { src: string; freqHz: number; summary: string }[] = [];
    let reportedParallelIds: string[] = [];

    for (let off = 0, t = 0; off < rawU8.byteLength; off += chunkBytes, t += 16) {
      const slice = rawU8.subarray(off, Math.min(rawU8.byteLength, off + chunkBytes));
      const res = pipeline.processU8Chunk(slice, fs, t);
      if (res.monitorUpdate) {
        reportedParallelIds = res.monitorUpdate.parallelActiveChannelIds;
      }
      for (const f of res.aprsFrames) {
        const pkt = tracker.processFrame(f);
        if (pkt) {
          decoded.push({ src: pkt.sourceLabel, freqHz: pkt.freqHz, summary: pkt.summary });
        }
      }
    }

    // Active parallel taps must include only enabled in-span channels
    expect(reportedParallelIds).toEqual(['par-a', 'par-b']);
    // Exactly 2 packets (1 from CH-A, 1 from CH-B) -> zero duplicates from Main VFO!
    expect(decoded.length).toBe(2);
    const pktA = decoded.find((d) => d.src === 'G1AAA-1');
    const pktB = decoded.find((d) => d.src === 'M7BBB-7');
    expect(pktA).toBeDefined();
    expect(pktB).toBeDefined();
    expect(pktA?.freqHz).toBe(freqA);
    expect(pktB?.freqHz).toBe(freqB);
    expect(pktA?.summary).toContain('Channel A Simultaneous');
    expect(pktB?.summary).toContain('Channel B Simultaneous');
  });
});
