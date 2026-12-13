import type {
  AdsbAircraftState,
  AdsbRawFrame,
  DecodedPacket,
  GeoPoint,
} from '../types';

const AIS_CHARSET = '#ABCDEFGHIJKLMNOPQRSTUVWXYZ##### ###############0123456789######';

const EMITTER_CATEGORIES: Record<string, string> = {
  '4-1': 'Light (<15.5k lb)',
  '4-2': 'Small',
  '4-3': 'Large',
  '4-4': 'High Vortex Large',
  '4-5': 'Heavy (>300k lb)',
  '4-6': 'High Performance',
  '4-7': 'Rotorcraft',
  '3-1': 'Glider/Sailplane',
  '3-2': 'Lighter-than-air',
  '3-4': 'Ultralight',
  '3-6': 'UAV/Drone',
  '2-1': 'Surface Emergency',
  '2-3': 'Surface Service',
};

const EMERGENCY_STATES: Record<number, string> = {
  0: 'No Emergency',
  1: 'General Emergency (7700)',
  2: 'Lifeguard/Medical',
  3: 'Minimum Fuel',
  4: 'No Comms (7600)',
  5: 'Unlawful Interference (7500)',
  6: 'Downed Aircraft',
};

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    if (i > 0) out += ' ';
    out += bytes[i].toString(16).padStart(2, '0').toUpperCase();
  }
  return out;
}

/** ICAO Doc 9871 NL(lat) longitude zone count helper for CPR global decoding. */
function cprNl(latDeg: number): number {
  const absLat = Math.abs(latDeg);
  if (absLat === 0) return 59;
  if (absLat >= 87) return 1;
  const nz = 15;
  const num = 1 - Math.cos(Math.PI / (2 * nz));
  const cosLat = Math.cos((Math.PI / 180) * absLat);
  const ratio = num / (cosLat * cosLat);
  if (ratio >= 2) return 1;
  return Math.floor((2 * Math.PI) / Math.acos(1 - ratio));
}

/**
 * Solves global Airborne Latitude & Longitude from an Even + Odd CPR frame pair.
 */
export function decodeCprGlobalAirborne(
  evenLat: number,
  evenLon: number,
  oddLat: number,
  oddLon: number,
  mostRecentIsOdd: boolean,
): { lat: number; lon: number } | null {
  const dLatEven = 360 / 60;
  const dLatOdd = 360 / 59;

  const latE = evenLat / 131072;
  const lonE = evenLon / 131072;
  const latO = oddLat / 131072;
  const lonO = oddLon / 131072;

  const j = Math.floor(59 * latE - 60 * latO + 0.5);
  let rlatE = dLatEven * (((j % 60) + 60) % 60 + latE);
  let rlatO = dLatOdd * (((j % 59) + 59) % 59 + latO);
  if (rlatE >= 270) rlatE -= 360;
  if (rlatO >= 270) rlatO -= 360;

  if (Math.abs(rlatE) > 90 || Math.abs(rlatO) > 90) return null;

  const nlE = cprNl(rlatE);
  const nlO = cprNl(rlatO);
  if (nlE !== nlO) return null; // Straddles latitude zone boundary; wait for next pair

  const lat = mostRecentIsOdd ? rlatO : rlatE;
  const ni = Math.max(nlE - (mostRecentIsOdd ? 1 : 0), 1);
  const dLon = 360 / ni;
  const m = Math.floor(lonE * (nlE - 1) - lonO * nlE + 0.5);
  let lon = dLon * ((((m % ni) + ni) % ni) + (mostRecentIsOdd ? lonO : lonE));
  if (lon >= 180) lon -= 360;

  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return {
    lat: Number(lat.toFixed(5)),
    lon: Number(lon.toFixed(5)),
  };
}

/**
 * Single-frame Local Airborne CPR decoder using a known receiver reference position
 * (valid within ~180 nm of reference, allowing immediate radar plotting on the very first frame).
 */
