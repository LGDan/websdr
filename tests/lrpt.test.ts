import { describe, expect, it } from 'vitest';
import {
  CcsdsCaduDeframer,
  decodeCcsdsRs255,
  decodeCcsdsViterbi,
  encodeCcsdsCadu,
  encodeCcsdsConv,
  encodeCcsdsRs255,
} from '../src/decoders/lrpt/lrptCcsds';
import {
  LRPT_SWATH_WIDTH,
  MeteorMsuMrAssembler,
  buildSyntheticMeteorVcdus,
  decodeMsuMrPacketMcus,
  encodeMsuMrPacket,
} from '../src/decoders/lrpt/lrptMsuMr';
import {
  LrptOqpskDemodulator,
  modulateMeteorLrptIq,
} from '../src/decoders/lrpt/lrptPhy';

describe('Meteor-M2-4 CCSDS RS(255,223) & Viterbi K=7 R=1/2', () => {
  it('encodes and corrects up to 16 byte errors in CCSDS dual-basis RS(255,223)', () => {
    const cw = new Uint8Array(255);
    for (let i = 0; i < 223; i++) cw[i] = (i * 37 + 13) & 0xff;
    encodeCcsdsRs255(cw);
    const original = cw.slice();

    // Clean check
    expect(decodeCcsdsRs255(cw)).toBe(0);

    // Corrupt 16 scattered bytes across both data and parity!
    for (let e = 0; e < 16; e++) {
      cw[e * 15 + 3] ^= (0x5a + e * 7) & 0xff;
    }
    const corrected = decodeCcsdsRs255(cw);
    expect(corrected).toBe(16);
    expect(Array.from(cw)).toEqual(Array.from(original));
  });

  it('round-trips CCSDS K=7 R=1/2 Viterbi with soft bits and channel bit flips', () => {
    const payload = new Uint8Array(64);
    for (let i = 0; i < payload.length; i++) payload[i] = (i * 73 + 5) & 0xff;
    // Append 2 zero flush bytes
    const padded = new Uint8Array(66);
    padded.set(payload, 0);

    const { bits } = encodeCcsdsConv(padded);
    const soft = new Int8Array(bits.length);
    for (let i = 0; i < bits.length; i++) soft[i] = bits[i] ? 90 : -90;

    // Flip 8 scattered channel bits
    for (let e = 0; e < 8; e++) {
      soft[40 + e * 97] = -soft[40 + e * 97];
    }

    const dec = decodeCcsdsViterbi(soft, soft.length);
    expect(Array.from(dec.subarray(0, 64))).toEqual(Array.from(payload));
  });
});

describe('Meteor-M2-4 MSU-MR JPEG-Baseline MCU Codec', () => {
  it('round-trips 14 8x8 luminance MCUs with high fidelity', () => {
    const band = new Uint8Array(LRPT_SWATH_WIDTH * 8);
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 14 * 8; x++) {
        band[y * LRPT_SWATH_WIDTH + x] = Math.round(60 + (x / 112) * 140 + y * 3);
      }
    }
    const pkt = encodeMsuMrPacket({ apid: 65, seqCount: 1, mcuId: 0, q: 80, bandPixels: band });
    const outBand = new Uint8Array(LRPT_SWATH_WIDTH * 8);
    const res = decodeMsuMrPacketMcus(pkt.subarray(6), outBand);
    expect(res).not.toBeNull();
    expect(res?.decodedMcus).toBe(14);

    // Average absolute pixel error across 14 MCUs at Q=80 should be tiny (< 6 gray levels)
    let errSum = 0;
    let count = 0;
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 14 * 8; x++) {
        errSum += Math.abs(outBand[y * LRPT_SWATH_WIDTH + x] - band[y * LRPT_SWATH_WIDTH + x]);
        count++;
      }
    }
    expect(errSum / count).toBeLessThan(6);
  });
});

