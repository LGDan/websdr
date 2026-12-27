import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FIR_COEFFS,
  DEFAULT_XTAL_FREQ,
  R82XX_IF_FREQ,
  RTLSDR_USB_FILTERS,
} from '../src/sdr/rtl2832u/constants';
import { computeR820tPll, R820T_GAINS_TENTHS_DB } from '../src/sdr/rtl2832u/r820t';
import { packRtl2832uFirCoeffs } from '../src/sdr/rtl2832u/rtl2832u';

describe('RTL-SDR Blog V3 / R820T2 hardware tables & math', () => {
  it('exposes the 29 monotonically increasing R820T2 gain steps (0.0 to 49.6 dB)', () => {
    expect(R820T_GAINS_TENTHS_DB).toHaveLength(29);
    expect(R820T_GAINS_TENTHS_DB[0]).toBe(0);
    expect(R820T_GAINS_TENTHS_DB[28]).toBe(496);
    for (let i = 1; i < R820T_GAINS_TENTHS_DB.length; i++) {
      expect(R820T_GAINS_TENTHS_DB[i]).toBeGreaterThan(R820T_GAINS_TENTHS_DB[i - 1]);
    }
  });

  it('includes the standard RTL-SDR Blog V3 USB VID/PID (0x0bda:0x2838)', () => {
    expect(
      RTLSDR_USB_FILTERS.some((f) => f.vendorId === 0x0bda && f.productId === 0x2838),
    ).toBe(true);
  });

  it('packs RTL2832U 12-bit FIR coefficients big-endian matching librtlsdr.c', () => {
    expect(DEFAULT_FIR_COEFFS).toHaveLength(16);
    const packed = packRtl2832uFirCoeffs(DEFAULT_FIR_COEFFS);
    expect(packed).toHaveLength(20);
    // Tap 0 = -54 -> 0xca
    expect(packed[0]).toBe(0xca);
    // Taps 8 & 9 = 101 (0x065), 156 (0x09c):
    // byte 8  = 0x065 >> 4 = 0x06
    // byte 9  = ((0x065 & 0xf) << 4) | ((0x09c >> 8) & 0xf) = 0x50
    // byte 10 = 0x09c & 0xff = 0x9c
    expect(packed[8]).toBe(0x06);
    expect(packed[9]).toBe(0x50);
    expect(packed[10]).toBe(0x9c);
    // Taps 14 & 15 = 404 (0x194), 421 (0x1a5):
    // byte 17 = 0x194 >> 4 = 0x19
    // byte 18 = ((0x194 & 0xf) << 4) | ((0x1a5 >> 8) & 0xf) = 0x41
    // byte 19 = 0x1a5 & 0xff = 0xa5
    expect(packed[17]).toBe(0x19);
    expect(packed[18]).toBe(0x41);
    expect(packed[19]).toBe(0xa5);
  });

  it('computes exact R820T2 PLL divider & fractional SDM for 95.8 MHz FM (Capital FM)', () => {
    const targetRfHz = 95_800_000;
    const targetLoHz = targetRfHz + R82XX_IF_FREQ; // 99.37 MHz
    const plan = computeR820tPll(targetLoHz, DEFAULT_XTAL_FREQ);

    expect(plan.mixDiv).toBe(32);
    expect(plan.divNum).toBe(4);
    expect(plan.nint).toBe(55);
    expect(plan.ni).toBe(10);
    expect(plan.si).toBe(2);
    expect(Math.abs(plan.actualLoHz - targetLoHz)).toBeLessThan(100);
    expect(Math.abs(plan.actualLoHz - R82XX_IF_FREQ - targetRfHz)).toBeLessThan(100);
  });
});