export function decodeCprLocalAirborne(
  cprLat: number,
  cprLon: number,
  isOdd: boolean,
  refLat: number,
  refLon: number,
): { lat: number; lon: number } | null {
  const dLat = isOdd ? 360 / 59 : 360 / 60;
  const latFrac = cprLat / 131072;
  const lonFrac = cprLon / 131072;

  const modLat = ((refLat % dLat) + dLat) % dLat;
  const j = Math.floor(refLat / dLat) + Math.floor(0.5 + modLat / dLat - latFrac);
  const lat = dLat * (j + latFrac);
  if (Math.abs(lat) > 90) return null;

  const nl = cprNl(lat);
  const ni = Math.max(nl - (isOdd ? 1 : 0), 1);
  const dLon = 360 / ni;
  const modLon = ((refLon % dLon) + dLon) % dLon;
  const m = Math.floor(refLon / dLon) + Math.floor(0.5 + modLon / dLon - lonFrac);
  let lon = dLon * (m + lonFrac);
  if (lon >= 180) lon -= 360;
  if (lon < -180) lon += 360;

  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return {
    lat: Number(lat.toFixed(5)),
    lon: Number(lon.toFixed(5)),
  };
}

/** Great-circle range (nautical miles) and initial true bearing (degrees 0..360) from ref to target. */
export function computeRangeBearingNm(
  refLat: number,
  refLon: number,
  targetLat: number,
  targetLon: number,
): { rangeNm: number; bearingDeg: number } {
  const toRad = Math.PI / 180;
  const phi1 = refLat * toRad;
  const phi2 = targetLat * toRad;
  const dPhi = (targetLat - refLat) * toRad;
  const dLam = (targetLon - refLon) * toRad;

  const sinDPhi = Math.sin(dPhi * 0.5);
  const sinDLam = Math.sin(dLam * 0.5);
  const a = sinDPhi * sinDPhi + Math.cos(phi1) * Math.cos(phi2) * sinDLam * sinDLam;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  const earthRadiusNm = 3440.065;
  const rangeNm = earthRadiusNm * c;

  const y = Math.sin(dLam) * Math.cos(phi2);
  const x = Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLam);
  let bearingDeg = (Math.atan2(y, x) * 180) / Math.PI;
  if (bearingDeg < 0) bearingDeg += 360;

  return { rangeNm, bearingDeg };
}

/** Decodes 12-bit ADS-B barometric altitude (Q=1 -> 25 ft increments). */
export function decodeBaroAltitudeFt(altCode12: number): number | null {
  if (altCode12 === 0) return null;
  const qBit = (altCode12 >> 4) & 1;
  if (qBit === 1) {
    const n = ((altCode12 & 0x0fe0) >> 1) | (altCode12 & 0x000f);
    return n * 25 - 1000;
  }
  return null;
}

/** Decodes 13-bit Mode A squawk code (ID13) into 4 octal digits. */
function decodeModeASquawk(id13: number): string {
  const c1 = (id13 >> 12) & 1;
  const a1 = (id13 >> 11) & 1;
  const c2 = (id13 >> 10) & 1;
  const a2 = (id13 >> 9) & 1;
  const c4 = (id13 >> 8) & 1;
  const a4 = (id13 >> 7) & 1;
  const b1 = (id13 >> 5) & 1;
  const d1 = (id13 >> 4) & 1;
  const b2 = (id13 >> 3) & 1;
  const d2 = (id13 >> 2) & 1;
  const b4 = (id13 >> 1) & 1;
  const d4 = id13 & 1;
  const a = (a4 << 2) | (a2 << 1) | a1;
  const b = (b4 << 2) | (b2 << 1) | b1;
  const c = (c4 << 2) | (c2 << 1) | c1;
  const d = (d4 << 2) | (d2 << 1) | d1;
  return `${a}${b}${c}${d}`;
}

interface CprBufferEntry {
  even?: { lat: number; lon: number; ts: number };
  odd?: { lat: number; lon: number; ts: number };
}

/**
 * Stateful ADS-B / Mode S dissector & per-ICAO aircraft state table.
 * Pairs Even/Odd CPR frames within 10 s to resolve global Lat/Lon without any map dependency.
 */
export class AdsbDissector {
  private readonly aircraftMap = new Map<string, AdsbAircraftState>();
  private readonly cprCache = new Map<string, CprBufferEntry>();
  private refPos: GeoPoint | null = null;
  private packetCounter = 0;

  setReferencePosition(pos: GeoPoint | null): void {
    this.refPos = pos;
  }

  reset(): void {
    this.aircraftMap.clear();
    this.cprCache.clear();
  }

