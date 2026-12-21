import { describe, expect, it } from 'vitest';
import { loadPostalCoords, lookupPostalCoord } from '../src/data/postalCoords';
import { extractPacketPostalCode } from '../src/decoders/packetExtractors';
import type { DecodedPacket } from '../src/decoders/types';

function makePacket(summary: string): DecodedPacket {
  return {
    id: 'pkt-postal-1',
    timestampMs: 1700000000000,
    freqHz: 153_350_000,
    protocol: 'pocsag',
    sf: 7,
    bandwidthHz: 12_500,
    codingRate: '4/5',
    syncWord: 0,
    snrDb: 15,
    cfoHz: 0,
    crcValid: true,
    payloadHex: '',
    payloadBytes: [],
    sourceLabel: 'RIC 1234567',
    summary,
    details: {},
  };
}

describe('Offline Postal Code Coordinates (UK Sectors/Districts & US ZIP5)', () => {
  it('loads the offline postal coordinate database and resolves UK sectors, districts, and US ZIPs', async () => {
    const db = await loadPostalCoords();
    expect(db.ukSectors.size).toBeGreaterThan(10_000);
    expect(db.ukDistricts.size).toBeGreaterThan(2_500);
    expect(db.usZips.size).toBeGreaterThan(40_000);

    // Full UK postcode -> sector precision (~1 km around Connah's Quay)
    const ch5 = lookupPostalCoord(db, 'uk', 'CH5 4UZ');
    expect(ch5).not.toBeNull();
    expect(ch5!.precision).toBe('sector');
    expect(ch5!.matchedKey).toBe('CH5 4');
    expect(ch5!.lat).toBeCloseTo(53.215, 2);
    expect(ch5!.lon).toBeCloseTo(-3.066, 2);

    // Spaceless UK postcode -> Central London SW1A 1
    const sw1a = lookupPostalCoord(db, 'uk', 'sw1a1aa');
    expect(sw1a).not.toBeNull();
    expect(sw1a!.precision).toBe('sector');
    expect(sw1a!.lat).toBeCloseTo(51.505, 1);
    expect(sw1a!.lon).toBeCloseTo(-0.139, 1);

    // District fallback when only outward code is supplied
    const m1 = lookupPostalCoord(db, 'uk', 'M1');
    expect(m1).not.toBeNull();
    expect(m1!.precision).toBe('district');
    expect(m1!.lat).toBeCloseTo(53.48, 1);

    // US ZIP / ZIP+4 / State + ZIP
    const bh = lookupPostalCoord(db, 'us', 'CA 90210');
    expect(bh).not.toBeNull();
    expect(bh!.precision).toBe('zip5');
    expect(bh!.lat).toBeCloseTo(34.09, 1);
    expect(bh!.lon).toBeCloseTo(-118.41, 1);

    const nyc = lookupPostalCoord(db, 'us', '10001-2345');
    expect(nyc).not.toBeNull();
    expect(nyc!.matchedKey).toBe('10001');
    expect(nyc!.lat).toBeCloseTo(40.75, 1);
    expect(nyc!.lon).toBeCloseTo(-74.0, 1);
  });

  it('extracts and geocodes UK postcodes and US ZIPs end-to-end from decoded packets', async () => {
    const db = await loadPostalCoords();

    const ukPkt = makePacket('Parking near Connahs Quay CH5 4UZ by river');
    const ukPostal = extractPacketPostalCode(ukPkt);
    expect(ukPostal).toEqual({ kind: 'uk', raw: 'CH5 4UZ', normalized: 'CH5 4UZ' });
    const ukHit = lookupPostalCoord(db, ukPostal!.kind, ukPostal!.normalized);
    expect(ukHit).not.toBeNull();
    expect(ukHit!.lat).toBeCloseTo(53.215, 2);

    const usPkt = makePacket('Dispatch unit to Beverly Hills, CA 90210');
    const usPostal = extractPacketPostalCode(usPkt);
    expect(usPostal).toEqual({ kind: 'us', raw: 'CA 90210', normalized: 'CA 90210' });
    const usHit = lookupPostalCoord(db, usPostal!.kind, usPostal!.normalized);
    expect(usHit).not.toBeNull();
    expect(usHit!.lat).toBeCloseTo(34.09, 1);
  });
});
