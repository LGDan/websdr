/**
 * AX.25 & APRS (Automatic Packet Reporting System) Protocol Dissector & Session Tracker.
 *
 * Parses CRC-16 verified AX.25 UI frames into:
 *   - Source, Destination, and full Digipeater path (with `*` repeated indicators)
 *   - Uncompressed Position (!, =, /, @), Mic-E Compressed Position (`, '), & Base-91 Position
 *   - Course, Speed, Altitude (/A=xxxxxx and Mic-E altitude), and APRS Symbol names
 *   - Weather Reports (wind dir/speed/gust, temperature °C/°F, rain, humidity, pressure hPa)
 *   - APRS Text Messages (:ADDRESSEE:text{msgNo), Status (>), Objects (;), Items ()), Telemetry (T#)
 */

import type {
  AprsLiveState,
  AprsMessageEntry,
  AprsRawFrame,
  AprsSeenStation,
  DecodedPacket,
} from '../types';

export interface AprsRegionalFreq {
  label: string;
  freqHz: number;
}

export const APRS_REGIONAL_FREQS: readonly AprsRegionalFreq[] = [
  { label: 'EU / UK 144.800', freqHz: 144_800_000 },
  { label: 'US / NA 144.390', freqHz: 144_390_000 },
  { label: 'ISS 145.825', freqHz: 145_825_000 },
  { label: 'AU 145.175', freqHz: 145_175_000 },
  { label: 'JP 144.660', freqHz: 144_660_000 },
];

const APRS_SYMBOLS: Readonly<Record<string, string>> = {
  '/>': 'Car',
  '/k': 'Truck',
  '/u': 'Semi Truck',
  '/v': 'Van',
  '/j': 'Jeep',
  '/b': 'Bicycle',
  '/<': 'Motorcycle',
  '/[': 'Runner / Handheld',
  '/-': 'House QTH',
  '/#': 'Digipeater',
  '\\#': 'Digipeater (Alt)',
  '/_': 'Weather Station',
  '/@': 'Hurricane / Storm',
  '/&': 'HF Gateway',
  '\\&': 'IGate / Gateway',
  '/I': 'TCP/IP Station',
  '/r': 'Repeater',
  '/\'': 'Small Aircraft',
  '/^': 'Large Aircraft',
  '/X': 'Helicopter',
  '/O': 'Balloon',
  '/S': 'Space Shuttle / ISS',
  '\\S': 'Satellite / ISS',
  '/Y': 'Yacht / Sailboat',
  '/s': 'Ship / Boat',
  '/a': 'Ambulance',
  '/f': 'Fire Truck',
  '/!': 'Police / Emergency',
  '/E': 'Eyeball / Event',
};

function decodeAx25Callsign(bytes: Uint8Array, offset: number): {
  callsign: string;
  raw6: string;
  ssid: number;
  repeated: boolean;
  isLast: boolean;
} {
  let raw6 = '';
  for (let i = 0; i < 6; i++) {
    raw6 += String.fromCharCode((bytes[offset + i] >>> 1) & 0x7f);
  }
  const ssidByte = bytes[offset + 6];
  const ssid = (ssidByte >>> 1) & 0x0f;
  const repeated = (ssidByte & 0x80) !== 0;
  const isLast = (ssidByte & 0x01) !== 0;
  const trimmed = raw6.trim();
  const callsign = ssid > 0 ? `${trimmed}-${ssid}` : trimmed;
  return { callsign, raw6, ssid, repeated, isLast };
}

function encodeAx25Callsign(callWithSsid: string, isLast: boolean, repeated = false): Uint8Array {
  const [callPart, ssidPart] = callWithSsid.toUpperCase().split('-');
  const padded = (callPart ?? '').slice(0, 6).padEnd(6, ' ');
  const ssid = ssidPart ? Math.max(0, Math.min(15, parseInt(ssidPart, 10) || 0)) : 0;
  const out = new Uint8Array(7);
  for (let i = 0; i < 6; i++) {
    out[i] = (padded.charCodeAt(i) & 0x7f) << 1;
  }
  out[6] = ((repeated ? 0x80 : 0x00) | 0x60 | ((ssid & 0x0f) << 1) | (isLast ? 1 : 0)) & 0xff;
  return out;
}

