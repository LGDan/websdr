export type PostalCodeKind = 'uk' | 'us';

export type PostalPrecision = 'sector' | 'district' | 'zip5';

export interface PostalLookupResult {
  lat: number;
  lon: number;
  kind: PostalCodeKind;
  precision: PostalPrecision;
  /** The sector, district, or 5-digit ZIP key that resolved. */
  matchedKey: string;
}

export interface PostalCoordsDb {
  ukSectors: Map<string, [number, number]>;
  ukDistricts: Map<string, [number, number]>;
  usZips: Map<number, [number, number]>;
}

interface PackedUkTable {
  k: string;
  la: number[];
  lo: number[];
}

interface EncodedPostalCoords {
  s: number;
  ukSec: PackedUkTable;
  ukDist: PackedUkTable;
  us: {
    z: number[];
    la: number[];
    lo: number[];
  };
}

let cachedDb: PostalCoordsDb | null = null;
let loadPromise: Promise<PostalCoordsDb> | null = null;

function decodeUkTable(packed: PackedUkTable, invScale: number): Map<string, [number, number]> {
  const map = new Map<string, [number, number]>();
  if (!packed.k) return map;
  const keys = packed.k.split('|');
  let qLa = 0;
  let qLo = 0;
  for (let i = 0; i < keys.length; i++) {
    qLa += packed.la[i];
    qLo += packed.lo[i];
    map.set(keys[i], [qLa * invScale, qLo * invScale]);
  }
  return map;
}

function decodeUsTable(
  packed: EncodedPostalCoords['us'],
  invScale: number,
): Map<number, [number, number]> {
  const map = new Map<number, [number, number]>();
  let z = 0;
  let qLa = 0;
  let qLo = 0;
  for (let i = 0; i < packed.z.length; i++) {
    z += packed.z[i];
    qLa += packed.la[i];
    qLo += packed.lo[i];
    map.set(z, [qLa * invScale, qLo * invScale]);
  }
  return map;
}

/**
 * Lazily loads the offline GeoNames-derived UK Postcode Sector/District & US 5-digit ZIP
 * coordinate database. Code-split into its own chunk so it never affects initial page load.
 */
export async function loadPostalCoords(): Promise<PostalCoordsDb> {
  if (cachedDb) return cachedDb;
  if (!loadPromise) {
    loadPromise = import('./postalCoords.json').then((mod) => {
      const raw = (mod.default ?? mod) as EncodedPostalCoords;
      const invScale = 1 / raw.s;
      cachedDb = {
        ukSectors: decodeUkTable(raw.ukSec, invScale),
        ukDistricts: decodeUkTable(raw.ukDist, invScale),
        usZips: decodeUsTable(raw.us, invScale),
      };
      return cachedDb;
    });
  }
  return loadPromise;
}

export function getCachedPostalCoords(): PostalCoordsDb | null {
  return cachedDb;
}

/**
 * Resolve a UK postcode (full, sector, or outward district) or US ZIP/ZIP+4 code
 * to an approximate offline centroid coordinate.
 */
export function lookupPostalCoord(
  db: PostalCoordsDb,
  kind: PostalCodeKind,
  rawCode: string,
): PostalLookupResult | null {
  const cleaned = rawCode.trim().toUpperCase();
  if (!cleaned) return null;

  if (kind === 'uk') {
    const compact = cleaned.replace(/\s+/g, '');
    // Full UK postcode: outward + 3-char inward (e.g. CH54UZ -> sector "CH5 4", district "CH5")
    if (compact.length >= 5 && /\d[A-Z]{2}$/.test(compact)) {
      const outward = compact.slice(0, -3);
      const sectorDigit = compact.slice(-3, -2);
      const sectorKey = `${outward} ${sectorDigit}`;
      const secHit = db.ukSectors.get(sectorKey);
      if (secHit) {
        return {
          lat: secHit[0],
          lon: secHit[1],
          kind: 'uk',
          precision: 'sector',
          matchedKey: sectorKey,
        };
      }
      const distHit = db.ukDistricts.get(outward);
      if (distHit) {
        return {
          lat: distHit[0],
          lon: distHit[1],
          kind: 'uk',
          precision: 'district',
          matchedKey: outward,
        };
      }
      return null;
    }

    // Sector form ("CH5 4")
    const sectorMatch = /^([A-Z0-9]{2,4})\s+(\d)$/.exec(cleaned);
    if (sectorMatch) {
      const sectorKey = `${sectorMatch[1]} ${sectorMatch[2]}`;
      const secHit = db.ukSectors.get(sectorKey);
      if (secHit) {
        return {
          lat: secHit[0],
          lon: secHit[1],
          kind: 'uk',
          precision: 'sector',
          matchedKey: sectorKey,
        };
      }
      const distHit = db.ukDistricts.get(sectorMatch[1]);
      if (distHit) {
        return {
          lat: distHit[0],
          lon: distHit[1],
          kind: 'uk',
          precision: 'district',
          matchedKey: sectorMatch[1],
        };
      }
      return null;
    }

    // Outward district only ("CH5", "SW1A")
    const distHit = db.ukDistricts.get(compact);
    if (distHit) {
      return {
        lat: distHit[0],
        lon: distHit[1],
        kind: 'uk',
        precision: 'district',
        matchedKey: compact,
      };
    }
    return null;
  }

  // US ZIP / ZIP+4 / "CA 90210"
  const zipMatch = /\b(\d{5})(?:-\d{4})?\b/.exec(cleaned);
  if (!zipMatch) return null;
  const zip5 = zipMatch[1];
  const hit = db.usZips.get(Number(zip5));
  if (!hit) return null;
  return {
    lat: hit[0],
    lon: hit[1],
    kind: 'us',
    precision: 'zip5',
    matchedKey: zip5,
  };
}
