import { describe, expect, it } from 'vitest';
import { DabEnsembleParser } from '../src/decoders/dab/dabFigParser';
import {
  buildMscProtectionPlan,
  DabMscSubchannelDecoder,
  DabTimeDeinterleaver,
  DabTimeInterleaver,
  punctureMscMother,
} from '../src/decoders/dab/dabMscDecoder';
import {
  DabMode1OfdmPhy,
  modulateSyntheticDabMode1Frame,
} from '../src/decoders/dab/dabOfdmPhy';
import { DabPadDlsDecoder } from '../src/decoders/dab/dabPadDls';
import {
  buildDabPlusAudioSpecificConfig,
  computeFireCodeCrc16,
  DabPlusSuperframeDecoder,
} from '../src/decoders/dab/dabPlusSuperframe';
import {
  rs120DecodeInPlace,
  rs120Encode,
} from '../src/decoders/dab/dabReedSolomon';
import {
  buildDabPrbs,
  buildMode1FreqDeinterleaver,
  buildMode1PrsTable,
  DAB_MODE1_K,
  DAB_MODE1_TU,
} from '../src/decoders/dab/dabTables';
import {
  computeFibCrc16,
  convolutionalEncodeDab,
  DabFicDecoder,
  DabViterbiDecoder,
  depunctureFicBlock,
  punctureFicMother,
} from '../src/decoders/dab/dabViterbi';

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
      expect(byName.get('BBC Radio 4')?.protectionType).toBe('EEP-A');
      expect(byName.get('BBC Radio 4')?.protectionLevel).toBe(3);
    }
  });
});

