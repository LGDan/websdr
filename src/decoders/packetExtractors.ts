import type { DecodedPacket } from './types';

export type ExtractorCategory = 'date' | 'time' | 'coordinate' | 'postal';

export interface ExtractorCategoryMeta {
  id: ExtractorCategory;
  label: string;
  shortLabel: string;
  description: string;
}

export const EXTRACTOR_CATEGORIES: readonly ExtractorCategoryMeta[] = [
  {
    id: 'date',
    label: 'Dates',
    shortLabel: 'Date',
    description: 'ISO, numeric (DD/MM/YYYY), and aviation/textual dates (21DEC26, 21 DEC 2026)',
  },
  {
    id: 'time',
    label: 'Times',
    shortLabel: 'Time',
    description: '24h/12h clock times (14:32:05Z, 3.50pm) and aviation/APRS DTG (211632Z, 1430Z)',
  },
  {
    id: 'coordinate',
    label: 'Coordinates',
    shortLabel: 'Coord',
    description: 'Decimal lat/lon, DMS, APRS, ACARS (5128N00027W), and pager (c51.5014,-0.1419)',
  },
  {
    id: 'postal',
    label: 'Postcodes / ZIPs',
    shortLabel: 'Postal',
    description: 'UK postcodes (SW1A 1AA, OX1 2JD) and US ZIP / ZIP+4 codes (CA 90210, 10001-2345)',
  },
];

export interface PacketExtractorRule {
  id: string;
  name: string;
  category: ExtractorCategory;
  description: string;
  pattern: string;
  flags: string;
  defaultEnabled: boolean;
  /** Optional semantic validator & human normalizer to suppress false positives. */
  validate?: (match: RegExpExecArray) => {
    normalized?: string;
    coord?: { lat: number; lon: number };
  } | null;
}

export interface ExtractedMatch {
  ruleId: string;
  ruleName: string;
  category: ExtractorCategory;
  sourceField: string;
  value: string;
  normalized?: string;
  coord?: { lat: number; lon: number };
  start: number;
  end: number;
}

export interface HighlightSegment {
  text: string;
  match?: ExtractedMatch;
}

const MONTH_MAP: Record<string, string> = {
  JAN: '01',
  FEB: '02',
  MAR: '03',
  APR: '04',
  MAY: '05',
  JUN: '06',
  JUL: '07',
  AUG: '08',
  SEP: '09',
  OCT: '10',
  NOV: '11',
  DEC: '12',
};

