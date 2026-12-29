export type TempestPresetId =
  | '1080p60'
  | '1080p5994'
  | '1080p50'
  | '720p60'
  | '1440p60'
  | '480p60'
  | 'pal576';

export type TempestDemodMode = 'am' | 'fm-edge';

export interface TempestVideoPreset {
  id: TempestPresetId;
  label: string;
  totalLines: number;
  vSyncHz: number;
  hSyncHz: number;
}

export const TEMPEST_VIDEO_PRESETS: readonly TempestVideoPreset[] = [
  { id: '1080p60', label: '1080p60 (67.50 kHz)', totalLines: 1125, vSyncHz: 60.0, hSyncHz: 67_500 },
  {
    id: '1080p5994',
    label: '1080p59.94 (67.43 kHz)',
    totalLines: 1125,
    vSyncHz: 60 / 1.001,
    hSyncHz: 67_500 / 1.001,
  },
  { id: '1080p50', label: '1080p50 (56.25 kHz)', totalLines: 1125, vSyncHz: 50.0, hSyncHz: 56_250 },
  { id: '720p60', label: '720p60 (45.00 kHz)', totalLines: 750, vSyncHz: 60.0, hSyncHz: 45_000 },
  {
    id: '1440p60',
    label: '1440p60 CVT-RB (88.79 kHz)',
    totalLines: 1481,
    vSyncHz: 59.9506,
    hSyncHz: 88_786.8,
  },
  {
    id: '480p60',
    label: '480p60 / VGA (31.47 kHz)',
    totalLines: 525,
    vSyncHz: 59.94006,
    hSyncHz: 31_468.53,
  },
  { id: 'pal576', label: 'PAL 576i (15.625 kHz)', totalLines: 312.5, vSyncHz: 50.0, hSyncHz: 15_625 },
];

export interface TempestConfig {
  enabled: boolean;
  presetId: TempestPresetId;
  ppmOffset: number;
  hPhasePct: number;
  vPhasePct: number;
  integrationFrames: number;
  demodMode: TempestDemodMode;
  invert: boolean;
  autoLevels: boolean;
}

export const INITIAL_TEMPEST_CONFIG: TempestConfig = {
  enabled: false,
  presetId: '1080p60',
  ppmOffset: 0,
  hPhasePct: 0,
  vPhasePct: 0,
  integrationFrames: 18,
  demodMode: 'am',
  invert: false,
  autoLevels: true,
};

export interface TempestRasterFrame {
  width: number;
  height: number;
  /** Row-major 8-bit grayscale raster (length = width * height). */
  pixels: Uint8ClampedArray;
  framesIntegrated: number;
  samplesPerLine: number;
  effectiveHSyncHz: number;
  effectiveVSyncHz: number;
}

const RASTER_HEIGHT = 180;
const U8_LUT = new Float32Array(256);
for (let i = 0; i < 256; i++) U8_LUT[i] = (i - 127.5) / 127.5;

export function getTempestPreset(id: TempestPresetId): TempestVideoPreset {
  return TEMPEST_VIDEO_PRESETS.find((p) => p.id === id) ?? TEMPEST_VIDEO_PRESETS[0];
}

/**
 * Lightweight real-time TEMPEST / Video-EMI raster sync integrator.
 * Operates directly on full-bandwidth RTL-SDR IQ (2.048–2.4 MSPS) with zero overhead when disabled.
 */
export class TempestRasterEngine {
  private config: TempestConfig = { ...INITIAL_TEMPEST_CONFIG };
  private sampleRateHz = 2_048_000;
  private gridW = 32;
  private gridH = RASTER_HEIGHT;
  private curSum = new Float32Array(32 * RASTER_HEIGHT);
  private curCnt = new Uint16Array(32 * RASTER_HEIGHT);
  private ema = new Float32Array(32 * RASTER_HEIGHT);
  private emaReady = false;
  private framesIntegrated = 0;
  private framePos = 0;
  private dcI = 0;
  private dcQ = 0;
  private prevI = 0;
  private prevQ = 0;
  private dirty = false;

