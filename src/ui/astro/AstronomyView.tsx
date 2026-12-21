import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ASTRO_PRESETS,
  computeSkyPointing,
  formatDecDms,
  formatRaHms,
  freqToVelocityKmS,
  velocityToFreqHz,
  type AstroPresetId,
  type SkyPointing,
} from '../../astro/astroMath';
import type { GeoPoint } from '../../decoders/types';
import {
  boxcarSmoothSpectrum,
  type RadiometerConfig,
  type RadiometerSnapshot,
} from '../../dsp/radiometer';
import type { AstroSimConfig } from '../../sdr/sources/syntheticSource';
import { AstronomySkyModal } from './AstronomySkyModal';
import { AstronomyTutorialModal } from './AstronomyTutorialModal';

export interface AstroScanSlice {
  id: number;
  utcMs: number;
  pointing: SkyPointing;
  /** Resampled spectral intensities (ΔdB) over [-velSpan, +velSpan] for 2D Velocity-vs-RA imaging */
  velProfileDb: Float32Array;
  velSpanKmS: number;
  continuumDb: number;
  continuumKelvin: number;
  peakDb: number;
  peakVelKmS: number;
  frames: number;
}

type AstroPaletteId = 'inferno' | 'viridis' | 'plasma' | 'hi_cyan' | 'grayscale';

const PALETTE_STOPS: Record<AstroPaletteId, readonly [number, number, number, number][]> = {
  inferno: [
    [0.0, 4, 4, 16],
    [0.25, 66, 10, 104],
    [0.5, 165, 44, 96],
    [0.75, 237, 105, 37],
    [0.92, 251, 193, 39],
    [1.0, 252, 255, 164],
  ],
  viridis: [
    [0.0, 18, 12, 38],
    [0.25, 59, 82, 139],
    [0.5, 33, 145, 140],
    [0.75, 94, 201, 98],
    [1.0, 253, 231, 37],
  ],
  plasma: [
    [0.0, 13, 8, 135],
    [0.3, 126, 3, 168],
    [0.58, 204, 71, 120],
    [0.82, 248, 149, 64],
    [1.0, 240, 249, 33],
  ],
  hi_cyan: [
    [0.0, 4, 9, 20],
    [0.3, 10, 44, 82],
    [0.6, 14, 132, 178],
    [0.82, 56, 211, 248],
    [1.0, 224, 249, 255],
  ],
  grayscale: [
    [0.0, 6, 8, 14],
    [0.5, 128, 134, 146],
    [1.0, 248, 250, 252],
  ],
};

function buildPaletteLut(paletteId: AstroPaletteId): Uint8ClampedArray {
  const stops = PALETTE_STOPS[paletteId];
  const lut = new Uint8ClampedArray(256 * 3);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let s0 = stops[0];
    let s1 = stops[stops.length - 1];
    for (let k = 0; k < stops.length - 1; k++) {
      if (t >= stops[k][0] && t <= stops[k + 1][0]) {
        s0 = stops[k];
        s1 = stops[k + 1];
        break;
      }
    }
    const span = Math.max(1e-6, s1[0] - s0[0]);
    const f = Math.max(0, Math.min(1, (t - s0[0]) / span));
    lut[i * 3] = Math.round(s0[1] + (s1[1] - s0[1]) * f);
    lut[i * 3 + 1] = Math.round(s0[2] + (s1[2] - s0[2]) * f);
    lut[i * 3 + 2] = Math.round(s0[3] + (s1[3] - s0[3]) * f);
  }
  return lut;
}

const VEL_PROFILE_BINS = 180;
const MAX_SCAN_SLICES = 720;

export function resampleSpectrumToVelocityProfile(
  calibratedDb: Float32Array,
  centerFreqHz: number,
  sampleRateHz: number,
  restFreqHz: number,
  vLsrCorrKmS: number,
  velSpanKmS: number,
  outBins: number = VEL_PROFILE_BINS,
): { profile: Float32Array; peakDb: number; peakVelKmS: number } {
  const n = calibratedDb.length;
  const smoothed = boxcarSmoothSpectrum(calibratedDb, 6);
  const profile = new Float32Array(outBins);
  const startFreqHz = centerFreqHz - sampleRateHz * 0.5;
  const invFs = 1 / Math.max(1, sampleRateHz);

  let peakDb = -Infinity;
  let peakVelKmS = 0;

  for (let b = 0; b < outBins; b++) {
    // Row 0 = -velSpanKmS (blue-shifted, top), Row outBins-1 = +velSpanKmS (red-shifted, bottom)
    const vLsr = -velSpanKmS + (b / Math.max(1, outBins - 1)) * (2 * velSpanKmS);
    const vObs = vLsr - vLsrCorrKmS;
    const freqHz = velocityToFreqHz(vObs, restFreqHz);
    const binF = (freqHz - startFreqHz) * invFs * (n - 1);
    let val = 0;
    if (binF >= 1 && binF <= n - 2) {
      const i0 = Math.floor(binF);
      const frac = binF - i0;
      val = smoothed[i0] * (1 - frac) + smoothed[i0 + 1] * frac;
    }
    profile[b] = val;
    if (val > peakDb) {
      peakDb = val;
      peakVelKmS = vLsr;
    }
  }

  return { profile, peakDb: Number.isFinite(peakDb) ? peakDb : 0, peakVelKmS };
}

interface AstronomyViewProps {
  isConnected: boolean;
  isSyntheticSource: boolean;
  centerFreqHz: number;
  sampleRateHz: number;
  rxPos: GeoPoint | null;
  radiometerConfig: RadiometerConfig;
  radiometerSnapshot: RadiometerSnapshot | null;
  astroSimConfig: AstroSimConfig;
  isMobile?: boolean;
  getSimUtcMs: () => number;
  scanRecording: boolean;
  scanSlices: readonly AstroScanSlice[];
  onLaunchMilkyWaySim: () => void;
  onTunePreset: (presetId: AstroPresetId, centerFreqHz: number) => void;
  onUpdateRadiometer: (partial: Partial<RadiometerConfig>) => void;
  onCaptureReference: () => void;
  onClearReference: () => void;
  onResetIntegration: () => void;
  onUpdateAstroSim: (partial: Partial<AstroSimConfig>) => void;
  onToggleScanRecording: () => void;
  onClearScan: () => void;
  presetId: AstroPresetId;
  customRestFreqMHz: string;
  onChangeCustomRestFreqMHz: (val: string) => void;
  dishAzDeg: number;
  dishElDeg: number;
  onChangeDishPointing: (azDeg: number, elDeg: number) => void;
}

