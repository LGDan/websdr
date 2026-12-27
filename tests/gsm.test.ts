import { describe, expect, it } from 'vitest';
import {
  buildSyntheticGsmSi3Block,
  decodeGsmControlBlock,
  decodeGsmSch,
  dissectGsmL2Block,
  encodeGsmControlBlock,
  encodeGsmSchBits,
  freqHzToGsmArfcn,
  gsmArfcnToFreqHz,
  GsmSessionTracker,
  lookupGsmOperator,
} from '../src/decoders/gsm/gsmDissector';
import { GsmPhyScanner } from '../src/decoders/gsm/gsmPhy';
import { modulateSyntheticGsmBcchIq } from '../src/decoders/gsm/gsmSynth';

describe('2G GSM-900 BCCH Decoder & PPM Calibrator', () => {
  it('converts GSM frequencies to ARFCNs and resolves UK/EU operators', () => {
    const pGsm = freqHzToGsmArfcn(940_000_000);
    expect(pGsm).toEqual({ arfcn: 25, band: 'P-GSM-900', dlFreqHz: 940_000_000 });
    expect(gsmArfcnToFreqHz(25)).toBe(940_000_000);

    const eGsm = freqHzToGsmArfcn(930_000_000);
    expect(eGsm).toEqual({ arfcn: 999, band: 'E-GSM-900', dlFreqHz: 930_000_000 });
    expect(gsmArfcnToFreqHz(999)).toBe(930_000_000);

    expect(lookupGsmOperator(234, 15)).toEqual({
      operator: 'Vodafone UK',
      country: 'United Kingdom',
    });
    expect(lookupGsmOperator(234, 10)).toEqual({
      operator: 'O2 UK',
      country: 'United Kingdom',
    });
  });

  it('round-trips SCH convolutional coding + 10-bit CRC -> BSIC & TDMA FN', () => {
    const fn = 1_234_558; // fn % 51 === 1 (valid SCH slot)
    const coded78 = encodeGsmSchBits(3, 5, fn);
    const soft78 = new Int8Array(78);
    for (let i = 0; i < 78; i++) soft78[i] = coded78[i] ? 96 : -96;

    const decoded = decodeGsmSch(soft78);
    expect(decoded).not.toBeNull();
    expect(decoded!.ncc).toBe(3);
    expect(decoded!.bcc).toBe(5);
    expect(decoded!.bsic).toBe((3 << 3) | 5);
    expect(decoded!.fn).toBe(fn);
  });

  it('round-trips BCCH 4-burst interleaving + Fire CRC-40 + L3 SI3 dissector', () => {
    const l2 = buildSyntheticGsmSi3Block({
      mcc: 234,
      mnc: 15,
      lac: 4102,
      cellId: 18432,
    });
    const bursts4 = encodeGsmControlBlock(l2);
    const soft4 = bursts4.map((b) => {
      const s = new Int8Array(114);
      for (let i = 0; i < 114; i++) s[i] = b[i] ? 90 : -90;
      return s;
    });

    const rxL2 = decodeGsmControlBlock(soft4);
    expect(rxL2).not.toBeNull();
    expect(Array.from(rxL2!)).toEqual(Array.from(l2));

    const msg = dissectGsmL2Block(rxL2!);
    expect(msg).not.toBeNull();
    expect(msg!.mcc).toBe(234);
    expect(msg!.mnc).toBe(15);
    expect(msg!.operator).toBe('Vodafone UK');
    expect(msg!.lac).toBe(4102);
    expect(msg!.cellId).toBe(18432);
  });

  it('decodes end-to-end GMSK RF IQ (FCCH PPM calibration + SCH + SI3)', () => {
    const trueFreqHz = 940_000_000;
    const trueCfoHz = 11_750; // +12.5 ppm @ 940 MHz
    const iq = modulateSyntheticGsmBcchIq({
      sampleRateHz: 512_000,
      cfoHz: trueCfoHz,
      snrDb: 18,
      ncc: 3,
      bcc: 5,
      fn: 1_234_558,
      mcc: 234,
      mnc: 15,
      lac: 4102,
      cellId: 18432,
    });

    const phy = new GsmPhyScanner();
    phy.configure(512_000);
    const tracker = new GsmSessionTracker();

    const bursts = phy.processBasebandIq(iq, iq.length >>> 1, trueFreqHz, 1_700_000_000_000);
    expect(bursts.some((b) => b.kind === 'fcch')).toBe(true);
    expect(bursts.some((b) => b.kind === 'sch')).toBe(true);
    expect(bursts.filter((b) => b.kind === 'nb').length).toBeGreaterThanOrEqual(4);

    const packets = [];
    for (const b of bursts) {
      packets.push(...tracker.ingestBurst(b));
    }

    const st = tracker.getState();
    expect(st.fcchLocked).toBe(true);
    expect(st.schLocked).toBe(true);
    expect(st.ppmError).not.toBeNull();
    expect(Math.abs(st.ppmError! - 12.5)).toBeLessThan(1.5);
    expect(st.ncc).toBe(3);
    expect(st.bcc).toBe(5);
    expect(st.frameNumber).toBe(1_234_558);
    expect(st.mcc).toBe(234);
    expect(st.mnc).toBe(15);
    expect(st.operator).toBe('Vodafone UK');
    expect(st.lac).toBe(4102);
    expect(st.cellId).toBe(18432);
    expect(packets.some((p) => p.protocol === 'gsm' && p.summary.includes('Vodafone UK'))).toBe(
      true,
    );
  });
});
