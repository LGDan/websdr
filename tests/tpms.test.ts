import { describe, expect, it } from 'vitest';
import {
  buildSyntheticFordTpmsBits,
  buildSyntheticSchraderFskBits,
  buildSyntheticSchraderOokBits,
  buildSyntheticToyotaTpmsBits,
  dissectTpmsBurst,
  TpmsSessionTracker,
} from '../src/decoders/tpms/tpmsDissector';
import {
  modulateTpmsBurstIq,
  TpmsPhyScanner,
} from '../src/decoders/tpms/tpmsPhy';

describe('TPMS Dual FSK + OOK Manchester Decoder', () => {
  it('demodulates and dissects Schrader EG53MA4 FSK & Ford Continental FSK bursts with CFO', () => {
    const schrader = modulateTpmsBurstIq({
      bits: buildSyntheticSchraderFskBits({
        sensorId32: 0x1a2b3c4d,
        pressureKpa: 235,
        tempC: 24,
        moving: true,
      }),
      modulation: 'FSK',
      baudHz: 10_000,
      freqOffsetHz: 14_000,
      snrDb: 22,
    });

    const ford = modulateTpmsBurstIq({
      bits: buildSyntheticFordTpmsBits({
        sensorId32: 0x09c417a2,
        pressurePsi: 35.0,
        tempC: 19,
      }),
      modulation: 'FSK',
      baudHz: 19_200,
      freqOffsetHz: -11_000,
      snrDb: 22,
    });

    const scanner = new TpmsPhyScanner(256_000);
    const tracker = new TpmsSessionTracker();

    const b1 = scanner.processBasebandIq(schrader.iq, schrader.iq.length >>> 1, 433_920_000, 1000);
    expect(b1.length).toBe(1);
    const p1 = tracker.processBurst(b1[0]);
    expect(p1).not.toBeNull();
    expect(p1!.sourceLabel).toBe('ID 1A2B3C4D');
    expect(p1!.summary).toContain('Schrader EG53MA4');
    expect(p1!.summary).toContain('24°C');

    scanner.reset();
    const b2 = scanner.processBasebandIq(ford.iq, ford.iq.length >>> 1, 433_920_000, 2000);
    expect(b2.length).toBe(1);
    const p2 = tracker.processBurst(b2[0]);
    expect(p2).not.toBeNull();
    expect(p2!.sourceLabel).toBe('ID 09C417A2');
    expect(p2!.summary).toContain('Ford / Continental');
    expect(p2!.summary).toContain('35.0 PSI');

    const st = tracker.getLiveState();
    expect(st.packetsDecoded).toBe(2);
    expect(st.sensors.length).toBe(2);
  });

  it('demodulates Toyota / Pacific Differential-Manchester FSK and Schrader OOK bursts', () => {
    const toyota = modulateTpmsBurstIq({
      bits: buildSyntheticToyotaTpmsBits({
        sensorId32: 0x5f88012c,
        pressurePsi: 33.5,
        tempC: 21,
        fastLeak: true,
      }),
      modulation: 'FSK',
      encoding: 'diff_manchester',
      baudHz: 10_000,
      freqOffsetHz: -16_000,
      snrDb: 22,
    });

    const schraderOok = modulateTpmsBurstIq({
      bits: buildSyntheticSchraderOokBits({
        sensorId24: 0x84c219,
        pressureKpa: 220,
        tempC: 22,
      }),
      modulation: 'OOK',
      baudHz: 8_192,
      freqOffsetHz: 8_000,
      snrDb: 22,
    });

    const scanner = new TpmsPhyScanner(256_000);
    const tracker = new TpmsSessionTracker();

    const b1 = scanner.processBasebandIq(toyota.iq, toyota.iq.length >>> 1, 315_000_000, 1000);
    expect(b1.length).toBe(1);
    const p1 = tracker.processBurst(b1[0]);
    expect(p1).not.toBeNull();
    expect(p1!.sourceLabel).toBe('ID 5F88012C');
    expect(p1!.summary).toContain('Toyota / Pacific');
    expect(p1!.summary).toContain('33.5 PSI');
    expect(p1!.summary).toContain('FAST LEAK');

    scanner.reset();
    const b2 = scanner.processBasebandIq(
      schraderOok.iq,
      schraderOok.iq.length >>> 1,
      433_920_000,
      2000,
    );
    expect(b2.length).toBe(1);
    expect(b2[0].modulation).toBe('OOK');
    const p2 = tracker.processBurst(b2[0]);
    expect(p2).not.toBeNull();
    expect(p2!.sourceLabel).toBe('ID 84C219');
    expect(p2!.summary).toContain('Schrader OOK');
    expect(p2!.summary).toContain('22°C');
  });

  it('rejects corrupted TPMS frames via strict CRC-8 verification', () => {
    const bits = buildSyntheticSchraderFskBits({
      sensorId32: 0xdeadbeef,
      pressureKpa: 240,
      tempC: 20,
    });
    // Corrupt 1 bit inside pressure byte
    bits[bits.length - 20] ^= 1;
    const res = dissectTpmsBurst({
      timestampMs: 0,
      freqHz: 433_920_000,
      snrDb: 20,
      cfoHz: 0,
      modulation: 'FSK',
      baudHz: 10_000,
      bitStreams: [bits],
    });
    expect(res).toBeNull();
  });
});