function formatLatLon(lat: number, lon: number): string {
  const latHem = lat >= 0 ? 'N' : 'S';
  const lonHem = lon >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(4)}°${latHem}, ${Math.abs(lon).toFixed(4)}°${lonHem}`;
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (year < 1970 || year > 2099) return false;
  if (month < 1 || month > 12) return false;
  if (day < 1 || day > 31) return false;
  if ((month === 4 || month === 6 || month === 9 || month === 11) && day > 30) return false;
  if (month === 2 && day > 29) return false;
  return true;
}

export const BUILTIN_EXTRACTOR_RULES: readonly PacketExtractorRule[] = [
  // -------------------------------------------------------------------------
  // DATES
  // -------------------------------------------------------------------------
  {
    id: 'date-iso',
    name: 'ISO Date (YYYY-MM-DD)',
    category: 'date',
    description: 'Matches YYYY-MM-DD or YYYY/MM/DD dates',
    pattern: String.raw`\b((?:19|20)\d{2})[-/](0?[1-9]|1[0-2])[-/](0?[1-9]|[12]\d|3[01])\b`,
    flags: 'g',
    defaultEnabled: true,
    validate: (m) => {
      const y = Number(m[1]);
      const mo = Number(m[2]);
      const d = Number(m[3]);
      if (!isValidCalendarDate(y, mo, d)) return null;
      return {
        normalized: `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
      };
    },
  },
  {
    id: 'date-dmy',
    name: 'Numeric Date (DD/MM/YYYY)',
    category: 'date',
    description: 'Matches DD/MM/YYYY, DD-MM-YYYY, or DD.MM.YYYY with 4-digit year',
    pattern: String.raw`\b(0?[1-9]|[12]\d|3[01])([/.-])(0?[1-9]|[12]\d|3[01])\2((?:19|20)\d{2})\b`,
    flags: 'g',
    defaultEnabled: true,
    validate: (m) => {
      const a = Number(m[1]);
      const b = Number(m[3]);
      const y = Number(m[4]);
      if (b <= 12 && isValidCalendarDate(y, b, a)) {
        return {
          normalized: `${y}-${String(b).padStart(2, '0')}-${String(a).padStart(2, '0')}`,
        };
      }
      if (a <= 12 && isValidCalendarDate(y, a, b)) {
        return {
          normalized: `${y}-${String(a).padStart(2, '0')}-${String(b).padStart(2, '0')}`,
        };
      }
      return null;
    },
  },
  {
    id: 'date-textual',
    name: 'Aviation / Textual Date',
    category: 'date',
    description: 'Matches 21DEC26, 21 DEC 2026, 21-DEC-2026, or DEC 21 2026',
    pattern: String.raw`\b(?:(0?[1-9]|[12]\d|3[01])[\s-]?(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)(?:[\s-]?((?:19|20)\d{2}|\d{2}))?|(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[\s-]+(0?[1-9]|[12]\d|3[01])(?:,?\s*((?:19|20)\d{2}))?)\b`,
    flags: 'gi',
    defaultEnabled: true,
    validate: (m) => {
      const day = Number(m[1] ?? m[5]);
      const monKey = (m[2] ?? m[4] ?? '').toUpperCase();
      const rawYear = m[3] ?? m[6];
      const monNum = MONTH_MAP[monKey];
      if (!monNum || day < 1 || day > 31) return null;
      if (rawYear) {
        const y = rawYear.length === 2 ? 2000 + Number(rawYear) : Number(rawYear);
        if (!isValidCalendarDate(y, Number(monNum), day)) return null;
        return {
          normalized: `${y}-${monNum}-${String(day).padStart(2, '0')}`,
        };
      }
      return {
        normalized: `${String(day).padStart(2, '0')} ${monKey}`,
      };
    },
  },

  // -------------------------------------------------------------------------
  // TIMES
  // -------------------------------------------------------------------------
  {
    id: 'time-clock',
    name: 'Clock Time (HH:MM / H.MMpm)',
    category: 'time',
    description: 'Matches 24h/12h clock times including 14:32:05Z, 09:45 UTC, 3.50pm, and 3pm',
    pattern: String.raw`\b(?:([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?(?:\s*(Z|UTC|GMT|AM|PM))?|(1[0-2]|0?[1-9])\.([0-5]\d)\s*(AM|PM)|(1[0-2]|[1-9])(AM|PM))\b`,
    flags: 'gi',
    defaultEnabled: true,
    validate: (m) => {
      let hh: number;
      let mm: number;
      let ss: number | null = null;
      let tz: string | null = null;

      if (m[1] !== undefined && m[2] !== undefined) {
        hh = Number(m[1]);
        mm = Number(m[2]);
        ss = m[3] !== undefined ? Number(m[3]) : null;
        tz = m[4] ? m[4].toUpperCase() : null;
      } else if (m[5] !== undefined && m[6] !== undefined) {
        hh = Number(m[5]);
        mm = Number(m[6]);
        tz = m[7].toUpperCase();
      } else if (m[8] !== undefined && m[9] !== undefined) {
        hh = Number(m[8]);
        mm = 0;
        tz = m[9].toUpperCase();
      } else {
        return null;
      }

      if (tz === 'AM' || tz === 'PM') {
        if (hh < 1 || hh > 12) return null;
      } else if (hh < 0 || hh > 23) {
        return null;
      }
      const base = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}${
        ss !== null ? `:${String(ss).padStart(2, '0')}` : ''
      }`;
      const suffix = tz === 'Z' ? ' UTC' : tz ? ` ${tz}` : '';
      return { normalized: `${base}${suffix}` };
    },
  },
  {
    id: 'time-zulu-dtg',
    name: 'Zulu / Aviation / APRS DTG',
    category: 'time',
    description: 'Matches HHMMZ, DDHHMMZ/z, HHMMSSZ, and APRS HHMMSSh timestamps',
    pattern: String.raw`\b(?:(\d{2})(\d{2})(\d{2})([Zzh])|(\d{2})(\d{2})([Zz]))\b`,
    flags: 'g',
    defaultEnabled: true,
    validate: (m) => {
      if (m[5] !== undefined && m[6] !== undefined) {
        const hh = Number(m[5]);
        const mm = Number(m[6]);
        if (hh > 23 || mm > 59) return null;
        return {
          normalized: `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')} UTC`,
        };
      }
      const a = Number(m[1]);
      const b = Number(m[2]);
      const c = Number(m[3]);
      const suffix = m[4];
      if (suffix === 'h') {
        // APRS HHMMSSh
        if (a > 23 || b > 59 || c > 59) return null;
        return {
          normalized: `${String(a).padStart(2, '0')}:${String(b).padStart(2, '0')}:${String(c).padStart(2, '0')} UTC`,
        };
      }
      // 6-digit Z: treat as DDHHMMZ if day 01..31 & hh 00..23 & mm 00..59
      if (a >= 1 && a <= 31 && b <= 23 && c <= 59) {
        return {
          normalized: `Day ${String(a).padStart(2, '0')} ${String(b).padStart(2, '0')}:${String(c).padStart(2, '0')} UTC`,
        };
      }
      // Fallback HHMMSSZ
      if (a <= 23 && b <= 59 && c <= 59) {
        return {
          normalized: `${String(a).padStart(2, '0')}:${String(b).padStart(2, '0')}:${String(c).padStart(2, '0')} UTC`,
        };
      }
      return null;
    },
  },

  // -------------------------------------------------------------------------
  // COORDINATES
  // -------------------------------------------------------------------------
  {
    id: 'coord-dms',
    name: 'DMS Coordinate',
    category: 'coordinate',
    description: `Matches degrees-minutes-seconds like 51°28'12"N 0°27'15"W`,
    pattern: String.raw`\b(\d{1,2})°\s*([0-5]?\d)['′]\s*(?:([0-5]?\d(?:\.\d+)?)["″]?)?\s*([NS])[\s,/]+(\d{1,3})°\s*([0-5]?\d)['′]\s*(?:([0-5]?\d(?:\.\d+)?)["″]?)?\s*([EW])\b`,
    flags: 'gi',
    defaultEnabled: true,
    validate: (m) => {
      const latDeg = Number(m[1]);
      const latMin = Number(m[2]);
      const latSec = m[3] ? Number(m[3]) : 0;
      const latHem = m[4].toUpperCase();
      const lonDeg = Number(m[5]);
      const lonMin = Number(m[6]);
      const lonSec = m[7] ? Number(m[7]) : 0;
      const lonHem = m[8].toUpperCase();
      const latAbs = latDeg + latMin / 60 + latSec / 3600;
      const lonAbs = lonDeg + lonMin / 60 + lonSec / 3600;
      if (latAbs > 90 || lonAbs > 180) return null;
      const lat = latHem === 'S' ? -latAbs : latAbs;
      const lon = lonHem === 'W' ? -lonAbs : lonAbs;
      return { normalized: formatLatLon(lat, lon), coord: { lat, lon } };
    },
  },
  {
    id: 'coord-decimal-hem',
    name: 'Decimal Lat/Lon (N/S E/W)',
    category: 'coordinate',
    description: 'Matches hemisphere decimal coordinates like 51.4700°N 0.4543°W or N51.47 W000.45',
    pattern: String.raw`\b(?:([NS])\s*(\d{1,2}\.\d{1,6})°?[\s,/]+([EW])\s*(\d{1,3}\.\d{1,6})°?|(\d{1,2}\.\d{1,6})°?\s*([NS])[\s,/]+(\d{1,3}\.\d{1,6})°?\s*([EW]))\b`,
    flags: 'gi',
    defaultEnabled: true,
    validate: (m) => {
      const latHem = (m[1] ?? m[6] ?? '').toUpperCase();
      const latAbs = Number(m[2] ?? m[5]);
      const lonHem = (m[3] ?? m[8] ?? '').toUpperCase();
      const lonAbs = Number(m[4] ?? m[7]);
      if (!Number.isFinite(latAbs) || !Number.isFinite(lonAbs) || latAbs > 90 || lonAbs > 180) {
        return null;
      }
      const lat = latHem === 'S' ? -latAbs : latAbs;
      const lon = lonHem === 'W' ? -lonAbs : lonAbs;
      return { normalized: formatLatLon(lat, lon), coord: { lat, lon } };
    },
  },
  {
    id: 'coord-decimal-signed',
    name: 'Signed Decimal Lat/Lon',
    category: 'coordinate',
    description: 'Matches signed decimal pairs like 51.4700, -0.4543 or pager c51.5014,-0.1419',
    pattern: String.raw`(?<![A-Za-z0-9.])(?:[cC](?=[+-]?\d))?([+-]?\d{1,2}\.\d{2,6})\s*,\s*([+-]?\d{1,3}\.\d{2,6})(?![A-Za-z0-9]|\.\d)`,
    flags: 'g',
    defaultEnabled: true,
    validate: (m) => {
      const lat = Number(m[1]);
      const lon = Number(m[2]);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
      if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
      return { normalized: formatLatLon(lat, lon), coord: { lat, lon } };
    },
  },
  {
    id: 'coord-rf-compact',
    name: 'ACARS / APRS Compact Coord',
    category: 'coordinate',
    description: 'Matches compact aviation/APRS coordinates like 5128N00027W, 5128.20N/00027.30W, or N5128.2W00027.3',
    pattern: String.raw`(?:([0-8]\d|90)([0-5]\d(?:\.\d{1,2})?)([NS])[/\\\s]?([01]\d{2})([0-5]\d(?:\.\d{1,2})?)([EW])|([NS])([0-8]\d|90)([0-5]\d(?:\.\d{1,2})?)[/\\\s]?([EW])([01]\d{2})([0-5]\d(?:\.\d{1,2})?)(?![0-9]))`,
    flags: 'g',
    defaultEnabled: true,
    validate: (m) => {
      const isPrefix = m[7] !== undefined;
      const latHem = isPrefix ? m[7] : m[3];
      const latDeg = Number(isPrefix ? m[8] : m[1]);
      const latMin = Number(isPrefix ? m[9] : m[2]);
      const lonHem = isPrefix ? m[10] : m[6];
      const lonDeg = Number(isPrefix ? m[11] : m[4]);
      const lonMin = Number(isPrefix ? m[12] : m[5]);
      if (latMin >= 60 || lonMin >= 60) return null;
      const latAbs = latDeg + latMin / 60;
      const lonAbs = lonDeg + lonMin / 60;
      if (latAbs > 90 || lonAbs > 180) return null;
      const lat = latHem === 'S' ? -latAbs : latAbs;
      const lon = lonHem === 'W' ? -lonAbs : lonAbs;
      return { normalized: formatLatLon(lat, lon), coord: { lat, lon } };
    },
  },

  // -------------------------------------------------------------------------
  // POSTAL CODES (UK POSTCODES & US ZIP CODES)
  // -------------------------------------------------------------------------
  {
    id: 'postal-uk',
    name: 'UK Postcode',
    category: 'postal',
    description: 'Matches Royal Mail UK postcodes (e.g. SW1A 1AA, OX1 2JD, M1 1AE, GIR 0AA)',
    pattern: String.raw`\b(GIR\s?0AA|[A-PR-UWYZ](?:\d{1,2}|[A-HK-Y]\d{1,2}|\d[A-HJKPS-UW]|[A-HK-Y]\d[ABEHMNPRV-Y])\s?\d[ABD-HJLNP-UW-Z]{2})\b`,
    flags: 'gi',
    defaultEnabled: true,
    validate: (m) => {
      const raw = m[1];
      // Avoid matching spaceless 6-character hex IDs (e.g. ADS-B ICAO AB12EF)
      if (!raw.includes(' ') && /^[0-9A-F]{6}$/i.test(raw)) return null;
      const compact = raw.replace(/\s+/g, '').toUpperCase();
      if (compact.length < 5 || compact.length > 7) return null;
      const outward = compact.slice(0, -3);
      const inward = compact.slice(-3);
      return { normalized: `${outward} ${inward}` };
    },
  },
  {
    id: 'postal-us',
    name: 'US ZIP / ZIP+4 Code',
    category: 'postal',
    description: 'Matches US ZIP+4 (90210-1234), State + ZIP (CA 90210), and ZIP-labeled codes',
    pattern: String.raw`(?<![A-Za-z0-9-])(?:(AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC|PR|VI|GU|AS|MP),?\s+(\d{5}(?:-\d{4})?)|(?:ZIP(?:\s*CODE)?)\s*[:#]?\s*(\d{5}(?:-\d{4})?)|(\d{5}-\d{4}))(?![A-Za-z0-9-])`,
    flags: 'gi',
    defaultEnabled: true,
    validate: (m) => {
      const state = m[1] ? m[1].toUpperCase() : null;
      const zip = m[2] ?? m[3] ?? m[4];
      if (!zip) return null;
      const zip5 = Number(zip.slice(0, 5));
      if (zip5 < 501 || zip5 > 99950) return null;
      return { normalized: state ? `${state} ${zip}` : zip };
    },
  },
];

