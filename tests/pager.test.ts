import { describe, expect, it } from 'vitest';
import { COMMON_RFI_MARKERS } from '../src/data/rfiMarkers';
import {
  decodeBch3121,
  decodeFlexBch3121,
  encodeBch3121,
  encodeFlexBch3121,
  reverseBits32,
} from '../src/decoders/pager/bch3121';
import {
  decodeFlexFiw,
  deinterleaveFlexBlock,
  encodeFlex1600FrameBits,
  encodeFlexFiwMsb,
  interleaveFlexBlock,
} from '../src/decoders/pager/flexDecoder';
import { PagerSessionTracker } from '../src/decoders/pager/pagerDissector';
import { PagerPhyScanner, modulatePager2FskIq } from '../src/decoders/pager/pagerPhy';
import { encodePocsagMessageBits } from '../src/decoders/pager/pocsagDecoder';

describe('BCH(31,21) + Overall Parity FEC (POCSAG & FLEX)', () => {
  it('encodes and corrects 0, 1, parity-bit, and 2-bit errors', () => {
    const info = 0x15a3b7;
    const cw = encodeBch3121(info);

    const clean = decodeBch3121(cw);
    expect(clean.valid).toBe(true);
    expect(clean.errors).toBe(0);
    expect(clean.word).toBe(cw);

    // Overall parity bit flip (bit 0)
    const parErr = decodeBch3121((cw ^ 1) >>> 0);
    expect(parErr.valid).toBe(true);
    expect(parErr.errors).toBe(1);
    expect(parErr.word).toBe(cw);

    // 1-bit flip in info/BCH region
    const oneErr = decodeBch3121((cw ^ (1 << 17)) >>> 0);
    expect(oneErr.valid).toBe(true);
    expect(oneErr.errors).toBe(1);
    expect(oneErr.word).toBe(cw);

    // 2-bit flip in info/BCH region
    const twoErr = decodeBch3121((cw ^ (1 << 4) ^ (1 << 28)) >>> 0);
    expect(twoErr.valid).toBe(true);
    expect(twoErr.errors).toBe(2);
    expect(twoErr.word).toBe(cw);

    // FLEX LSB-first round-trip with 2-bit error
    const flexCw = encodeFlexBch3121(0x0abcde);
    const flexTwoErr = decodeFlexBch3121((flexCw ^ (1 << 2) ^ (1 << 19)) >>> 0);
    expect(flexTwoErr.valid).toBe(true);
    expect(flexTwoErr.errors).toBe(2);
    expect(flexTwoErr.word & 0x1fffff).toBe(0x0abcde);
  });

  it('decodes live-captured 153.024 MHz Motorola FLEX FIWs (Cycle 4, Frames 57-59)', () => {
    // Exact 32-bit MSB-shifted FIWs captured off-air on 153.024 MHz
    const liveFiws = [
      { wordMsb: 0x029c7abd, expectedCycle: 4, expectedFrame: 57 },
      { wordMsb: 0xf25c7c5a, expectedCycle: 4, expectedFrame: 58 },
      { wordMsb: 0x72dc7c8b, expectedCycle: 4, expectedFrame: 59 },
    ];
    for (const sample of liveFiws) {
      const fiw = decodeFlexFiw(sample.wordMsb);
      expect(fiw.valid).toBe(true);
      expect(fiw.bchErrors).toBe(0);
      expect(fiw.cycle).toBe(sample.expectedCycle);
      expect(fiw.frame).toBe(sample.expectedFrame);
    }

    // Synthetic FIW round-trip + bit-reversal check
    const encoded = encodeFlexFiwMsb(11, 102);
    const decoded = decodeFlexFiw(encoded);
    expect(decoded.valid).toBe(true);
    expect(decoded.cycle).toBe(11);
    expect(decoded.frame).toBe(102);
    expect(reverseBits32(reverseBits32(encoded))).toBe(encoded >>> 0);
  });

  it('round-trips FLEX 8x32 block interleaving with BCH FEC cleanly', () => {
    const infoWords = [
      0x123456 & 0x1fffff,
      0x0abcdef & 0x1fffff,
      0x0f0f0f,
      0x155aa5,
      0x1deadb & 0x1fffff,
      0x0cafeb,
      0x112233,
      0x076543,
    ];
    const bits = interleaveFlexBlock(infoWords);
    expect(bits.length).toBe(256);
    const out = deinterleaveFlexBlock(bits, 0);
    expect(out.totalErrors).toBe(0);
    expect(Array.from(out.validFlags)).toEqual([1, 1, 1, 1, 1, 1, 1, 1]);
    expect(Array.from(out.words21)).toEqual(infoWords);
  });
});