function parseUncompressedLatLon(str: string): {
  lat: number;
  lon: number;
  symTable: string;
  symCode: string;
  rest: string;
} | null {
  // Format: DDMM.hhN<symTable>DDDMM.hhW<symCode> (19 chars)
  const m = /^(\d{2})(\d{2}\.\d{2})([NS])(.)(\d{3})(\d{2}\.\d{2})([EW])(.)(.*)$/.exec(str);
  if (!m) return null;
  let lat = parseInt(m[1], 10) + parseFloat(m[2]) / 60;
  if (m[3] === 'S') lat = -lat;
  let lon = parseInt(m[5], 10) + parseFloat(m[6]) / 60;
  if (m[7] === 'W') lon = -lon;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat, lon, symTable: m[4], symCode: m[8], rest: m[9] ?? '' };
}

function decodeBase91(s: string): number {
  let v = 0;
  for (let i = 0; i < s.length; i++) {
    v = v * 91 + (s.charCodeAt(i) - 33);
  }
  return v;
}

function parseCompressedPosition(str: string): {
  lat: number;
  lon: number;
  symTable: string;
  symCode: string;
  courseDeg: number | null;
  speedKt: number | null;
  altitudeFt: number | null;
  rest: string;
} | null {
  if (str.length < 13) return null;
  const symTable = str[0];
  if (symTable !== '/' && symTable !== '\\' && !/[A-Z0-9]/.test(symTable)) return null;
  const latStr = str.slice(1, 5);
  const lonStr = str.slice(5, 9);
  for (let i = 0; i < 4; i++) {
    const c1 = latStr.charCodeAt(i);
    const c2 = lonStr.charCodeAt(i);
    if (c1 < 33 || c1 > 124 || c2 < 33 || c2 > 124) return null;
  }
  const lat = 90 - decodeBase91(latStr) / 380926;
  const lon = -180 + decodeBase91(lonStr) / 190463;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  const symCode = str[9];
  const csC = str.charCodeAt(10) - 33;
  const csS = str.charCodeAt(11) - 33;
  const compType = str.charCodeAt(12) - 33;
  let courseDeg: number | null = null;
  let speedKt: number | null = null;
  let altitudeFt: number | null = null;
  if (csC >= 0 && csC <= 89) {
    if ((compType & 0x18) === 0x10) {
      altitudeFt = Math.round(Math.pow(1.002, csC * 91 + csS));
    } else {
      courseDeg = csC * 4;
      speedKt = Math.round(Math.pow(1.08, csS) - 1);
    }
  }
  return { lat, lon, symTable, symCode, courseDeg, speedKt, altitudeFt, rest: str.slice(13) };
}

const MICE_STD_MESSAGES = [
  'Off Duty',
  'En Route',
  'In Service',
  'Returning',
  'Committed',
  'Special',
  'Priority',
  'Emergency',
] as const;