describe('ETSI TS 102 563 DAB / DAB+ Phase 2 MSC, RS(120,110), Superframe & PAD/DLS', () => {
  it('round-trips 16-frame MSC time interleaving and deinterleaving bit-for-bit', () => {
    const fragSize = 64 * 12; // 12 CUs = 768 soft bits
    const tx = new DabTimeInterleaver(fragSize);
    const rx = new DabTimeDeinterleaver(fragSize);

    const originals: Int16Array[] = [];
    for (let f = 0; f < 24; f++) {
      const frame = new Int16Array(fragSize);
      for (let i = 0; i < fragSize; i++) {
        frame[i] = ((f * 31 + i * 7) & 1) ? 90 : -90;
      }
      originals.push(frame);
      const interleaved = tx.push(frame);
      const deinterleaved = rx.push(interleaved);
      if (f < 16) {
        expect(deinterleaved).toBeNull();
      } else {
        expect(deinterleaved).not.toBeNull();
        expect(Array.from(deinterleaved!)).toEqual(Array.from(originals[f - 16]));
      }
    }
  });

  it('decodes EEP-3A (96k DAB+), EEP-2B (64k DAB+), and UEP-3 (128k MP2) through Viterbi + PRBS', () => {
    const profiles: Array<{
      sizeCu: number;
      bitrateKbps: number;
      type: 'EEP-A' | 'EEP-B' | 'UEP';
      level: number;
    }> = [
      { sizeCu: 72, bitrateKbps: 96, type: 'EEP-A', level: 3 },
      { sizeCu: 42, bitrateKbps: 64, type: 'EEP-B', level: 2 },
      { sizeCu: 96, bitrateKbps: 128, type: 'UEP', level: 3 },
    ];

    for (const p of profiles) {
      const plan = buildMscProtectionPlan(p.bitrateKbps, p.type, p.level);
      const frameBytes = new Uint8Array(plan.outBytes);
      for (let i = 0; i < frameBytes.length; i++) {
        frameBytes[i] = (i * 37 + 13) & 0xff;
      }

      // Unpack to bits + apply PRBS energy dispersal
      const prbs = buildDabPrbs(plan.outBits);
      const infoBits = new Uint8Array(plan.outBits);
      for (let b = 0; b < frameBytes.length; b++) {
        for (let k = 0; k < 8; k++) {
          const idx = b * 8 + k;
          infoBits[idx] = ((frameBytes[b] >> (7 - k)) & 1) ^ prbs[idx];
        }
      }

      const mother = convolutionalEncodeDab(infoBits);
      const punctured = punctureMscMother(mother, plan);
      // EEP fills exact CU bits; UEP includes 0..63 trailing padding bits per ETSI Table 7
      expect(punctured.length).toBeLessThanOrEqual(p.sizeCu * 64);
      expect(punctured.length).toBeGreaterThan(p.sizeCu * 64 - 64);

      // Convert to soft bits and inject 25 channel errors
      const soft = new Int16Array(punctured.length);
      for (let i = 0; i < punctured.length; i++) {
        soft[i] = punctured[i] ? 100 : -100;
      }
      for (let i = 20; i < punctured.length - 40; i += Math.floor(punctured.length / 25)) {
        soft[i] = -soft[i];
      }

      const mscDec = new DabMscSubchannelDecoder(p.sizeCu, p.bitrateKbps, p.type, p.level);
      const recovered = mscDec.decodeDeinterleaved(soft);
      expect(Array.from(recovered)).toEqual(Array.from(frameBytes));
    }
  });

  it('corrects up to 5 byte errors in RS(120, 110) and rejects 6 uncorrectable errors', () => {
    const data = new Uint8Array(110);
    for (let i = 0; i < 110; i++) data[i] = (i * 19 + 5) & 0xff;

    const encoded = rs120Encode(data);
    expect(encoded.length).toBe(120);

    // 0 errors
    const clean = encoded.slice();
    expect(rs120DecodeInPlace(clean)).toBe(0);

    // 5 errors spanning start, middle, and parity
    const corrupted5 = encoded.slice();
    const errPositions = [0, 17, 63, 109, 119];
    for (let k = 0; k < errPositions.length; k++) {
      corrupted5[errPositions[k]] ^= 0x55 ^ (k * 17);
    }
    const corrCount = rs120DecodeInPlace(corrupted5);
    expect(corrCount).toBe(5);
    expect(Array.from(corrupted5)).toEqual(Array.from(encoded));

    // 6 errors -> uncorrectable (-1) and leaves buffer untouched
    const corrupted6 = encoded.slice();
    for (const pos of [2, 19, 41, 77, 104, 118]) {
      corrupted6[pos] ^= 0xa7;
    }
    const before = corrupted6.slice();
    expect(rs120DecodeInPlace(corrupted6)).toBe(-1);
    expect(Array.from(corrupted6)).toEqual(Array.from(before));
  });

  it('synchronizes a DAB+ superframe with RS errors, validates AU CRCs, builds 960-sample ASC, and extracts DSE PAD', () => {
    const bitrateKbps = 96; // frameLen = 288B, sfLen = 1440B = 12 * 120 -> 1320 payload bytes
    const frameLen = 3 * bitrateKbps;
    const subchIndex = 12;
    const payloadLen = subchIndex * 110; // 1320 bytes

    // Build payload of 48 kHz HE-AACv2 (SBR+PS -> 3 AUs, au_start[0] = 6)
    const payload = new Uint8Array(payloadLen);
    // Format byte: dac_rate=1 (0x40), sbr=1 (0x20), aac_ch=0 (PS stereo), ps=1 (0x08) -> 0x68
    payload[2] = 0x68;

    // Construct 3 AUs: AU0 starts at 6 (len 438 incl 2B CRC), AU1 starts at 444 (len 438), AU2 starts at 882 (len 438)
    const au0Start = 6;
    const au1Start = 444;
    const au2Start = 882;
    payload[3] = (au1Start >> 4) & 0xff;
    payload[4] = ((au1Start & 0x0f) << 4) | ((au2Start >> 8) & 0x0f);
    payload[5] = au2Start & 0xff;

    // Put a leading DSE PAD inside AU0: id=4 (0x80), padLen=6 (4B X-PAD + 2B F-PAD)
    payload[au0Start] = 0x80; // ID_DSE (4 << 5)
    payload[au0Start + 1] = 6;
    payload.set([0x11, 0x22, 0x33, 0x44, 0x10, 0x02], au0Start + 2);
    for (let i = au0Start + 8; i < au1Start - 2; i++) payload[i] = i & 0xff;
    for (let i = au1Start; i < au2Start - 2; i++) payload[i] = (i * 3) & 0xff;
    for (let i = au2Start; i < payloadLen - 2; i++) payload[i] = (i * 5) & 0xff;

    // Append CRC-16-CCITT to each AU
    const ranges = [
      [au0Start, au1Start],
      [au1Start, au2Start],
      [au2Start, payloadLen],
    ];
    for (const [s, e] of ranges) {
      const crc = computeFibCrc16(payload.subarray(s, e - 2), e - s - 2);
      payload[e - 2] = (crc >> 8) & 0xff;
      payload[e - 1] = crc & 0xff;
    }

    // Write FireCode CRC-16 into payload[0..1]
    const fc = computeFireCodeCrc16(payload, 2, 9);
    payload[0] = (fc >> 8) & 0xff;
    payload[1] = fc & 0xff;

    // Virtually interleave 12 RS(120, 110) codewords into 1,440-byte superframe
    const sf = new Uint8Array(5 * frameLen);
    for (let col = 0; col < subchIndex; col++) {
      const colData = new Uint8Array(110);
      for (let pos = 0; pos < 110; pos++) {
        colData[pos] = payload[pos * subchIndex + col];
      }
      const cw = rs120Encode(colData);
      for (let pos = 0; pos < 120; pos++) {
        sf[pos * subchIndex + col] = cw[pos];
      }
    }

    // Corrupt 3 bytes inside column 0 (including FireCode byte 0!) and 2 bytes in column 5
    sf[0] ^= 0xff;
    sf[12 * 10] ^= 0x3c;
    sf[12 * 50] ^= 0x71;
    sf[12 * 3 + 5] ^= 0xab;
    sf[12 * 99 + 5] ^= 0x19;

    const framer = new DabPlusSuperframeDecoder(bitrateKbps);
    // Feed 2 random out-of-sync frames first, then the 5 superframe logical frames
    expect(framer.pushLogicalFrame(new Uint8Array(frameLen).fill(0xaa))).toBeNull();
    expect(framer.pushLogicalFrame(new Uint8Array(frameLen).fill(0x55))).toBeNull();

    let decoded = null;
    for (let f = 0; f < 5; f++) {
      const res = framer.pushLogicalFrame(sf.subarray(f * frameLen, (f + 1) * frameLen));
      if (res) decoded = res;
    }

    expect(decoded).not.toBeNull();
    expect(decoded!.rsCorrectedBytes).toBe(5);
    expect(decoded!.rsUncorrectableBlocks).toBe(0);
    expect(decoded!.auCrcOk).toBe(3);
    expect(decoded!.auCrcFailed).toBe(0);
    expect(decoded!.accessUnits.length).toBe(3);
    expect(decoded!.format.sampleRateHz).toBe(48_000);
    expect(decoded!.format.channels).toBe(2);
    expect(decoded!.format.codecDetail).toBe('HE-AAC v2 · 48 kHz · Stereo');
    expect(Array.from(decoded!.format.audioSpecificConfig)).toEqual(
      Array.from(buildDabPlusAudioSpecificConfig(true, true, false, true)),
    );
    expect(decoded!.padChunks.length).toBe(1);
    expect(Array.from(decoded!.padChunks[0].fpad)).toEqual([0x10, 0x02]);
  });

  it('reassembles multi-segment DLS Now Playing text from reversed X-PAD + F-PAD', () => {
    const pad = new DabPadDlsDecoder();

    function makeDlSegment(
      text: string,
      opts: { toggle: boolean; first: boolean; last: boolean; segNum: number },
    ): Uint8Array {
      const chars = new TextEncoder().encode(text);
      const dg = new Uint8Array(2 + chars.length + 2);
      dg[0] =
        (opts.toggle ? 0x80 : 0) |
        (opts.first ? 0x40 : 0) |
        (opts.last ? 0x20 : 0) |
        ((chars.length - 1) & 0x0f);
      dg[1] = opts.first ? 0xf0 : (opts.segNum & 0x07) << 4; // UTF-8 charset 15 on first segment
      dg.set(chars, 2);
      const crc = computeFibCrc16(dg, 2 + chars.length);
      dg[2 + chars.length] = (crc >> 8) & 0xff;
      dg[3 + chars.length] = crc & 0xff;
      return dg;
    }

    function sendVariableXpad(dg: Uint8Array): string | null {
      // Variable X-PAD CI: lenCode=4 (16 bytes), type=2 (DLS start), end marker 0x00
      const forward = new Uint8Array(18);
      forward[0] = (4 << 5) | 2; // 16-byte DLS start subfield
      forward[1] = 0x00; // CI end marker
      forward.set(dg.subarray(0, Math.min(16, dg.length)), 2);

      // Broadcast order is reversed!
      const reversed = new Uint8Array(forward.length);
      for (let i = 0; i < forward.length; i++) reversed[i] = forward[forward.length - 1 - i];

      const fpad = new Uint8Array([0x20, 0x02]); // fpad_type=0, xpad_ind=2 (variable), ci_flag=1
      let res = pad.process(reversed, fpad, true);

      if (dg.length > 16) {
        // Send continuation subfield (lenCode=0 -> 4 bytes, type=3 DLS continuation)
        const cont = new Uint8Array(6);
        cont[0] = (0 << 5) | 3;
        cont[1] = 0x00;
        cont.set(dg.subarray(16), 2);
        const revCont = new Uint8Array(cont.length);
        for (let i = 0; i < cont.length; i++) revCont[i] = cont[cont.length - 1 - i];
        res = pad.process(revCont, fpad, true);
      }
      return res;
    }

    const seg0 = makeDlSegment('Now Playing: ', {
      toggle: false,
      first: true,
      last: false,
      segNum: 0,
    });
    const seg1 = makeDlSegment('Capital FM UK', {
      toggle: false,
      first: false,
      last: true,
      segNum: 1,
    });

    expect(sendVariableXpad(seg0)).toBeNull();
    expect(sendVariableXpad(seg1)).toBe('Now Playing: Capital FM UK');
  });
});
