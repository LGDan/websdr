import { describe, expect, it } from 'vitest';
import {
  buildSyntheticGeoPacket,
  crc16Buypass,
  GeoSessionTracker,
  parseGeoLegatoPayload,
} from '../src/decoders/geo/geoDissector';
import { GeoLegatoPhyScanner, modulateGeoLegatoIq } from '../src/decoders/geo/geoPhy';

describe('GEO Legato / Minim+ 868 MHz Energy Monitor Decoder', () => {
  it('validates CRC-16/BUYPASS (0x8005) and parses baseline and load-step packets', () => {
    const vectors = [
      { rawPower: 62, cumRaw: 100_000 },
      { rawPower: 333, cumRaw: 100_017 },
      { rawPower: 334, cumRaw: 100_020 },
    ];

    for (const v of vectors) {
      const bytes = buildSyntheticGeoPacket({
        idHex: 'A1B2C3D4',
        statusNibble: 3,
        rawPowerUnits: v.rawPower,
        cumulativeRaw: v.cumRaw,
      });
      const calc = crc16Buypass(bytes, 0, 9);
      const exp = (bytes[9] << 8) | bytes[10];
      expect(calc).toBe(exp);

      const parsed = parseGeoLegatoPayload(bytes.subarray(0, 9), 10, 1);
      expect(parsed).not.toBeNull();
      expect(parsed!.idHex).toBe('A1B2C3D4');
      expect(parsed!.statusNibble).toBe(0x3);
      expect(parsed!.rawPowerUnits).toBe(v.rawPower);
      expect(parsed!.watts).toBe(v.rawPower * 10);
      expect(parsed!.cumulativeRaw).toBe(v.cumRaw);
    }

    // Corrupting any byte must fail CRC-16/BUYPASS
    const bad = buildSyntheticGeoPacket({
      idHex: 'A1B2C3D4',
      statusNibble: 3,
      rawPowerUnits: 333,
      cumulativeRaw: 100_017,
    });
    bad[5] ^= 0x01;
    expect(crc16Buypass(bad, 0, 9)).not.toBe((bad[9] << 8) | bad[10]);
  });

  it('demodulates 2-FSK bursts through GeoLegatoPhyScanner at both 512 kHz and 256 kHz and tracks live calibration', () => {
    const tracker = new GeoSessionTracker();

    for (const sampleRateHz of [512_000, 256_000]) {
      const scanner = new GeoLegatoPhyScanner(sampleRateHz);
      const mod = modulateGeoLegatoIq({
        idHex: 'A1B2C3D4',
        rawPowerUnits: sampleRateHz === 512_000 ? 62 : 333,
        cumulativeRaw: sampleRateHz === 512_000 ? 100_000 : 100_003,
        sampleRateHz,
        freqOffsetHz: -3_000,
        snrDb: 22,
      });

      // Stream in small chunks to verify seamless cross-chunk burst buffering
      const chunkComplex = 2048;
      const frames = [];
      const ts = sampleRateHz === 512_000 ? 10_000 : 12_854;
      for (let off = 0; off < mod.iq.length >>> 1; off += chunkComplex) {
        const cnt = Math.min(chunkComplex, (mod.iq.length >>> 1) - off);
        const slice = mod.iq.subarray(off * 2, (off + cnt) * 2);
        frames.push(...scanner.processBasebandIq(slice, cnt, 868_300_000, ts));
      }

      expect(frames.length).toBe(1);
      const pkt = tracker.processFrame(frames[0]);
      expect(pkt).not.toBeNull();
      expect(pkt!.protocol).toBe('geo');
      expect(pkt!.crcValid).toBe(true);
    }

    const state = tracker.getState();
    expect(state.packetsDecoded).toBe(2);
    expect(state.transmitters.length).toBe(1);
    const tx = state.transmitters[0];
    expect(tx.idHex).toBe('A1B2C3D4');
    expect(tx.watts).toBe(3330);
    expect(tx.minWatts).toBe(620);
    expect(tx.peakWatts).toBe(3330);
    expect(tx.sessionDeltaWh).toBe(3);

    // Live calibration change rescales existing history immediately
    tracker.setCalibration(9.2, 1);
    const rescaled = tracker.getState().transmitters[0];
    expect(rescaled.watts).toBe(Math.round(333 * 9.2));
    expect(rescaled.minWatts).toBe(Math.round(62 * 9.2));
  });
});
