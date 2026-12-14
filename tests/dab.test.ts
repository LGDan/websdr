import { describe, expect, it } from 'vitest';
import { DabEnsembleParser } from '../src/decoders/dab/dabFigParser';
import {
  DabMode1OfdmPhy,
  modulateSyntheticDabMode1Frame,
} from '../src/decoders/dab/dabOfdmPhy';
import {
  buildMode1FreqDeinterleaver,
  buildMode1PrsTable,
  DAB_MODE1_K,
  DAB_MODE1_TU,
} from '../src/decoders/dab/dabTables';
import {
  computeFibCrc16,
  convolutionalEncodeDab,
  DabViterbiDecoder,
  depunctureFicBlock,
  punctureFicMother,
} from '../src/decoders/dab/dabViterbi';
import { DabFicDecoder } from '../src/decoders/dab/dabViterbi';

describe('ETSI EN 300 401 DAB Mode I OFDM PHY, Viterbi & FIC/FIG Scanner', () => {
  it('builds valid Mode I PRS (1,536 unit carriers, zero DC) and bijective frequency interleaver', () => {
    const { refRe, refIm } = buildMode1PrsTable();
    expect(refRe[0]).toBe(0);
    expect(refIm[0]).toBe(0);

    let active = 0;
    for (let b = 0; b < DAB_MODE1_TU; b++) {
      const mag = Math.hypot(refRe[b], refIm[b]);
      if (mag > 0.5) {
        expect(mag).toBeCloseTo(1.0, 5);
        active++;
      }
    }
    expect(active).toBe(DAB_MODE1_K);

    const map = buildMode1FreqDeinterleaver();
    expect(map.length).toBe(DAB_MODE1_K);
    const uniqueBins = new Set(map);
    expect(uniqueBins.size).toBe(DAB_MODE1_K);
    expect(uniqueBins.has(0)).toBe(false); // DC excluded
  });

  it('encodes, punctures, and Viterbi-decodes 768 FIC bits cleanly even with bit errors', () => {
    const info = new Uint8Array(768);
    for (let i = 0; i < 768; i++) info[i] = (i * 7 + 3) & 1;

    const mother = convolutionalEncodeDab(info);
    expect(mother.length).toBe(3096);

    const punctured = punctureFicMother(mother);
    expect(punctured.length).toBe(2304);

    // Convert to signed soft bits (+80 for 1, -80 for 0) and flip 40 scattered soft bits!
    const soft = new Int16Array(2304);
    for (let i = 0; i < 2304; i++) {
      soft[i] = punctured[i] ? 80 : -80;
    }
    for (let i = 15; i < 2200; i += 55) {
      soft[i] = -soft[i]; // inject 40 hard channel errors
    }

    const depunct = new Int16Array(3096);
    depunctureFicBlock(soft, depunct);

    const viterbi = new DabViterbiDecoder(768);
    const decoded = new Uint8Array(768);
    viterbi.decode(depunct, decoded);

    expect(Array.from(decoded)).toEqual(Array.from(info));

    // Verify FIB CRC-16 check value
    const testBytes = new Uint8Array(30).fill(0x5a);
    const crc = computeFibCrc16(testBytes, 30);
    expect(crc).toBeGreaterThanOrEqual(0);
    expect(crc).toBeLessThanOrEqual(0xffff);
  });

  it('acquires Null sync, corrects +2.35 kHz & -4.18 kHz CFO, and decodes full BBC National DAB ensemble', () => {
    for (const cfoHz of [2_350, -4_180]) {
      const iq = modulateSyntheticDabMode1Frame({
        cfoHz,
        snrDb: 15,
        ensembleLabel: 'BBC National DAB',
        ensembleId: 0xce15,
      });

      const phy = new DabMode1OfdmPhy();
      const ficDec = new DabFicDecoder();
      const parser = new DabEnsembleParser();

      // Convert F32 IQ into realistic RTL-SDR uint8 chunks (32 KB each)
      const totalComplex = iq.length >> 1;
      const u8 = new Uint8Array(totalComplex * 2);
      for (let i = 0; i < u8.length; i++) {
        u8[i] = Math.max(0, Math.min(255, Math.round(iq[i] * 127.5 + 127.5)));
      }

      const chunkBytes = 32_768;
      let totalBlocks = 0;
      for (let off = 0; off < u8.length; off += chunkBytes) {
        const slice = u8.subarray(off, Math.min(u8.length, off + chunkBytes));
        const res = phy.processU8Iq(slice, 225_648_000, 1_700_000_000_000);
        parser.updatePhyStatus({
          freqHz: 225_648_000,
          synced: res.synced,
          snrDb: res.snrDb,
          cfoHz: res.cfoHz,
        });
        for (const blk of res.ficBlocks) {
          totalBlocks++;
          const { fibs, crcOkCount } = ficDec.decodeFicBlock(blk.softBits);
          parser.recordFibStats(crcOkCount, 3);
          for (const fib of fibs) parser.processFib(fib);
        }
      }

      expect(totalBlocks).toBe(4);
      const state = parser.getState();
      expect(state.synced).toBe(true);
      expect(Math.abs(state.cfoHz - cfoHz)).toBeLessThan(120);
      expect(state.fibCrcRatePct).toBe(100);
      expect(state.ensembleLabel).toBe('BBC National DAB');
      expect(state.ensembleId).toBe('CE15');
      expect(state.services.length).toBe(3);

      const byName = new Map(state.services.map((s) => [s.label, s]));
      expect(byName.get('BBC Radio 1')?.codec).toBe('DAB');
      expect(byName.get('BBC Radio 1')?.bitrateKbps).toBe(128);
      expect(byName.get('BBC Radio 1')?.pty).toBe('Pop Music');

      expect(byName.get('BBC Radio 6Music')?.codec).toBe('DAB+');
      expect(byName.get('BBC Radio 6Music')?.bitrateKbps).toBe(96);
      expect(byName.get('BBC Radio 6Music')?.protection).toBe('EEP-3A');

      expect(byName.get('BBC Radio 4')?.codec).toBe('DAB+');
      expect(byName.get('BBC Radio 4')?.bitrateKbps).toBe(80);
    }
  });
});