function ensureGlobalFlags(flags: string): string {
  return flags.includes('g') ? flags : `${flags}g`;
}

// Pre-compiled RegExp cache keyed by pattern+flags so hot loops never re-compile RegExps.
const compiledRegexCache = new Map<string, RegExp | null>();

function getCompiledRegex(rule: PacketExtractorRule): RegExp | null {
  const flags = ensureGlobalFlags(rule.flags);
  const key = `${rule.pattern}\0${flags}`;
  let re = compiledRegexCache.get(key);
  if (re === undefined) {
    try {
      re = new RegExp(rule.pattern, flags);
    } catch {
      re = null;
    }
    compiledRegexCache.set(key, re);
  }
  if (re) re.lastIndex = 0;
  return re;
}

const rulesKeyCache = new WeakMap<readonly PacketExtractorRule[], string>();

function getRulesCacheKey(rules: readonly PacketExtractorRule[]): string {
  let key = rulesKeyCache.get(rules);
  if (key === undefined) {
    key = rules.map((r) => r.id).join('|');
    rulesKeyCache.set(rules, key);
  }
  return key;
}

// Per-packet WeakMap caches so immutable DecodedPackets are only regex-scanned once in their lifetime
// and automatically garbage-collected when evicted from the in-memory ring.
const packetMatchesCache = new WeakMap<DecodedPacket, Map<string, ExtractedMatch[]>>();
const packetSummarySegmentsCache = new WeakMap<DecodedPacket, Map<string, HighlightSegment[]>>();

