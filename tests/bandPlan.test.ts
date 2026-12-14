import { describe, expect, it } from 'vitest';
import {
  findBandsAtFrequency,
  getBandPlanForRegion,
  getVisibleBands,
} from '../src/data/bandPlan';

describe('Region-Aware RF Band Plan', () => {
  it('returns nested primary + sub-band allocations for key SDR frequencies', () => {
    const iss = findBandsAtFrequency(145_800_000, 'uk');
    expect(iss.map((b) => b.id)).toEqual(['ham-2m', 'iss-sat']);

    const acars = findBandsAtFrequency(131_725_000, 'global');
    expect(acars.map((b) => b.id)).toEqual(['air-voice', 'air-acars']);

    const ism = findBandsAtFrequency(433_920_000, 'de');
    expect(ism.map((b) => b.id)).toEqual(['ham-70cm', 'ism-433']);

    const adsb = findBandsAtFrequency(1_090_000_000, 'global');
    expect(adsb.map((b) => b.id)).toContain('adsb-1090');
  });

  it('adapts band limits and sub-bands to the selected region', () => {
    // UK/EU: PMR446 & EU868 LoRa & 2m stops at 146 MHz
    expect(findBandsAtFrequency(446_100_000, 'uk').some((b) => b.id === 'pmr446')).toBe(true);
    expect(findBandsAtFrequency(869_525_000, 'uk').some((b) => b.id === 'ism-eu868')).toBe(true);
    expect(findBandsAtFrequency(147_000_000, 'uk').some((b) => b.id === 'ham-2m')).toBe(false);

    // US: 2m extends to 148 MHz, FRS/GMRS at 462.6 MHz, US915 LoRa, NOAA Weather Radio
    expect(findBandsAtFrequency(147_000_000, 'us').some((b) => b.id === 'ham-2m')).toBe(true);
    expect(findBandsAtFrequency(462_600_000, 'us').some((b) => b.id === 'frs-gmrs')).toBe(true);
    expect(findBandsAtFrequency(915_000_000, 'us').some((b) => b.id === 'ism-915')).toBe(true);
    expect(findBandsAtFrequency(162_450_000, 'us').some((b) => b.id === 'noaa-wxr')).toBe(true);

    // Japan: FM Broadcast 76–95 MHz & JP920 LoRa
    expect(findBandsAtFrequency(80_000_000, 'jp').some((b) => b.id === 'fm-broadcast')).toBe(true);
    expect(findBandsAtFrequency(922_000_000, 'jp').some((b) => b.id === 'ism-jp920')).toBe(true);
  });

  it('has valid monotonic non-overlapping tier-0 band spans', () => {
    for (const region of ['global', 'uk', 'us', 'au', 'jp'] as const) {
      const tier0 = getBandPlanForRegion(region).filter((b) => b.tier === 0);
      for (let i = 0; i < tier0.length; i++) {
        expect(tier0[i].endHz).toBeGreaterThan(tier0[i].startHz);
        if (i > 0) {
          expect(tier0[i].startHz).toBeGreaterThanOrEqual(tier0[i - 1].endHz);
        }
      }
    }

    const vis = getVisibleBands(143_500_000, 146_500_000, 'uk');
    expect(vis.some((b) => b.id === 'ham-2m')).toBe(true);
    expect(vis.some((b) => b.id === 'vhf-pmr-low')).toBe(true);
  });
});