function parseMicE(dstRaw6: string, rawInfo: Uint8Array): {
  lat: number;
  lon: number;
  symTable: string;
  symCode: string;
  courseDeg: number;
  speedKt: number;
  altitudeFt: number | null;
  status: string;
  comment: string;
} | null {
  if (dstRaw6.length < 6 || rawInfo.length < 9) return null;
  const digits: number[] = [];
  let msgBits = 0;
  let isNorth = true;
  let lonOffset100 = false;
  let isWest = false;

  for (let i = 0; i < 6; i++) {
    const c = dstRaw6.charCodeAt(i);
    let d = 0;
    let bit = 0;
    if (c >= 48 && c <= 57) {
      d = c - 48;
      bit = 0;
    } else if (c >= 65 && c <= 74) {
      d = c - 65;
      bit = 1;
    } else if (c >= 80 && c <= 89) {
      d = c - 80;
      bit = 1;
    } else if (c === 75 || c === 76 || c === 90) {
      d = 0;
      bit = c === 76 ? 0 : 1;
    } else {
      return null;
    }
    digits.push(d);
    if (i < 3) msgBits = (msgBits << 1) | bit;
    else if (i === 3) isNorth = bit === 1;
    else if (i === 4) lonOffset100 = bit === 1;
    else if (i === 5) isWest = bit === 1;
  }

  const latDeg = digits[0] * 10 + digits[1];
  const latMin = digits[2] * 10 + digits[3] + (digits[4] * 10 + digits[5]) / 100;
  let lat = latDeg + latMin / 60;
  if (!isNorth) lat = -lat;

  let lonDeg = rawInfo[1] - 28;
  if (lonOffset100) lonDeg += 100;
  if (lonDeg >= 180 && lonDeg <= 189) lonDeg -= 80;
  else if (lonDeg >= 190 && lonDeg <= 199) lonDeg -= 190;

  let lonMin = rawInfo[2] - 28;
  if (lonMin >= 60) lonMin -= 60;
  const lonHun = rawInfo[3] - 28;
  let lon = lonDeg + (lonMin + lonHun / 100) / 60;
  if (isWest) lon = -lon;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;

  const sp = rawInfo[4] - 28;
  const dc = rawInfo[5] - 28;
  const se = rawInfo[6] - 28;
  let speedKt = sp * 10 + Math.floor(dc / 10);
  if (speedKt >= 800) speedKt -= 800;
  let courseDeg = (dc % 10) * 100 + se;
  if (courseDeg >= 400) courseDeg -= 400;

  const symCode = String.fromCharCode(rawInfo[7] & 0x7f);
  const symTable = String.fromCharCode(rawInfo[8] & 0x7f);
  let comment = '';
  for (let i = 9; i < rawInfo.length; i++) {
    const c = rawInfo[i];
    if (c >= 0x20 && c <= 0x7e) comment += String.fromCharCode(c);
  }
  comment = comment.trim();
  let altitudeFt: number | null = null;
  const altMatch = /([\x21-\x7b]{3})\}/.exec(comment);
  if (altMatch) {
    const meters = decodeBase91(altMatch[1]) - 10_000;
    altitudeFt = Math.round(meters * 3.28084);
    comment = comment.replace(altMatch[0], '').trim();
  }

  return {
    lat,
    lon,
    symTable,
    symCode,
    courseDeg,
    speedKt,
    altitudeFt,
    status: MICE_STD_MESSAGES[msgBits] ?? 'Custom',
    comment,
  };
}

function parseWeatherFields(str: string): {
  summary: string;
  fields: Record<string, string>;
} | null {
  const fields: Record<string, string> = {};
  const parts: string[] = [];

  const windDir = /(?:^|[^a-zA-Z])c(\d{3})/.exec(str) ?? /^(\d{3})\/(\d{3})/.exec(str);
  const windSpd = /s(\d{3})/.exec(str);
  const gust = /g(\d{3})/.exec(str);
  const temp = /t(-?\d{2,3})/.exec(str);
  const rain1h = /r(\d{3})/.exec(str);
  const humid = /h(\d{2})/.exec(str);
  const baro = /b(\d{5})/.exec(str);

  if (!temp && !windSpd && !baro && !humid) return null;

  if (temp) {
    const f = parseInt(temp[1], 10);
    const c = ((f - 32) * 5) / 9;
    fields['Temp'] = `${c.toFixed(1)}°C (${f}°F)`;
    parts.push(`${c.toFixed(1)}°C`);
  }
  if (windDir || windSpd) {
    const dir = windDir ? `${parseInt(windDir[1], 10)}°` : '';
    const spdMph = windSpd ? parseInt(windSpd[1], 10) : windDir && windDir[2] ? parseInt(windDir[2], 10) : null;
    const gustMph = gust ? parseInt(gust[1], 10) : null;
    const wStr = [
      dir,
      spdMph !== null ? `${spdMph} mph` : '',
      gustMph !== null ? `gust ${gustMph}` : '',
    ]
      .filter(Boolean)
      .join(' ');
    if (wStr) {
      fields['Wind'] = wStr;
      parts.push(`Wind ${wStr}`);
    }
  }
  if (humid) {
    const h = parseInt(humid[1], 10) || 100;
    fields['Humidity'] = `${h}%`;
    parts.push(`${h}% RH`);
  }
  if (baro) {
    const hpa = (parseInt(baro[1], 10) / 10).toFixed(1);
    fields['Pressure'] = `${hpa} hPa`;
    parts.push(`${hpa} hPa`);
  }
  if (rain1h) {
    const mm = (parseInt(rain1h[1], 10) * 0.254).toFixed(1);
    fields['Rain (1h)'] = `${mm} mm`;
  }

  return parts.length > 0 ? { summary: parts.join(' · '), fields } : null;
}

function bytesToHex(bytes: Uint8Array, maxLen = 48): string {
  const sl = bytes.length > maxLen ? bytes.subarray(0, maxLen) : bytes;
  return Array.from(sl, (b) => b.toString(16).padStart(2, '0').toUpperCase()).join(' ');
}