/**
 * Run active extractor rules against a single string, resolving overlapping spans
 * (preferring longer match, then earlier start) for clean inline highlighting.
 */
export function extractMatchesFromText(
  text: string,
  sourceField: string,
  rules: readonly PacketExtractorRule[],
): ExtractedMatch[] {
  if (!text || rules.length === 0) return [];

  const candidates: ExtractedMatch[] = [];

  for (const rule of rules) {
    const re = getCompiledRegex(rule);
    if (!re) continue;

    let exec: RegExpExecArray | null;
    while ((exec = re.exec(text)) !== null) {
      const raw = exec[0];
      if (!raw) {
        re.lastIndex += 1;
        continue;
      }

      let normalized: string | undefined;
      let coord: { lat: number; lon: number } | undefined;
      if (rule.validate) {
        const res = rule.validate(exec);
        if (res === null) continue;
        normalized = res.normalized;
        coord = res.coord;
      }

      candidates.push({
        ruleId: rule.id,
        ruleName: rule.name,
        category: rule.category,
        sourceField,
        value: raw,
        normalized: normalized && normalized !== raw ? normalized : undefined,
        coord,
        start: exec.index,
        end: exec.index + raw.length,
      });
    }
  }

  if (candidates.length <= 1) return candidates;

  // Prefer longer matches first, then earlier start index, and reject overlaps
  candidates.sort((a, b) => {
    const lenDiff = b.end - b.start - (a.end - a.start);
    if (lenDiff !== 0) return lenDiff;
    return a.start - b.start;
  });

  const accepted: ExtractedMatch[] = [];
  for (const cand of candidates) {
    const overlaps = accepted.some((acc) => cand.start < acc.end && cand.end > acc.start);
    if (!overlaps) {
      accepted.push(cand);
    }
  }

  accepted.sort((a, b) => a.start - b.start);
  return accepted;
}

