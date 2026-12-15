import { describe, expect, it } from 'vitest';
import {
  buildSyntheticGeoPacket,
  crc16Buypass,
  GeoSessionTracker,
  parseGeoLegatoPayload,
} from '../src/decoders/geo/geoDissector';
import { GeoLegatoPhyScanner, modulateGeoLegatoIq } from '../src/decoders/geo/geoPhy';

describe('GEO Legato / Minim+ 868 MHz Energy Monitor Decoder', () => {
  it('validates CRC-16/BUYPASS (0x8005) and parses live-captured baseline and kettle packets', () => {
    // Exact CRC-verified 11-byte frames captured live on 868.297 MHz
    const vectors = [
      {
        hex: [0x97, 0x06, 0x93, 0x05, 0x30, 0x3e, 0x25, 0x72, 0xf7, 0x1b, 0x72],
        rawPower: 62,
        cumRaw: 2_454_263,
      },
      {
        hex: [0x97, 0x06, 0x93, 0x05, 0x31, 0x4d, 0x25, 0x73, 0x08, 0x63, 0x1f],
        rawPower: 333,
        cumRaw: 2_454_280,
      },
      {
        hex: [0x97, 0x06, 0x93, 0x05, 0x31, 0x4e, 0x25, 0x73, 0x0b, 0x5f, 0x15],
        rawPower: 334,
        cumRaw: 2_454_283,
      },
    ];

    for (const v of vectors) {
      const bytes = Uint8Array.from(v.hex);
      const calc = crc16Buypass(bytes, 0, 9);
      const exp = (bytes[9] << 8) | bytes[10];
      expect(calc).toBe(exp);

      const parsed = parseGeoLegatoPayload(bytes.subarray(0, 9), 10, 1);
      expect(parsed).not.toBeNull();
      expect(parsed!.idHex).toBe('97069305');
      expect(parsed!.statusNibble).toBe(0x3);
      expect(parsed!.rawPowerUnits).toBe(v.rawPower);
      expect(parsed!.watts).toBe(v.rawPower * 10);
      expect(parsed!.cumulativeRaw).toBe(v.cumRaw);
    }

    // Synthetic builder matches exact live bytes
    const built = buildSyntheticGeoPacket({
      idHex: '97069305',
      statusNibble: 3,
      rawPowerUnits: 333,
      cumulativeRaw: 2_454_280,
    });
    expect(Array.from(built)).toEqual(vectors[1].hex);
  });

  it('demodulates 2-FSK bursts through GeoLegatoPhyScanner at both 512 kHz and 256 kHz and tracks live calibration', () => {
    const tracker = new GeoSessionTracker();

    for (const sampleRateHz of [512_000, 256_000]) {
      const scanner = new GeoLegatoPhyScanner(sampleRateHz);
      const mod = modulateGeoLegatoIq({
        idHex: '97069305',
        rawPowerUnits: sampleRateHz === 512_000 ? 62 : 333,
        cumulativeRaw: sampleRateHz === 512_000 ? 2_454_263 : 2_454_266,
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
        frames.push(...scanner.processBasebandIq(slice, cnt, 868_297_000, ts));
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
    expect(tx.idHex).toBe('97069305');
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
