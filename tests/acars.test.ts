import { describe, expect, it } from 'vitest';
import { dissectAcarsFrame } from '../src/decoders/acars/acarsDissector';
import {
  AcarsChannelDemodulator,
  AcarsMultiChannelScanner,
  applyOddParity,
  buildAcarsWireBytes,
  computeAcarsCrc16,
  hasOddParity,
  modulateAcarsFrameIq,
  modulateRawAcarsWireBytesIq,
  updateAcarsCrc16,
} from '../src/decoders/acars/acarsPhy';

const enc = new TextEncoder();

describe('VHF ACARS 2400 bps AM-MSK PHY & ARINC 618/620 Dissector', () => {
  it('computes odd parity and exact ARINC 618 CRC-16 zero syndrome', () => {
    for (let ch = 0; ch < 128; ch++) {
      const p = applyOddParity(ch);
      expect(hasOddParity(p)).toBe(true);
      expect(p & 0x7f).toBe(ch);
    }

    const body = enc.encode('2.G-XWBA\x15Q01\x03');
    const wire = buildAcarsWireBytes(body);
    expect(wire.length).toBe(body.length + 2);

    // Feeding Mode..ETX + BCSLo + BCSHi into CRC-16 must produce exact 0x0000 syndrome
    let crc = 0;
    for (let i = 0; i < wire.length; i++) {
      crc = updateAcarsCrc16(crc, wire[i]);
    }
    expect(crc).toBe(0);
    expect(computeAcarsCrc16(wire, body.length)).toBe(wire[body.length] | (wire[body.length + 1] << 8));
  });

  it('demodulates AM-MSK ACARS downlink despite RF carrier offset and noise', () => {
    const msg = '2.G-XWBA\x15H11\x02M42ABA0117POSN N5128.4W00027.3 FL110 ETA EGLL\x03';
    const fs = 12_800;
    // +1.8 kHz RF carrier frequency error inside the 10 kHz AM channel
    const iq = modulateAcarsFrameIq({
      asciiBodyWithTerminator: enc.encode(msg),
      sampleRateHz: fs,
      freqOffsetHz: 1_800,
      snrDb: 16,
    });

    const demod = new AcarsChannelDemodulator(131_725_000, fs);
    const frames = demod.processBasebandIq(iq, iq.length >> 1, 1_700_000_000_000);
    expect(frames.length).toBe(1);
    expect(frames[0].crcValid).toBe(true);

    const pkt = dissectAcarsFrame(frames[0]);
    expect(pkt.protocol).toBe('acars');
    expect(pkt.sourceLabel).toBe('G-XWBA (BA0117)');
    expect(pkt.details.Registration).toBe('G-XWBA');
    expect(pkt.details.Flight).toBe('BA0117');
    expect(pkt.details['Msg Seq']).toBe('M42A');
    expect(pkt.details['Message Text']).toBe('POSN N5128.4W00027.3 FL110 ETA EGLL');
    expect(pkt.details['Parsed Pos']).toBe('51.4733, -0.4550');
  });

  it('simultaneously decodes 3 superimposed UK ACARS channels across chunk boundaries', () => {
    const centerHz = 131_650_000;
    const fs = 1_024_000;

    const dl = '2.G-XWBA\x15H11\x02M01ABA0117REQUEST DESCENT FL090\x03';
    const ul = '2.G-EUUU0A9A\x02EGLL INFO K WIND 270/14KT Q1016\x03';
    const q0 = '2.G-VNEW\x15Q02\x03'; // empty link test (no STX)

    const iq1 = modulateAcarsFrameIq({
      asciiBodyWithTerminator: enc.encode(dl),
      sampleRateHz: fs,
      freqOffsetHz: 75_000, // 131.725 MHz
      snrDb: 18,
    });
    const iq2 = modulateAcarsFrameIq({
      asciiBodyWithTerminator: enc.encode(ul),
      sampleRateHz: fs,
      freqOffsetHz: -125_000, // 131.525 MHz
      snrDb: 18,
    });
    const iq3 = modulateAcarsFrameIq({
      asciiBodyWithTerminator: enc.encode(q0),
      sampleRateHz: fs,
      freqOffsetHz: 175_000, // 131.825 MHz
      snrDb: 18,
    });

    const maxLen = Math.max(iq1.length, iq2.length, iq3.length);
    const combined = new Float32Array(maxLen);
    for (let i = 0; i < iq1.length; i++) combined[i] += iq1[i] * 0.45;
    for (let i = 0; i < iq2.length; i++) combined[i] += iq2[i] * 0.45;
    for (let i = 0; i < iq3.length; i++) combined[i] += iq3[i] * 0.45;

    const scanner = new AcarsMultiChannelScanner();
    scanner.configure(centerHz, fs, [
      131_450_000,
      131_525_000,
      131_725_000,
      131_825_000,
      131_850_000,
    ]);
    expect(scanner.activeChannelFreqsHz.length).toBe(5);

    // Feed in realistic 16384-sample chunks (same as WebUSB transfers)
    const totalComplex = maxLen >> 1;
    const chunkComplex = 16_384;
    const decoded = [];
    for (let off = 0; off < totalComplex; off += chunkComplex) {
      const n = Math.min(chunkComplex, totalComplex - off);
      const slice = combined.subarray(off * 2, (off + n) * 2);
      decoded.push(...scanner.processF32Iq(slice, n, 1_700_000_000_000));
    }

    expect(decoded.length).toBe(3);
    const packets = decoded.map(dissectAcarsFrame);
    const byFreq = new Map(packets.map((p) => [p.freqHz, p]));

    expect(byFreq.get(131_725_000)?.details.Flight).toBe('BA0117');
    expect(byFreq.get(131_725_000)?.details['Message Text']).toBe('REQUEST DESCENT FL090');

    expect(byFreq.get(131_525_000)?.details.Registration).toBe('G-EUUU');
    expect(byFreq.get(131_525_000)?.details.Direction).toBe('Uplink (Gnd→Air)');
    expect(byFreq.get(131_525_000)?.details['Message Text']).toBe(
      'EGLL INFO K WIND 270/14KT Q1016',
    );

    expect(byFreq.get(131_825_000)?.details.Registration).toBe('G-VNEW');
    expect(byFreq.get(131_825_000)?.summary).toContain('ACARS Link Test');
  });

  it('recovers a single-bit transmission error using parity-guided CRC-16 FEC', () => {
    const body = enc.encode('2.G-DBCA\x15SA3\x02M12ABA04510EV142230/\x03');
    const wire = buildAcarsWireBytes(body);
    // Flip 1 bit inside the flight text so both parity and CRC fail
    const corrupted = new Uint8Array(wire);
    corrupted[16] ^= 0x04;

    // Build full bitstream manually with sync + corrupted payload and modulate cleanly
    const full = new Uint8Array(12 + 5 + corrupted.length + 2);
    full.fill(0xff, 0, 12);
    full[12] = applyOddParity(0x2b);
    full[13] = applyOddParity(0x2a);
    full[14] = applyOddParity(0x16);
    full[15] = applyOddParity(0x16);
    full[16] = applyOddParity(0x01);
    full.set(corrupted, 17);
    full[17 + corrupted.length] = applyOddParity(0x7f);
    full[18 + corrupted.length] = 0xff;

    // Modulate using authentic ARINC 618 NRZI AM-MSK with arbitrary sample arrival offset
    const fs = 12_800;
    const iq = modulateRawAcarsWireBytesIq({
      fullBytes: full,
      sampleRateHz: fs,
      snrDb: 26,
      leadPadOffsetSamples: 3,
    });

    const demod = new AcarsChannelDemodulator(131_725_000, fs);
    const frames = demod.processBasebandIq(iq, iq.length >> 1, 1_700_000_000_000);
    expect(frames.length).toBe(1);
    expect(frames[0].corrected).toBe(true);
    const pkt = dissectAcarsFrame(frames[0]);
    expect(pkt.details.Flight).toBe('BA0451');
    expect(pkt.details['FEC Fix']).toBe('1-bit corrected');
  });

  it('locks reliably across arbitrary arrival offsets and 180° polarity inversions', () => {
    const msg = '2.G-EUUU\x15H11\x02M05ABA0456HOLDING LAMBOURNE FL080\x03';
    for (const invertPolarity of [false, true]) {
      for (const offset of [0, 1, 2, 3, 4, 5]) {
        const iq = modulateAcarsFrameIq({
          asciiBodyWithTerminator: enc.encode(msg),
          sampleRateHz: 12_500,
          snrDb: 14,
          leadPadOffsetSamples: offset,
          invertPolarity,
        });
        const demod = new AcarsChannelDemodulator(131_725_000, 12_500);
        const frames = demod.processBasebandIq(iq, iq.length >> 1, 1_700_000_000_000);
        expect(frames.length, `invert=${invertPolarity} offset=${offset}`).toBe(1);
        const pkt = dissectAcarsFrame(frames[0]);
        expect(pkt.details.Flight).toBe('BA0456');
      }
    }
  });

  it('decodes cleanly at 2.048 MSPS default RTL-SDR sample rate', () => {
    const centerHz = 131_650_000;
    const fs = 2_048_000;
    const iq = modulateAcarsFrameIq({
      asciiBodyWithTerminator: enc.encode('2.G-TTNA\x15H11\x02M08ABA0308EST EGLL 1510Z\x03'),
      sampleRateHz: fs,
      freqOffsetHz: 75_000,
      snrDb: 15,
    });
    const scanner = new AcarsMultiChannelScanner();
    scanner.configure(centerHz, fs, [131_525_000, 131_725_000]);
    const frames = scanner.processF32Iq(iq, iq.length >> 1, 1_700_000_000_000);
    expect(frames.length).toBe(1);
    expect(dissectAcarsFrame(frames[0]).details.Flight).toBe('BA0308');
  });

  it('parses human-readable Heathrow SQ squitters, SA media advisories, and OOOI events', () => {
    // Real over-the-air Heathrow Ground Station Squitter captured by user!
    const sqBytes = enc.encode('2.......\x15SQA\x0202XALHREGLL15128N00027WB136975/ARINC\x03');
    const sqPkt = dissectAcarsFrame({
      timestampMs: 1_700_000_000_000,
      freqHz: 131_725_000,
      bytes: sqBytes,
      crcValid: true,
      corrected: false,
      snrDb: 18,
    });
    expect(sqPkt.sourceLabel).toBe('LHR GND');
    expect(sqPkt.details['Ground Station']).toBe('LHR / EGLL (Site A)');
    expect(sqPkt.details['Alt Frequency']).toBe('VDL2 136.975 MHz');
    expect(sqPkt.details.Operator).toBe('ARINC');
    expect(sqPkt.summary).toContain('Ground Squitter: LHR/EGLL');
    expect(sqPkt.summary).toContain('VDL2 136.975 MHz');

    // ARINC 620 SA Media Advisory
    const saBytes = enc.encode('2.G-XWBA\x15SA1\x02M12ABA01170EV142230/V2\x03');
    const saPkt = dissectAcarsFrame({
      timestampMs: 1_700_000_000_000,
      freqHz: 131_725_000,
      bytes: saBytes,
      crcValid: true,
      corrected: false,
      snrDb: 15,
    });
    expect(saPkt.details['Media Event']).toBe('VHF ACARS Established');
    expect(saPkt.details['Event Time']).toBe('14:22:30Z');
    expect(saPkt.summary).toContain('VHF ACARS Established @ 14:22:30Z');

    // OOOI Gate Departure (QA)
    const qaBytes = enc.encode('2.G-EUUU\x15QA2\x02M02ABA0451OUT EGLL 1415\x03');
    const qaPkt = dissectAcarsFrame({
      timestampMs: 1_700_000_000_000,
      freqHz: 131_525_000,
      bytes: qaBytes,
      crcValid: true,
      corrected: false,
      snrDb: 14,
    });
    expect(qaPkt.summary).toContain('OOOI OUT (Gate Dep) EGLL @ 14:15Z');
  });
});
