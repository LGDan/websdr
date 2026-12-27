import type { GeoPoint } from '../decoders/types';

export interface GeoPolyline {
  minLat: number;
  minLon: number;
  maxLat: number;
  maxLon: number;
  /** Interleaved [lon0, lat0, lon1, lat1, ...] in decimal degrees. */
  coords: Float32Array;
}

export interface WorldGeoData {
  coastlines: GeoPolyline[];
  borders: GeoPolyline[];
}

export interface GeoBounds {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
}

interface EncodedWorldGeo {
  s: number;
  c: number[][];
  b: number[][];
}

let cachedGeo: WorldGeoData | null = null;
let loadGeoPromise: Promise<WorldGeoData> | null = null;

function decodePolylines(encoded: number[][], scale: number): GeoPolyline[] {
  const invScale = 1 / scale;
  const out: GeoPolyline[] = new Array(encoded.length);

  for (let i = 0; i < encoded.length; i++) {
    const row = encoded[i];
    const minLat = row[0] * invScale;
    const minLon = row[1] * invScale;
    const maxLat = row[2] * invScale;
    const maxLon = row[3] * invScale;

    const numPairs = (row.length - 4) >> 1;
    const coords = new Float32Array(numPairs * 2);

    let qLon = row[4];
    let qLat = row[5];
    coords[0] = qLon * invScale;
    coords[1] = qLat * invScale;

    for (let p = 1; p < numPairs; p++) {
      qLon += row[4 + p * 2];
      qLat += row[5 + p * 2];
      coords[p * 2] = qLon * invScale;
      coords[p * 2 + 1] = qLat * invScale;
    }

    out[i] = { minLat, minLon, maxLat, maxLon, coords };
  }

  return out;
}

/**
 * Lazily loads Natural Earth 1:50m public-domain coastlines and country land borders.
 * Code-split into its own chunk so it only loads when the Radar view is opened.
 */
export async function loadWorldGeo(): Promise<WorldGeoData> {
  if (cachedGeo) return cachedGeo;
  if (!loadGeoPromise) {
    loadGeoPromise = import('./worldGeo.json').then((mod) => {
      const raw = (mod.default ?? mod) as EncodedWorldGeo;
      cachedGeo = {
        coastlines: decodePolylines(raw.c, raw.s),
        borders: decodePolylines(raw.b, raw.s),
      };
      return cachedGeo;
    });
  }
  return loadGeoPromise;
}

/**
 * Computes a conservative lat/lon bounding box covering `maxRangeNm` around `rxPos`.
 */
export function computeGeoBounds(rxPos: GeoPoint, maxRangeNm: number): GeoBounds {
  // Add small margin so segments entering the circular scope edge are never clipped early
  const latDeg = maxRangeNm / 60 + 0.35;
  const cosLat = Math.max(0.12, Math.cos((rxPos.lat * Math.PI) / 180));
  const lonDeg = latDeg / cosLat;

  return {
    minLat: Math.max(-90, rxPos.lat - latDeg),
    maxLat: Math.min(90, rxPos.lat + latDeg),
    minLon: rxPos.lon - lonDeg,
    maxLon: rxPos.lon + lonDeg,
  };
}

function lonRangeOverlaps(minLonA: number, maxLonA: number, minLonB: number, maxLonB: number): boolean {
  if (maxLonA >= minLonB && minLonA <= maxLonB) return true;
  // Handle antimeridian wrap (+/- 360 deg)
  if (minLonB < -180 && maxLonA >= minLonB + 360 && minLonA <= maxLonB + 360) return true;
  if (maxLonB > 180 && maxLonA >= minLonB - 360 && minLonA <= maxLonB - 360) return true;
  return false;
}

export function filterVisiblePolylines(
  polylines: readonly GeoPolyline[],
  bounds: GeoBounds,
): GeoPolyline[] {
  const out: GeoPolyline[] = [];
  for (let i = 0; i < polylines.length; i++) {
    const p = polylines[i];
    if (p.maxLat < bounds.minLat || p.minLat > bounds.maxLat) continue;
    if (!lonRangeOverlaps(p.minLon, p.maxLon, bounds.minLon, bounds.maxLon)) continue;
    out.push(p);
  }
  return out;
}