export const AstronomyView: React.FC<AstronomyViewProps> = ({
  isConnected,
  isSyntheticSource,
  centerFreqHz,
  sampleRateHz,
  rxPos,
  radiometerConfig,
  radiometerSnapshot,
  astroSimConfig,
  isMobile = false,
  getSimUtcMs,
  scanRecording,
  scanSlices,
  onLaunchMilkyWaySim,
  onTunePreset,
  onUpdateRadiometer,
  onCaptureReference,
  onClearReference,
  onResetIntegration,
  onUpdateAstroSim,
  onToggleScanRecording,
  onClearScan,
  presetId,
  customRestFreqMHz,
  onChangeCustomRestFreqMHz,
  dishAzDeg,
  dishElDeg,
  onChangeDishPointing,
}) => {
  const specCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const imgCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [xAxisMode, setXAxisMode] = useState<'velocity' | 'frequency'>('velocity');
  const [yAxisUnit, setYAxisUnit] = useState<'db' | 'kelvin'>('db');
  const [smoothBins, setSmoothBins] = useState<number>(8);
  const [showRawNoise, setShowRawNoise] = useState<boolean>(false);
  const [paletteId, setPaletteId] = useState<AstroPaletteId>('inferno');
  const [minDb, setMinDb] = useState<number>(-0.1);
  const [maxDb, setMaxDb] = useState<number>(1.6);
  const [guideOpen, setGuideOpen] = useState<boolean>(false);
  const [skyOpen, setSkyOpen] = useState<boolean>(false);
  const [mobileAimOpen, setMobileAimOpen] = useState<boolean>(false);
  const [specHover, setSpecHover] = useState<{
    xCss: number;
    freqHz: number;
    velKmS: number;
    valDb: number;
    valK: number;
  } | null>(null);
  const [imgHover, setImgHover] = useState<{
    xCss: number;
    yCss: number;
    slice: AstroScanSlice;
    velKmS: number;
    valDb: number;
  } | null>(null);

  const preset = useMemo(
    () => ASTRO_PRESETS.find((p) => p.id === presetId) ?? ASTRO_PRESETS[0],
    [presetId],
  );
  const restFreqHz = useMemo(() => {
    if (presetId === 'custom') {
      const parsed = Number.parseFloat(customRestFreqMHz);
      if (Number.isFinite(parsed) && parsed > 1) return parsed * 1_000_000;
    }
    return preset.restFreqHz;
  }, [presetId, customRestFreqMHz, preset]);

  const obsLat = rxPos?.lat ?? 51.5;
  const obsLon = rxPos?.lon ?? -0.1;

  // Live pointing clock (tracks simulated time-lapse clock when Astro Sim is active, else real UTC)
  const [clockTick, setClockTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setClockTick((t) => t + 1), 350);
    return () => clearInterval(id);
  }, []);

  const currentPointing = useMemo(() => {
    void clockTick;
    const utcMs = isSyntheticSource && astroSimConfig.enabled ? getSimUtcMs() : Date.now();
    return computeSkyPointing(dishElDeg, dishAzDeg, obsLat, obsLon, utcMs);
  }, [clockTick, isSyntheticSource, astroSimConfig.enabled, getSimUtcMs, dishElDeg, dishAzDeg, obsLat, obsLon]);

  const paletteLut = useMemo(() => buildPaletteLut(paletteId), [paletteId]);

  const dbToKelvin = (deltaDb: number): number =>
    (Math.pow(10, deltaDb / 10) - 1) * radiometerConfig.tSysKelvin;

  const smoothedCalibratedDb = useMemo(() => {
    if (!radiometerSnapshot || radiometerSnapshot.calibratedDb.length === 0) return null;
    return boxcarSmoothSpectrum(radiometerSnapshot.calibratedDb, smoothBins);
  }, [radiometerSnapshot, smoothBins]);

  const smoothedNoiseRmsDb = useMemo(() => {
    if (!smoothedCalibratedDb || smoothedCalibratedDb.length < 24) return 0;
    const n = smoothedCalibratedDb.length;
    let sum = 0;
    let count = 0;
    const a1 = Math.floor(n * 0.06);
    const b1 = Math.floor(n * 0.2);
    const a2 = Math.ceil(n * 0.8);
    const b2 = Math.ceil(n * 0.94);
    for (let i = a1; i < b1; i++) {
      sum += smoothedCalibratedDb[i];
      count++;
    }
    for (let i = a2; i < b2; i++) {
      sum += smoothedCalibratedDb[i];
      count++;
    }
    const mean = count > 0 ? sum / count : 0;
    let v = 0;
    for (let i = a1; i < b1; i++) {
      const d = smoothedCalibratedDb[i] - mean;
      v += d * d;
    }
    for (let i = a2; i < b2; i++) {
      const d = smoothedCalibratedDb[i] - mean;
      v += d * d;
    }
    return count > 1 ? Math.sqrt(v / (count - 1)) : 0;
  }, [smoothedCalibratedDb]);

  // Compute live peak inside the spectral window
  const peakInfo = useMemo(() => {
    if (!radiometerSnapshot || !smoothedCalibratedDb || smoothedCalibratedDb.length === 0) return null;
    const arr = smoothedCalibratedDb;
    const n = arr.length;
    const i0 = Math.floor(n * 0.12);
    const i1 = Math.ceil(n * 0.88);
    let bestVal = -Infinity;
    let bestIdx = n >> 1;
    for (let i = i0; i < i1; i++) {
      if (arr[i] > bestVal) {
        bestVal = arr[i];
        bestIdx = i;
      }
    }
    const freqHz =
      radiometerSnapshot.centerFreqHz -
      radiometerSnapshot.sampleRateHz * 0.5 +
      (bestIdx / Math.max(1, n - 1)) * radiometerSnapshot.sampleRateHz;
    const velKmS = freqToVelocityKmS(freqHz, restFreqHz) + currentPointing.vLsrCorrKmS;
    return {
      valDb: bestVal,
      valK: dbToKelvin(bestVal),
      freqHz,
      velKmS,
    };
  }, [radiometerSnapshot, smoothedCalibratedDb, restFreqHz, currentPointing.vLsrCorrKmS, radiometerConfig.tSysKelvin]);

  const handleAutoContrast = () => {
    if (scanSlices.length === 0) return;
    let lo = Infinity;
    let hi = -Infinity;
    for (const s of scanSlices) {
      if (preset.mode === 'continuum') {
        if (s.continuumDb < lo) lo = s.continuumDb;
        if (s.continuumDb > hi) hi = s.continuumDb;
      } else {
        for (let i = 0; i < s.velProfileDb.length; i++) {
          const v = s.velProfileDb[i];
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
      }
    }
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) return;
    const span = Math.max(0.25, hi - lo);
    setMinDb(Number((lo + span * 0.05).toFixed(2)));
    setMaxDb(Number((hi + span * 0.05).toFixed(2)));
  };

  // ---------------------------------------------------------------------------
  // 1. Render Upper Pane: High-DPI Integrated Spectrum Plot
  // ---------------------------------------------------------------------------
  useEffect(() => {
    const canvas = specCanvasRef.current;
    if (!canvas) return;
    let rafId = 0;

    const render = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(1, Math.round(rect.width * dpr));
      const h = Math.max(1, Math.round(rect.height * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const padL = 52 * dpr;
      const padR = 14 * dpr;
      const padT = 14 * dpr;
      const padB = 24 * dpr;
      const plotW = Math.max(1, w - padL - padR);
      const plotH = Math.max(1, h - padT - padB);

      ctx.fillStyle = '#050912';
      ctx.fillRect(0, 0, w, h);

      const snap = radiometerSnapshot;
      const fs = snap?.sampleRateHz ?? sampleRateHz;
      const cf = snap?.centerFreqHz ?? centerFreqHz;

      // Determine Y-axis bounds dynamically (with clean headroom)
      let yMin = yAxisUnit === 'db' ? -0.4 : -8;
      let yMax = yAxisUnit === 'db' ? 1.8 : 42;
      if (smoothedCalibratedDb && smoothedCalibratedDb.length > 0) {
        const arr = smoothedCalibratedDb;
        const i0 = Math.floor(arr.length * 0.06);
        const i1 = Math.ceil(arr.length * 0.94);
        let lo = Infinity;
        let hi = -Infinity;
        for (let i = i0; i < i1; i++) {
          const val = yAxisUnit === 'db' ? arr[i] : dbToKelvin(arr[i]);
          if (val < lo) lo = val;
          if (val > hi) hi = val;
        }
        if (Number.isFinite(lo) && Number.isFinite(hi)) {
          yMin = Math.min(yMin, lo - (yAxisUnit === 'db' ? 0.2 : 4));
          yMax = Math.max(yMax, hi + (yAxisUnit === 'db' ? 0.35 : 8));
        }
      }

      const valToY = (v: number) =>
        padT + (1 - Math.max(0, Math.min(1, (v - yMin) / Math.max(1e-6, yMax - yMin)))) * plotH;

      // Grid lines (Y)
      ctx.font = `${Math.round(9.5 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      const ySteps = 4;
      for (let s = 0; s <= ySteps; s++) {
        const v = yMin + (s / ySteps) * (yMax - yMin);
        const y = valToY(v);
        ctx.strokeStyle = 'rgba(30, 45, 74, 0.55)';
        ctx.lineWidth = Math.max(1, dpr);
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(padL + plotW, y);
        ctx.stroke();

        ctx.fillStyle = 'rgba(148, 163, 184, 0.8)';
        const lbl = yAxisUnit === 'db' ? `${v >= 0 ? '+' : ''}${v.toFixed(2)}` : `${v.toFixed(0)}K`;
        ctx.fillText(lbl, padL - 6 * dpr, y);
      }

      // Zero baseline highlight
      const zeroY = valToY(0);
      if (zeroY >= padT && zeroY <= padT + plotH) {
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
        ctx.setLineDash([4 * dpr, 4 * dpr]);
        ctx.beginPath();
        ctx.moveTo(padL, zeroY);
        ctx.lineTo(padL + plotW, zeroY);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // X-axis mapping: Velocity (V_LSR: -velSpan..+velSpan left-to-right) or Frequency (MHz)
      const velSpan = preset.mode === 'spectral' ? preset.velocitySpanKmS : 200;
      const useVel = xAxisMode === 'velocity' && preset.mode === 'spectral';

      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      const xTicks = 6;
      for (let t = 0; t <= xTicks; t++) {
        const frac = t / xTicks;
        const x = padL + frac * plotW;
        ctx.strokeStyle = 'rgba(30, 45, 74, 0.5)';
        ctx.beginPath();
        ctx.moveTo(x, padT);
        ctx.lineTo(x, padT + plotH);
        ctx.stroke();

        ctx.fillStyle = 'rgba(148, 163, 184, 0.82)';
        if (useVel) {
          const vel = -velSpan + frac * (2 * velSpan);
          ctx.fillText(`${vel > 0 ? '+' : ''}${Math.round(vel)} km/s`, x, padT + plotH + 5 * dpr);
        } else {
          const fMHz = (cf - fs * 0.5 + frac * fs) / 1_000_000;
          ctx.fillText(`${fMHz.toFixed(3)}`, x, padT + plotH + 5 * dpr);
        }
      }

      // Rest-frequency (0 km/s) dashed marker
      let restX = -1;
      if (useVel) {
        restX = padL + plotW * 0.5;
      } else {
        const restObsHz = velocityToFreqHz(-currentPointing.vLsrCorrKmS, restFreqHz);
        const fFrac = (restObsHz - (cf - fs * 0.5)) / Math.max(1, fs);
        if (fFrac >= 0 && fFrac <= 1) restX = padL + fFrac * plotW;
      }
      if (restX >= padL && restX <= padL + plotW) {
        ctx.save();
        ctx.strokeStyle = 'rgba(251, 191, 36, 0.65)';
        ctx.setLineDash([4 * dpr, 3 * dpr]);
        ctx.lineWidth = Math.max(1, 1.2 * dpr);
        ctx.beginPath();
        ctx.moveTo(restX, padT);
        ctx.lineTo(restX, padT + plotH);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = '#fde68a';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillText(
          preset.mode === 'spectral' ? '0 km/s (Rest)' : 'Center',
          restX + 4 * dpr,
          padT + 2 * dpr,
        );
        ctx.restore();
      }

      // Plot traces if snapshot is available
      if (snap && smoothedCalibratedDb && smoothedCalibratedDb.length > 0) {
        const cal = smoothedCalibratedDb;
        const rawInst = snap.instantDb;
        const n = cal.length;
        const startF = cf - fs * 0.5;

        const binAtScreenFrac = (frac: number): number => {
          if (useVel) {
            const vLsr = -velSpan + frac * (2 * velSpan);
            const vObs = vLsr - currentPointing.vLsrCorrKmS;
            const fHz = velocityToFreqHz(vObs, restFreqHz);
            return ((fHz - startF) / Math.max(1, fs)) * (n - 1);
          }
          return frac * (n - 1);
        };

        // Faint instantaneous single-frame noise trace (offset to match raw baseline)
        if (showRawNoise && rawInst.length === n) {
          let wingMean = 0;
          let wc = 0;
          for (let i = Math.floor(n * 0.08); i < Math.floor(n * 0.2); i++) {
            wingMean += rawInst[i];
            wc++;
          }
          wingMean = wc > 0 ? wingMean / wc : 0;

          ctx.save();
          ctx.beginPath();
          ctx.rect(padL, padT, plotW, plotH);
          ctx.clip();
          ctx.strokeStyle = 'rgba(148, 163, 184, 0.24)';
          ctx.lineWidth = Math.max(1, dpr);
          ctx.beginPath();
          const steps = Math.min(480, Math.round(plotW / dpr));
          let started = false;
          for (let s = 0; s <= steps; s++) {
            const frac = s / steps;
            const bIdx = Math.round(binAtScreenFrac(frac));
            if (bIdx < 0 || bIdx >= n) continue;
            const dDb = rawInst[bIdx] - wingMean;
            const val = yAxisUnit === 'db' ? dDb : dbToKelvin(dDb);
            const x = padL + frac * plotW;
            const y = valToY(val);
            if (!started) {
              ctx.moveTo(x, y);
              started = true;
            } else {
              ctx.lineTo(x, y);
            }
          }
          ctx.stroke();
          ctx.restore();
        }

        // Main integrated spectrum curve + soft emission area fill
        ctx.save();
        ctx.beginPath();
        ctx.rect(padL, padT, plotW, plotH);
        ctx.clip();

        const steps = Math.min(600, Math.round(plotW));
        const pts: Array<{ x: number; y: number }> = [];
        for (let s = 0; s <= steps; s++) {
          const frac = s / steps;
          const bF = binAtScreenFrac(frac);
          if (bF < 1 || bF > n - 2) continue;
          const i0 = Math.floor(bF);
          const f = bF - i0;
          const dDb = cal[i0] * (1 - f) + cal[i0 + 1] * f;
          const val = yAxisUnit === 'db' ? dDb : dbToKelvin(dDb);
          pts.push({ x: padL + frac * plotW, y: valToY(val) });
        }

        if (pts.length > 1) {
          // Soft gradient fill under curve down to zero line
          const fillGrad = ctx.createLinearGradient(0, padT, 0, zeroY);
          fillGrad.addColorStop(0, 'rgba(56, 189, 248, 0.34)');
          fillGrad.addColorStop(1, 'rgba(56, 189, 248, 0.02)');
          ctx.beginPath();
          ctx.moveTo(pts[0].x, zeroY);
          for (const pt of pts) ctx.lineTo(pt.x, pt.y);
          ctx.lineTo(pts[pts.length - 1].x, zeroY);
          ctx.closePath();
          ctx.fillStyle = fillGrad;
          ctx.fill();

          // Bright main integrated line
          ctx.beginPath();
          ctx.moveTo(pts[0].x, pts[0].y);
          for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = Math.max(1.5, 1.8 * dpr);
          ctx.stroke();
        }
        ctx.restore();
      } else {
        ctx.fillStyle = 'rgba(148, 163, 184, 0.72)';
        ctx.font = `${Math.round(12 * dpr)}px -apple-system, BlinkMacSystemFont, "Inter", sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(
          isConnected
            ? 'Integrating linear power frames…'
            : 'Click "Launch Milky Way HI Simulator" above (or connect an RTL-SDR) to begin integration',
          padL + plotW * 0.5,
          padT + plotH * 0.5,
        );
      }

      // Hover crosshair
      if (specHover) {
        const hx = specHover.xCss * dpr;
        if (hx >= padL && hx <= padL + plotW) {
          ctx.strokeStyle = 'rgba(226, 232, 240, 0.55)';
          ctx.lineWidth = Math.max(1, dpr);
          ctx.beginPath();
          ctx.moveTo(hx, padT);
          ctx.lineTo(hx, padT + plotH);
          ctx.stroke();
        }
      }
    };

    const kick = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(render);
    };
    kick();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(kick) : null;
    ro?.observe(canvas);
    return () => {
      cancelAnimationFrame(rafId);
      ro?.disconnect();
    };
  }, [
    radiometerSnapshot,
    smoothedCalibratedDb,
    sampleRateHz,
    centerFreqHz,
    xAxisMode,
    yAxisUnit,
    showRawNoise,
    preset,
    restFreqHz,
    currentPointing.vLsrCorrKmS,
    radiometerConfig.tSysKelvin,
    specHover,
    isConnected,
  ]);

  // ---------------------------------------------------------------------------
  // 2. Render Lower Pane: 2D Drift-Scan "Radio Astrophotography" Canvas
  // ---------------------------------------------------------------------------
  useEffect(() => {
    const canvas = imgCanvasRef.current;
    if (!canvas) return;
    let rafId = 0;

    const render = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(1, Math.round(rect.width * dpr));
      const h = Math.max(1, Math.round(rect.height * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const padL = 58 * dpr;
      const padR = 54 * dpr; // room for vertical colorbar legend
      const padT = 12 * dpr;
      const padB = 26 * dpr;
      const plotW = Math.max(1, w - padL - padR);
      const plotH = Math.max(1, h - padT - padB);

      ctx.fillStyle = '#04070f';
      ctx.fillRect(0, 0, w, h);

      // Frame border
      ctx.strokeStyle = 'rgba(30, 45, 74, 0.85)';
      ctx.lineWidth = Math.max(1, dpr);
      ctx.strokeRect(padL, padT, plotW, plotH);

      const rangeDb = Math.max(0.05, maxDb - minDb);

      if (scanSlices.length === 0) {
        ctx.fillStyle = 'rgba(148, 163, 184, 0.72)';
        ctx.font = `${Math.round(12 * dpr)}px -apple-system, BlinkMacSystemFont, "Inter", sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(
          scanRecording
            ? 'Recording drift-scan — waiting for first completed integration slice…'
            : 'Press "● Record Scan" to paint a 2D Radio Drift-Scan Image (RA / Galactic l vs. Doppler Velocity)',
          padL + plotW * 0.5,
          padT + plotH * 0.5,
        );
      } else if (preset.mode === 'continuum') {
        // Continuum mode: false-color thermal heat strip + total-power transit curve
        const cols = scanSlices.length;
        const colW = plotW / Math.max(1, cols);
        for (let c = 0; c < cols; c++) {
          const s = scanSlices[c];
          const norm = Math.max(0, Math.min(1, (s.continuumDb - minDb) / rangeDb));
          const li = Math.round(norm * 255) * 3;
          ctx.fillStyle = `rgb(${paletteLut[li]},${paletteLut[li + 1]},${paletteLut[li + 2]})`;
          ctx.fillRect(padL + c * colW, padT, Math.ceil(colW) + 0.5, plotH);
        }

        // Overlay bright white transit power curve
        ctx.strokeStyle = 'rgba(248, 250, 252, 0.92)';
        ctx.lineWidth = Math.max(1.5, 2 * dpr);
        ctx.beginPath();
        for (let c = 0; c < cols; c++) {
          const s = scanSlices[c];
          const norm = Math.max(0, Math.min(1, (s.continuumDb - minDb) / rangeDb));
          const x = padL + (c + 0.5) * colW;
          const y = padT + (1 - norm) * plotH;
          if (c === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      } else {
        // Spectral-Line 2D Radio Image (X = Drift Slices, Y = Doppler Velocity V_LSR)
        const cols = scanSlices.length;
        const rows = scanSlices[0].velProfileDb.length;
        const off = document.createElement('canvas');
        off.width = cols;
        off.height = rows;
        const offCtx = off.getContext('2d');
        if (offCtx) {
          const imgData = offCtx.createImageData(cols, rows);
          const data = imgData.data;
          for (let c = 0; c < cols; c++) {
            const prof = scanSlices[c].velProfileDb;
            for (let r = 0; r < rows; r++) {
              const norm = Math.max(0, Math.min(1, (prof[r] - minDb) / rangeDb));
              const li = Math.round(norm * 255) * 3;
              const pIdx = (r * cols + c) * 4;
              data[pIdx] = paletteLut[li];
              data[pIdx + 1] = paletteLut[li + 1];
              data[pIdx + 2] = paletteLut[li + 2];
              data[pIdx + 3] = 255;
            }
          }
          offCtx.putImageData(imgData, 0, 0);
          ctx.imageSmoothingEnabled = true;
          ctx.drawImage(off, padL, padT, plotW, plotH);
        }

        // Dashed 0 km/s Galactic Rest Velocity centerline
        const midY = padT + plotH * 0.5;
        ctx.strokeStyle = 'rgba(251, 191, 36, 0.55)';
        ctx.setLineDash([5 * dpr, 4 * dpr]);
        ctx.lineWidth = Math.max(1, dpr);
        ctx.beginPath();
        ctx.moveTo(padL, midY);
        ctx.lineTo(padL + plotW, midY);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // Y-Axis Ticks (Doppler Velocity or Continuum ΔdB)
      ctx.font = `${Math.round(9.5 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = 'rgba(148, 163, 184, 0.85)';
      const velSpan = preset.velocitySpanKmS || 180;
      for (let i = 0; i <= 4; i++) {
        const frac = i / 4;
        const y = padT + frac * plotH;
        const label =
          preset.mode === 'continuum'
            ? `${(maxDb - frac * rangeDb).toFixed(2)} dB`
            : `${Math.round(-velSpan + frac * 2 * velSpan)} km/s`;
        ctx.fillText(label, padL - 6 * dpr, y);
      }

      // X-Axis Ticks (Right Ascension & Galactic Longitude of slices)
      if (scanSlices.length > 0) {
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        const tickCount = Math.min(6, scanSlices.length);
        for (let t = 0; t < tickCount; t++) {
          const idx =
            tickCount === 1
              ? 0
              : Math.round((t / (tickCount - 1)) * (scanSlices.length - 1));
          const sl = scanSlices[idx];
          const x =
            padL +
            ((idx + 0.5) / Math.max(1, scanSlices.length)) * plotW;
          const raH = Math.floor(sl.pointing.raHours);
          const raM = Math.floor((sl.pointing.raHours - raH) * 60);
          const txt = `RA ${String(raH).padStart(2, '0')}h${String(raM).padStart(2, '0')} · l=${Math.round(sl.pointing.galLDeg)}°`;
          ctx.fillText(txt, Math.max(padL + 42 * dpr, Math.min(padL + plotW - 42 * dpr, x)), padT + plotH + 6 * dpr);
        }
      }

      // Right-hand Vertical Colorbar Legend
      const cbX = padL + plotW + 10 * dpr;
      const cbW = 10 * dpr;
      for (let py = 0; py < Math.round(plotH); py++) {
        const norm = 1 - py / Math.max(1, Math.round(plotH) - 1);
        const li = Math.round(norm * 255) * 3;
        ctx.fillStyle = `rgb(${paletteLut[li]},${paletteLut[li + 1]},${paletteLut[li + 2]})`;
        ctx.fillRect(cbX, padT + py, cbW, 1.5);
      }
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.4)';
      ctx.strokeRect(cbX, padT, cbW, plotH);

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = 'rgba(148, 163, 184, 0.85)';
      ctx.fillText(`${maxDb.toFixed(1)}`, cbX + cbW + 4 * dpr, padT + 4 * dpr);
      ctx.fillText(`${((maxDb + minDb) * 0.5).toFixed(1)}`, cbX + cbW + 4 * dpr, padT + plotH * 0.5);
      ctx.fillText(`${minDb.toFixed(1)}`, cbX + cbW + 4 * dpr, padT + plotH - 4 * dpr);

      // Hover crosshair
      if (imgHover) {
        const hx = imgHover.xCss * dpr;
        const hy = imgHover.yCss * dpr;
        if (hx >= padL && hx <= padL + plotW && hy >= padT && hy <= padT + plotH) {
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.6)';
          ctx.lineWidth = Math.max(1, dpr);
          ctx.beginPath();
          ctx.moveTo(hx, padT);
          ctx.lineTo(hx, padT + plotH);
          ctx.moveTo(padL, hy);
          ctx.lineTo(padL + plotW, hy);
          ctx.stroke();
        }
      }
    };

    const kick = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(render);
    };
    kick();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(kick) : null;
    ro?.observe(canvas);
    return () => {
      cancelAnimationFrame(rafId);
      ro?.disconnect();
    };
  }, [scanSlices, paletteLut, minDb, maxDb, preset, scanRecording, imgHover]);

  // ---------------------------------------------------------------------------
  // Pointer Hover Readouts
  // ---------------------------------------------------------------------------
  const handleSpecMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = specCanvasRef.current;
    const snap = radiometerSnapshot;
    const cal = smoothedCalibratedDb;
    if (!canvas || !snap || !cal) return;
    const rect = canvas.getBoundingClientRect();
    const xCss = e.clientX - rect.left;
    const padL = 52;
    const padR = 14;
    const plotW = Math.max(1, rect.width - padL - padR);
    const frac = (xCss - padL) / plotW;
    if (frac < 0 || frac > 1) {
      setSpecHover(null);
      return;
    }

    const useVel = xAxisMode === 'velocity' && preset.mode === 'spectral';
    const velSpan = preset.velocitySpanKmS || 180;
    const startF = snap.centerFreqHz - snap.sampleRateHz * 0.5;
    let freqHz: number;
    let velKmS: number;
    if (useVel) {
      velKmS = -velSpan + frac * 2 * velSpan;
      freqHz = velocityToFreqHz(velKmS - currentPointing.vLsrCorrKmS, restFreqHz);
    } else {
      freqHz = startF + frac * snap.sampleRateHz;
      velKmS = freqToVelocityKmS(freqHz, restFreqHz) + currentPointing.vLsrCorrKmS;
    }
    const idx = Math.max(
      0,
      Math.min(
        cal.length - 1,
        Math.round(((freqHz - startF) / Math.max(1, snap.sampleRateHz)) * (cal.length - 1)),
      ),
    );
    const valDb = cal[idx];
    setSpecHover({ xCss, freqHz, velKmS, valDb, valK: dbToKelvin(valDb) });
  };

  const handleImgMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = imgCanvasRef.current;
    if (!canvas || scanSlices.length === 0) return;
    const rect = canvas.getBoundingClientRect();
    const xCss = e.clientX - rect.left;
    const yCss = e.clientY - rect.top;
    const padL = 58;
    const padR = 54;
    const padT = 12;
    const padB = 26;
    const plotW = Math.max(1, rect.width - padL - padR);
    const plotH = Math.max(1, rect.height - padT - padB);
    const xFrac = (xCss - padL) / plotW;
    const yFrac = (yCss - padT) / plotH;
    if (xFrac < 0 || xFrac > 1 || yFrac < 0 || yFrac > 1) {
      setImgHover(null);
      return;
    }
    const colIdx = Math.min(scanSlices.length - 1, Math.floor(xFrac * scanSlices.length));
    const slice = scanSlices[colIdx];
    const rowIdx = Math.min(
      slice.velProfileDb.length - 1,
      Math.floor(yFrac * slice.velProfileDb.length),
    );
    const velKmS = -slice.velSpanKmS + yFrac * 2 * slice.velSpanKmS;
    const valDb = preset.mode === 'continuum' ? slice.continuumDb : slice.velProfileDb[rowIdx];
    setImgHover({ xCss, yCss, slice, velKmS, valDb });
  };

  // ---------------------------------------------------------------------------
  // Publication-Grade Annotated PNG & CSV Export
  // ---------------------------------------------------------------------------
  const handleExportPng = () => {
    if (scanSlices.length === 0) return;
    const out = document.createElement('canvas');
    out.width = 1200;
    out.height = 640;
    const ctx = out.getContext('2d');
    if (!ctx) return;

    ctx.fillStyle = '#04070f';
    ctx.fillRect(0, 0, out.width, out.height);

    // Header Title & Observatory Metadata
    ctx.fillStyle = '#e2e8f0';
    ctx.font = '700 20px -apple-system, BlinkMacSystemFont, "Inter", sans-serif';
    ctx.fillText(`WebSDR Radio Astronomy — ${preset.name}`, 28, 34);

    ctx.fillStyle = '#94a3b8';
    ctx.font = '13px ui-monospace, SFMono-Regular, Menlo, monospace';
    const meta = `Observer ${obsLat.toFixed(3)}°, ${obsLon.toFixed(3)}°  ·  Dish Az ${dishAzDeg}° / El ${dishElDeg}°  ·  Rest ${(restFreqHz / 1_000_000).toFixed(4)} MHz  ·  ${scanSlices.length} slices${isSyntheticSource && astroSimConfig.enabled ? '  [SIMULATED]' : ''}`;
    ctx.fillText(meta, 28, 56);

    const padL = 78;
    const padR = 76;
    const padT = 76;
    const padB = 58;
    const plotW = out.width - padL - padR;
    const plotH = out.height - padT - padB;
    const rangeDb = Math.max(0.05, maxDb - minDb);

    // Render 2D image
    const cols = scanSlices.length;
    const rows = scanSlices[0].velProfileDb.length;
    const off = document.createElement('canvas');
    off.width = cols;
    off.height = rows;
    const offCtx = off.getContext('2d');
    if (offCtx) {
      const imgData = offCtx.createImageData(cols, rows);
      const data = imgData.data;
      for (let c = 0; c < cols; c++) {
        const s = scanSlices[c];
        for (let r = 0; r < rows; r++) {
          const v = preset.mode === 'continuum' ? s.continuumDb : s.velProfileDb[r];
          const norm = Math.max(0, Math.min(1, (v - minDb) / rangeDb));
          const li = Math.round(norm * 255) * 3;
          const idx = (r * cols + c) * 4;
          data[idx] = paletteLut[li];
          data[idx + 1] = paletteLut[li + 1];
          data[idx + 2] = paletteLut[li + 2];
          data[idx + 3] = 255;
        }
      }
      offCtx.putImageData(imgData, 0, 0);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(off, padL, padT, plotW, plotH);
    }

    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(padL, padT, plotW, plotH);

    // Y ticks
    ctx.fillStyle = '#cbd5e1';
    ctx.font = '12px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    const velSpan = preset.velocitySpanKmS || 180;
    for (let i = 0; i <= 4; i++) {
      const f = i / 4;
      const y = padT + f * plotH;
      ctx.fillText(
        preset.mode === 'continuum'
          ? `${(maxDb - f * rangeDb).toFixed(2)} dB`
          : `${Math.round(-velSpan + f * 2 * velSpan)} km/s`,
        padL - 8,
        y,
      );
    }

    // X ticks
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    const tickCount = Math.min(6, scanSlices.length);
    for (let t = 0; t < tickCount; t++) {
      const idx =
        tickCount === 1 ? 0 : Math.round((t / (tickCount - 1)) * (scanSlices.length - 1));
      const sl = scanSlices[idx];
      const x = padL + ((idx + 0.5) / Math.max(1, scanSlices.length)) * plotW;
      const raH = Math.floor(sl.pointing.raHours);
      const raM = Math.floor((sl.pointing.raHours - raH) * 60);
      ctx.fillText(
        `RA ${String(raH).padStart(2, '0')}h${String(raM).padStart(2, '0')} (l=${Math.round(sl.pointing.galLDeg)}°)`,
        x,
        padT + plotH + 10,
      );
    }

    // Colorbar
    const cbX = padL + plotW + 14;
    const cbW = 14;
    for (let py = 0; py < plotH; py++) {
      const norm = 1 - py / Math.max(1, plotH - 1);
      const li = Math.round(norm * 255) * 3;
      ctx.fillStyle = `rgb(${paletteLut[li]},${paletteLut[li + 1]},${paletteLut[li + 2]})`;
      ctx.fillRect(cbX, padT + py, cbW, 1.5);
    }
    ctx.strokeRect(cbX, padT, cbW, plotH);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#cbd5e1';
    ctx.fillText(`${maxDb.toFixed(2)} dB`, cbX + cbW + 6, padT + 4);
    ctx.fillText(`${minDb.toFixed(2)} dB`, cbX + cbW + 6, padT + plotH - 4);

    const a = document.createElement('a');
    a.href = out.toDataURL('image/png');
    a.download = `websdr-astro-${preset.id}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.png`;
    a.click();
  };

  const handleExportCsv = () => {
    if (scanSlices.length === 0) return;
    const header =
      'slice,utc_iso,lst_hr,ra_deg,dec_deg,gal_l_deg,gal_b_deg,continuum_db,continuum_k,peak_db,peak_vlsr_kms,frames';
    const rows = scanSlices.map((s, idx) =>
      [
        idx + 1,
        new Date(s.utcMs).toISOString(),
        s.pointing.lstHours.toFixed(4),
        s.pointing.raDeg.toFixed(3),
        s.pointing.decDeg.toFixed(3),
        s.pointing.galLDeg.toFixed(3),
        s.pointing.galBDeg.toFixed(3),
        s.continuumDb.toFixed(4),
        s.continuumKelvin.toFixed(2),
        s.peakDb.toFixed(4),
        s.peakVelKmS.toFixed(2),
        s.frames,
      ].join(','),
    );
    const blob = new Blob([[header, ...rows].join('\n')], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `websdr-astro-${preset.id}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className={`astro-viewport ${isMobile ? 'is-mobile' : ''}`}>
      {isMobile ? (
        <>
          {/* Mobile Screen 06: Compact Top Astro Header */}
          <div className="m-astro-header">
            <select
              className="m-astro-preset-select"
              value={presetId}
              onChange={(e) => {
                const id = e.target.value as AstroPresetId;
                const p = ASTRO_PRESETS.find((x) => x.id === id) ?? ASTRO_PRESETS[0];
                onTunePreset(id, p.defaultCenterFreqHz);
              }}
              aria-label="Astronomy target preset"
            >
              {ASTRO_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="m-astro-pill sky"
              onClick={() => setSkyOpen(true)}
            >
              🌐 3D Sky
            </button>
            <button
              type="button"
              className="m-astro-pill"
              onClick={() => setGuideOpen(true)}
            >
              ?
            </button>
            {!isConnected ? (
              <button
                type="button"
                className="m-astro-pill play"
                onClick={onLaunchMilkyWaySim}
              >
                ▶ Sim
              </button>
            ) : (
              <button
                type="button"
                className={`m-astro-pill ${scanRecording ? 'rec' : 'play'}`}
                onClick={onToggleScanRecording}
              >
                {scanRecording ? `● ${scanSlices.length}` : '● Scan'}
              </button>
            )}
          </div>

          {/* Live Galactic Coordinate Strip + Aim Drawer Toggle */}
          <div className="m-astro-coord-bar mono">
            <span className="astro-gal-coord">
              l={currentPointing.galLDeg.toFixed(1)}° b=
              {currentPointing.galBDeg >= 0 ? '+' : ''}
              {currentPointing.galBDeg.toFixed(1)}°
            </span>
            <span className="m-astro-azel">
              Az {Math.round(dishAzDeg)}° · El {Math.round(dishElDeg)}°
            </span>
            <button
              type="button"
              className={`m-astro-aim-btn ${mobileAimOpen ? 'active' : ''}`}
              onClick={() => setMobileAimOpen((o) => !o)}
            >
              Aim {mobileAimOpen ? '▴' : '▾'}
            </button>
          </div>

          {mobileAimOpen && (
            <div className="m-astro-aim-drawer">
              <div className="m-astro-aim-row">
                <span className="mono">Az {Math.round(dishAzDeg)}°</span>
                <input
                  type="range"
                  className="m-chunky-slider"
                  min={0}
                  max={360}
                  step={1}
                  value={dishAzDeg}
                  onChange={(e) => onChangeDishPointing(Number(e.target.value), dishElDeg)}
                />
              </div>
              <div className="m-astro-aim-row">
                <span className="mono">El {Math.round(dishElDeg)}°</span>
                <input
                  type="range"
                  className="m-chunky-slider"
                  min={0}
                  max={90}
                  step={1}
                  value={dishElDeg}
                  onChange={(e) => onChangeDishPointing(dishAzDeg, Number(e.target.value))}
                />
              </div>
            </div>
          )}
        </>
      ) : (
        <>
      {/* Row 1: Target Preset, Pointing & Live Sky Coordinates */}
      <div className="astro-toolbar">
        <div className="astro-group">
          <strong className="astro-title">Radio Astronomy</strong>
          <select
            className="alias-select"
            value={presetId}
            onChange={(e) => {
              const id = e.target.value as AstroPresetId;
              const p = ASTRO_PRESETS.find((x) => x.id === id) ?? ASTRO_PRESETS[0];
              onTunePreset(id, p.defaultCenterFreqHz);
            }}
            aria-label="Astronomy target preset"
          >
            {ASTRO_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          {presetId === 'custom' && (
            <input
              type="text"
              className="astro-num-input mono"
              style={{ width: '92px' }}
              value={customRestFreqMHz}
              onChange={(e) => onChangeCustomRestFreqMHz(e.target.value)}
              title="Rest frequency in MHz"
              aria-label="Custom rest frequency MHz"
            />
          )}
          {!isConnected && (
            <button
              type="button"
              className="btn-tiny btn-play"
              onClick={onLaunchMilkyWaySim}
              title="Start Demo Simulator tuned to 1420.406 MHz with simulated Milky Way HI spiral arms"
            >
              ▶ Launch Milky Way HI Simulator
            </button>
          )}
          {isConnected && !isSyntheticSource && (
            <span className="badge badge-live">LIVE RF</span>
          )}
          <button
            type="button"
            className="btn-tiny"
            onClick={() => setSkyOpen(true)}
            title="Open 3D globe showing your dish beam relative to Earth, the Sun, and the Milky Way"
          >
            🌐 Sky View
          </button>
          <button
            type="button"
            className="btn-tiny"
            onClick={() => setGuideOpen(true)}
            title="Open Radio Astronomy tutorial & colour legend"
          >
            ? Guide
          </button>
        </div>

        <div className="astro-group">
          <label className="astro-field">
            <span>Az°</span>
            <input
              type="number"
              className="astro-num-input mono"
              min={0}
              max={360}
              step={5}
              value={dishAzDeg}
              onChange={(e) => onChangeDishPointing(Number(e.target.value) || 0, dishElDeg)}
            />
          </label>
          <label className="astro-field">
            <span>El°</span>
            <input
              type="number"
              className="astro-num-input mono"
              min={0}
              max={90}
              step={5}
              value={dishElDeg}
              onChange={(e) => onChangeDishPointing(dishAzDeg, Number(e.target.value) || 0)}
            />
          </label>
          <div className="astro-sky-hud mono" title="Live sky coordinates in dish beam">
            <span>RA {formatRaHms(currentPointing.raHours)}</span>
            <span>Dec {formatDecDms(currentPointing.decDeg)}</span>
            <span className="astro-gal-coord">
              Gal l={currentPointing.galLDeg.toFixed(1)}° b=
              {currentPointing.galBDeg >= 0 ? '+' : ''}
              {currentPointing.galBDeg.toFixed(1)}°
            </span>
          </div>
        </div>
      </div>

      {/* Row 2: Simulator Bar (when Demo Simulator connected) + Integration / Calibration / Scan Controls */}
      <div className="astro-toolbar astro-toolbar-sub">
        {isSyntheticSource && (
          <div className="astro-group astro-sim-pill">
            <label className="astro-check">
              <input
                type="checkbox"
                checked={astroSimConfig.enabled}
                onChange={(e) => onUpdateAstroSim({ enabled: e.target.checked })}
              />
              <span>Milky Way Sim</span>
            </label>
            <div className="console-subtabs" role="group" aria-label="Simulator time-lapse speed">
              {[1, 60, 300, 900].map((spd) => (
                <button
                  key={spd}
                  type="button"
                  className={`btn-chip ${astroSimConfig.speedMultiplier === spd ? 'active' : ''}`}
                  onClick={() => onUpdateAstroSim({ speedMultiplier: spd })}
                  title={`Advance sky rotation at ${spd}× real time`}
                >
                  {spd}×
                </button>
              ))}
            </div>
            <button
              type="button"
              className={`btn-tiny ${astroSimConfig.coldLoad ? 'btn-warn' : ''}`}
              onClick={() => onUpdateAstroSim({ coldLoad: !astroSimConfig.coldLoad })}
              title="Simulate a 50 Ω terminator / cold-sky load so you can capture a clean bandpass reference baseline"
            >
              {astroSimConfig.coldLoad ? '50 Ω Load ON' : 'Sky Beam'}
            </button>
            <button
              type="button"
              className={`btn-tiny ${astroSimConfig.injectRfi ? 'btn-stop' : ''}`}
              onClick={() => onUpdateAstroSim({ injectRfi: !astroSimConfig.injectRfi })}
              title="Inject a simulated narrowband RFI birdie at +485 kHz"
            >
              RFI
            </button>
          </div>
        )}

        <div className="astro-group">
          <label className="astro-field" title="Linear-power integration slice duration">
            <span>Slice</span>
            <select
              className="alias-select"
              value={radiometerConfig.integrationSec}
              onChange={(e) => onUpdateRadiometer({ integrationSec: Number(e.target.value) })}
            >
              <option value={1}>1s (Fast)</option>
              <option value={2}>2s</option>
              <option value={5}>5s</option>
              <option value={15}>15s</option>
              <option value={30}>30s</option>
              <option value={60}>60s</option>
              <option value={0}>Continuous</option>
            </select>
          </label>
          <button
            type="button"
            className={`btn-tiny ${radiometerSnapshot?.hasReference ? 'btn-play' : ''}`}
            onClick={onCaptureReference}
            disabled={!radiometerSnapshot}
            title="Capture the current integrated spectrum as the flat-field reference baseline"
          >
            {radiometerSnapshot?.hasReference ? '✓ Ref Set' : 'Capture Ref'}
          </button>
          {radiometerSnapshot?.hasReference && (
            <button type="button" className="btn-tiny" onClick={onClearReference}>
              Clear Ref
            </button>
          )}
          <button
            type="button"
            className={`btn-tiny ${radiometerConfig.polyFlatten ? 'btn-play' : ''}`}
            onClick={() => onUpdateRadiometer({ polyFlatten: !radiometerConfig.polyFlatten })}
            title="Auto-fit a quadratic baseline to the outer passband wings to flatten IF ripple"
          >
            Poly Flatten
          </button>
          <button type="button" className="btn-tiny" onClick={onResetIntegration}>
            Reset Int
          </button>
        </div>

        <div className="astro-group" style={{ marginLeft: 'auto' }}>
          <button
            type="button"
            className={`btn-tiny ${scanRecording ? 'btn-stop' : 'btn-play'}`}
            onClick={onToggleScanRecording}
            disabled={!isConnected}
          >
            {scanRecording ? `■ Stop Scan (${scanSlices.length})` : `● Record Scan (${scanSlices.length})`}
          </button>
          {scanSlices.length > 0 && (
            <>
              <button type="button" className="btn-tiny" onClick={onClearScan}>
                Clear
              </button>
              <button type="button" className="btn-tiny" onClick={handleExportPng}>
                PNG
              </button>
              <button type="button" className="btn-tiny" onClick={handleExportCsv}>
                CSV
              </button>
            </>
          )}
        </div>
      </div>
        </>
      )}

      {/* Upper Pane: High-DPI Integrated Spectrum */}
      <div className="astro-pane astro-spec-pane">
        <div className="astro-pane-head">
          <div className="astro-group">
            <span className="packet-timeline-title">Integrated Spectrum</span>
            <div className="console-subtabs">
              {preset.mode === 'spectral' && (
                <>
                  <button
                    type="button"
                    className={`btn-chip ${xAxisMode === 'velocity' ? 'active' : ''}`}
                    onClick={() => setXAxisMode('velocity')}
                  >
                    V_LSR (km/s)
                  </button>
                  <button
                    type="button"
                    className={`btn-chip ${xAxisMode === 'frequency' ? 'active' : ''}`}
                    onClick={() => setXAxisMode('frequency')}
                  >
                    Freq (MHz)
                  </button>
                </>
              )}
              <button
                type="button"
                className={`btn-chip ${yAxisUnit === 'db' ? 'active' : ''}`}
                onClick={() => setYAxisUnit('db')}
              >
                ΔdB
              </button>
              <button
                type="button"
                className={`btn-chip ${yAxisUnit === 'kelvin' ? 'active' : ''}`}
                onClick={() => setYAxisUnit('kelvin')}
              >
                ΔK
              </button>
              <button
                type="button"
                className={`btn-chip ${showRawNoise ? 'active' : ''}`}
                onClick={() => setShowRawNoise((s) => !s)}
                title="Show faint single-frame raw noise trace behind the integrated curve"
              >
                Raw Trace
              </button>
              <span className="astro-field" style={{ marginLeft: '4px' }} title="Boxcar spectral bin smoothing to reduce per-bin thermal noise">
                <span>Smooth</span>
                {[1, 4, 8, 16].map((bw) => (
                  <button
                    key={bw}
                    type="button"
                    className={`btn-chip ${smoothBins === bw ? 'active' : ''}`}
                    onClick={() => setSmoothBins(bw)}
                  >
                    {bw}×
                  </button>
                ))}
              </span>
            </div>
          </div>

          <div className="astro-stats-readout mono">
            {specHover ? (
              <span>
                {specHover.velKmS >= 0 ? '+' : ''}
                {specHover.velKmS.toFixed(1)} km/s · {(specHover.freqHz / 1_000_000).toFixed(4)} MHz ·{' '}
                <strong>
                  {specHover.valDb >= 0 ? '+' : ''}
                  {specHover.valDb.toFixed(2)} dB ({specHover.valK >= 0 ? '+' : ''}
                  {specHover.valK.toFixed(1)} K)
                </strong>
              </span>
            ) : radiometerSnapshot ? (
              <span>
                {peakInfo && (
                  <>
                    Peak{' '}
                    <strong className="accent-text">
                      {peakInfo.valDb >= 0 ? '+' : ''}
                      {peakInfo.valDb.toFixed(2)} dB
                    </strong>{' '}
                    @ {peakInfo.velKmS >= 0 ? '+' : ''}
                    {peakInfo.velKmS.toFixed(1)} km/s ·{' '}
                  </>
                )}
                N={radiometerSnapshot.framesIntegrated.toLocaleString()} · σ=
                {smoothedNoiseRmsDb.toFixed(3)} dB
              </span>
            ) : (
              <span className="device-meta">Idle</span>
            )}
          </div>
        </div>

        <div className="astro-canvas-wrap">
          <canvas
            ref={specCanvasRef}
            className="fill-canvas"
            onMouseMove={handleSpecMove}
            onMouseLeave={() => setSpecHover(null)}
          />
          {isSyntheticSource && astroSimConfig.enabled && astroSimConfig.coldLoad && (
            <div className="astro-load-banner">
              50 Ω Load Active (Sky Blocked) — press <strong>Capture Ref</strong> to calibrate the
              receiver bandpass, then switch back to <strong>Sky Beam</strong>.
            </div>
          )}
        </div>
      </div>

      {/* Lower Pane: 2D Radio Drift-Scan Image */}
      <div className="astro-pane astro-img-pane">
        <div className="astro-pane-head">
          <div className="astro-group">
            <span className="packet-timeline-title">
              {preset.mode === 'continuum'
                ? 'Continuum Transit Strip'
                : '2D Drift-Scan Radio Image (RA / Gal l vs. V_LSR)'}
            </span>
            <select
              className="alias-select"
              value={paletteId}
              onChange={(e) => setPaletteId(e.target.value as AstroPaletteId)}
              aria-label="False color palette"
            >
              <option value="inferno">Inferno</option>
              <option value="viridis">Viridis</option>
              <option value="plasma">Plasma</option>
              <option value="hi_cyan">HI Cyan</option>
              <option value="grayscale">Grayscale</option>
            </select>
            <label className="astro-field">
              <span>Min</span>
              <input
                type="number"
                className="astro-num-input mono"
                step={0.1}
                value={minDb}
                onChange={(e) => setMinDb(Number(e.target.value))}
              />
            </label>
            <label className="astro-field">
              <span>Max</span>
              <input
                type="number"
                className="astro-num-input mono"
                step={0.1}
                value={maxDb}
                onChange={(e) => setMaxDb(Number(e.target.value))}
              />
            </label>
            <button type="button" className="btn-tiny" onClick={handleAutoContrast}>
              Auto
            </button>
          </div>

          <div className="astro-stats-readout mono">
            {imgHover ? (
              <span>
                RA {formatRaHms(imgHover.slice.pointing.raHours)} · l=
                {imgHover.slice.pointing.galLDeg.toFixed(1)}° b=
                {imgHover.slice.pointing.galBDeg >= 0 ? '+' : ''}
                {imgHover.slice.pointing.galBDeg.toFixed(1)}° ·{' '}
                {preset.mode === 'spectral' && `${imgHover.velKmS.toFixed(1)} km/s · `}
                <strong className="accent-text">
                  {imgHover.valDb >= 0 ? '+' : ''}
                  {imgHover.valDb.toFixed(2)} dB
                </strong>
              </span>
            ) : (
              <span className="device-meta">
                {scanSlices.length} / {MAX_SCAN_SLICES} slices
              </span>
            )}
          </div>
        </div>

        <div className="astro-canvas-wrap">
          <canvas
            ref={imgCanvasRef}
            className="fill-canvas"
            onMouseMove={handleImgMove}
            onMouseLeave={() => setImgHover(null)}
          />
        </div>
      </div>

      {/* Mobile Scrollable Calibration & Simulator Quick Deck */}
      {isMobile && (
        <div className="m-astro-deck">
          <div className="m-astro-deck-row">
            {isSyntheticSource && (
              <>
                <button
                  type="button"
                  className={`m-seg-pill ${astroSimConfig.enabled ? 'active' : ''}`}
                  onClick={() => onUpdateAstroSim({ enabled: !astroSimConfig.enabled })}
                >
                  Sim {astroSimConfig.speedMultiplier}×
                </button>
                <button
                  type="button"
                  className="m-seg-pill"
                  onClick={() => {
                    const speeds = [1, 60, 300, 900];
                    const idx = speeds.indexOf(astroSimConfig.speedMultiplier);
                    onUpdateAstroSim({ speedMultiplier: speeds[(idx + 1) % speeds.length] });
                  }}
                >
                  Speed ↻
                </button>
                <button
                  type="button"
                  className={`m-seg-pill ${astroSimConfig.coldLoad ? 'warn' : ''}`}
                  onClick={() => onUpdateAstroSim({ coldLoad: !astroSimConfig.coldLoad })}
                >
                  {astroSimConfig.coldLoad ? '50 Ω ON' : 'Sky Beam'}
                </button>
              </>
            )}
            <button
              type="button"
              className={`m-seg-pill ${radiometerConfig.polyFlatten ? 'active' : ''}`}
              onClick={() => onUpdateRadiometer({ polyFlatten: !radiometerConfig.polyFlatten })}
            >
              Poly Flat {radiometerConfig.polyFlatten ? '✓' : ''}
            </button>
            <button
              type="button"
              className="m-seg-pill"
              onClick={() => {
                const opts = [1, 4, 8, 16];
                const idx = opts.indexOf(smoothBins);
                setSmoothBins(opts[(idx + 1) % opts.length]);
              }}
            >
              Smooth {smoothBins}×
            </button>
            <button
              type="button"
              className={`m-seg-pill ${radiometerSnapshot?.hasReference ? 'active' : ''}`}
              onClick={onCaptureReference}
              disabled={!radiometerSnapshot}
            >
              {radiometerSnapshot?.hasReference ? '✓ Ref' : 'Cap Ref'}
            </button>
            <button type="button" className="m-seg-pill" onClick={onResetIntegration}>
              Reset
            </button>
            {scanSlices.length > 0 && (
              <button type="button" className="m-seg-pill" onClick={handleExportPng}>
                PNG
              </button>
            )}
          </div>
        </div>
      )}

      <AstronomyTutorialModal open={guideOpen} onClose={() => setGuideOpen(false)} />
      <AstronomySkyModal
        open={skyOpen}
        onClose={() => setSkyOpen(false)}
        latDeg={obsLat}
        lonDeg={obsLon}
        azDeg={dishAzDeg}
        elDeg={dishElDeg}
        isSimActive={isSyntheticSource && astroSimConfig.enabled}
        getUtcMs={() =>
          isSyntheticSource && astroSimConfig.enabled ? getSimUtcMs() : Date.now()
        }
        onChangeDishPointing={onChangeDishPointing}
      />
    </div>
  );
};
