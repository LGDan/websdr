import { describe, expect, it } from 'vitest';
import {
  buildMpt1327AhyCodeword,
  buildMpt1327AlhCodeword,
  buildMpt1327BcastAdjCodeword,
  buildMpt1327GtcCodeword,
  Mpt1327SessionTracker,
  parseMpt1327Codeword,
} from '../src/decoders/mpt1327/mpt1327Dissector';
import {
  buildMpt1327CcscCodeword,
  decodeMpt1327Codeword,
  encodeMpt1327Codeword,
} from '../src/decoders/mpt1327/mpt1327Fec';
import {
  modulateMpt1327StreamIq,
  Mpt1327PhyScanner,
} from '../src/decoders/mpt1327/mpt1327Phy';

function bitsToHex(bits: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bits.length; i += 4) {
    let v = 0;
    for (let k = 0; k < 4; k++) v = (v << 1) | (bits[i + k] & 1);
    out += v.toString(16);
  }
  return out;
}

describe('MPT-1327 BCH(63,48)+1 FEC & CCSC Solver', () => {
  it('encodes and decodes a valid CCSC for synthetic SYSID 0x2A4F', () => {
    const ccsc = buildMpt1327CcscCodeword(0x2a4f, false);
    const dec = decodeMpt1327Codeword(ccsc);
    expect(dec.valid).toBe(true);
    expect(dec.corrected).toBe(false);
    expect(((dec.info6[0] & 0x7f) << 8) | dec.info6[1]).toBe(0x2a4f);
    expect(bitsToHex(ccsc).endsWith('aaaac4d7')).toBe(true);
  });

  it('corrects any single-bit error across all 64 bit positions and rejects 2-bit errors', () => {
    const alhInfo = new Uint8Array([0x80, 0x00, 0x04, 0x01, 0xe0, 0x00]);
    const cw = encodeMpt1327Codeword(alhInfo);
    expect(bitsToHex(cw)).toBe('80000401e0004bf9');

    for (let pos = 0; pos < 64; pos++) {
      const noisy = new Uint8Array(cw);
      noisy[pos] ^= 1;
      const res = decodeMpt1327Codeword(noisy);
      expect(res.valid).toBe(true);
      expect(res.corrected).toBe(true);
      expect(Array.from(res.info6)).toEqual(Array.from(alhInfo));
    }

    // Two-bit error should fail overall even parity check and be rejected
    const twoBit = new Uint8Array(cw);
    twoBit[5] ^= 1;
    twoBit[29] ^= 1;
    expect(decodeMpt1327Codeword(twoBit).valid).toBe(false);
  });

  it('parses ALH and BCAST Vote Now codewords cleanly', () => {
    const alh = parseMpt1327Codeword(new Uint8Array([0x80, 0x00, 0x04, 0x01, 0xe0, 0x04]));
    expect(alh.mnemonic).toBe('ALH');
    expect(alh.alohaWaitTime).toBe(6);
    expect(alh.alohaFrameLen).toBe(4);

    const bcastInfo = buildMpt1327BcastAdjCodeword({
      sysDef: 5,
      adjSysId: 0x2a4e,
      channel: 312,
      adjSite: 1,
    });
    const bcastDec = decodeMpt1327Codeword(encodeMpt1327Codeword(bcastInfo));
    expect(bcastDec.valid).toBe(true);
    const bcast = parseMpt1327Codeword(bcastDec.info6);
    expect(bcast.mnemonic).toBe('BCAST');
    expect(bcast.adjSysId).toBe(0x2a4e);
    expect(bcast.channel).toBe(312);
    expect(bcast.adjSite).toBe(1);
  });
});

describe('MPT-1327 End-to-End 1200 bps FFSK PHY + Dissector', () => {
  it('demodulates CFO-shifted noisy 1200 bps FFSK control channel into SYSID, ALH, BCAST, GTC & AHY', () => {
    const slots: Uint8Array[][] = [
      [buildMpt1327AlhCodeword({ waitTime: 6, m: 0, n: 0 })],
      [buildMpt1327BcastAdjCodeword({ sysDef: 5, adjSysId: 0x2a4e, channel: 312, adjSite: 1 })],
      [buildMpt1327GtcCodeword({ prefix: 20, ident1: 2401, ident2: 1105, channel: 412, isGroup: true })],
      [buildMpt1327AhyCodeword({ prefix: 20, ident1: 3042, ident2: 1105 })],
    ];

    const mod = modulateMpt1327StreamIq({
      sysId: 0x2a4f,
      slots,
      sampleRateHz: 32_000,
      freqOffsetHz: -740,
      snrDb: 18,
    });

    const scanner = new Mpt1327PhyScanner(mod.sampleRateHz);
    const frames = scanner.processBasebandIq(mod.iq, mod.iq.length >>> 1, 163_000_000, 1000);
    expect(frames.length).toBeGreaterThanOrEqual(4);

    const tracker = new Mpt1327SessionTracker();
    const packets = frames.flatMap((f) => tracker.processFrame(f));
    const state = tracker.getLiveState();

    expect(state.locked).toBe(true);
    expect(state.sysId).toBe(0x2a4f);
    expect(state.snrDb).toBeGreaterThan(5);
    expect(state.grantsCount).toBe(1);
    expect(state.grants[0].channel).toBe(412);
    expect(state.adjacentSites.length).toBe(1);
    expect(state.adjacentSites[0].sysId).toBe(0x2a4e);
    expect(state.adjacentSites[0].channel).toBe(312);
    expect(state.seenIdents.some((u) => u.key === '020-2401')).toBe(true);
    expect(state.seenIdents.some((u) => u.key === '020-3042')).toBe(true);
    expect(packets.some((p) => p.summary.includes('GTC · CH 412'))).toBe(true);
    expect(packets.some((p) => p.summary.includes('Vote Now Advice'))).toBe(true);
  });

  it('auto-detects inverted FM discriminator polarity cleanly', () => {
    const slots: Uint8Array[][] = [
      [buildMpt1327GtcCodeword({ prefix: 12, ident1: 500, ident2: 101, channel: 250 })],
      [buildMpt1327AlhCodeword({ waitTime: 4, m: 1, n: 2 })],
    ];
    const mod = modulateMpt1327StreamIq({
      sysId: 0x2a4f,
      slots,
      sampleRateHz: 32_000,
      freqOffsetHz: 500,
      snrDb: 20,
      deviationHz: -2500, // Inverted FM deviation polarity!
    });

    const scanner = new Mpt1327PhyScanner(mod.sampleRateHz);
    const frames = scanner.processBasebandIq(mod.iq, mod.iq.length >>> 1, 425_000_000, 2000);
    const tracker = new Mpt1327SessionTracker();
    frames.forEach((f) => tracker.processFrame(f));
    const st = tracker.getLiveState();

    expect(st.locked).toBe(true);
    expect(st.sysId).toBe(0x2a4f);
    expect(st.grantsCount).toBe(1);
    expect(st.grants[0].channel).toBe(250);
  });
});
