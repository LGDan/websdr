import { describe, expect, it } from 'vitest';
import type { DecodedPacket } from '../src/decoders/types';
import {
  DEFAULT_PACKET_LOG_PREFS,
  filterPacketsForPersistence,
  mergeRestoredPackets,
  parseImportedPackets,
  serializePacketsJsonl,
} from '../src/sdr/packetLogStore';

function makePacket(overrides: Partial<DecodedPacket> & { id: string }): DecodedPacket {
  return {
    timestampMs: 1_700_000_000_000,
    freqHz: 153_350_000,
    sf: 7,
    bandwidthHz: 16_000,
    codingRate: '',
    syncWord: 0,
    phyLabel: '1200 bps',
    snrDb: 14.5,
    cfoHz: 0,
    crcValid: true,
    protocol: 'pocsag',
    sourceLabel: 'RIC 123456',
    summary: 'Test alert message',
    payloadHex: '54657374',
    payloadBytes: [0x54, 0x65, 0x73, 0x74],
    details: { RIC: 123456 },
    ...overrides,
  };
}

describe('Packet Log Persistence Store (IndexedDB helpers)', () => {
  it('filters out ADS-B frames when excludeAdsb is enabled, and drops all when disabled', () => {
    const pkts = [
      makePacket({ id: 'p1', protocol: 'pocsag' }),
      makePacket({ id: 'p2', protocol: 'adsb', sourceLabel: '4074B2' }),
      makePacket({ id: 'p3', protocol: 'dmr', sourceLabel: 'TG 91' }),
    ];

    const defaultKept = filterPacketsForPersistence(pkts, DEFAULT_PACKET_LOG_PREFS);
    expect(defaultKept.map((p) => p.id)).toEqual(['p1', 'p3']);

    const includeAdsb = filterPacketsForPersistence(pkts, {
      ...DEFAULT_PACKET_LOG_PREFS,
      excludeAdsb: false,
    });
    expect(includeAdsb.map((p) => p.id)).toEqual(['p1', 'p2', 'p3']);

    const disabled = filterPacketsForPersistence(pkts, {
      ...DEFAULT_PACKET_LOG_PREFS,
      enabled: false,
    });
    expect(disabled).toEqual([]);
  });

  it('merges live and restored packets newest-first without duplicates and respects cap', () => {
    const live = [
      makePacket({ id: 'a', timestampMs: 3000, summary: 'live-newest' }),
      makePacket({ id: 'b', timestampMs: 2000, summary: 'live-dup' }),
    ];
    const restored = [
      makePacket({ id: 'b', timestampMs: 2000, summary: 'restored-dup' }),
      makePacket({ id: 'c', timestampMs: 2500, summary: 'restored-mid' }),
      makePacket({ id: 'd', timestampMs: 1000, summary: 'restored-oldest' }),
    ];

    const merged = mergeRestoredPackets(live, restored, 3);
    expect(merged.map((p) => p.id)).toEqual(['a', 'c', 'b']);
    expect(merged.find((p) => p.id === 'b')?.summary).toBe('live-dup');
  });

  it('round-trips JSONL and JSON array exports cleanly while skipping malformed lines', () => {
    const pkts = [
      makePacket({ id: 'x1', timestampMs: 100, protocol: 'aprs', summary: 'M0XYZ>APRS' }),
      makePacket({ id: 'x2', timestampMs: 200, protocol: 'geo', summary: '1425 W' }),
    ];

    const jsonl = serializePacketsJsonl(pkts);
    const fromJsonl = parseImportedPackets(`${jsonl}\nnot-json\n{"missing":"fields"}\n`);
    expect(fromJsonl.packets).toHaveLength(2);
    expect(fromJsonl.skipped).toBe(2);
    expect(fromJsonl.packets[0].id).toBe('x1');
    expect(fromJsonl.packets[1].summary).toBe('1425 W');

    const fromJsonArr = parseImportedPackets(JSON.stringify(pkts));
    expect(fromJsonArr.packets).toHaveLength(2);
    expect(fromJsonArr.skipped).toBe(0);
  });
});
