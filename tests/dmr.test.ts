import { describe, expect, it } from 'vitest';
import { findNearestRfiMarker, getVisibleRfiMarkers } from '../src/data/rfiMarkers';
import {
  buildDmrDataBurstDibits,
  computeDmrCrcCcitt,
  decodeBptc196_96,
  decodeEmbeddedLc128,
  decodeGolay20_8,
  decodeQr16_7,
  DmrSessionTracker,
  encodeBptc196_96,
  encodeGolay20_8,
  encodeQr16_7,
} from '../src/decoders/dmr/dmrDissector';
import { DmrPhyScanner, modulateDmrBurstsIq } from '../src/decoders/dmr/dmrPhy';

describe('RFI warning markers', () => {
  it('detects HDMI, USB, Ethernet, and RTL-SDR oscillator harmonics', () => {
    const hdmi = findNearestRfiMarker(148_351_700, 10_000);
    expect(hdmi?.shortLabel).toBe('HDMI 1080p59');

    const usb = findNearestRfiMarker(60_000_800, 10_000);
    expect(usb?.shortLabel).toBe('USB 60M');

    const visible = getVisibleRfiMarkers(148_000_000, 150_500_000);
    expect(visible.map((m) => m.shortLabel)).toContain('HDMI 1080p59');
    expect(visible.map((m) => m.shortLabel)).toContain('HDMI 1080p60');
    expect(visible.map((m) => m.shortLabel)).toContain('Eth 150M');
  });
});