/**
 * Split a string into plain and highlighted segments for inline rendering.
 */
export function buildHighlightSegments(
  text: string,
  sourceField: string,
  rules: readonly PacketExtractorRule[],
): HighlightSegment[] {
  const matches = extractMatchesFromText(text, sourceField, rules);
  if (matches.length === 0) return [{ text }];

  const segments: HighlightSegment[] = [];
  let cursor = 0;

  for (const match of matches) {
    if (match.start > cursor) {
      segments.push({ text: text.slice(cursor, match.start) });
    }
    segments.push({ text: text.slice(match.start, match.end), match });
    cursor = match.end;
  }

  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor) });
  }
  return segments;
}

/**
 * Cached wrapper around `buildHighlightSegments` for a packet's `summary` string,
 * avoiding repeated regex execution on every React render of the packet table.
 */
export function getCachedPacketSummarySegments(
  packet: DecodedPacket,
  rules: readonly PacketExtractorRule[],
): HighlightSegment[] {
  if (!packet.summary || rules.length === 0) {
    return packet.summary ? [{ text: packet.summary }] : [];
  }
  const rulesKey = getRulesCacheKey(rules);
  let byRule = packetSummarySegmentsCache.get(packet);
  if (byRule) {
    const cached = byRule.get(rulesKey);
    if (cached) return cached;
  } else {
    byRule = new Map<string, HighlightSegment[]>();
    packetSummarySegmentsCache.set(packet, byRule);
  }
  const segs = buildHighlightSegments(packet.summary, 'Summary', rules);
  byRule.set(rulesKey, segs);
  return segs;
}