  getAircraftList(maxAgeMs = 120_000, nowMs = Date.now()): AdsbAircraftState[] {
    const out: AdsbAircraftState[] = [];
    for (const [icao, ac] of this.aircraftMap) {
      if (nowMs - ac.lastSeenMs > maxAgeMs) {
        this.aircraftMap.delete(icao);
        this.cprCache.delete(icao);
      } else {
        out.push(ac);
      }
    }
    return out.sort((a, b) => b.lastSeenMs - a.lastSeenMs);
  }

  dissect(frame: AdsbRawFrame): DecodedPacket {
    const bytes = frame.bytes;
    const df = (bytes[0] >> 3) & 0x1f;
    const ca = bytes[0] & 0x07;
    const icao =
      bytes[1].toString(16).padStart(2, '0').toUpperCase() +
      bytes[2].toString(16).padStart(2, '0').toUpperCase() +
      bytes[3].toString(16).padStart(2, '0').toUpperCase();

    let ac = this.aircraftMap.get(icao);
    if (!ac) {
      ac = {
        icao,
        callsign: null,
        category: null,
        altitudeFt: null,
        groundSpeedKt: null,
        headingDeg: null,
        verticalRateFpm: null,
        lat: null,
        lon: null,
        squawk: null,
        snrDb: frame.snrDb,
        messages: 0,
        lastSeenMs: frame.timestampMs,
        trail: [],
      };
      this.aircraftMap.set(icao, ac);
    }
    ac.messages++;
    ac.snrDb = frame.snrDb;
    ac.lastSeenMs = frame.timestampMs;

    const details: Record<string, string | number | boolean | null> = {
      df,
      ca,
      icao,
    };

    let phyLabel = `DF${df}`;
    let summary = `Mode S All-Call (DF${df})`;

    if ((df === 17 || df === 18) && bytes.length === 14) {
      const me = bytes.subarray(4, 11); // 56-bit ME field
      const tc = (me[0] >> 3) & 0x1f;
      phyLabel = `DF${df} · TC${tc}`;
      details.typeCode = tc;

      if (tc >= 1 && tc <= 4) {
        // Aircraft Identification & Category
        const ec = me[0] & 0x07;
        const category = EMITTER_CATEGORIES[`${tc}-${ec}`] ?? `Cat ${tc}-${ec}`;
        // Unpack 8 x 6-bit characters from me[1..6] (48 bits)
        const chars = [
          (me[1] >> 2) & 0x3f,
          ((me[1] & 0x03) << 4) | ((me[2] >> 4) & 0x0f),
          ((me[2] & 0x0f) << 2) | ((me[3] >> 6) & 0x03),
          me[3] & 0x3f,
          (me[4] >> 2) & 0x3f,
          ((me[4] & 0x03) << 4) | ((me[5] >> 4) & 0x0f),
          ((me[5] & 0x0f) << 2) | ((me[6] >> 6) & 0x03),
          me[6] & 0x3f,
        ];
        const callsign = chars
          .map((c) => AIS_CHARSET[c] ?? ' ')
          .join('')
          .replace(/#/g, '')
          .trim();

        if (callsign) ac.callsign = callsign;
        ac.category = category;
        details.callsign = callsign || null;
        details.category = category;
        summary = `✈ ID ${callsign || icao} (${category})`;
      } else if ((tc >= 9 && tc <= 18) || (tc >= 20 && tc <= 22)) {
        // Airborne Position (Barometric TC 9-18, GNSS TC 20-22)
        const altCode = (me[1] << 4) | ((me[2] >> 4) & 0x0f);
        const altFt = decodeBaroAltitudeFt(altCode);
        const cprOdd = ((me[2] >> 2) & 1) === 1;
        const cprLat = ((me[2] & 0x03) << 15) | (me[3] << 7) | ((me[4] >> 1) & 0x7f);
        const cprLon = ((me[4] & 0x01) << 16) | (me[5] << 8) | me[6];

        if (altFt !== null) ac.altitudeFt = altFt;
        details.altitudeFt = altFt;
        details.altSource = tc >= 20 ? 'GNSS' : 'Baro';
        details.cprFormat = cprOdd ? 'Odd' : 'Even';
        details.cprLatRaw = cprLat;
        details.cprLonRaw = cprLon;

        // Pair with opposite CPR frame for global position
        let cpr = this.cprCache.get(icao);
        if (!cpr) {
          cpr = {};
          this.cprCache.set(icao, cpr);
        }
        if (cprOdd) {
          cpr.odd = { lat: cprLat, lon: cprLon, ts: frame.timestampMs };
        } else {
          cpr.even = { lat: cprLat, lon: cprLon, ts: frame.timestampMs };
        }

        let posText = cprOdd ? 'CPR Odd' : 'CPR Even';
        let solvedPos: { lat: number; lon: number } | null = null;

        // 1. Prefer Global Even+Odd CPR when both arrived within 10 s
        if (cpr.even && cpr.odd && Math.abs(cpr.even.ts - cpr.odd.ts) <= 10_000) {
          solvedPos = decodeCprGlobalAirborne(
            cpr.even.lat,
            cpr.even.lon,
            cpr.odd.lat,
            cpr.odd.lon,
            cprOdd,
          );
        }

        // 2. Fallback to Local Single-Frame CPR using receiver Geolocation (instant plotting!)
        if (!solvedPos && this.refPos) {
          solvedPos = decodeCprLocalAirborne(
            cprLat,
            cprLon,
            cprOdd,
            this.refPos.lat,
            this.refPos.lon,
          );
        }

        // Reject implausible outliers (> 350 nm from receiver)
        if (solvedPos && this.refPos) {
          const { rangeNm } = computeRangeBearingNm(
            this.refPos.lat,
            this.refPos.lon,
            solvedPos.lat,
            solvedPos.lon,
          );
          if (rangeNm > 350) {
            solvedPos = null;
          }
        }

        if (solvedPos) {
          ac.lat = solvedPos.lat;
          ac.lon = solvedPos.lon;
          details.latitude = solvedPos.lat;
          details.longitude = solvedPos.lon;
          posText = `${solvedPos.lat.toFixed(4)}, ${solvedPos.lon.toFixed(4)}`;

          // Append to dotted radar trail if moved meaningfully or > 2s elapsed
          const lastPt = ac.trail[ac.trail.length - 1];
          if (
            !lastPt ||
            frame.timestampMs - lastPt.ts >= 2000 ||
            Math.abs(lastPt.lat - solvedPos.lat) > 0.002 ||
            Math.abs(lastPt.lon - solvedPos.lon) > 0.002
          ) {
            ac.trail.push({
              lat: solvedPos.lat,
              lon: solvedPos.lon,
              altitudeFt: ac.altitudeFt,
              ts: frame.timestampMs,
            });
            if (ac.trail.length > 24) {
              ac.trail.shift();
            }
          }
        }

        const altStr = altFt !== null ? `${altFt.toLocaleString()} ft` : 'Alt N/A';
        const tag = ac.callsign ? `${ac.callsign} ` : '';
        summary = `📍 ${tag}${altStr} · ${posText}`;
      } else if (tc === 19) {
        // Airborne Velocity
        const subType = me[0] & 0x07;
        details.subType = subType;

        let spdStr = '';
        let hdgStr = '';

        if (subType === 1 || subType === 2) {
          const ewSign = (me[1] >> 2) & 1;
          const ewRaw = ((me[1] & 0x03) << 8) | me[2];
          const nsSign = (me[3] >> 7) & 1;
          const nsRaw = ((me[3] & 0x7f) << 3) | ((me[4] >> 5) & 0x07);
          const scale = subType === 2 ? 4 : 1;

          if (ewRaw > 0 && nsRaw > 0) {
            const vEw = (ewRaw - 1) * scale * (ewSign ? -1 : 1);
            const vNs = (nsRaw - 1) * scale * (nsSign ? -1 : 1);
            const speedKt = Math.round(Math.hypot(vEw, vNs));
            let hdg = Math.round((Math.atan2(vEw, vNs) * 180) / Math.PI);
            if (hdg < 0) hdg += 360;
            ac.groundSpeedKt = speedKt;
            ac.headingDeg = hdg;
            details.groundSpeedKt = speedKt;
            details.headingDeg = hdg;
            spdStr = `${speedKt} kt`;
            hdgStr = `HDG ${hdg}°`;
          }
        } else if (subType === 3 || subType === 4) {
          const hdgAvail = ((me[1] >> 2) & 1) === 1;
          if (hdgAvail) {
            const hdgRaw = ((me[1] & 0x03) << 8) | me[2];
            const hdg = Math.round((hdgRaw * 360) / 1024);
            ac.headingDeg = hdg;
            details.headingDeg = hdg;
            hdgStr = `HDG ${hdg}°`;
          }
          const asRaw = ((me[3] & 0x7f) << 3) | ((me[4] >> 5) & 0x07);
          if (asRaw > 0) {
            const speedKt = (asRaw - 1) * (subType === 4 ? 4 : 1);
            ac.groundSpeedKt = speedKt;
            details.airspeedKt = speedKt;
            spdStr = `${speedKt} kt (${(me[3] >> 7) & 1 ? 'TAS' : 'IAS'})`;
          }
        }

        // Vertical Rate (bits 37..45 of ME)
        const vrSign = (me[4] >> 3) & 1;
        const vrRaw = ((me[4] & 0x07) << 6) | ((me[5] >> 2) & 0x3f);
        let vrStr = '';
        if (vrRaw > 0) {
          const vrFpm = (vrRaw - 1) * 64 * (vrSign ? -1 : 1);
          ac.verticalRateFpm = vrFpm;
          details.verticalRateFpm = vrFpm;
          vrStr = `${vrFpm >= 0 ? '+' : ''}${vrFpm} fpm`;
        }

        const tag = ac.callsign ? `${ac.callsign} · ` : '';
        summary = `🧭 ${tag}${[spdStr, hdgStr, vrStr].filter(Boolean).join(' · ') || 'Velocity'}`;
      } else if (tc === 28) {
        const subType = me[0] & 0x07;
        if (subType === 1) {
          const emerg = (me[1] >> 5) & 0x07;
          const id13 = ((me[1] & 0x1f) << 8) | me[2];
          const squawk = decodeModeASquawk(id13);
          ac.squawk = squawk;
          details.squawk = squawk;
          details.emergency = EMERGENCY_STATES[emerg] ?? `Code ${emerg}`;
          summary = `Squawk ${squawk} · ${details.emergency}`;
        } else {
          summary = `Aircraft Status (TC28 sub ${subType})`;
        }
      } else if (tc === 29) {
        const subType = (me[0] >> 1) & 0x03;
        if (subType === 1) {
          const mcpRaw = ((me[1] & 0x7f) << 4) | ((me[2] >> 4) & 0x0f);
          const mcpAlt = mcpRaw > 0 ? (mcpRaw - 1) * 32 : null;
          const baroRaw = ((me[2] & 0x0f) << 5) | ((me[3] >> 3) & 0x1f);
          const qnhHpa = baroRaw > 0 ? Number((800 + (baroRaw - 1) * 0.8).toFixed(1)) : null;
          details.selectedAltFt = mcpAlt;
          details.qnhHpa = qnhHpa;
          summary = `Target State · SelAlt ${mcpAlt !== null ? `${mcpAlt.toLocaleString()} ft` : '—'}${qnhHpa ? ` · QNH ${qnhHpa} hPa` : ''}`;
        } else {
          summary = `Target State (TC29 sub ${subType})`;
        }
      } else if (tc === 31) {
        const ver = (me[5] >> 5) & 0x07;
        details.adsbVersion = ver;
        summary = `Operational Status (ADS-B v${ver})`;
      } else if (tc >= 5 && tc <= 8) {
        summary = `Surface Position (TC${tc})`;
      } else {
        summary = `Extended Squitter (TC${tc})`;
      }
    }

    this.packetCounter++;
    return {
      id: `adsb-${frame.timestampMs}-${this.packetCounter}`,
      timestampMs: frame.timestampMs,
      freqHz: 1_090_000_000,
      protocol: 'adsb',
      phyLabel,
      sf: 7,
      bandwidthHz: 2_000_000,
      codingRate: 'PPM 1M',
      syncWord: df,
      snrDb: frame.snrDb,
      cfoHz: 0,
      crcValid: true,
      payloadHex: bytesToHex(bytes),
      payloadBytes: Array.from(bytes),
      sourceLabel: ac.callsign ? `${icao} (${ac.callsign})` : icao,
      summary,
      details,
    };
  }
}