  get isEnabled(): boolean {
    return this.config.enabled;
  }

  configure(partial: Partial<TempestConfig>, sampleRateHz?: number): void {
    const prevPreset = this.config.presetId;
    const prevDemod = this.config.demodMode;
    const prevRate = this.sampleRateHz;
    this.config = { ...this.config, ...partial };
    if (sampleRateHz && sampleRateHz > 100_000) {
      this.sampleRateHz = sampleRateHz;
    }
    const needRebuild =
      prevPreset !== this.config.presetId ||
      prevRate !== this.sampleRateHz ||
      prevDemod !== this.config.demodMode;
    if (needRebuild) {
      this.rebuildBuffers();
    }
  }

  reset(): void {
    this.curSum.fill(0);
    this.curCnt.fill(0);
    this.ema.fill(0);
    this.emaReady = false;
    this.framesIntegrated = 0;
    this.framePos = 0;
    this.dcI = 0;
    this.dcQ = 0;
    this.prevI = 0;
    this.prevQ = 0;
    this.dirty = false;
  }

  private getTiming() {
    const preset = getTempestPreset(this.config.presetId);
    const scale = 1 + this.config.ppmOffset * 1e-6;
    const effVSyncHz = preset.vSyncHz * scale;
    const effHSyncHz = preset.hSyncHz * scale;
    const samplesPerFrame = this.sampleRateHz / effVSyncHz;
    const samplesPerLine = this.sampleRateHz / effHSyncHz;
    return { preset, effVSyncHz, effHSyncHz, samplesPerFrame, samplesPerLine };
  }

  private rebuildBuffers(): void {
    const { samplesPerLine } = this.getTiming();
    this.gridW = Math.max(16, Math.min(160, Math.round(samplesPerLine)));
    this.gridH = RASTER_HEIGHT;
    const total = this.gridW * this.gridH;
    this.curSum = new Float32Array(total);
    this.curCnt = new Uint16Array(total);
    this.ema = new Float32Array(total);
    this.emaReady = false;
    this.framesIntegrated = 0;
    this.framePos = 0;
    this.dirty = false;
  }

  /** Feeds a raw RTL-SDR 8-bit unsigned interleaved IQ chunk into the raster integrator. */
  processU8Chunk(u8: Uint8Array, sampleRateHz: number): boolean {
    if (!this.config.enabled) return false;
    if (sampleRateHz > 100_000 && sampleRateHz !== this.sampleRateHz) {
      this.sampleRateHz = sampleRateHz;
      this.rebuildBuffers();
    }

    const { preset, samplesPerFrame } = this.getTiming();
    const invSpf = 1 / samplesPerFrame;
    const totalLines = preset.totalLines;
    const w = this.gridW;
    const h = this.gridH;
    const fmEdge = this.config.demodMode === 'fm-edge';
    const curSum = this.curSum;
    const curCnt = this.curCnt;

    let pos = this.framePos;
    let dcI = this.dcI;
    let dcQ = this.dcQ;
    let prevI = this.prevI;
    let prevQ = this.prevQ;
    let completedFrame = false;

    const n = u8.byteLength >>> 1;
    for (let k = 0; k < n; k++) {
      const rawI = U8_LUT[u8[k << 1]];
      const rawQ = U8_LUT[u8[(k << 1) | 1]];
      dcI += (rawI - dcI) * 0.0005;
      dcQ += (rawQ - dcQ) * 0.0005;
      const ii = rawI - dcI;
      const qq = rawQ - dcQ;

      let val: number;
      if (fmEdge) {
        const di = ii - prevI;
        const dq = qq - prevQ;
        val = Math.sqrt(di * di + dq * dq);
        prevI = ii;
        prevQ = qq;
      } else {
        val = Math.sqrt(ii * ii + qq * qq);
      }

      const fNorm = pos * invSpf;
      const row = Math.min(h - 1, (fNorm * h) | 0);
      const lineFloat = fNorm * totalLines;
      const lineFrac = lineFloat - Math.floor(lineFloat);
      const col = Math.min(w - 1, (lineFrac * w) | 0);
      const idx = row * w + col;
      curSum[idx] += val;
      curCnt[idx]++;

      pos += 1;
      if (pos >= samplesPerFrame) {
        pos -= samplesPerFrame;
        this.commitFrame();
        completedFrame = true;
      }
    }

    this.framePos = pos;
    this.dcI = dcI;
    this.dcQ = dcQ;
    this.prevI = prevI;
    this.prevQ = prevQ;
    if (completedFrame) this.dirty = true;
    return completedFrame;
  }

