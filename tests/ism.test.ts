import { describe, expect, it } from 'vitest';
import { dissectIsmBurst } from '../src/decoders/ism/ismDissector';
import {
  computeFineOffsetCrc8,
  encodeEv1527FobPulses,
  encodeFineOffsetWh2Pulses,
  encodeNexusWeatherPulses,
  IsmOokSlicer,
  modulateIsmOokIq,
} from '../src/decoders/ism/ismPhy';

describe('433/868 MHz ISM OOK Pulse Slicer & Sensor Dissectors', () => {
  it('computes Fine Offset WH2 CRC-8 (poly 0x31) and decodes temp/humidity from noisy IQ', () => {
    const sample = new Uint8Array([0x43, 0xa0, 0xba, 0x3e]);
    expect(computeFineOffsetCrc8(sample)).toBeGreaterThanOrEqual(0);

    const enc = encodeFineOffsetWh2Pulses({
      sensorId: 0x3a,
      tempC: 18.6,
      humidityPct: 62,
      repeats: 3,
    });
    const fs = 256_000;
    const iq = modulateIsmOokIq({
      pulsesUs: enc.pulsesUs,
      gapsUs: enc.gapsUs,
      sampleRateHz: fs,
      freqOffsetHz: 14_000, // simulates cheap SAW crystal drift inside 120 kHz passband
      snrDb: 18,
    });

    const slicer = new IsmOokSlicer();
    slicer.configure(true, fs, 8);
    const bursts = slicer.processBasebandIq(iq, iq.length >> 1, 433_920_000, 1_700_000_000_000);
    expect(bursts.length).toBe(1);

    const pkt = dissectIsmBurst(bursts[0], true);
    expect(pkt).not.toBeNull();
    expect(pkt?.protocol).toBe('ism');
    expect(pkt?.crcValid).toBe(true);
    expect(pkt?.sourceLabel).toBe('WH2 #3A');
    expect(pkt?.details.Temperature).toBe('18.6 °C');
    expect(pkt?.details.Humidity).toBe('62%');
  });

  it('decodes Nexus / Rubicson 36-bit OOK-PPM weather sensors including negative temperatures', () => {
    const enc = encodeNexusWeatherPulses({
      sensorId: 0x7c,
      batteryOk: true,
      channel: 2,
      tempC: -3.4,
      humidityPct: 81,
      repeats: 4,
    });
    const fs = 256_000;
    const iq = modulateIsmOokIq({
      pulsesUs: enc.pulsesUs,
      gapsUs: enc.gapsUs,
      sampleRateHz: fs,
      freqOffsetHz: -22_000,
      snrDb: 16,
    });

    const slicer = new IsmOokSlicer();
    slicer.configure(true, fs, 8);
    const bursts = slicer.processBasebandIq(iq, iq.length >> 1, 433_920_000, 1_700_000_000_000);
    expect(bursts.length).toBe(1);

    const pkt = dissectIsmBurst(bursts[0], true);
    expect(pkt).not.toBeNull();
    expect(pkt?.sourceLabel).toBe('Nexus #7C Ch2');
    expect(pkt?.details.Temperature).toBe('-3.4 °C');
    expect(pkt?.details.Humidity).toBe('81%');
    expect(pkt?.details.Battery).toBe('OK');
  });

  it('decodes EV1527 / PT2262 24-bit wireless fobs and doorbells', () => {
    const enc = encodeEv1527FobPulses({
      address20: 0xa4c92,
      button4: 0x2,
      shortUs: 340,
      repeats: 4,
    });
    const fs = 256_000;
    const iq = modulateIsmOokIq({
      pulsesUs: enc.pulsesUs,
      gapsUs: enc.gapsUs,
      sampleRateHz: fs,
      snrDb: 17,
    });

    const slicer = new IsmOokSlicer();
    slicer.configure(true, fs, 8);
    const bursts = slicer.processBasebandIq(iq, iq.length >> 1, 433_920_000, 1_700_000_000_000);
    expect(bursts.length).toBe(1);

    const pkt = dissectIsmBurst(bursts[0], true);
    expect(pkt).not.toBeNull();
    expect(pkt?.sourceLabel).toBe('EV1527 #A4C92');
    expect(pkt?.details.Address).toBe('0xA4C92');
    expect(pkt?.details['Data / Button']).toContain('0x2');
  });

  it('falls back to Generic OOK analyzer for unknown repeating 433 MHz protocols', () => {
    // Custom 32-bit OOK-PPM protocol (not Nexus/WH2/EV1527) repeated 3 times
    const pattern = '10110010111000110101011010011100';
    const pulsesUs: number[] = [];
    const gapsUs: number[] = [];
    for (let r = 0; r < 3; r++) {
      for (let i = 0; i < pattern.length; i++) {
        pulsesUs.push(420);
        gapsUs.push(pattern[i] === '1' ? 1400 : 650);
      }
      pulsesUs.push(420);
      gapsUs.push(r === 2 ? 20_000 : 5_500);
    }

    const fs = 256_000;
    const iq = modulateIsmOokIq({ pulsesUs, gapsUs, sampleRateHz: fs, snrDb: 20 });
    const slicer = new IsmOokSlicer();
    slicer.configure(true, fs, 8);
    const bursts = slicer.processBasebandIq(iq, iq.length >> 1, 433_920_000, 1_700_000_000_000);
    expect(bursts.length).toBe(1);

    // Filtered out when includeUnknown = false
    expect(dissectIsmBurst(bursts[0], false)).toBeNull();

    // Decoded cleanly when includeUnknown = true
    const pkt = dissectIsmBurst(bursts[0], true);
    expect(pkt).not.toBeNull();
    expect(pkt?.details.Modulation).toBe('OOK-PPM');
    expect(pkt?.details['Bit Length']).toBe('32 bits');
    expect(pkt?.payloadHex).toBe('B2 E3 56 9C');
  });

  it('rejects pure Gaussian noise and saturated 512-pulse interference bursts', () => {
    const fs = 256_000;
    const n = 25_600; // 100 ms of pure white Gaussian noise
    const noiseIq = new Float32Array(n * 2);
    let seed = 0x12345678;
    const randNorm = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      const u1 = Math.max(1e-7, ((t ^ (t >>> 14)) >>> 0) / 4294967296);
      seed = (seed + 0x6d2b79f5) | 0;
      t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      const u2 = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    };
    for (let i = 0; i < noiseIq.length; i++) {
      noiseIq[i] = randNorm() * 0.04;
    }

    const slicer = new IsmOokSlicer();
    slicer.configure(true, fs, 9);
    const noiseBursts = slicer.processBasebandIq(noiseIq, n, 433_920_000, 1_700_000_000_000);
    expect(noiseBursts.length).toBe(0);

    // Saturated 512-pulse burst with no repeat structure must return null even with includeUnknown=true
    const satPulses = new Uint16Array(512).fill(220);
    const satGaps = new Uint16Array(512);
    for (let i = 0; i < 512; i++) satGaps[i] = 150 + ((i * 197) % 1200);
    const satPkt = dissectIsmBurst(
      {
        timestampMs: 1_700_000_000_000,
        freqHz: 433_920_000,
        snrDb: 10,
        pulsesUs: satPulses,
        gapsUs: satGaps,
      },
      true,
    );
    expect(satPkt).toBeNull();
  });
});
