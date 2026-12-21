import { describe, expect, it } from 'vitest';
import {
  BUILTIN_EXTRACTOR_RULES,
  buildHighlightSegments,
  extractMatchesFromText,
  extractPacketCoordinate,
  extractPacketMatches,
} from '../src/decoders/packetExtractors';
import type { DecodedPacket } from '../src/decoders/types';

function makePacket(partial: Partial<DecodedPacket>): DecodedPacket {
  return {
    id: 'pkt-1',
    timestampMs: 1700000000000,
    freqHz: 131_725_000,
    protocol: 'acars',
    sf: 7,
    bandwidthHz: 12_500,
    codingRate: '4/5',
    syncWord: 0,
    snrDb: 14.5,
    cfoHz: 0,
    crcValid: true,
    payloadHex: '20 26 12 21 51 28 00 27',
    payloadBytes: [0x20, 0x26, 0x12, 0x21],
    sourceLabel: 'G-EUUU',
    summary: '',
    details: {},
    ...partial,
  };
}

describe('Packet Regex Data Extractors', () => {
  it('extracts ISO, numeric, and aviation/textual dates and rejects invalid calendar dates', () => {
    const text =
      'DEP 2026-12-21 ARR 22/12/2026 FLT 21DEC26 NOTE DEC 21, 2026 BAD 2026-02-31 99/99/2026';
    const matches = extractMatchesFromText(text, 'Message Text', BUILTIN_EXTRACTOR_RULES).filter(
      (m) => m.category === 'date',
    );

    expect(matches.map((m) => m.value)).toEqual([
      '2026-12-21',
      '22/12/2026',
      '21DEC26',
      'DEC 21, 2026',
    ]);
    expect(matches[1].normalized).toBe('2026-12-22');
    expect(matches[2].normalized).toBe('2026-12-21');
    expect(matches[3].normalized).toBe('2026-12-21');
  });

  it('extracts 24h/12h clock times, aviation Zulu DTG, and APRS timestamps', () => {
    const text = 'AT 14:32:05Z ETA 09:45 UTC CALL 08:15 AM METAR 211632Z SLOT 1430Z APRS 163015h BAD 29:99 9999Z';
    const matches = extractMatchesFromText(text, 'Message Text', BUILTIN_EXTRACTOR_RULES).filter(
      (m) => m.category === 'time',
    );

    expect(matches.map((m) => m.value)).toEqual([
      '14:32:05Z',
      '09:45 UTC',
      '08:15 AM',
      '211632Z',
      '1430Z',
      '163015h',
    ]);
    expect(matches[0].normalized).toBe('14:32:05 UTC');
    expect(matches[3].normalized).toBe('Day 21 16:32 UTC');
    expect(matches[4].normalized).toBe('14:30 UTC');
    expect(matches[5].normalized).toBe('16:30:15 UTC');
  });

  it('extracts decimal, DMS, APRS, and real ACARS compact coordinates', () => {
    const text = [
      'ACARS 02XALHREGLL15128N00027WB136975/ARINC',
      'APRS !5128.20N/00027.30W-',
      'DEC 51.4700, -0.4543',
      'HEM 51.4700°N 0.4543°W',
      `DMS 51°28'12"N 0°27'15"W`,
      'BAD 95.1200, -0.4500',
    ].join(' | ');

    const matches = extractMatchesFromText(text, 'Message Text', BUILTIN_EXTRACTOR_RULES).filter(
      (m) => m.category === 'coordinate',
    );

    expect(matches.map((m) => m.value)).toEqual([
      '5128N00027W',
      '5128.20N/00027.30W',
      '51.4700, -0.4543',
      '51.4700°N 0.4543°W',
      `51°28'12"N 0°27'15"W`,
    ]);
    expect(matches[0].normalized).toBe('51.4667°N, 0.4500°W');
    expect(matches[1].normalized).toBe('51.4700°N, 0.4550°W');
    expect(matches[2].normalized).toBe('51.4700°N, 0.4543°W');
  });

  it('builds non-overlapping inline highlight segments that exactly reconstruct the original string', () => {
    const text = 'POS 5128N00027W AT 1430Z ON 21DEC26';
    const segments = buildHighlightSegments(text, 'Summary', BUILTIN_EXTRACTOR_RULES);

    expect(segments.map((s) => s.text).join('')).toBe(text);
    const highlighted = segments.filter((s) => s.match !== undefined);
    expect(highlighted).toHaveLength(3);
    expect(highlighted.map((s) => s.match!.category)).toEqual(['coordinate', 'time', 'date']);
  });

  it('deduplicates matches across packet fields and ignores raw hex payloads', () => {
    const pkt = makePacket({
      summary: 'Pos 51.4700°N, 0.4543°W at 14:30 UTC',
      payloadHex: '2026-12-21 14:30 51.4700,-0.4543',
      details: {
        'Message Text': 'REPORT 2026-12-21 14:30Z 51.4700, -0.4543',
        Position: '51.4700, -0.4543',
      },
    });

    const matches = extractPacketMatches(pkt, BUILTIN_EXTRACTOR_RULES);
    expect(matches.map((m) => m.category)).toEqual(['date', 'time', 'coordinate']);
  });

  it('extracts dot-separated 12h time and c-prefixed coordinates from UK bird sighting pagers', () => {
    const pagerMsg =
      "4U..Flints Grey Phal Connah's Quay off Wepre Riverside car park on River Dee at 3.50pm c53.2217,-3.0514";
    const matches = extractMatchesFromText(pagerMsg, 'Message Text', BUILTIN_EXTRACTOR_RULES);

    expect(matches.map((m) => ({ cat: m.category, value: m.value, norm: m.normalized }))).toEqual([
      { cat: 'time', value: '3.50pm', norm: '03:50 PM' },
      { cat: 'coordinate', value: 'c53.2217,-3.0514', norm: '53.2217°N, 3.0514°W' },
    ]);

    // Ensure bare decimals or mode labels do not false-trigger as dot-times
    const noise = 'Signal +14.50 dB on 2m AM or 1 AM channel abc53.2217,-3.0514';
    expect(extractMatchesFromText(noise, 'Summary', BUILTIN_EXTRACTOR_RULES)).toEqual([]);
  });

  it('extracts UK postcodes and US ZIP / ZIP+4 codes without false-matching altitudes or hex IDs', () => {
    const text =
      'Park near CH5 4UZ or sw1a1aa (GIR 0AA) · US: Beverly Hills, CA 90210 · ZIP: 10001 · Mail 94107-1234';
    const matches = extractMatchesFromText(text, 'Message Text', BUILTIN_EXTRACTOR_RULES).filter(
      (m) => m.category === 'postal',
    );

    expect(matches.map((m) => ({ value: m.value, norm: m.normalized }))).toEqual([
      { value: 'CH5 4UZ', norm: undefined },
      { value: 'sw1a1aa', norm: 'SW1A 1AA' },
      { value: 'GIR 0AA', norm: undefined },
      { value: 'CA 90210', norm: undefined },
      { value: 'ZIP: 10001', norm: '10001' },
      { value: '94107-1234', norm: undefined },
    ]);

    // Reject altitudes, DMR talkgroups, RIC capcodes, and 6-char ICAO hex strings
    const nonPostal = 'ALT 35000 ft · TG 23501 · RIC 12345 · ICAO AB12EF · 00000-0000';
    const falseHits = extractMatchesFromText(nonPostal, 'Summary', BUILTIN_EXTRACTOR_RULES).filter(
      (m) => m.category === 'postal',
    );
    expect(falseHits).toEqual([]);
  });

  it('returns numeric lat/lon coordinates for plotting packet pings on the radar', () => {
    const birdPager = makePacket({
      protocol: 'pocsag',
      summary:
        "4U..Flints Grey Phal Connah's Quay off Wepre Riverside car park on River Dee at 3.50pm c53.2217,-3.0514",
    });
    const coord = extractPacketCoordinate(birdPager);
    expect(coord).not.toBeNull();
    expect(coord!.lat).toBeCloseTo(53.2217, 4);
    expect(coord!.lon).toBeCloseTo(-3.0514, 4);

    const acarsPkt = makePacket({
      protocol: 'acars',
      details: { 'Message Text': '02XALHREGLL15128N00027WB136975/ARINC' },
    });
    const acarsCoord = extractPacketCoordinate(acarsPkt);
    expect(acarsCoord).not.toBeNull();
    expect(acarsCoord!.lat).toBeCloseTo(51 + 28 / 60, 4);
    expect(acarsCoord!.lon).toBeCloseTo(-(27 / 60), 4);
  });
});
