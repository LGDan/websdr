import { describe, expect, it } from 'vitest';
import {
  buildSyntheticVdl2AcarsAvlc,
  buildSyntheticVdl2XidAvlc,
  decodeAvlcAddress,
  encodeAvlcAddress,
  Vdl2SessionTracker,
} from '../src/decoders/vdl2/vdl2Dissector';
import {
  buildHdlcBitStream,
  decodeVdl2Header25,
  decodeVdl2PayloadFec,
  decodeVdl2RsBlock,
  encodeVdl2Header25,
  encodeVdl2PayloadFec,
  encodeVdl2RsBlock,
  extractHdlcFrames,
  vdl2RsParityLen,
  vdl2ScrambleBitsInPlace,
} from '../src/decoders/vdl2/vdl2Fec';
import {
  modulateVdl2BurstIq,
  Vdl2ChannelDemodulator,
  Vdl2MultiChannelScanner,
} from '../src/decoders/vdl2/vdl2Phy';

describe('VDL2 (ICAO Doc 9776) FEC, Scrambler, RS(255,249) & HDLC', () => {
  it('encodes and single-bit-corrects (25,20) VDL2 Header FEC', () => {
    const hdr = encodeVdl2Header25(0, 1432);
    const clean = decodeVdl2Header25(hdr);
    expect(clean.valid).toBe(true);
    expect(clean.corrected).toBe(false);
    expect(clean.lengthBits).toBe(1432);

    // Flip every single bit position 0..24 and verify 1-bit error correction
    for (let pos = 0; pos < 25; pos++) {
      const noisy = new Uint8Array(hdr);
      noisy[pos] ^= 1;
      const dec = decodeVdl2Header25(noisy);
      expect(dec.valid).toBe(true);
      expect(dec.corrected).toBe(true);
      expect(dec.lengthBits).toBe(1432);
    }
  });

  it('corrects up to 1, 2, and 3 byte errors across shortened and full RS(255,249) blocks', () => {
    // 1. Short block (20 bytes -> 2 parity bytes -> corrects 1 byte error)
    const shortData = Uint8Array.from({ length: 20 }, (_, i) => (i * 37 + 11) & 0xff);
    const shortBlk = encodeVdl2RsBlock(shortData);
    expect(vdl2RsParityLen(20)).toBe(2);
    shortBlk[7] ^= 0xa5;
    expect(decodeVdl2RsBlock(shortBlk, 2)).toBe(1);
    expect(Array.from(shortBlk.subarray(0, 20))).toEqual(Array.from(shortData));

    // 2. Medium block (50 bytes -> 4 parity bytes -> corrects 2 byte errors)
    const medData = Uint8Array.from({ length: 50 }, (_, i) => (i * 53 + 7) & 0xff);
    const medBlk = encodeVdl2RsBlock(medData);
    expect(vdl2RsParityLen(50)).toBe(4);
    medBlk[4] ^= 0x55;
    medBlk[39] ^= 0xf0;
    expect(decodeVdl2RsBlock(medBlk, 4)).toBe(2);
    expect(Array.from(medBlk.subarray(0, 50))).toEqual(Array.from(medData));

    // 3. Full block (249 bytes -> 6 parity bytes -> corrects 3 byte errors)
    const fullData = Uint8Array.from({ length: 249 }, (_, i) => (i * 71 + 19) & 0xff);
    const fullBlk = encodeVdl2RsBlock(fullData);
    expect(fullBlk.length).toBe(255);
    fullBlk[12] ^= 0x33;
    fullBlk[140] ^= 0x99;
    fullBlk[251] ^= 0x77; // error in parity byte too!
    expect(decodeVdl2RsBlock(fullBlk, 6)).toBe(3);
    expect(Array.from(fullBlk.subarray(0, 249))).toEqual(Array.from(fullData));
  });

  it('round-trips multi-block interleaver (>249 B), continuous header+payload PN scrambler, and HDLC', () => {
    const f1 = buildSyntheticVdl2XidAvlc({ groundIcao24: 0x1199da, airportIcao: 'EGLL' });
    // Long ACARS frame (~250+ bytes) to force M=2 RS blocks (249B full + shortened punctured tail block)
    const longBody =
      '2.G-TNEC\x15H11\x02D38KBA0661#DFB0' + 'A'.repeat(210) + 'POSN N5128.4W00027.3 FL280\x03';
    const f2 = buildSyntheticVdl2AcarsAvlc({
      srcIcao24: 0x407fcb,
      dstIcao24: 0x1199da,
      acarsBodyAscii: longBody,
    });

    const hdlc = buildHdlcBitStream([f1, f2]);
    expect(Math.ceil(hdlc.length / 8)).toBeGreaterThan(249);
    const hdr25 = encodeVdl2Header25(0, hdlc.length);
    const payloadBits = encodeVdl2PayloadFec(hdlc);
    const combined = new Uint8Array(25 + payloadBits.length);
    combined.set(hdr25, 0);
    combined.set(payloadBits, 25);
    vdl2ScrambleBitsInPlace(combined);

    // Flip 2 bits across the interleaved blocks -> corrected by RS(255,249)
    combined[25 + 40] ^= 1;
    combined[25 + 600] ^= 1;

    vdl2ScrambleBitsInPlace(combined);
    const decHdr = decodeVdl2Header25(combined.subarray(0, 25));
    expect(decHdr.valid).toBe(true);
    expect(decHdr.lengthBits).toBe(hdlc.length);

    const fec = decodeVdl2PayloadFec(combined.subarray(25), decHdr.lengthBits);
    expect(fec).not.toBeNull();
    expect(fec!.rsCorrectedBytes).toBeGreaterThanOrEqual(2);

    const extracted = extractHdlcFrames(fec!.uncodedBits);
    expect(extracted.length).toBe(2);
    expect(Array.from(extracted[0])).toEqual(Array.from(f1));
    expect(Array.from(extracted[1])).toEqual(Array.from(f2));
  });

  it('encodes and decodes real ICAO Doc 9776 24-bit AVLC aircraft & ground addresses', () => {
    // Verified live over-the-air London Heathrow VDL2 addresses:
    //   50 80 FE D3 -> Aircraft 407FCB (G-TNEC)
    //   52 A4 A4 B2 -> Aircraft 4952CD (CS-TVM)
    //   16 62 CC 5B -> Ground Station 1199DA
    const gTnec = decodeAvlcAddress(new Uint8Array([0x50, 0x80, 0xfe, 0xd3]), 0);
    expect(gTnec.icaoHex).toBe('407FCB');
    expect(gTnec.kind).toBe('aircraft');

    const csTvm = decodeAvlcAddress(new Uint8Array([0x52, 0xa4, 0xa4, 0xb2]), 0);
    expect(csTvm.icaoHex).toBe('4952CD');
    expect(csTvm.kind).toBe('aircraft');

    const egllGs = decodeAvlcAddress(new Uint8Array([0x16, 0x62, 0xcc, 0x5b]), 0);
    expect(egllGs.icaoHex).toBe('1199DA');
    expect(egllGs.kind).toBe('ground');

    const enc = encodeAvlcAddress(0x407fcb, 1, 0, 1);
    expect(Array.from(enc)).toEqual([0x50, 0x80, 0xfe, 0xd3]);
  });
});

