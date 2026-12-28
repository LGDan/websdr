import { describe, expect, it } from 'vitest';
import { findNearestRfiMarker, getVisibleRfiMarkers } from '../src/data/rfiMarkers';
import { Ambe3600x2450Decoder } from '../src/decoders/dmr/ambe3600x2450';
import {
  encodeMonoPcmWav,
  formatDmrClipFilename,
  type DmrVoiceClip,
} from '../src/decoders/dmr/dmrAudioRecorder';
import {
  contactsToBookLabels,
  deleteDmrContact,
  loadDmrBookFromStorage,
  loadDmrContactsFromStorage,
  lookupAmateurDmrCountry,
  makeDmrBookKey,
  parseDmrContactsImport,
  resolveDmrLabel,
  saveDmrBookToStorage,
  saveDmrContactsToStorage,
  serializeDmrContactsJson,
  upsertDmrContact,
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
  parseDmrTier3MbcAbsFreq,
  parseDmrTier3SysCode,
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
    // Verified ETSI TS 102 361-1 Annex B.3.1 over-the-air codewords
    expect(encodeGolay20_8(0x09)).toBe(0x0952d); // CC 0, DT 9 (Idle)
    expect(encodeGolay20_8(0x03)).toBe(0x031d5); // CC 0, DT 3 (CSBK)
    const cw02 = encodeGolay20_8(0x02);
    expect(encodeQr16_7(0x01)).toBe(0x0273);
    expect(encodeQr16_7(0x02)).toBe(0x04e5);
    expect(encodeQr16_7(0x03)).toBe(0x0696);

    // Flip 3 bits in Golay(20,8)
    const noisyGolay = cw02 ^ (1 << 0) ^ (1 << 7) ^ (1 << 16);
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

  it('decodes ETSI TS 102 361-4 DMR Tier III C_ALOHA, C_BCAST, TV_GRANT, P_CLEAR, and MBC Absolute Frequency Grants', () => {
    // 1. Verify SysCode decoding across all 4 network models (Tiny, Small, Large, Huge)
    const sTiny = parseDmrTier3SysCode((0 << 14) | (15 << 5) | (3 << 2) | 1);
    expect(sTiny.model).toBe('Tiny');
    expect(sTiny.siteLabel).toBe('T15-3');

    const sSmall = parseDmrTier3SysCode((1 << 14) | (12 << 7) | (7 << 2) | 3);
    expect(sSmall.model).toBe('Small');
    expect(sSmall.siteLabel).toBe('S12-7');
    expect(sSmall.par).toBe('Cat A+B');

    const sLarge = parseDmrTier3SysCode((2 << 14) | (5 << 10) | (42 << 2) | 2);
    expect(sLarge.model).toBe('Large');
    expect(sLarge.siteLabel).toBe('L5-42');

    const sHuge = parseDmrTier3SysCode((3 << 14) | (2 << 12) | (310 << 2) | 3);
    expect(sHuge.model).toBe('Huge');
    expect(sHuge.siteLabel).toBe('H2-310');

    // 2. Build synthetic Tier III TSCC CSBKs: C_ALOHA, TV_GRANT, MBC Absolute Freq PV_GRANT, and P_CLEAR
    const makeCsbk = (payload10: number[], mask = 0xa5a5) => {
      const buf = new Uint8Array(12);
      buf.set(payload10, 0);
      const crc = computeDmrCrcCcitt(buf, 10, mask);
      buf[10] = (crc >>> 8) & 0xff;
      buf[11] = crc & 0xff;
      return buf;
    };

    // C_ALOHA (0x19) for synthetic site L5-42 (0x94AA)
    const sys16 = sLarge.raw16;
    const alohaBytes = makeCsbk([
      0x99, 0x00, 0x05, 0x80, 0xf8,
      (sys16 >>> 8) & 0xff, sys16 & 0xff,
      0x00, 0x00, 0x00,
    ]);

    // TV_GRANT (0x31): LPCN=120 (0x078), TS2 (bit3=1), Emergency=1 (bit1=1), TG=4201 (0x001069), Src=123456 (0x01E240)
    const tvGrantBytes = makeCsbk([
      0xb1, 0x00,
      0x07, 0x8a, // LPCN 0x078, slot=TS2(1<<3), emerg=1(1<<1)
      0x00, 0x10, 0x69,
      0x01, 0xe2, 0x40,
    ]);

    // MBC Header (dt=4, mask=0xAAAA) PV_GRANT (0x30) with LPCN=4095 (0xFFF, TS1) + MBC Continuation (dt=5) CG_AP for 452.125 MHz / 462.125 MHz
    const mbcHdrBytes = makeCsbk(
      [
        0x30, 0x00,
        0xff, 0xf0, // LPCN 4095, TS1
        0x03, 0x0d, 0x40, // Dst 200000
        0x01, 0x86, 0xa0, // Src 100000
      ],
      0xaaaa,
    );

    // Pack MBC Continuation bits: bit0=LB(1), bit1=0, bits2..5=CC(3), bits6..17=LPCN(210),
    // bits18..27=TX_Int(452), bits28..40=TX_Step(1000 -> 125 kHz), bits41..50=RX_Int(462), bits51..63=RX_Step(1000)
    const mbcContBytes = new Uint8Array(12);
    const writeBits = (buf: Uint8Array, start: number, len: number, val: number) => {
      for (let i = 0; i < len; i++) {
        const bit = (val >>> (len - 1 - i)) & 1;
        const pos = start + i;
        if (bit) buf[pos >>> 3] |= 1 << (7 - (pos & 7));
      }
    };
    writeBits(mbcContBytes, 0, 1, 1); // LB = 1
    writeBits(mbcContBytes, 2, 4, 3); // CC = 3
    writeBits(mbcContBytes, 6, 12, 210); // LPCN = 210
    writeBits(mbcContBytes, 18, 10, 452); // TX 452 MHz
    writeBits(mbcContBytes, 28, 13, 1000); // +125 kHz = 452.125 MHz
    writeBits(mbcContBytes, 41, 10, 462); // RX 462 MHz
    writeBits(mbcContBytes, 51, 13, 1000); // +125 kHz = 462.125 MHz

    const absParsed = parseDmrTier3MbcAbsFreq(mbcContBytes);
    expect(absParsed.lpcn).toBe(210);
    expect(absParsed.txFreqHz).toBe(452_125_000);
    expect(absParsed.rxFreqHz).toBe(462_125_000);

    // P_CLEAR (0x2E) releasing LPCN=120
    const clearBytes = makeCsbk([
      0xae, 0x00,
      0x07, 0x80,
      0x00, 0x10, 0x69,
      0x01, 0xe2, 0x40,
    ]);

    const feedDataBurst = (tracker: DmrSessionTracker, dt: number, bytes12: Uint8Array, tsMs: number) => {
      const dibits = buildDmrDataBurstDibits({
        syncHex: 'DFF57D75DF5D',
        colorCode: 3,
        dataType: dt,
        infoBytes12: bytes12,
      });
      return tracker.processBurst({
        timestampMs: tsMs,
        freqHz: 451_000_000,
        cfoHz: 0,
        snrDb: 22,
        corr: 0.99,
        syncKind: 'bs_data',
        voiceBurstIndex: -1,
        fixedSlot: 1,
        dibits,
        cachDibits: null,
      });
    };

    const tracker = new DmrSessionTracker();
    const pAloha1 = feedDataBurst(tracker, 3, alohaBytes, 1000);
    const pAloha2 = feedDataBurst(tracker, 3, alohaBytes, 1060); // throttled duplicate!
    const pTv = feedDataBurst(tracker, 3, tvGrantBytes, 1200);
    const pMbcH = feedDataBurst(tracker, 4, mbcHdrBytes, 1400);
    const pMbcC = feedDataBurst(tracker, 5, mbcContBytes, 1460);
    const pClear = feedDataBurst(tracker, 3, clearBytes, 2000);

    expect(pAloha1?.summary).toContain('L5-42');
    expect(pAloha2).toBeNull();
    expect(pTv?.summary).toContain('TV_GRANT');
    expect(pTv?.summary).toContain('TG 4201');
    expect(pTv?.summary).toContain('LCN 120');
    expect(pTv?.summary).toContain('EMERGENCY');
    expect(pMbcH).toBeNull();
    expect(pMbcC?.summary).toContain('PV_GRANT');
    expect(pMbcC?.summary).toContain('452.12500 MHz');
    expect(pClear?.summary).toContain('P_CLEAR');

    const st = tracker.getLiveState();
    expect(st.tier3?.detected).toBe(true);
    expect(st.tier3?.siteLabel).toBe('L5-42');
    expect(st.tier3?.alohaCount).toBe(2);
    expect(st.tier3?.grantCount).toBe(2);
    expect(st.tier3?.activeGrants.length).toBe(2);
    const mbcGrant = st.tier3?.activeGrants.find((g) => g.lpcn === 210);
    expect(mbcGrant?.txFreqHz).toBe(452_125_000);
    expect(mbcGrant?.cleared).toBe(false);
    const clearedGrant = st.tier3?.activeGrants.find((g) => g.lpcn === 120);
    expect(clearedGrant?.cleared).toBe(true);
  });

  it('migrates legacy v1 DMR book labels into v2 contacts and imports/exports JSON & RadioID CSV', () => {
    const mem = new Map<string, string>();
    const storage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => {
        mem.set(k, v);
      },
    };

    // Seed legacy v1 label store and verify automatic v2 migration
    saveDmrBookToStorage({ 'radio:500001': 'Legacy Unit', 'tg:9001': 'Ops Dispatch' }, storage);
    let contacts = loadDmrContactsFromStorage(storage);
    expect(contacts.length).toBe(2);
    expect(contacts.find((c) => c.key === 'radio:500001')?.alias).toBe('Legacy Unit');
    expect(contacts.find((c) => c.key === 'tg:9001')?.color).toBe('violet');

    // Upsert with colour & notes, persist, reload, and verify v1 label map sync
    contacts = upsertDmrContact(contacts, {
      kind: 'radio',
      id: 500001,
      alias: 'Unit Alpha',
      color: 'emerald',
      notes: 'Primary mobile',
    });
    saveDmrContactsToStorage(contacts, storage);
    const reloaded = loadDmrContactsFromStorage(storage);
    const alpha = reloaded.find((c) => c.key === 'radio:500001');
    expect(alpha?.alias).toBe('Unit Alpha');
    expect(alpha?.color).toBe('emerald');
    expect(alpha?.notes).toBe('Primary mobile');
    expect(contactsToBookLabels(reloaded)['radio:500001']).toBe('Unit Alpha');

    // JSON round-trip export & import
    const exportedJson = serializeDmrContactsJson(reloaded);
    const parsedJson = parseDmrContactsImport(exportedJson);
    expect(parsedJson.ok).toBe(true);
    if (parsedJson.ok) {
      expect(parsedJson.contacts.length).toBe(2);
      expect(parsedJson.contacts.some((c) => c.alias === 'Unit Alpha')).toBe(true);
    }

    // RadioID-style CSV and typed kind,id,alias,color,notes CSV import
    const csvSample = [
      'RADIO_ID,CALLSIGN,FIRST_NAME,CITY,COUNTRY',
      '2359901,M0TST,Alex,Testville,UK',
      'tg,9100,Regional Net,amber,Primary wide-area TG',
    ].join('\n');
    const parsedCsv = parseDmrContactsImport(csvSample);
    expect(parsedCsv.ok).toBe(true);
    if (parsedCsv.ok) {
      expect(parsedCsv.contacts.length).toBe(2);
      expect(parsedCsv.contacts[0]?.id).toBe(2359901);
      expect(parsedCsv.contacts[0]?.alias).toBe('M0TST Alex');
      expect(parsedCsv.contacts[1]?.kind).toBe('tg');
      expect(parsedCsv.contacts[1]?.id).toBe(9100);
      expect(parsedCsv.contacts[1]?.color).toBe('amber');
    }

    // Delete contact
    const afterDel = deleteDmrContact(reloaded, 'tg:9001');
    expect(afterDel.length).toBe(1);
    expect(afterDel.some((c) => c.key === 'tg:9001')).toBe(false);
  });

  it('decodes ETSI TS 102 361-1 CACH TACT timeslots (TS1/TS2) with 1-bit Hamming(7,4) correction', () => {
    // Helper to build a 12-dibit (24-bit) CACH with valid ETSI Table 7.2 TACT interleaving
    const makeCach = (at: number, tc: number, ls1: number, ls0: number, flipBit?: number) => {
      const bits = new Uint8Array(24);
      const h2 = at ^ tc ^ ls1;
      const h1 = tc ^ ls1 ^ ls0;
      const h0 = at ^ tc ^ ls0;
      bits[0] = at;
      bits[4] = tc;
      bits[8] = ls1;
      bits[12] = ls0;
      bits[14] = h2;
      bits[18] = h1;
      bits[22] = h0;
      if (flipBit !== undefined) bits[flipBit] ^= 1;
      const dibits = new Uint8Array(12);
      for (let i = 0; i < 12; i++) dibits[i] = (bits[i * 2] << 1) | bits[i * 2 + 1];
      return dibits;
    };

    const dummyVoice = new Uint8Array(132);
    const tracker = new DmrSessionTracker();
    const mkBurst = (cachDibits: Uint8Array) => ({
      timestampMs: 1000,
      freqHz: 439_000_000,
      cfoHz: 0,
      snrDb: 20,
      corr: 0.99,
      syncKind: 'bs_voice' as const,
      voiceBurstIndex: 0,
      fixedSlot: null,
      dibits: dummyVoice,
      cachDibits,
    });

    expect(tracker.processBurstWithVoice(mkBurst(makeCach(1, 0, 0, 1)), 'off').timeslot).toBe(1);
    expect(tracker.processBurstWithVoice(mkBurst(makeCach(0, 1, 1, 1)), 'off').timeslot).toBe(2);
    // Flip bit 4 (TC itself) -> Hamming(7,4) syndrome 0b111 corrects TC back to 1 (TS2)!
    expect(tracker.processBurstWithVoice(mkBurst(makeCach(0, 1, 1, 1, 4)), 'off').timeslot).toBe(2);
    // Flip bit 4 on TS1 -> corrects TC back to 0 (TS1)!
    expect(tracker.processBurstWithVoice(mkBurst(makeCach(1, 0, 1, 0, 4)), 'off').timeslot).toBe(1);
  });

  it('decodes two simultaneous DMR frequencies into isolated per-channel trackers with zero cross-talk', () => {
    const hdrA = new Uint8Array([
      0x00, 0x00, 0x00, // Group Voice Clear
      0x00, 0x03, 0xe8, // TG 1000
      0x01, 0x86, 0xa1, // Radio 100001
      0x00, 0x00, 0x00,
    ]);
    const hdrB = new Uint8Array([
      0x00, 0x00, 0x00, // Group Voice Clear
      0x00, 0x07, 0xd0, // TG 2000
      0x03, 0x0d, 0x42, // Radio 200002
      0x00, 0x00, 0x00,
    ]);

    const modA = modulateDmrBurstsIq({
      bursts: [
        {
          dibits: buildDmrDataBurstDibits({
            syncHex: 'DFF57D75DF5D',
            colorCode: 1,
            dataType: 1,
            infoBytes12: hdrA,
          }),
          offsetSymbols: 20,
        },
      ],
      sampleRateHz: 48_000,
    });
    const modB = modulateDmrBurstsIq({
      bursts: [
        {
          dibits: buildDmrDataBurstDibits({
            syncHex: 'DFF57D75DF5D',
            colorCode: 2,
            dataType: 1,
            infoBytes12: hdrB,
          }),
          offsetSymbols: 20,
        },
      ],
      sampleRateHz: 48_000,
    });

    const phyA = new DmrPhyScanner(48_000);
    const phyB = new DmrPhyScanner(48_000);
    const burstsA = phyA.processBasebandIq(modA.iq, modA.iq.length / 2, 140_212_500);
    const burstsB = phyB.processBasebandIq(modB.iq, modB.iq.length / 2, 140_237_500);
    for (const b of burstsA) b.channelKey = 'f:140212500';
    for (const b of burstsB) b.channelKey = 'f:140237500';

    const trackers = new Map<string, DmrSessionTracker>();
    const route = (b: (typeof burstsA)[number]) => {
      const k = b.channelKey ?? 'cc';
      let tr = trackers.get(k);
      if (!tr) {
        tr = new DmrSessionTracker();
        trackers.set(k, tr);
      }
      return tr.processBurstWithVoice(b, 'off');
    };

    const resA = burstsA.map(route).find((r) => r.packet !== null);
    const resB = burstsB.map(route).find((r) => r.packet !== null);

    expect(resA?.packet?.summary).toContain('100001');
    expect(resA?.packet?.summary).toContain('TG 1000');
    expect(resB?.packet?.summary).toContain('200002');
    expect(resB?.packet?.summary).toContain('TG 2000');
    expect(trackers.get('f:140212500')?.getLiveState().seenRadios.map((r) => r.id)).toEqual([100001]);
    expect(trackers.get('f:140237500')?.getLiveState().seenRadios.map((r) => r.id)).toEqual([200002]);
  });

  it('tracks multiple simultaneous Tier III TSCC sites in isolated trackers with distinct SysCodes and grants', () => {
    const makeCsbk = (payload10: number[], mask = 0xa5a5) => {
      const buf = new Uint8Array(12);
      buf.set(payload10, 0);
      const crc = computeDmrCrcCcitt(buf, 10, mask);
      buf[10] = (crc >>> 8) & 0xff;
      buf[11] = crc & 0xff;
      return buf;
    };

    const sysA = parseDmrTier3SysCode((1 << 14) | (10 << 7) | (1 << 2) | 3); // S10-1
    const sysB = parseDmrTier3SysCode((2 << 14) | (4 << 10) | (22 << 2) | 2); // L4-22

    const alohaA = makeCsbk([
      0x99, 0x00, 0x05, 0x80, 0xf8,
      (sysA.raw16 >>> 8) & 0xff, sysA.raw16 & 0xff,
      0x00, 0x00, 0x00,
    ]);
    const grantA = makeCsbk([
      0xb1, 0x00,
      0x06, 0x40, // LPCN 100, TS1
      0x00, 0x0b, 0xb8, // TG 3000
      0x01, 0x86, 0xa5, // Src 100005
    ]);

    const alohaB = makeCsbk([
      0x99, 0x00, 0x05, 0x80, 0xf8,
      (sysB.raw16 >>> 8) & 0xff, sysB.raw16 & 0xff,
      0x00, 0x00, 0x00,
    ]);
    const grantB = makeCsbk([
      0xb1, 0x00,
      0x0c, 0x88, // LPCN 200, TS2
      0x00, 0x13, 0x88, // TG 5000
      0x03, 0x0d, 0x49, // Src 200009
    ]);

    const feedCsbk = (
      tracker: DmrSessionTracker,
      bytes12: Uint8Array,
      freqHz: number,
      channelKey: string,
      colorCode: number,
      tsMs: number,
    ) => {
      const dibits = buildDmrDataBurstDibits({
        syncHex: 'DFF57D75DF5D',
        colorCode,
        dataType: 3,
        infoBytes12: bytes12,
      });
      return tracker.processBurst({
        timestampMs: tsMs,
        freqHz,
        channelKey,
        cfoHz: 0,
        snrDb: 21,
        corr: 0.99,
        syncKind: 'bs_data',
        voiceBurstIndex: -1,
        fixedSlot: 1,
        dibits,
        cachDibits: null,
      });
    };

    const trackerA = new DmrSessionTracker();
    const trackerB = new DmrSessionTracker();

    feedCsbk(trackerA, alohaA, 451_000_000, 'cc', 1, 1000);
    feedCsbk(trackerA, grantA, 451_000_000, 'cc', 1, 1100);

    feedCsbk(trackerB, alohaB, 451_400_000, 'tscc:451400000', 4, 1020);
    feedCsbk(trackerB, grantB, 451_400_000, 'tscc:451400000', 4, 1120);

    const stateA = trackerA.getLiveState().tier3;
    const stateB = trackerB.getLiveState().tier3;

    expect(stateA?.siteLabel).toBe('S10-1');
    expect(stateA?.ccFreqHz).toBe(451_000_000);
    expect(stateA?.activeGrants.length).toBe(1);
    expect(stateA?.activeGrants[0].lpcn).toBe(100);
    expect(stateA?.activeGrants[0].dstId).toBe(3000);

    expect(stateB?.siteLabel).toBe('L4-22');
    expect(stateB?.ccFreqHz).toBe(451_400_000);
    expect(stateB?.activeGrants.length).toBe(1);
    expect(stateB?.activeGrants[0].lpcn).toBe(200);
    expect(stateB?.activeGrants[0].dstId).toBe(5000);

    // Suppressing control packet logging still tracks site & grants without emitting console packets
    const silentTracker = new DmrSessionTracker();
    const dibitsAloha = buildDmrDataBurstDibits({
      syncHex: 'DFF57D75DF5D',
      colorCode: 1,
      dataType: 3,
      infoBytes12: alohaA,
    });
    const dibitsGrant = buildDmrDataBurstDibits({
      syncHex: 'DFF57D75DF5D',
      colorCode: 1,
      dataType: 3,
      infoBytes12: grantA,
    });
    const rAloha = silentTracker.processBurstWithVoice(
      {
        timestampMs: 2000,
        freqHz: 451_000_000,
        channelKey: 'cc',
        cfoHz: 0,
        snrDb: 21,
        corr: 0.99,
        syncKind: 'bs_data',
        voiceBurstIndex: -1,
        fixedSlot: 1,
        dibits: dibitsAloha,
        cachDibits: null,
      },
      'off',
      48_000,
      false,
    );
    const rGrant = silentTracker.processBurstWithVoice(
      {
        timestampMs: 2100,
        freqHz: 451_000_000,
        channelKey: 'cc',
        cfoHz: 0,
        snrDb: 21,
        corr: 0.99,
        syncKind: 'bs_data',
        voiceBurstIndex: -1,
        fixedSlot: 1,
        dibits: dibitsGrant,
        cachDibits: null,
      },
      'off',
      48_000,
      false,
    );
    expect(rAloha.packet).toBeNull();
    expect(rGrant.packet).toBeNull();
    expect(silentTracker.getLiveState().tier3?.siteLabel).toBe('S10-1');
    expect(silentTracker.getLiveState().tier3?.activeGrants.length).toBe(1);

    // Traffic channel receiving P_CLEAR alone must NOT be misclassified as a Tier III TSCC site
    const trafficOnlyTracker = new DmrSessionTracker();
    const clearBytes = makeCsbk([
      0xae, 0x00,
      0x06, 0x40, // LPCN 100
      0x00, 0x0b, 0xb8, // TG 3000
      0x01, 0x86, 0xa5, // Src 100005
    ]);
    const dibitsClear = buildDmrDataBurstDibits({
      syncHex: 'DFF57D75DF5D',
      colorCode: 1,
      dataType: 3,
      infoBytes12: clearBytes,
    });
    trafficOnlyTracker.processBurstWithVoice(
      {
        timestampMs: Date.now(),
        freqHz: 451_250_000,
        channelKey: 'f:451250000',
        cfoHz: 0,
        snrDb: 20,
        corr: 0.99,
        syncKind: 'bs_data',
        voiceBurstIndex: -1,
        fixedSlot: 1,
        dibits: dibitsClear,
        cachDibits: null,
      },
      'off',
      48_000,
      false,
    );
    expect(trafficOnlyTracker.getLiveState().tier3).toBeNull();

    // Stale voice slot (>1.8s old without Terminator) must expire to active=false
    const staleSlotTracker = new DmrSessionTracker();
    const voiceHdr = new Uint8Array([
      0x00, 0x00, 0x00,
      0x00, 0x03, 0xe8,
      0x01, 0x86, 0xa1,
      0x00, 0x00, 0x00,
    ]);
    const dibitsVoiceHdr = buildDmrDataBurstDibits({
      syncHex: 'DFF57D75DF5D',
      colorCode: 1,
      dataType: 1,
      infoBytes12: voiceHdr,
    });
    staleSlotTracker.processBurstWithVoice(
      {
        timestampMs: Date.now() - 5_000,
        freqHz: 451_250_000,
        channelKey: 'cc',
        cfoHz: 0,
        snrDb: 20,
        corr: 0.99,
        syncKind: 'bs_data',
        voiceBurstIndex: -1,
        fixedSlot: 2,
        dibits: dibitsVoiceHdr,
        cachDibits: null,
      },
      'off',
    );
    expect(staleSlotTracker.getLiveState().slot2?.active).toBe(false);
  });

  it('auto-detects Motorola Capacity Max / RAS Tier III sites on 0-error BPTC frames with keyed CSBK CRCs', () => {
    const sysRas = parseDmrTier3SysCode((2 << 14) | (3 << 10) | (9 << 2) | 3); // Synthetic L3-9
    // Construct a 0-error BPTC Motorola Capacity Max C_ALOHA (FID 0x10) + ETSI C_ALOHA (FID 0x00) + TV_GRANT with keyed (non-ETSI) CRC bytes
    const rasMotoAloha = new Uint8Array([
      0x99, 0x10, 0x09, 0x00, 0xf6,
      (sysRas.raw16 >>> 8) & 0xff, sysRas.raw16 & 0xff,
      0x00, 0x00, 0x00,
      0xde, 0xad, // Keyed RAS checksum (fails standard ETSI CRC-16)
    ]);
    const rasEtsiAloha = new Uint8Array([
      0x99, 0x00, 0x09, 0x00, 0xf6,
      (sysRas.raw16 >>> 8) & 0xff, sysRas.raw16 & 0xff,
      0x00, 0x00, 0x00,
      0xbe, 0xef,
    ]);
    const rasGrant = new Uint8Array([
      0xb1, 0x00,
      0x14, 0x50, // LPCN 325, TS1
      0x00, 0x0f, 0xa0, // TG 4000
      0x01, 0x86, 0xaa, // Src 100010
      0xca, 0xfe,
    ]);

    const feed = (tr: DmrSessionTracker, infoBytes12: Uint8Array, slot: 1 | 2, ts: number) => {
      const dibits = buildDmrDataBurstDibits({
        syncHex: 'DFF57D75DF5D',
        colorCode: 7,
        dataType: 3,
        infoBytes12,
      });
      return tr.processBurstWithVoice(
        {
          timestampMs: ts,
          freqHz: 452_000_000,
          channelKey: 'cc',
          cfoHz: 0,
          snrDb: 22,
          corr: 0.996,
          syncKind: 'bs_data',
          voiceBurstIndex: -1,
          fixedSlot: slot,
          dibits,
          cachDibits: null,
        },
        'off',
      );
    };

    const tr = new DmrSessionTracker();
    const r1 = feed(tr, rasMotoAloha, 2, 1000);
    const r2 = feed(tr, rasEtsiAloha, 1, 1060);
    const r3 = feed(tr, rasGrant, 1, 1120);

    expect(r1.packet?.details.CRC).toBe('RAS (BPTC OK)');
    expect(r2.packet?.summary).toContain('L3-9');
    expect(r3.packet?.summary).toContain('TV_GRANT');
    expect(r3.packet?.details.CRC).toBe('RAS (BPTC OK)');

    const t3 = tr.getLiveState().tier3;
    expect(t3?.detected).toBe(true);
    expect(t3?.siteLabel).toBe('L3-9');
    expect(t3?.rasDetected).toBe(true);
    expect(t3?.capacityMax).toBe(true);
    expect(t3?.activeGrants.length).toBe(1);
    expect(t3?.activeGrants[0].lpcn).toBe(325);
    expect(t3?.activeGrants[0].dstId).toBe(4000);
  });
});
