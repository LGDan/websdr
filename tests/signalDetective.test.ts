import { describe, expect, it } from 'vitest';
import { findNearestRfiMarker } from '../src/data/rfiMarkers';
import {
  buildDmrDataBurstDibits,
  computeDmrCrcCcitt,
  DmrSessionTracker,
} from '../src/decoders/dmr/dmrDissector';
import { modulateDmrBurstsIq } from '../src/decoders/dmr/dmrPhy';
import { modulatePager2FskIq } from '../src/decoders/pager/pagerPhy';
import { encodePocsagMessageBits } from '../src/decoders/pager/pocsagDecoder';
import { encodeIqWav } from '../src/dsp/iqRecorder';
import {
  analyzeIqSignal,
  findCrystalHarmonic,
  parseIqWavBuffer,
} from '../src/dsp/signalDetective';

function floatIqToInt16(iq: Float32Array, gain = 0.65): Int16Array {
  const out = new Int16Array(iq.length);
  for (let i = 0; i < iq.length; i++) {
    const v = Math.max(-1, Math.min(1, iq[i] * gain));
    out[i] = Math.round(v * 32767);
  }
  return out;
}

function makeSeededRand(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

describe('UHF RFI markers & Motorola Capacity Plus CSBK 0x3E', () => {
  it('includes the newly discovered UHF clock harmonic markers', () => {
    expect(findNearestRfiMarker(450_010_000, 30_000)?.shortLabel).toBe('Eth 18×25M');
    expect(findNearestRfiMarker(458_992_000, 20_000)?.shortLabel).toBe('Video 17×27M');
    expect(findNearestRfiMarker(460_799_700, 10_000)?.shortLabel).toBe('RTL 16×XO');
  });

  it('dissects Motorola Capacity Plus CSBK 0x3E with CRC mask 0x5A5A and Rest Ch LSN', () => {
    // Real-world Capacity Plus beacon structure: LB=1 PF=0 CSBKO=0x3E -> 0xBE, FID=0x10, byte2=0x01 (LSN 1)
    const capPlus = new Uint8Array([
      0xbe, 0x10, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    ]);
    const crc = computeDmrCrcCcitt(capPlus, 10, 0x5a5a);
    capPlus[10] = (crc >>> 8) & 0xff;
    capPlus[11] = crc & 0xff;

    const dibits = buildDmrDataBurstDibits({
      syncHex: 'DFF57D75DF5D', // BS_DATA
      colorCode: 1,
      dataType: 3, // CSBK
      infoBytes12: capPlus,
    });

    const tracker = new DmrSessionTracker();
    const pkt = tracker.processBurst({
      syncKind: 'bs_data',
      corr: 0.96,
      snrDb: 18,
      cfoHz: 40,
      freqHz: 453_025_000,
      voiceBurstIndex: -1,
      fixedSlot: 1,
      dibits,
      cachDibits: null,
      timestampMs: 1_000,
    });

    expect(pkt).not.toBeNull();
    expect(pkt!.summary).toContain('Motorola Cap+ Beacon');
    expect(pkt!.summary).toContain('Rest Ch LSN 1');
  });
});

describe('Signal Detective RF Forensics & Classifier', () => {
  it('identifies crystal oscillator harmonics within tolerance', () => {
    const rtl16 = findCrystalHarmonic(460_799_700);
    expect(rtl16).not.toBeNull();
    expect(rtl16!.harmonic).toBe(16);
    expect(rtl16!.fundamentalMhz).toBe(28.8);

    const vid17 = findCrystalHarmonic(458_991_300);
    expect(vid17).not.toBeNull();
    expect(vid17!.harmonic).toBe(17);
    expect(vid17!.fundamentalMhz).toBe(27.0);

    const hdmi3 = findCrystalHarmonic(445_055_000);
    expect(hdmi3).not.toBeNull();
    expect(hdmi3!.harmonic).toBe(3);

    // Commercial UHF DMR channel not near a major crystal harmonic
    expect(findCrystalHarmonic(453_025_000)).toBeNull();
  });

  it('round-trips 16-bit stereo IQ WAV and extracts tuned frequency from filename', () => {
    const samplesI16 = new Int16Array([1000, -1000, 2500, -2500, 0, 500, -32000, 32000]);
    const wavBuf = encodeIqWav({
      samplesI16,
      sampleRateHz: 256_000,
      tunedFreqHz: 453_025_000,
      centerFreqHz: 453_000_000,
      bandwidthHz: 12_500,
      durationSec: samplesI16.length / 2 / 256_000,
      timestampMs: 1_000,
    });

    const parsed = parseIqWavBuffer(wavBuf, 'websdr-iq-453.025MHz-256000Hz.wav');
    expect(parsed.sampleRateHz).toBe(256_000);
    expect(parsed.tunedFreqHz).toBe(453_025_000);
    expect(Array.from(parsed.samplesI16)).toEqual(Array.from(samplesI16));
  });

  it('classifies an unmodulated crystal harmonic CW carrier as local RFI', () => {
    const fs = 128_000;
    const n = fs; // 1.0 s
    const rand = makeSeededRand(42);
    const iq = new Float32Array(n * 2);
    const offsetHz = -300; // 460.7997 MHz (16x 28.8 MHz TCXO)
    for (let i = 0; i < n; i++) {
      const ph = (2 * Math.PI * offsetHz * i) / fs;
      const noiseI = (rand() - 0.5) * 0.04;
      const noiseQ = (rand() - 0.5) * 0.04;
      iq[i * 2] = 0.5 * Math.cos(ph) + noiseI;
      iq[i * 2 + 1] = 0.5 * Math.sin(ph) + noiseQ;
    }

    const report = analyzeIqSignal({
      samplesI16: floatIqToInt16(iq, 0.9),
      sampleRateHz: fs,
      tunedFreqHz: 460_800_000,
      regionId: 'uk',
    });

    expect(report.verdictKind).toBe('rfi');
    expect(report.carrierCoherence).toBeGreaterThan(0.8);
    expect(report.harmonicMatch?.fundamentalMhz).toBe(28.8);
    expect(report.recommendedDecoder).toBeNull();
  });

  it('classifies flat receiver noise as No Signal', () => {
    const fs = 128_000;
    const n = Math.floor(fs * 0.6);
    const rand = makeSeededRand(99);
    const iq = new Float32Array(n * 2);
    for (let i = 0; i < n * 2; i++) {
      iq[i] = (rand() - 0.5) * 0.1;
    }

    const report = analyzeIqSignal({
      samplesI16: floatIqToInt16(iq, 1.0),
      sampleRateHz: fs,
      tunedFreqHz: 453_500_000,
    });

    expect(report.verdictKind).toBe('noise');
    expect(report.recommendedDecoder).toBeNull();
  });

  it('probes and confirms synthetic Motorola Capacity Plus DMR IQ capture', () => {
    const capPlus = new Uint8Array([
      0xbe, 0x10, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    ]);
    const crc = computeDmrCrcCcitt(capPlus, 10, 0x5a5a);
    capPlus[10] = (crc >>> 8) & 0xff;
    capPlus[11] = crc & 0xff;

    const burstDibits = buildDmrDataBurstDibits({
      syncHex: 'DFF57D75DF5D',
      colorCode: 1,
      dataType: 3,
      infoBytes12: capPlus,
    });

    const { iq, sampleRateHz } = modulateDmrBurstsIq({
      bursts: [
        { dibits: burstDibits, offsetSymbols: 40 },
        { dibits: burstDibits, offsetSymbols: 340 },
        { dibits: burstDibits, offsetSymbols: 640 },
      ],
      sampleRateHz: 48_000,
      cfoHz: 120,
      snrDb: 20,
    });

    const report = analyzeIqSignal({
      samplesI16: floatIqToInt16(iq, 0.7),
      sampleRateHz,
      tunedFreqHz: 453_025_000,
      regionId: 'uk',
    });

    expect(report.verdictKind).toBe('confirmed');
    expect(report.recommendedDecoder).toBe('dmr');
    expect(report.title).toContain('Capacity Plus');
    expect(report.probeHighlights.some((h) => h.includes('Rest Ch LSN 1'))).toBe(true);
  });

  it('probes and confirms synthetic POCSAG 1200 bps pager IQ capture', () => {
    const bits = encodePocsagMessageBits({
      ric: 1234567,
      func: 3,
      kind: 'alpha',
      text: 'SIGNAL DETECTIVE TEST',
    });
    const { iq, sampleRateHz } = modulatePager2FskIq({
      bits,
      baud: 1200,
      sampleRateHz: 32_000,
      deviationHz: 4500,
      cfoHz: -150,
      snrDb: 20,
    });

    const report = analyzeIqSignal({
      samplesI16: floatIqToInt16(iq, 0.7),
      sampleRateHz,
      tunedFreqHz: 153_350_000,
      regionId: 'uk',
    });

    expect(report.verdictKind).toBe('confirmed');
    expect(report.recommendedDecoder).toBe('pager');
    expect(report.title).toContain('POCSAG');
    expect(report.probeHighlights.some((h) => h.includes('SIGNAL DETECTIVE TEST'))).toBe(true);
  });
});