describe('Meteor-M2-4 End-to-End OQPSK 72k -> CCSDS -> MSU-MR Earth Strip', () => {
  it('demodulates Doppler-shifted noisy OQPSK 72k IQ into RS-clean VCDUs and RGB Earth strips', () => {
    const vcdus = buildSyntheticMeteorVcdus(3);
    expect(vcdus.length).toBeGreaterThanOrEqual(4);

    // Encode all VCDUs into CADUs + 1 trailing filler CADU so final CADU has Viterbi flush tail
    const allCadus = new Uint8Array((vcdus.length + 1) * 1024);
    for (let i = 0; i < vcdus.length; i++) {
      allCadus.set(encodeCcsdsCadu(vcdus[i]), i * 1024);
    }
    allCadus.set(encodeCcsdsCadu(new Uint8Array(892)), vcdus.length * 1024);

    const { bits: codedBits } = encodeCcsdsConv(allCadus, 0);
    const { iq, sampleRateHz } = modulateMeteorLrptIq({
      codedBits,
      sampleRateHz: 288_000,
      modMode: 'oqpsk',
      cfoHz: 1_250,
      snrDb: 13,
    });

    const phy = new LrptOqpskDemodulator();
    phy.configure(sampleRateHz, 'oqpsk');
    const deframer = new CcsdsCaduDeframer();
    const msu = new MeteorMsuMrAssembler();

    // Stream in realistic ~16k-sample chunks
    const chunkComplex = 16_384;
    let totalCadus = 0;
    let rsCleanCadus = 0;
    const strips = [];

    for (let off = 0; off < iq.length; off += chunkComplex * 2) {
      const slice = iq.subarray(off, Math.min(iq.length, off + chunkComplex * 2));
      const phyRes = phy.processBasebandIq(slice, slice.length >>> 1);
      const cadus = deframer.processSoftBits(phyRes.softBits);
      for (const c of cadus) {
        totalCadus++;
        if (c.rsOk) rsCleanCadus++;
        strips.push(...msu.processVcdu(c.vcdu));
      }
    }
    const finalStrip = msu.flushPendingStrip();
    if (finalStrip) strips.push(finalStrip);

    expect(totalCadus).toBeGreaterThanOrEqual(vcdus.length);
    expect(rsCleanCadus).toBeGreaterThanOrEqual(vcdus.length);
    expect(strips.length).toBe(3);
    expect(strips[0].width).toBe(LRPT_SWATH_WIDTH);
    expect(strips[0].height).toBe(8);
    expect(strips[0].activeApids).toEqual([64, 65, 66]);
  });

  it('locks onto fractional-sps 256 kHz baseband IQ (matching 1.024 MSPS RTL-SDR decimation)', () => {
    const vcdus = buildSyntheticMeteorVcdus(1);
    const allCadus = new Uint8Array((vcdus.length + 1) * 1024);
    for (let i = 0; i < vcdus.length; i++) {
      allCadus.set(encodeCcsdsCadu(vcdus[i]), i * 1024);
    }
    allCadus.set(encodeCcsdsCadu(new Uint8Array(892)), vcdus.length * 1024);
    const { bits: codedBits } = encodeCcsdsConv(allCadus, 0);

    // Modulate at 288 kHz then linearly resample to 256 kHz (fractional 3.5556 sps)
    const mod = modulateMeteorLrptIq({
      codedBits,
      sampleRateHz: 288_000,
      modMode: 'oqpsk',
      cfoHz: -950,
      snrDb: 14,
    });
    const inN = mod.iq.length >>> 1;
    const outN = Math.floor((inN * 256_000) / 288_000);
    const iq256 = new Float32Array(outN * 2);
    const ratio = 288_000 / 256_000;
    for (let i = 0; i < outN; i++) {
      const src = i * ratio;
      const idx = Math.floor(src);
      const frac = src - idx;
      const idx1 = Math.min(inN - 1, idx + 1);
      iq256[i * 2] = mod.iq[idx * 2] * (1 - frac) + mod.iq[idx1 * 2] * frac;
      iq256[i * 2 + 1] = mod.iq[idx * 2 + 1] * (1 - frac) + mod.iq[idx1 * 2 + 1] * frac;
    }

    const phy = new LrptOqpskDemodulator();
    phy.configure(256_000, 'oqpsk');
    const deframer = new CcsdsCaduDeframer();
    const phyRes = phy.processBasebandIq(iq256, outN);
    const cadus = deframer.processSoftBits(phyRes.softBits);

    expect(phyRes.locked).toBe(true);
    expect(cadus.filter((c) => c.rsOk).length).toBeGreaterThanOrEqual(vcdus.length);
  });
});