describe('POCSAG End-to-End PHY + Dissector', () => {
  it('decodes CFO-shifted noisy 1200 bps alphanumeric POCSAG page', () => {
    const bits = encodePocsagMessageBits({
      ric: 1234567,
      func: 3,
      kind: 'alpha',
      text: 'WEBSDR POCSAG 1200 TEST OK',
    });
    const { iq, sampleRateHz } = modulatePager2FskIq({
      bits,
      baud: 1200,
      deviationHz: 4_500,
      sampleRateHz: 32_000,
      cfoHz: -650,
      snrDb: 18,
    });

    const phy = new PagerPhyScanner(sampleRateHz);
    const tracker = new PagerSessionTracker();
    const events = phy.processBasebandIq(iq, iq.length >>> 1, 153_350_000);
    const packets = events.flatMap((ev) => tracker.processEvent(ev));

    expect(packets.length).toBeGreaterThanOrEqual(1);
    const pkt = packets[0];
    expect(pkt.protocol).toBe('pocsag');
    expect(pkt.sourceLabel).toBe('RIC 1234567');
    expect(pkt.details['Message Text']).toBe('WEBSDR POCSAG 1200 TEST OK');
  });

  it('auto-corrects inverted polarity on 2400 bps numeric POCSAG page', () => {
    const bits = encodePocsagMessageBits({
      ric: 204812,
      func: 0,
      kind: 'numeric',
      text: '555-0199',
    });
    const { iq, sampleRateHz } = modulatePager2FskIq({
      bits,
      baud: 2400,
      deviationHz: 4_500,
      sampleRateHz: 32_000,
      cfoHz: 520,
      snrDb: 20,
      inverted: true,
    });

    const phy = new PagerPhyScanner(sampleRateHz);
    const tracker = new PagerSessionTracker();
    const events = phy.processBasebandIq(iq, iq.length >>> 1, 152_180_000);
    const packets = events.flatMap((ev) => tracker.processEvent(ev));

    expect(packets.length).toBeGreaterThanOrEqual(1);
    const pkt = packets[0];
    expect(pkt.protocol).toBe('pocsag');
    expect(pkt.sourceLabel).toBe('RIC 0204812');
    expect(pkt.details['Message Text']).toBe('555-0199');
  });
});

describe('Motorola FLEX End-to-End PHY + Dissector', () => {
  it('decodes CFO-shifted noisy 1600/2-FSK FLEX alphanumeric frame', () => {
    const bits = encodeFlex1600FrameBits({
      capcode: 987654,
      text: 'FLEX 1600 TEST MESSAGE',
      cycle: 4,
      frame: 57,
    });
    const { iq, sampleRateHz } = modulatePager2FskIq({
      bits,
      baud: 1600,
      deviationHz: 4_800,
      sampleRateHz: 32_000,
      cfoHz: -625,
      snrDb: 20,
    });

    const phy = new PagerPhyScanner(sampleRateHz);
    const tracker = new PagerSessionTracker();
    const events = phy.processBasebandIq(iq, iq.length >>> 1, 153_025_000);
    expect(events.some((e) => e.kind === 'flex')).toBe(true);

    const packets = events.flatMap((ev) => tracker.processEvent(ev));
    expect(packets.length).toBe(1);
    expect(packets[0].protocol).toBe('flex');
    expect(packets[0].sourceLabel).toBe('CAP 0987654');
    expect(packets[0].details['Message Text']).toBe('FLEX 1600 TEST MESSAGE');
    expect(packets[0].details.Cycle).toBe(4);
    expect(packets[0].details.Frame).toBe('57/127');

    const live = tracker.getLiveState();
    expect(live.flexSynced).toBe(true);
    expect(live.flexCycle).toBe(4);
    expect(live.flexFrame).toBe(57);
    expect(live.messagesDecoded).toBe(1);
  });

  it('auto-handles inverted FSK polarity on FLEX 1600/2-FSK', () => {
    const bits = encodeFlex1600FrameBits({
      capcode: 123456,
      text: 'INVERTED FLEX OK',
      cycle: 9,
      frame: 12,
    });
    const { iq, sampleRateHz } = modulatePager2FskIq({
      bits,
      baud: 1600,
      deviationHz: 4_800,
      sampleRateHz: 32_000,
      cfoHz: 480,
      snrDb: 20,
      inverted: true,
    });

    const phy = new PagerPhyScanner(sampleRateHz);
    const tracker = new PagerSessionTracker();
    const events = phy.processBasebandIq(iq, iq.length >>> 1, 153_025_000);
    const packets = events.flatMap((ev) => tracker.processEvent(ev));

    expect(packets.length).toBe(1);
    expect(packets[0].details['Message Text']).toBe('INVERTED FLEX OK');
  });
});

describe('HDMI 3x Harmonic RFI Markers', () => {
  it('includes 445.055 MHz (3x 1080p59.94) and 445.500 MHz (3x 1080p60)', () => {
    const m59 = COMMON_RFI_MARKERS.find((m) => Math.abs(m.freqHz - 445_054_945) < 500);
    const m60 = COMMON_RFI_MARKERS.find((m) => m.freqHz === 445_500_000);
    expect(m59).toBeDefined();
    expect(m59?.shortLabel).toContain('HDMI');
    expect(m60).toBeDefined();
    expect(m60?.shortLabel).toContain('HDMI');
  });
});