describe('VDL2 End-to-End D8PSK PHY + AVLC / XID / ACARS Dissector', () => {
  it('demodulates CFO-shifted noisy 31.5 kbps D8PSK burst into XID GSIF & ACARS packets', () => {
    const gsif = buildSyntheticVdl2XidAvlc({ groundIcao24: 0x2088a1, airportIcao: 'EGLL' });
    const acars = buildSyntheticVdl2AcarsAvlc({
      srcIcao24: 0x40093e,
      dstIcao24: 0x2088a1,
      acarsBodyAscii: '2.G-XWBA\x15H11\x02M42ABA0117POSN N5128.4W00027.3 FL280\x03',
    });

    const mod = modulateVdl2BurstIq({
      avlcFrames: [gsif, acars],
      sampleRateHz: 63_000,
      freqOffsetHz: -850,
      snrDb: 20,
    });

    const demod = new Vdl2ChannelDemodulator(mod.sampleRateHz);
    const rawFrames = demod.processBasebandIq(mod.iq, mod.iq.length >>> 1, 136_975_000);
    expect(rawFrames.length).toBe(2);

    const tracker = new Vdl2SessionTracker();
    const packets = rawFrames
      .map((f) => tracker.processFrame(f))
      .filter((p): p is NonNullable<typeof p> => p !== null);

    expect(packets.length).toBe(2);
    expect(packets[0].protocol).toBe('vdl2');
    expect(packets[0].summary).toContain('EGLL');
    expect(packets[1].summary).toContain('ACARS');
    expect(packets[1].summary).toContain('FL280');
    expect(packets[1].sourceLabel).toContain('BA0117');

    const st = tracker.getLiveState();
    expect(st.framesDecoded).toBe(2);
    expect(st.xidFrames).toBe(1);
    expect(st.acarsFrames).toBe(1);
    expect(st.stations.some((s) => s.icaoHex === '2088A1' && s.label === 'EGLL')).toBe(true);
    expect(st.stations.some((s) => s.icaoHex === '40093E' && s.label === 'BA0117')).toBe(true);
  });

  it('simultaneously demodulates two offset VDL2 channels inside a 1.024 MSPS span', () => {
    const centerHz = 136_850_000;
    const fs = 1_024_000;
    const f1 = buildSyntheticVdl2XidAvlc({ groundIcao24: 0x2088a1, airportIcao: 'EGLL' });
    const f2 = buildSyntheticVdl2XidAvlc({ groundIcao24: 0x2088b2, airportIcao: 'EGKK' });

    const m1 = modulateVdl2BurstIq({
      avlcFrames: [f1],
      sampleRateHz: fs,
      freqOffsetHz: 125_000, // 136.975 MHz
      snrDb: 22,
      seed: 0x11111111,
    });
    const m2 = modulateVdl2BurstIq({
      avlcFrames: [f2],
      sampleRateHz: fs,
      freqOffsetHz: -75_000, // 136.775 MHz
      snrDb: 22,
      seed: 0x22222222,
    });

    const len = Math.max(m1.iq.length, m2.iq.length);
    const combined = new Float32Array(len);
    for (let i = 0; i < m1.iq.length; i++) combined[i] += m1.iq[i] * 0.5;
    for (let i = 0; i < m2.iq.length; i++) combined[i] += m2.iq[i] * 0.5;

    const scanner = new Vdl2MultiChannelScanner();
    scanner.configure(centerHz, fs, [136_775_000, 136_975_000]);
    const frames = scanner.processIq(combined, len >>> 1);
    expect(frames.length).toBe(2);

    const tracker = new Vdl2SessionTracker();
    const summaries = frames.map((f) => tracker.processFrame(f)?.summary ?? '');
    expect(summaries.some((s) => s.includes('EGLL'))).toBe(true);
    expect(summaries.some((s) => s.includes('EGKK'))).toBe(true);
  });
});
