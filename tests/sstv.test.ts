import { describe, expect, it } from 'vitest';
import {
  SstvDecoder,
  generateSstvTestCardRgb,
  synthesizeSstvAudio,
} from '../src/decoders/sstv/sstvDecoder';
import {
  SSTV_MODE_LIST,
  encodeVis8,
  lookupSstvModeByVis,
} from '../src/decoders/sstv/sstvModes';

describe('SSTV Modes & VIS Codes', () => {
  it('encodes even parity and round-trips every supported VIS mode code', () => {
    for (const mode of SSTV_MODE_LIST) {
      const vis8 = encodeVis8(mode.visCode);
      let ones = 0;
      for (let b = 0; b < 8; b++) {
        if ((vis8 >>> b) & 1) ones++;
      }
      expect(ones % 2).toBe(0);
      expect(lookupSstvModeByVis(vis8 & 0x7f)?.id).toBe(mode.id);
    }
  });
});

describe('SSTV End-to-End VIS + Scanline Color Demodulation', () => {
  it('auto-detects ISS PD120 VIS header and accurately decodes SMPTE color bars', () => {
    const synth = synthesizeSstvAudio({
      modeId: 'pd120',
      sampleRateHz: 12_000,
      noiseStd: 0.02,
      maxScanLines: 6, // 12 image rows (fast test)
    });
    const dec = new SstvDecoder(synth.sampleRateHz);
    const rows = dec.processAudio(synth.audio, 145_800_000);

    expect(rows.length).toBeGreaterThanOrEqual(4);
    expect(rows[0].modeId).toBe('pd120');
    expect(rows[0].width).toBe(640);
    expect(rows[0].height).toBe(496);
    expect(rows[0].rowCount).toBe(2);

    // Check middle of row 8 (bar 0 = white, bar 3 = green, bar 5 = red, bar 6 = blue)
    const target = rows[4]; // rows 8 & 9
    const samplePx = (barIdx: number) => {
      const x = Math.round(((barIdx + 0.5) / 8) * target.width);
      const o = x * 4;
      return [target.rgba[o], target.rgba[o + 1], target.rgba[o + 2]];
    };

    const [wr, wg, wb] = samplePx(0); // White ~ (235,235,235)
    expect(wr).toBeGreaterThan(200);
    expect(wg).toBeGreaterThan(200);
    expect(wb).toBeGreaterThan(200);

    const [gr, gg, gb] = samplePx(3); // Green ~ (16,235,16)
    expect(gg).toBeGreaterThan(190);
    expect(gr).toBeLessThan(65);
    expect(gb).toBeLessThan(65);

    const [rr, rg, rb] = samplePx(5); // Red ~ (235,16,16)
    expect(rr).toBeGreaterThan(190);
    expect(rg).toBeLessThan(65);
    expect(rb).toBeLessThan(65);

    const [br, bg, bb] = samplePx(6); // Blue ~ (16,16,235)
    expect(bb).toBeGreaterThan(190);
    expect(br).toBeLessThan(65);
    expect(bg).toBeLessThan(65);
  });

  it('auto-detects Martin M1 VIS and decodes G-B-R scanlines accurately', () => {
    const synth = synthesizeSstvAudio({
      modeId: 'martin1',
      sampleRateHz: 12_000,
      noiseStd: 0.015,
      maxScanLines: 10,
    });
    const dec = new SstvDecoder(synth.sampleRateHz);
    const rows = dec.processAudio(synth.audio, 144_500_000);

    expect(rows.length).toBeGreaterThanOrEqual(8);
    expect(rows[0].modeId).toBe('martin1');
    expect(rows[0].width).toBe(320);

    const target = rows[6];
    const xRed = Math.round((5.5 / 8) * 320);
    const xBlue = Math.round((6.5 / 8) * 320);
    expect(target.rgba[xRed * 4]).toBeGreaterThan(195);
    expect(target.rgba[xRed * 4 + 1]).toBeLessThan(60);
    expect(target.rgba[xBlue * 4 + 2]).toBeGreaterThan(195);
    expect(target.rgba[xBlue * 4]).toBeLessThan(60);
  });

  it('auto-detects Scottie S1 (mid-line sync) and Robot 36 (4:2:0 chroma pairing)', () => {
    for (const modeId of ['scottie1', 'robot36'] as const) {
      const rgb = generateSstvTestCardRgb(320, modeId === 'robot36' ? 240 : 256);
      const synth = synthesizeSstvAudio({
        modeId,
        rgb,
        sampleRateHz: 12_000,
        noiseStd: 0.01,
        maxScanLines: 10,
      });
      const dec = new SstvDecoder(synth.sampleRateHz);
      const rows = dec.processAudio(synth.audio, 14_230_000);

      expect(rows.length).toBeGreaterThanOrEqual(8);
      expect(rows[0].modeId).toBe(modeId);

      // Verify Green bar (index 3) and Red bar (index 5) on row 7 (odd row so Robot36 has both Cr+Cb)
      const target = rows[7];
      const xGreen = Math.round((3.5 / 8) * 320);
      const xRed = Math.round((5.5 / 8) * 320);
      expect(target.rgba[xGreen * 4 + 1]).toBeGreaterThan(180);
      expect(target.rgba[xRed * 4]).toBeGreaterThan(180);
    }
  });
});