describe('DMR (ETSI TS 102 361) FEC & decoder', () => {
  it('corrects up to 3-bit errors in Golay(20,8) and 2-bit errors in QR(16,7,6)', () => {
    // Verified over-the-air codewords
    expect(encodeGolay20_8(0x02)).toBe(0x0293e);
    expect(encodeQr16_7(0x01)).toBe(0x0273);
    expect(encodeQr16_7(0x02)).toBe(0x04e5);
    expect(encodeQr16_7(0x03)).toBe(0x0696);

    // Flip 3 bits in Golay(20,8)
    const noisyGolay = 0x0293e ^ (1 << 0) ^ (1 << 7) ^ (1 << 16);
    const g = decodeGolay20_8(noisyGolay);
    expect(g.valid).toBe(true);
    expect(g.errors).toBe(3);
    expect(g.data8).toBe(0x02);

    // Flip 2 bits in QR(16,7,6)
    const noisyQr = 0x0696 ^ (1 << 2) ^ (1 << 11);
    const q = decodeQr16_7(noisyQr);
    expect(q.valid).toBe(true);
    expect(q.errors).toBe(2);
    expect(q.data7).toBe(0x03);
  });

  it('encodes and decodes BPTC(196,96) with error correction', () => {
    const src = new Uint8Array([0x03, 0x00, 0x00, 0x01, 0xb6, 0xb5, 0x01, 0xa2, 0x4a, 0x94, 0xb3, 0x2e]);
    const tx = encodeBptc196_96(src);
    // Inject 4 scattered bit errors
    tx[5] ^= 1;
    tx[47] ^= 1;
    tx[102] ^= 1;
    tx[173] ^= 1;

    const dec = decodeBptc196_96(tx);
    expect(dec.uncorrectedErrors).toBe(0);
    expect(Array.from(dec.bytes)).toEqual(Array.from(src));
  });

  it('demodulates and dissects synthetic 4-FSK Voice Header, CSBK, and Data Header bursts with CFO & noise', () => {
    const voiceHeader = new Uint8Array([
      0x00, 0x00, 0x00, // Group Voice, Clear
      0x00, 0x00, 0x5b, // TG 91
      0x23, 0xca, 0x01, // Src 2345473
      0x00, 0x00, 0x00,
    ]);
    const csbk = new Uint8Array([
      0x24, 0x00, 0x00, 0x00, // Radio Check
      0x01, 0xb6, 0xb5, // Dst 112309
      0x01, 0xa2, 0x4a, // Src 107082
      0x00, 0x00,
    ]);
    const csbkCrc = computeDmrCrcCcitt(csbk, 10, 0xa5a5);
    csbk[10] = (csbkCrc >>> 8) & 0xff;
    csbk[11] = csbkCrc & 0xff;

    const dataHdr = new Uint8Array([
      0x80, // Group Data
      0xa0, // SAP 10 (Short Data / SMS)
      0x00, 0x03, 0xe8, // Dst TG 1000
      0x01, 0xa2, 0x4a, // Src 107082
      0x02, 0x00, // 2 blocks
      0x00, 0x00,
    ]);
    const dataCrc = computeDmrCrcCcitt(dataHdr, 10, 0xcccc);
    dataHdr[10] = (dataCrc >>> 8) & 0xff;
    dataHdr[11] = dataCrc & 0xff;

    const b1 = buildDmrDataBurstDibits({
      syncHex: 'DFF57D75DF5D',
      colorCode: 5,
      dataType: 1,
      infoBytes12: voiceHeader,
    });
    const b2 = buildDmrDataBurstDibits({
      syncHex: 'D5D7F77FD757',
      colorCode: 2,
      dataType: 3,
      infoBytes12: csbk,
    });
    const b3 = buildDmrDataBurstDibits({
      syncHex: 'DFF57D75DF5D',
      colorCode: 7,
      dataType: 6,
      infoBytes12: dataHdr,
    });

    const mod = modulateDmrBurstsIq({
      bursts: [
        { dibits: b1, offsetSymbols: 20 },
        { dibits: b2, offsetSymbols: 320 },
        { dibits: b3, offsetSymbols: 620 },
      ],
      sampleRateHz: 48_000,
      cfoHz: -750,
      snrDb: 18,
    });

    const phy = new DmrPhyScanner(mod.sampleRateHz);
    const tracker = new DmrSessionTracker();
    const bursts = phy.processBasebandIq(mod.iq, mod.iq.length / 2, 439_000_000);
    const packets = bursts
      .map((b) => tracker.processBurst(b))
      .filter((p): p is NonNullable<typeof p> => p !== null);

    expect(packets).toHaveLength(3);
    expect(packets[0].summary).toContain('CC5');
    expect(packets[0].summary).toContain('2345473 → TG 91');
    expect(packets[1].summary).toContain('CC2');
    expect(packets[1].summary).toContain('Radio Check');
    expect(packets[1].crcValid).toBe(true);
    expect(packets[2].summary).toContain('Short Data (SMS)');
    expect(packets[2].crcValid).toBe(true);
  });

  it('decodes Embedded Link Control (Bursts B–E) with column parity and mod-31 checksum', () => {
    // Build a 128-bit Embedded LC grid for Private Call 107082 -> 112309 (03 00 00 01 B6 B5 01 A2 4A)
    const lcBytes = new Uint8Array([0x03, 0x00, 0x00, 0x01, 0xb6, 0xb5, 0x01, 0xa2, 0x4a]);
    const lcBits: number[] = [];
    for (const b of lcBytes) {
      for (let k = 7; k >= 0; k--) lcBits.push((b >>> k) & 1);
    }
    const cs = lcBytes.reduce((a, b) => a + b, 0) % 31; // 15

    // Populate 8x16 grid (rows 0..6 info+checksum, row 7 column even parity)
    const grid = new Uint8Array(128);
    let pos = 0;
    for (let r = 0; r < 7; r++) {
      const nInfo = r < 2 ? 11 : 10;
      for (let c = 0; c < nInfo; c++) grid[r * 16 + c] = lcBits[pos++];
      if (r >= 2) grid[r * 16 + 10] = (cs >>> (6 - r)) & 1;
    }
    for (let c = 0; c < 16; c++) {
      let p = 0;
      for (let r = 0; r < 7; r++) p ^= grid[r * 16 + c];
      grid[7 * 16 + c] = p;
    }
    // Column-wise transmit order
    const tx128 = new Uint8Array(128);
    for (let i = 0; i < 128; i++) tx128[i] = grid[(i & 7) * 16 + (i >>> 3)];

    const res = decodeEmbeddedLc128(tx128);
    expect(res.parityErrors).toBe(0);
    expect(res.checksumOk).toBe(true);
    expect(res.lc.callKind).toBe('private');
    expect(res.lc.srcId).toBe(107082);
    expect(res.lc.dstId).toBe(112309);
  });
});