  private commitFrame(): void {
    const total = this.gridW * this.gridH;
    const alpha = 1 / Math.max(1, Math.min(60, this.config.integrationFrames));
    const curSum = this.curSum;
    const curCnt = this.curCnt;
    const ema = this.ema;

    if (!this.emaReady) {
      for (let i = 0; i < total; i++) {
        ema[i] = curCnt[i] > 0 ? curSum[i] / curCnt[i] : 0;
      }
      this.emaReady = true;
    } else {
      for (let i = 0; i < total; i++) {
        if (curCnt[i] > 0) {
          const v = curSum[i] / curCnt[i];
          ema[i] += alpha * (v - ema[i]);
        }
      }
    }
    curSum.fill(0);
    curCnt.fill(0);
    this.framesIntegrated++;
  }

  /** Renders the integrated EMA raster into a transferable 8-bit grayscale buffer with phase shift & auto-levels. */
  exportFrame(): TempestRasterFrame | null {
    if (!this.emaReady || !this.dirty) return null;
    this.dirty = false;

    const w = this.gridW;
    const h = this.gridH;
    const total = w * h;
    const ema = this.ema;

    // Auto-levels using 2nd and 98th percentile so subtle EMI contrast pops clearly
    let lo = 0;
    let hi = 0.5;
    if (this.config.autoLevels) {
      // Sample up to 1024 evenly spaced pixels for fast percentile estimation
      const stride = Math.max(1, Math.floor(total / 1024));
      const sample: number[] = [];
      for (let i = 0; i < total; i += stride) sample.push(ema[i]);
      sample.sort((a, b) => a - b);
      lo = sample[Math.floor(sample.length * 0.02)] ?? 0;
      hi = sample[Math.floor(sample.length * 0.98)] ?? lo + 0.01;
    } else {
      let mn = Infinity;
      let mx = -Infinity;
      for (let i = 0; i < total; i++) {
        if (ema[i] < mn) mn = ema[i];
        if (ema[i] > mx) mx = ema[i];
      }
      lo = mn;
      hi = mx;
    }
    const invSpan = 255 / Math.max(1e-5, hi - lo);

    const hShift = Math.round(((this.config.hPhasePct % 100) / 100) * w);
    const vShift = Math.round(((this.config.vPhasePct % 100) / 100) * h);
    const invert = this.config.invert;
    const pixels = new Uint8ClampedArray(total);

    for (let r = 0; r < h; r++) {
      const srcR = (r + vShift) % h;
      const dstOff = r * w;
      const srcOff = srcR * w;
      for (let c = 0; c < w; c++) {
        const srcC = (c + hShift) % w;
        let px = Math.round((ema[srcOff + srcC] - lo) * invSpan);
        if (px < 0) px = 0;
        else if (px > 255) px = 255;
        pixels[dstOff + c] = invert ? 255 - px : px;
      }
    }

    const { effHSyncHz, effVSyncHz, samplesPerLine } = this.getTiming();
    return {
      width: w,
      height: h,
      pixels,
      framesIntegrated: this.framesIntegrated,
      samplesPerLine: Number(samplesPerLine.toFixed(1)),
      effectiveHSyncHz: Number(effHSyncHz.toFixed(1)),
      effectiveVSyncHz: Number(effVSyncHz.toFixed(3)),
    };
  }
}
