import { computeRangeBearingNm } from '../decoders/adsb/adsbDissector';
import type { GeoPoint } from '../decoders/types';

export interface AirportRunway {
  /** True runway orientation in degrees [0, 179] (reciprocal is +180). */
  headingDeg: number;
  /** Runway length in feet (rounded to nearest 100 ft, 0 if unknown). */
  lengthFt: number;
}

export interface AirportEntry {
  icao: string;
  iata: string;
  name: string;
  lat: number;
  lon: number;
  size: 1 | 2; // 2 = large_airport, 1 = medium_airport
  runways: AirportRunway[];
}

export interface NearbyAirport extends AirportEntry {
  rangeNm: number;
  bearingDeg: number;
}

type RunwayTuple = [number, number]; // [headingDeg, lengthHundredsFt]
type AirportTuple = [string, string, string, number, number, 1 | 2, RunwayTuple[]?];

let cachedAirports: AirportEntry[] | null = null;
let loadPromise: Promise<AirportEntry[]> | null = null;

/**
 * Lazily loads the local offline OurAirports dataset (5,282 large + medium airports worldwide
 * with true runway headings & lengths, public domain). Code-split so it only loads when Radar opens.
 */
export async function loadAirports(): Promise<AirportEntry[]> {
  if (cachedAirports) return cachedAirports;
  if (!loadPromise) {
    loadPromise = import('./airports.json').then((mod) => {
      const tuples = (mod.default ?? mod) as AirportTuple[];
      cachedAirports = tuples.map(([icao, iata, name, lat, lon, size, rwys]) => ({
        icao,
        iata,
        name,
        lat,
        lon,
        size,
        runways: rwys
          ? rwys.map(([headingDeg, lenHft]) => ({
              headingDeg,
              lengthFt: lenHft * 100,
            }))
          : [],
      }));
      return cachedAirports;
    });
  }
  return loadPromise;
}

/**
 * Finds airports within `maxRangeNm` of `rxPos` using a fast lat/lon bounding-box pre-filter.
 */
export function findNearbyAirports(
  airports: readonly AirportEntry[],
  rxPos: GeoPoint,
  maxRangeNm: number,
  includeMedium = true,
): NearbyAirport[] {
  const latDegMargin = maxRangeNm / 60 + 0.2;
  const cosLat = Math.max(0.15, Math.cos((rxPos.lat * Math.PI) / 180));
  const lonDegMargin = latDegMargin / cosLat;

  const minLat = rxPos.lat - latDegMargin;
  const maxLat = rxPos.lat + latDegMargin;
  const minLon = rxPos.lon - lonDegMargin;
  const maxLon = rxPos.lon + lonDegMargin;

  const out: NearbyAirport[] = [];
  for (let i = 0; i < airports.length; i++) {
    const a = airports[i];
    if (!includeMedium && a.size < 2) continue;
    if (a.lat < minLat || a.lat > maxLat || a.lon < minLon || a.lon > maxLon) continue;

    const { rangeNm, bearingDeg } = computeRangeBearingNm(rxPos.lat, rxPos.lon, a.lat, a.lon);
    if (rangeNm <= maxRangeNm) {
      out.push({ ...a, rangeNm, bearingDeg });
    }
  }

  // Large airports first, then closest
  return out.sort((a, b) => b.size - a.size || a.rangeNm - b.rangeNm);
}