/**
 * Extract deduplicated interesting matches from a decoded packet's human-readable fields
 * (Summary, Message Text, and string details — never raw hex payloads).
 * Results are cached per immutable `DecodedPacket` + active rule set.
 */
export function extractPacketMatches(
  packet: DecodedPacket,
  rules: readonly PacketExtractorRule[],
): ExtractedMatch[] {
  if (rules.length === 0) return [];

  const rulesKey = getRulesCacheKey(rules);
  let byRule = packetMatchesCache.get(packet);
  if (byRule) {
    const cached = byRule.get(rulesKey);
    if (cached) return cached;
  } else {
    byRule = new Map<string, ExtractedMatch[]>();
    packetMatchesCache.set(packet, byRule);
  }

  const all: ExtractedMatch[] = [];
  const seen = new Set<string>();

  const pushUnique = (matches: ExtractedMatch[]) => {
    for (const m of matches) {
      const key = `${m.category}|${m.normalized ?? m.value.toUpperCase()}`;
      if (!seen.has(key)) {
        seen.add(key);
        all.push(m);
      }
    }
  };

  // Scan Message Text first (richer context), then Summary, then remaining string details
  const messageText = packet.details['Message Text'];
  if (typeof messageText === 'string' && messageText.length > 0) {
    pushUnique(extractMatchesFromText(messageText, 'Message Text', rules));
  }

  if (packet.summary) {
    pushUnique(extractMatchesFromText(packet.summary, 'Summary', rules));
  }

  for (const [k, v] of Object.entries(packet.details)) {
    if (k === 'Message Text' || typeof v !== 'string' || v.length === 0) continue;
    pushUnique(extractMatchesFromText(v, k, rules));
  }

  byRule.set(rulesKey, all);
  return all;
}

const COORDINATE_RULES: readonly PacketExtractorRule[] = BUILTIN_EXTRACTOR_RULES.filter(
  (r) => r.category === 'coordinate',
);

const POSTAL_RULES: readonly PacketExtractorRule[] = BUILTIN_EXTRACTOR_RULES.filter(
  (r) => r.category === 'postal',
);

/**
 * Extract the first valid UK postcode or US ZIP code from a decoded packet's text fields.
 */
export function extractPacketPostalCode(
  packet: DecodedPacket,
): { kind: 'uk' | 'us'; raw: string; normalized: string } | null {
  const matches = extractPacketMatches(packet, POSTAL_RULES);
  for (const m of matches) {
    if (m.ruleId === 'postal-uk' || m.ruleId === 'postal-us') {
      return {
        kind: m.ruleId === 'postal-uk' ? 'uk' : 'us',
        raw: m.value,
        normalized: m.normalized ?? m.value,
      };
    }
  }
  return null;
}

/**
 * Extract the first valid geographic coordinate (lat, lon) from a decoded packet's text fields.
 */
export function extractPacketCoordinate(
  packet: DecodedPacket,
): { lat: number; lon: number; raw: string; normalized: string } | null {
  const matches = extractPacketMatches(packet, COORDINATE_RULES);
  for (const m of matches) {
    if (m.coord) {
      return {
        lat: m.coord.lat,
        lon: m.coord.lon,
        raw: m.value,
        normalized: m.normalized ?? m.value,
      };
    }
  }
  return null;
}
