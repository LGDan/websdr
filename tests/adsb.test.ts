import { describe, expect, it } from 'vitest';
import { findNearbyAirports, loadAirports } from '../src/data/airports';
import { computeGeoBounds, filterVisiblePolylines, loadWorldGeo } from '../src/data/worldGeo';
import {
  AdsbDissector,
  computeRangeBearingNm,
  decodeCprLocalAirborne,
} from '../src/decoders/adsb/adsbDissector';
import {
  AdsbPhyScanner,
  checkModeSCrc24,
  modulateAdsbFrameU8,
} from '../src/decoders/adsb/adsbPhy';

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.replace(/\s+/g, '');
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

describe('ADS-B 1090 MHz Mode S CRC-24, PHY Scanner, and ICAO Reference Vectors', () => {
  // Real published pyModeS / ICAO Annex 10 over-the-air ADS-B hex frames
  const ID_KLM1023 = hexToBytes('8D4840D6202CC371C32CE0576098');
  const POS_EVEN_40621D = hexToBytes('8D40621D58C382D690C8AC2863A7');
  const POS_ODD_40621D = hexToBytes('8D40621D58C386435CC412692AD6');
  const VEL_485020 = hexToBytes('8D485020994409940838175B284F');

  it('validates Mode S 24-bit CRC === 0 on real published DF17 frames and rejects bit flips', () => {
    expect(checkModeSCrc24(ID_KLM1023)).toBe(0);
    expect(checkModeSCrc24(POS_EVEN_40621D)).toBe(0);
    expect(checkModeSCrc24(POS_ODD_40621D)).toBe(0);
    expect(checkModeSCrc24(VEL_485020)).toBe(0);

    const corrupted = new Uint8Array(ID_KLM1023);
    corrupted[5] ^= 0x04;
    expect(checkModeSCrc24(corrupted)).not.toBe(0);
  });

  it('dissects real KLM1023 identification, 40621D Even/Odd CPR position, and 485020 velocity', () => {
    const dissector = new AdsbDissector();
    const t0 = 1_700_000_000_000;

    // 1. Aircraft Identification
    const pId = dissector.dissect({ timestampMs: t0, bytes: ID_KLM1023, snrDb: 18.2 });
    expect(pId.protocol).toBe('adsb');
    expect(pId.details.icao).toBe('4840D6');
    expect(pId.details.callsign).toBe('KLM1023');

    // 2. Airborne Position Odd then Even (pyModeS reference: Even most recent -> 52.25720 N, 3.91937 E)
    const pOdd = dissector.dissect({ timestampMs: t0, bytes: POS_ODD_40621D, snrDb: 16.5 });
    expect(pOdd.details.altitudeFt).toBe(38000);
    const pEven = dissector.dissect({ timestampMs: t0 + 1000, bytes: POS_EVEN_40621D, snrDb: 17.0 });
    expect(pEven.details.altitudeFt).toBe(38000);
    expect(pEven.details.latitude as number).toBeCloseTo(52.2572, 4);
    expect(pEven.details.longitude as number).toBeCloseTo(3.91937, 4);

    // 3. Airborne Velocity -> ~159 kt, HDG ~183°, -832 fpm
    const pVel = dissector.dissect({ timestampMs: t0 + 1200, bytes: VEL_485020, snrDb: 15.0 });
    expect(pVel.details.groundSpeedKt).toBe(159);
    expect(pVel.details.headingDeg).toBe(183);
    expect(pVel.details.verticalRateFpm).toBe(-832);

    // 4. Aggregated aircraft list
    const list = dissector.getAircraftList(60_000, t0 + 2000);
    expect(list).toHaveLength(3);
    const ac40621d = list.find((a) => a.icao === '40621D');
    expect(ac40621d?.altitudeFt).toBe(38000);
    expect(ac40621d?.lat).toBeCloseTo(52.2572, 3);
    expect(ac40621d?.messages).toBe(2);
  });

  it('demodulates raw uint8 IQ frames at 2.0 MSPS, 2.4 MSPS, and across chunk boundaries', () => {
    // 2.0 MSPS exact chip rate
    const iq2m = modulateAdsbFrameU8(ID_KLM1023, 2_000_000, 80, 6);
    const scanner2m = new AdsbPhyScanner();
    scanner2m.configure(2_000_000, false, 3.5);
    const rx2m = scanner2m.processU8Iq(iq2m, 1000);
    expect(rx2m).toHaveLength(1);
    expect(Array.from(rx2m[0].bytes)).toEqual(Array.from(ID_KLM1023));

    // 2.4 MSPS fractional chip interpolation
    const iq24m = modulateAdsbFrameU8(POS_EVEN_40621D, 2_400_000, 80, 6);
    const scanner24m = new AdsbPhyScanner();
    scanner24m.configure(2_400_000, false, 3.5);
    const rx24m = scanner24m.processU8Iq(iq24m, 2000);
    expect(rx24m).toHaveLength(1);
    expect(Array.from(rx24m[0].bytes)).toEqual(Array.from(POS_EVEN_40621D));

    // Split right through the middle of the ADS-B frame to test overlap tail continuity
    const scannerSplit = new AdsbPhyScanner();
    scannerSplit.configure(2_000_000, false, 3.5);
    const midByte = Math.floor(iq2m.length / 4) * 2; // even byte boundary
    const partA = scannerSplit.processU8Iq(iq2m.subarray(0, midByte), 3000);
    const partB = scannerSplit.processU8Iq(iq2m.subarray(midByte), 3001);
    const combined = [...partA, ...partB];
    expect(combined).toHaveLength(1);
    expect(Array.from(combined[0].bytes)).toEqual(Array.from(ID_KLM1023));
  });

  it('resolves single-frame Local CPR using receiver position and computes exact range/bearing', () => {
    // Feed ONLY the single Even frame with a receiver reference near Amsterdam (52.37, 4.89)
    const dissector = new AdsbDissector();
    dissector.setReferencePosition({ lat: 52.37, lon: 4.89 });

    const single = dissector.dissect({
      timestampMs: 1_700_000_000_000,
      bytes: POS_EVEN_40621D,
      snrDb: 15.0,
    });
    expect(single.details.latitude as number).toBeCloseTo(52.2572, 4);
    expect(single.details.longitude as number).toBeCloseTo(3.91937, 4);

    // Direct test of decodeCprLocalAirborne
    const direct = decodeCprLocalAirborne(93000, 51372, false, 52.37, 4.89);
    expect(direct?.lat).toBeCloseTo(52.2572, 4);
    expect(direct?.lon).toBeCloseTo(3.91937, 4);

    // Great-circle range & bearing: 1 degree due North = ~60.0 nm at bearing 0°
    const north = computeRangeBearingNm(51.47, -0.4543, 52.47, -0.4543);
    expect(north.rangeNm).toBeCloseTo(60.0, 0);
    expect(north.bearingDeg).toBeCloseTo(0, 1);

    // Eastward bearing ~ 90°
    const east = computeRangeBearingNm(51.47, -0.4543, 51.47, 0.5457);
    expect(east.bearingDeg).toBeGreaterThan(88);
    expect(east.bearingDeg).toBeLessThan(92);
  });

  it('loads the local OurAirports dataset with runway headings around SW London', async () => {
    const airports = await loadAirports();
    expect(airports.length).toBeGreaterThan(5000);

    const nearby = findNearbyAirports(airports, { lat: 51.45, lon: -0.21 }, 35, true);
    const icaos = nearby.map((a) => a.icao);
    expect(icaos).toContain('EGLL'); // Heathrow
    expect(icaos).toContain('EGKK'); // Gatwick
    expect(icaos).toContain('EGLC'); // London City
    expect(icaos).toContain('EGLF'); // Farnborough

    const egll = nearby.find((a) => a.icao === 'EGLL');
    expect(egll?.runways.length).toBeGreaterThan(0);
    expect(egll?.runways[0].headingDeg).toBe(90); // 09/27 east-west
    expect(egll?.runways[0].lengthFt).toBeGreaterThanOrEqual(12_000);
  });

  it('loads Natural Earth 50m coastlines and country borders and filters to radar bounds', async () => {
    const geo = await loadWorldGeo();
    expect(geo.coastlines.length).toBeGreaterThan(1000);
    expect(geo.borders.length).toBeGreaterThan(300);

    // 100 nm around SW London includes Great Britain & French coastlines
    const london100 = computeGeoBounds({ lat: 51.45, lon: -0.21 }, 100);
    const visCoast = filterVisiblePolylines(geo.coastlines, london100);
    expect(visCoast.length).toBeGreaterThan(0);

    // 250 nm around SW London also reaches continental European country land borders (FR/BE/NL)
    const london250 = computeGeoBounds({ lat: 51.45, lon: -0.21 }, 250);
    const visBorders = filterVisiblePolylines(geo.borders, london250);
    expect(visBorders.length).toBeGreaterThan(0);
  });
});
