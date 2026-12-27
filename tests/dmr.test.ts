import { describe, expect, it } from 'vitest';
import { findNearestRfiMarker, getVisibleRfiMarkers } from '../src/data/rfiMarkers';
import { Ambe3600x2450Decoder } from '../src/decoders/dmr/ambe3600x2450';
import {
  encodeMonoPcmWav,
  formatDmrClipFilename,
  type DmrVoiceClip,
} from '../src/decoders/dmr/dmrAudioRecorder';
import {
  loadDmrBookFromStorage,
  lookupAmateurDmrCountry,
  makeDmrBookKey,
  resolveDmrLabel,
  saveDmrBookToStorage,
} from '../src/decoders/dmr/dmrBook';
import {
  buildDmrDataBurstDibits,
  computeDmrCrcCcitt,
  decodeBptc196_96,
  decodeEmbeddedLc128,
  decodeFlco8Gps,
  decodeGolay20_8,
  decodeQr16_7,
  decodeTalkerAliasBytes,
  DmrSessionTracker,
  encodeBptc196_96,
  encodeGolay20_8,
  encodeQr16_7,
  extractSmsOrLrrpFromDataPayload,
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

  it('decodes Talker Alias (8-bit/UTF-8), FLCO 8 GPS, and Rate 1/2 SMS & LRRP GPS payloads', () => {
    // 1. Talker Alias (format 2 = UTF-8)
    const aliasBytes = new TextEncoder().encode('M0ABC Dan');
    expect(decodeTalkerAliasBytes(2, aliasBytes.length, 0, aliasBytes)).toBe('M0ABC Dan');

    // 2. FLCO 8 GPS: lat = +51.5000 deg, lon = -0.1250 deg
    const rawLat = Math.round((51.5 * 16_777_216) / 180) & 0xffffff;
    const rawLon = Math.round((-0.125 * 33_554_432) / 360) & 0x1ffffff;
    const gpsBytes = new Uint8Array([
      8, // FLCO = 8
      0,
      ((1 & 0x07) << 1) | ((rawLon >>> 24) & 1), // accuracy < 20 m + lon sign bit
      (rawLon >>> 16) & 0xff,
      (rawLon >>> 8) & 0xff,
      rawLon & 0xff,
      (rawLat >>> 16) & 0xff,
      (rawLat >>> 8) & 0xff,
      rawLat & 0xff,
    ]);
    const gps = decodeFlco8Gps(gpsBytes);
    expect(gps).not.toBeNull();
    expect(gps!.lat).toBeCloseTo(51.5, 3);
    expect(gps!.lon).toBeCloseTo(-0.125, 3);
    expect(gps!.accuracyLabel).toBe('< 20 m');

    // 3. Motorola UTF-16LE TMS SMS payload
    const text = 'Meet at Gate 4';
    const utf16 = new Uint8Array(text.length * 2 + 4);
    utf16[0] = 0x00;
    utf16[1] = 0x0a;
    for (let i = 0; i < text.length; i++) {
      utf16[4 + i * 2] = text.charCodeAt(i);
      utf16[4 + i * 2 + 1] = 0x00;
    }
    const smsRes = extractSmsOrLrrpFromDataPayload(utf16);
    expect(smsRes.smsText).toBe('Meet at Gate 4');

    // 4. Rate 1/2 multi-block SMS reassembly through DmrSessionTracker
    const smsHdr = new Uint8Array([
      0x82, 0xa0, 0x00, 0x00, 0x5b, 0x23, 0xca, 0x01, 0x02, 0x00, 0x00, 0x00,
    ]);
    const crc = computeDmrCrcCcitt(smsHdr, 10, 0xcccc);
    smsHdr[10] = (crc >>> 8) & 0xff;
    smsHdr[11] = crc & 0xff;
    const msg = new TextEncoder().encode('Hello DMR SMS!');
    const blk1 = new Uint8Array(12);
    const blk2 = new Uint8Array(12);
    blk1.set(msg.subarray(0, 12), 0);
    blk2.set(msg.subarray(12), 0);

    const mod = modulateDmrBurstsIq({
      bursts: [
        {
          dibits: buildDmrDataBurstDibits({
            syncHex: 'DFF57D75DF5D',
            colorCode: 1,
            dataType: 6,
            infoBytes12: smsHdr,
          }),
          offsetSymbols: 20,
        },
        {
          dibits: buildDmrDataBurstDibits({
            syncHex: 'DFF57D75DF5D',
            colorCode: 1,
            dataType: 7,
            infoBytes12: blk1,
          }),
          offsetSymbols: 320,
        },
        {
          dibits: buildDmrDataBurstDibits({
            syncHex: 'DFF57D75DF5D',
            colorCode: 1,
            dataType: 7,
            infoBytes12: blk2,
          }),
          offsetSymbols: 620,
        },
      ],
      sampleRateHz: 48_000,
    });

    const phy = new DmrPhyScanner(48_000);
    const tracker = new DmrSessionTracker();
    const bursts = phy.processBasebandIq(mod.iq, mod.iq.length / 2, 439_000_000);
    const packets = bursts
      .map((b) => tracker.processBurst(b))
      .filter((p): p is NonNullable<typeof p> => p !== null);

    expect(packets.some((p) => p.summary.includes('Hello DMR SMS!'))).toBe(true);
    expect(tracker.getLiveState().recentMessages[0]?.text).toBe('Hello DMR SMS!');
  });

  it('synthesizes finite 48 kHz speech PCM from AMBE+2 voice bursts and persists Radio Book labels', () => {
    const ambe = new Ambe3600x2450Decoder();
    const burstDibits = new Uint8Array(132);
    const res = ambe.decodeDmrVoiceBurst(burstDibits, 48_000);
    expect(res.pcm.length).toBe(2880); // 60 ms @ 48 kHz
    for (let i = 0; i < res.pcm.length; i++) {
      expect(Number.isFinite(res.pcm[i])).toBe(true);
    }

    const mem = new Map<string, string>();
    const storage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => {
        mem.set(k, v);
      },
    };
    const book = { [makeDmrBookKey('radio', 107082)]: 'Site Ops 1' };
    saveDmrBookToStorage(book, storage);
    const loaded = loadDmrBookFromStorage(storage);
    expect(resolveDmrLabel('radio', 107082, loaded)).toBe('Site Ops 1');
    expect(resolveDmrLabel('tg', 91, loaded)).toBe('Worldwide');
    expect(lookupAmateurDmrCountry(2351234)).toBe('UK');
    expect(lookupAmateurDmrCountry(3105555)).toBe('US');
    expect(lookupAmateurDmrCountry(107082)).toBeNull();
  });

  it('encodes 16-bit mono PCM WAV clips and generates clean clip filenames', () => {
    const c1 = new Float32Array([0, 0.5, -0.5, 1.2, -1.5]);
    const c2 = new Float32Array([0.25, -0.25]);
    const wav = encodeMonoPcmWav([c1, c2], 48_000);
    expect(wav.byteLength).toBe(44 + 7 * 2);

    const dv = new DataView(wav);
    // Verify RIFF / WAVE / fmt / data header fields
    const riff = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
    const wave = String.fromCharCode(dv.getUint8(8), dv.getUint8(9), dv.getUint8(10), dv.getUint8(11));
    expect(riff).toBe('RIFF');
    expect(wave).toBe('WAVE');
    expect(dv.getUint16(22, true)).toBe(1); // mono
    expect(dv.getUint32(24, true)).toBe(48_000);
    expect(dv.getUint16(34, true)).toBe(16); // 16-bit PCM
    expect(dv.getUint32(40, true)).toBe(14);
    expect(dv.getInt16(44 + 6, true)).toBe(32767); // clamped +1.2
    expect(dv.getInt16(44 + 8, true)).toBe(-32767); // clamped -1.5

    const clip: DmrVoiceClip = {
      id: 'clip-1',
      timestampMs: Date.UTC(2026, 11, 14, 17, 48, 12),
      durationSec: 2.5,
      sampleRateHz: 48_000,
      timeslot: 1,
      colorCode: 0,
      freqHz: 148_593_750,
      srcId: 107082,
      dstId: 112309,
      dstIsGroup: false,
      talkerAlias: null,
      blobUrl: 'blob:test',
      sizeBytes: wav.byteLength,
    };
    const fname = formatDmrClipFilename(clip, 'Site Ops 1');
    expect(fname).toContain('dmr-TS1-CC0-Site_Ops_1-to-ID112309-');
    expect(fname.endsWith('.wav')).toBe(true);
  });

  it('captures all 6 Voice A..F bursts on a continuous BS repeater without dropping B..F', () => {
    // Build a continuous BS repeater stream: 1 second of steady carrier (raising noisePwr to carrier level!)
    // followed by a full 6-burst Voice Superframe (Voice A at offset 0, Voice B..F at +288..+1440 syms).
    const voiceA = new Uint8Array(132);
    const bsVoiceSyncHex = '755FD7DF75F7';
    for (let i = 0; i < 24; i++) {
      const hexPair = Number.parseInt(bsVoiceSyncHex.slice(i >> 1, (i >> 1) + 1), 16);
      // Extract 2 bits per dibit from 48-bit hex string
      const byteIdx = i >>> 2;
      const byteVal = Number.parseInt(bsVoiceSyncHex.slice(byteIdx * 2, byteIdx * 2 + 2), 16);
      const shift = 6 - (i & 3) * 2;
      voiceA[54 + i] = (byteVal >>> shift) & 3;
      void hexPair;
    }

    const voiceFollow = new Uint8Array(132);
    const mod = modulateDmrBurstsIq({
      bursts: [
        { dibits: voiceA, offsetSymbols: 4800 }, // 1.0 sec into continuous carrier!
        { dibits: voiceFollow, offsetSymbols: 4800 + 288 },
        { dibits: voiceFollow, offsetSymbols: 4800 + 576 },
        { dibits: voiceFollow, offsetSymbols: 4800 + 864 },
        { dibits: voiceFollow, offsetSymbols: 4800 + 1152 },
        { dibits: voiceFollow, offsetSymbols: 4800 + 1440 },
      ],
      sampleRateHz: 48_000,
    });

    // Make carrier continuous across the entire 1.0 s lead-in (simulating 24/7 BS repeater!)
    for (let n = 0; n < 48_000; n++) {
      mod.iq[n * 2] = 0.7;
      mod.iq[n * 2 + 1] = 0;
    }

    const phy = new DmrPhyScanner(48_000);
    const bursts = phy.processBasebandIq(mod.iq, mod.iq.length / 2, 446_000_000);
    const voiceIndices = bursts
      .filter((b) => b.voiceBurstIndex >= 0)
      .map((b) => b.voiceBurstIndex);
    expect(voiceIndices).toEqual([0, 1, 2, 3, 4, 5]);
  });
});