export class AprsSessionTracker {
  private packetsDecoded = 0;
  private positionCount = 0;
  private weatherCount = 0;
  private messageCount = 0;
  private stations = new Map<string, AprsSeenStation>();
  private recentMessages: AprsMessageEntry[] = [];
  private packetSeq = 0;

  public reset(): void {
    this.packetsDecoded = 0;
    this.positionCount = 0;
    this.weatherCount = 0;
    this.messageCount = 0;
    this.stations.clear();
    this.recentMessages = [];
  }

  public getLiveState(): AprsLiveState {
    return {
      packetsDecoded: this.packetsDecoded,
      positionCount: this.positionCount,
      weatherCount: this.weatherCount,
      messageCount: this.messageCount,
      stations: Array.from(this.stations.values())
        .sort((a, b) => b.lastSeenMs - a.lastSeenMs)
        .slice(0, 40),
      recentMessages: this.recentMessages.slice(0, 20),
    };
  }

  public processFrame(frame: AprsRawFrame): DecodedPacket | null {
    const b = frame.ax25Bytes;
    if (b.length < 16) return null;

    const dst = decodeAx25Callsign(b, 0);
    const src = decodeAx25Callsign(b, 7);
    const digis: string[] = [];
    let pos = 14;
    let lastAddr = src.isLast;
    while (!lastAddr && pos + 7 <= b.length && digis.length < 8) {
      const d = decodeAx25Callsign(b, pos);
      digis.push(d.repeated ? `${d.callsign}*` : d.callsign);
      lastAddr = d.isLast;
      pos += 7;
    }
    if (pos + 2 > b.length) return null;

    const ctrl = b[pos++];
    const pid = b[pos++];
    const rawInfo = b.subarray(pos);
    let info = '';
    for (let i = 0; i < rawInfo.length; i++) {
      const c = rawInfo[i];
      if (c >= 0x20 && c <= 0x7e) info += String.fromCharCode(c);
    }

    this.packetsDecoded++;
    const pathStr = digis.length > 0 ? `${dst.callsign},${digis.join(',')}` : dst.callsign;
    const dti = info[0] ?? '';

    let kind: AprsSeenStation['kind'] = 'beacon';
    let symbolCode = '/-';
    let lat: number | null = null;
    let lon: number | null = null;
    let courseDeg: number | null = null;
    let speedKt: number | null = null;
    let altitudeFt: number | null = null;
    let weatherSummary: string | null = null;
    let summary = info || '(Empty AX.25 UI)';
    let subTag = 'APRS';

    const details: Record<string, string | number | boolean | null> = {
      From: src.callsign,
      To: dst.callsign,
      Path: pathStr,
      'Ctrl / PID': `0x${ctrl.toString(16).toUpperCase().padStart(2, '0')} / 0x${pid.toString(16).toUpperCase().padStart(2, '0')}`,
    };

    // 1. Mic-E Compressed Position (` or ') — pass raw bytes since Mic-E uses 0x1C..0x7F!
    if (rawInfo.length >= 9 && (rawInfo[0] === 0x60 || rawInfo[0] === 0x27)) {
      const mice = parseMicE(dst.raw6, rawInfo);
      if (mice) {
        kind = 'position';
        this.positionCount++;
        subTag = 'Mic-E';
        lat = mice.lat;
        lon = mice.lon;
        courseDeg = mice.courseDeg;
        speedKt = mice.speedKt;
        altitudeFt = mice.altitudeFt;
        symbolCode = `${mice.symTable}${mice.symCode}`;
        details['Position'] = `${lat.toFixed(4)}°, ${lon.toFixed(4)}°`;
        details['Speed / Course'] = `${speedKt} kt · ${courseDeg}°`;
        if (altitudeFt !== null) details['Altitude'] = `${altitudeFt.toLocaleString()} ft`;
        details['Mic-E Status'] = mice.status;
        if (mice.comment) details['Message Text'] = mice.comment;
        const symName = APRS_SYMBOLS[symbolCode] ?? 'Mobile';
        summary = `${symName} · ${lat.toFixed(4)}, ${lon.toFixed(4)} · ${speedKt} kt ${courseDeg}° · ${mice.status}${mice.comment ? ` — ${mice.comment}` : ''}`;
      }
    }
    // 2. Position (!, =, /, @) — Uncompressed or Base-91 Compressed, optionally with Weather
    else if (dti === '!' || dti === '=' || dti === '/' || dti === '@') {
      const body = dti === '/' || dti === '@' ? info.slice(8) : info.slice(1);
      const uncomp = parseUncompressedLatLon(body);
      const comp = !uncomp ? parseCompressedPosition(body) : null;
      if (uncomp || comp) {
        const p = uncomp ?? comp!;
        lat = p.lat;
        lon = p.lon;
        symbolCode = `${p.symTable}${p.symCode}`;
        const rest = p.rest;
        if (comp) {
          courseDeg = comp.courseDeg;
          speedKt = comp.speedKt;
          altitudeFt = comp.altitudeFt;
        } else {
          const cseSpd = /^(\d{3})\/(\d{3})/.exec(rest);
          if (cseSpd && symbolCode !== '/_') {
            courseDeg = parseInt(cseSpd[1], 10);
            speedKt = parseInt(cseSpd[2], 10);
          }
        }
        const altM = /\/A=(-?\d{6})/.exec(rest);
        if (altM) altitudeFt = parseInt(altM[1], 10);

        const wx = symbolCode === '/_' || /t-?\d{2,3}/.test(rest) ? parseWeatherFields(rest) : null;
        if (wx) {
          kind = 'weather';
          this.weatherCount++;
          subTag = 'Weather';
          weatherSummary = wx.summary;
          for (const [k, v] of Object.entries(wx.fields)) details[k] = v;
          details['Position'] = `${lat.toFixed(4)}°, ${lon.toFixed(4)}°`;
          summary = `WX · ${wx.summary} (${lat.toFixed(3)}, ${lon.toFixed(3)})`;
        } else {
          kind = 'position';
          this.positionCount++;
          subTag = 'Pos';
          const symName = APRS_SYMBOLS[symbolCode] ?? 'Station';
          details['Symbol'] = `${symName} (${symbolCode})`;
          details['Position'] = `${lat.toFixed(4)}°, ${lon.toFixed(4)}°`;
          if (speedKt !== null && courseDeg !== null) {
            details['Speed / Course'] = `${speedKt} kt · ${courseDeg}°`;
          }
          if (altitudeFt !== null) details['Altitude'] = `${altitudeFt.toLocaleString()} ft`;
          const comment = rest
            .replace(/^\d{3}\/\d{3}/, '')
            .replace(/\/A=-?\d{6}/, '')
            .trim();
          if (comment) details['Message Text'] = comment;
          summary = `${symName} · ${lat.toFixed(4)}, ${lon.toFixed(4)}${speedKt ? ` · ${speedKt} kt` : ''}${altitudeFt !== null ? ` · ${altitudeFt} ft` : ''}${comment ? ` — ${comment.slice(0, 60)}` : ''}`;
        }
      }
    }
    // 3. Positionless Weather (_)
    else if (dti === '_') {
      const wx = parseWeatherFields(info.slice(1));
      if (wx) {
        kind = 'weather';
        this.weatherCount++;
        subTag = 'Weather';
        symbolCode = '/_';
        weatherSummary = wx.summary;
        for (const [k, v] of Object.entries(wx.fields)) details[k] = v;
        summary = `WX · ${wx.summary}`;
      }
    }
    // 4. APRS Message (:ADDRESSEE:text{msgNo)
    else if (dti === ':' && info.length >= 11 && info[10] === ':') {
      kind = 'message';
      this.messageCount++;
      subTag = 'Msg';
      const to = info.slice(1, 10).trim();
      const rawMsg = info.slice(11);
      const braceIdx = rawMsg.lastIndexOf('{');
      const text = (braceIdx >= 0 ? rawMsg.slice(0, braceIdx) : rawMsg).trim();
      const msgNo = braceIdx >= 0 ? rawMsg.slice(braceIdx + 1).trim() || null : null;
      details['To Station'] = to;
      if (msgNo) details['Msg ID'] = msgNo;
      details['Message Text'] = text;
      summary = `MSG → ${to}: ${text}${msgNo ? ` {#${msgNo}}` : ''}`;
      this.recentMessages.unshift({
        id: `aprs-msg-${frame.timestampMs}-${++this.packetSeq}`,
        timestampMs: frame.timestampMs,
        from: src.callsign,
        to,
        text,
        msgNo,
      });
      if (this.recentMessages.length > 25) this.recentMessages.length = 25;
    }
    // 5. Status (>)
    else if (dti === '>') {
      kind = 'status';
      subTag = 'Status';
      const text = info.slice(1).trim();
      details['Message Text'] = text;
      summary = `Status · ${text}`;
    }
    // 6. Object (;) or Item ())
    else if (dti === ';' && info.length > 18) {
      kind = 'position';
      this.positionCount++;
      subTag = 'Object';
      const objName = info.slice(1, 10).trim();
      const uncomp = parseUncompressedLatLon(info.slice(18));
      if (uncomp) {
        lat = uncomp.lat;
        lon = uncomp.lon;
        symbolCode = `${uncomp.symTable}${uncomp.symCode}`;
        details['Object'] = objName;
        details['Position'] = `${lat.toFixed(4)}°, ${lon.toFixed(4)}°`;
        summary = `Object ${objName} · ${lat.toFixed(4)}, ${lon.toFixed(4)} ${uncomp.rest.trim()}`.trim();
      }
    }
    // 7. Telemetry (T#)
    else if (dti === 'T' && info[1] === '#') {
      kind = 'telemetry';
      subTag = 'Telemetry';
      details['Telemetry'] = info.slice(2);
      summary = `Telemetry · ${info.slice(2)}`;
    }

    const symbolName = APRS_SYMBOLS[symbolCode] ?? (kind === 'weather' ? 'Weather' : 'Station');
    const prev = this.stations.get(src.callsign);
    if (prev) {
      prev.packetsCount++;
      prev.lastSeenMs = frame.timestampMs;
      prev.lastPath = pathStr;
      prev.lastSummary = summary;
      prev.kind = kind;
      if (lat !== null && lon !== null) {
        prev.lat = lat;
        prev.lon = lon;
        prev.symbolCode = symbolCode;
        prev.symbolName = symbolName;
      }
      if (speedKt !== null) prev.speedKt = speedKt;
      if (courseDeg !== null) prev.courseDeg = courseDeg;
      if (altitudeFt !== null) prev.altitudeFt = altitudeFt;
      if (weatherSummary) prev.weatherSummary = weatherSummary;
    } else {
      this.stations.set(src.callsign, {
        callsign: src.callsign,
        symbolName,
        symbolCode,
        kind,
        lat,
        lon,
        speedKt,
        courseDeg,
        altitudeFt,
        weatherSummary,
        lastPath: pathStr,
        lastSummary: summary,
        packetsCount: 1,
        lastSeenMs: frame.timestampMs,
      });
    }

    return {
      id: `aprs-${frame.timestampMs}-${++this.packetSeq}`,
      timestampMs: frame.timestampMs,
      freqHz: frame.freqHz,
      protocol: 'aprs',
      phyLabel: `AFSK 1200 · ${subTag}`,
      sf: 7,
      bandwidthHz: 12_500,
      codingRate: 'CRC16',
      syncWord: 0x7e,
      snrDb: frame.snrDb,
      cfoHz: frame.cfoHz,
      crcValid: true,
      payloadHex: bytesToHex(b),
      payloadBytes: Array.from(b.subarray(0, 64)),
      sourceLabel: src.callsign,
      summary,
      details,
    };
  }
}

/** Builds a valid AX.25 UI APRS frame (for unit tests & in-app loopback). */
export function buildSyntheticAx25AprsFrame(options: {
  src: string;
  dst?: string;
  digis?: string[];
  info: string;
}): Uint8Array {
  const digis = options.digis ?? ['WIDE1-1', 'WIDE2-1'];
  const enc = new TextEncoder();
  const infoBytes = enc.encode(options.info);
  const addrCount = 2 + digis.length;
  const out = new Uint8Array(addrCount * 7 + 2 + infoBytes.length);

  out.set(encodeAx25Callsign(options.dst ?? 'APRS', false, false), 0);
  out.set(encodeAx25Callsign(options.src, digis.length === 0, false), 7);
  for (let i = 0; i < digis.length; i++) {
    const raw = digis[i];
    const rep = raw.endsWith('*');
    const clean = rep ? raw.slice(0, -1) : raw;
    out.set(encodeAx25Callsign(clean, i === digis.length - 1, rep), 14 + i * 7);
  }
  const ctrlOff = addrCount * 7;
  out[ctrlOff] = 0x03; // UI frame
  out[ctrlOff + 1] = 0xf0; // No layer 3
  out.set(infoBytes, ctrlOff + 2);
  return out;
}
