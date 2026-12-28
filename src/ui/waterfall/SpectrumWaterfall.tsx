import React, { useEffect, useRef, useState } from 'react';
import {
  BAND_CATEGORY_COLORS,
  findBandsAtFrequency,
  getVisibleBands,
  type BandAllocation,
} from '../../data/bandPlan';
import type { RegionId } from '../../data/regionProfiles';
import {
  findNearestRfiMarker,
  getVisibleRfiMarkers,
  type RfiMarker,
} from '../../data/rfiMarkers';
import {
  findNearestVisibleLabel,
  LABEL_COLOR_PALETTES,
  type FrequencyLabel,
} from '../../sdr/labelsStore';
import type {
  DemodulatorMetadata,
  DisplayConfig,
  MonitorChannel,
  MonitorConfig,
} from '../../types/sdr';
import { WaterfallGlRenderer } from './waterfallGL';

export interface SpectrumWaterfallProps {
  centerFreqHz: number;
  vfoOffsetHz: number;
  sampleRateHz: number;
  bandwidthHz: number;
  modeMeta: DemodulatorMetadata;
  display: DisplayConfig;
  regionId?: RegionId;
  monitorChannels: readonly MonitorChannel[];
  monitorConfig: MonitorConfig;
  activeMonitorId: string | null;
  activeMonitorIds?: readonly string[];
  pinMode: boolean;
  labels?: readonly FrequencyLabel[];
  highlightedLabelId?: string | null;
  labelMode?: boolean;
  latestSpectrumRef: React.MutableRefObject<Float32Array | null>;
  spectrumVersionRef: React.MutableRefObject<number>;
  clearSignal: number;
  onTuneVfoOffset: (offsetHz: number) => void;
  onChangeBandwidth: (bwHz: number) => void;
  onChangeZoomPan: (zoom: number, panNormalized: number) => void;
  onPanCenterFrequency?: (centerFreqHz: number) => void;
  onAddMonitorAtFreq: (freqHz: number) => void;
  onAddLabelAtFreq?: (freqHz: number) => void;
}

type DragMode = 'none' | 'vfo' | 'pan' | 'bw-left' | 'bw-right';

function formatFreqTick(freqHz: number, spanHz: number): string {
  if (spanHz < 50_000) {
    return `${(freqHz / 1_000_000).toFixed(4)} MHz`;
  }
  if (spanHz < 500_000) {
    return `${(freqHz / 1_000_000).toFixed(3)} MHz`;
  }
  return `${(freqHz / 1_000_000).toFixed(2)} MHz`;
}

function chooseNiceStep(rawStepHz: number): number {
  const pow10 = Math.pow(10, Math.floor(Math.log10(Math.max(1, rawStepHz))));
  const frac = rawStepHz / pow10;
  if (frac <= 1) return pow10;
  if (frac <= 2) return 2 * pow10;
  if (frac <= 2.5) return 2.5 * pow10;
  if (frac <= 5) return 5 * pow10;
  return 10 * pow10;
}

function getPassbandBoundsHz(
  vfoOffsetHz: number,
  bandwidthHz: number,
  sideband: DemodulatorMetadata['sideband'],
): { lowHz: number; highHz: number } {
  if (sideband === 'upper') {
    return { lowHz: vfoOffsetHz, highHz: vfoOffsetHz + bandwidthHz };
  }
  if (sideband === 'lower') {
    return { lowHz: vfoOffsetHz - bandwidthHz, highHz: vfoOffsetHz };
  }
  return { lowHz: vfoOffsetHz - bandwidthHz / 2, highHz: vfoOffsetHz + bandwidthHz / 2 };
}

function clampPan(pan: number, zoom: number): number {
  const halfSpan = 0.5 / zoom;
  const maxPan = Math.max(0, 0.5 - halfSpan);
  return Math.max(-maxPan, Math.min(maxPan, pan));
}

export const SpectrumWaterfall: React.FC<SpectrumWaterfallProps> = ({
  centerFreqHz,
  vfoOffsetHz,
  sampleRateHz,
  bandwidthHz,
  modeMeta,
  display,
  regionId = 'global',
  monitorChannels,
  monitorConfig,
  activeMonitorId,
  activeMonitorIds,
  pinMode,
  labels = [],
  highlightedLabelId = null,
  labelMode = false,
  latestSpectrumRef,
  spectrumVersionRef,
  clearSignal,
  onTuneVfoOffset,
  onChangeBandwidth,
  onChangeZoomPan,
  onPanCenterFrequency,
  onAddMonitorAtFreq,
  onAddLabelAtFreq,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const spectrumCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const waterfallCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const waterfallOverlayRef = useRef<HTMLCanvasElement | null>(null);

  const rendererRef = useRef<WaterfallGlRenderer | null>(null);
  const peakHoldRef = useRef<Float32Array | null>(null);
  const lastConsumedVersionRef = useRef<number>(-1);
  const frameSkipCounterRef = useRef<number>(0);

  const [hoverInfo, setHoverInfo] = useState<{ freqHz: number; db: number | null; x: number } | null>(null);
  const [cursorStyle, setCursorStyle] = useState<string>('crosshair');
  const [glError, setGlError] = useState<string | null>(null);
  const [canvasTool, setCanvasTool] = useState<'tune' | 'pan'>('tune');
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [longPressMenu, setLongPressMenu] = useState<{
    freqHz: number;
    offsetHz: number;
    xPx: number;
    yPx: number;
    containerWidth: number;
    containerHeight: number;
  } | null>(null);

  const wheelPanRef = useRef<{ lastCenterSendMs: number; accumHz: number }>({
    lastCenterSendMs: 0,
    accumHz: 0,
  });

  // Multi-touch state (pinch-to-zoom + 2-finger pan + 420ms stationary long-press)
  const touchPointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const longPressTimerRef = useRef<number | null>(null);
  const suppressTouchUntilAllUpRef = useRef<boolean>(false);
  const pendingTouchRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    offsetHz: number;
    freqHz: number;
  } | null>(null);
  const pinchRef = useRef<{
    startDist: number;
    anchorU: number;
    startZoom: number;
    startCenterFreqHz: number;
    lastSentCenterFreqHz: number;
    lastCenterSendMs: number;
    pendingCenterFreqHz: number | null;
  } | null>(null);

  const clearLongPressTimer = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  const callbacksRef = useRef({
    onChangeZoomPan,
    onPanCenterFrequency,
  });
  callbacksRef.current = { onChangeZoomPan, onPanCenterFrequency };

  // Hold Spacebar anywhere outside text fields to hand-pan the spectrum/waterfall
  useEffect(() => {
    const isTypingTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setLongPressMenu(null);
        return;
      }
      if (e.code !== 'Space' || e.metaKey || e.ctrlKey || e.altKey) return;
      if (isTypingTarget(e.target)) return;
      e.preventDefault();
      setSpaceHeld(true);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpaceHeld(false);
    };
    const onBlur = () => setSpaceHeld(false);

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      clearLongPressTimer();
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  // Native non-passive wheel listener: supports Mac/Windows trackpad 2-finger horizontal pan,
  // trackpad pinch-to-zoom (ctrlKey + deltaY), and standard mouse wheel zoom without triggering browser zoom.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const s = stateRef.current;
      const rect = el.getBoundingClientRect();
      const width = Math.max(1, rect.width);
      const localX = Math.max(0, Math.min(width, e.clientX - rect.left));
      const viewSpan = 1 / Math.max(1, s.display.zoom);
      const pan = clampPan(s.display.panNormalized, s.display.zoom);
      const viewStart = 0.5 + pan - viewSpan * 0.5;

      // Two-finger horizontal swipe -> smooth pan (zoomed view first, then RF center overflow)
      if (!e.ctrlKey && Math.abs(e.deltaX) > Math.abs(e.deltaY) && Math.abs(e.deltaX) > 0.5) {
        const deltaNorm = (e.deltaX / width) * viewSpan;
        const maxPan = Math.max(0, 0.5 - viewSpan * 0.5);
        const rawPan = pan + deltaNorm;
        const clampedPan = Math.max(-maxPan, Math.min(maxPan, rawPan));

        if (s.display.zoom > 1 && Math.abs(clampedPan - pan) > 1e-6) {
          callbacksRef.current.onChangeZoomPan(s.display.zoom, clampedPan);
        }

        const overflowNorm = rawPan - clampedPan;
        if (callbacksRef.current.onPanCenterFrequency && Math.abs(overflowNorm) > 1e-6) {
          wheelPanRef.current.accumHz += overflowNorm * s.sampleRateHz;
          const now = performance.now();
          if (now - wheelPanRef.current.lastCenterSendMs >= 45) {
            const stepHz = Math.round(wheelPanRef.current.accumHz / 1_000) * 1_000;
            if (stepHz !== 0) {
              wheelPanRef.current.accumHz -= stepHz;
              wheelPanRef.current.lastCenterSendMs = now;
              const targetCenter = Math.max(
                500_000,
                Math.min(1_750_000_000, s.centerFreqHz + stepHz),
              );
              callbacksRef.current.onPanCenterFrequency(targetCenter);
            }
          }
        }
        return;
      }

      // Vertical scroll or trackpad pinch (ctrlKey) -> smooth cursor-anchored zoom
      const dy = e.deltaY;
      if (dy === 0) return;
      const sensitivity = e.ctrlKey ? 0.012 : e.deltaMode === 1 ? 0.12 : 0.0032;
      const rawFactor = Math.exp(-dy * sensitivity);
      const factor = Math.max(0.74, Math.min(1.35, rawFactor));
      const nextZoom = Math.max(1, Math.min(32, Number((s.display.zoom * factor).toFixed(2))));

      const u = viewStart + (localX / width) * viewSpan;
      const nextSpan = 1 / nextZoom;
      const fracX = localX / width;
      const nextViewStart = u - fracX * nextSpan;
      const nextPan = clampPan(nextViewStart + nextSpan * 0.5 - 0.5, nextZoom);
      callbacksRef.current.onChangeZoomPan(nextZoom, nextPan);
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const dragRef = useRef<{
    mode: DragMode;
    startX: number;
    startPan: number;
    startCenterFreqHz: number;
    lastSentCenterFreqHz: number;
    lastCenterSendMs: number;
    pendingCenterFreqHz: number | null;
  }>({
    mode: 'none',
    startX: 0,
    startPan: 0,
    startCenterFreqHz: 0,
    lastSentCenterFreqHz: 0,
    lastCenterSendMs: 0,
    pendingCenterFreqHz: null,
  });

  // Keep latest props in a ref so the 60 FPS rAF loop never tears down/rebuilds
  const stateRef = useRef({
    centerFreqHz,
    vfoOffsetHz,
    sampleRateHz,
    bandwidthHz,
    modeMeta,
    display,
    regionId,
    monitorChannels,
    monitorConfig,
    activeMonitorId,
    activeMonitorIds,
    labels,
    highlightedLabelId,
  });
  stateRef.current = {
    centerFreqHz,
    vfoOffsetHz,
    sampleRateHz,
    bandwidthHz,
    modeMeta,
    display,
    regionId,
    monitorChannels,
    monitorConfig,
    activeMonitorId,
    activeMonitorIds,
    labels,
    highlightedLabelId,
  };

  // Initialize WebGL2 waterfall renderer once
  useEffect(() => {
    const canvas = waterfallCanvasRef.current;
    if (!canvas) return;
    try {
      const renderer = new WaterfallGlRenderer(canvas, display.fftSize, 512);
      renderer.setColormap(display.colormap);
      rendererRef.current = renderer;
      setGlError(null);
      return () => {
        renderer.dispose();
        rendererRef.current = null;
      };
    } catch (err) {
      setGlError(err instanceof Error ? err.message : 'WebGL2 initialization failed');
      return undefined;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Update colormap when changed
  useEffect(() => {
    rendererRef.current?.setColormap(display.colormap);
  }, [display.colormap]);

  // Clear waterfall & peak hold when requested (e.g., center frequency jump / clear button)
  useEffect(() => {
    rendererRef.current?.clear();
    peakHoldRef.current = null;
  }, [clearSignal]);

  // Reset peak hold when toggled off or FFT size changes
  useEffect(() => {
    if (!display.showPeakHold) {
      peakHoldRef.current = null;
    }
  }, [display.showPeakHold, display.fftSize]);

  // Main 60 FPS render loop for spectrum + GPU waterfall + passband overlay
  useEffect(() => {
    let rafId = 0;

    const resizeCanvases = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      for (const c of [spectrumCanvasRef.current, waterfallCanvasRef.current, waterfallOverlayRef.current]) {
        if (!c) continue;
        const rect = c.getBoundingClientRect();
        const targetW = Math.max(1, Math.round(rect.width * dpr));
        const targetH = Math.max(1, Math.round(rect.height * dpr));
        if (c.width !== targetW || c.height !== targetH) {
          c.width = targetW;
          c.height = targetH;
        }
      }
    };

    const draw = () => {
      resizeCanvases();
      const s = stateRef.current;
      const {
        display: disp,
        regionId: activeRegionId,
        centerFreqHz: cf,
        vfoOffsetHz: vfo,
        sampleRateHz: fs,
        bandwidthHz: bw,
        modeMeta: meta,
        monitorChannels: monChannels,
        monitorConfig: monCfg,
        activeMonitorId: activeMonId,
        activeMonitorIds: activeMonIds,
        labels: freqLabels,
        highlightedLabelId: highlightedLblId,
      } = s;

      const viewSpan = 1 / Math.max(1, disp.zoom);
      const pan = clampPan(disp.panNormalized, disp.zoom);
      const viewStart = 0.5 + pan - viewSpan * 0.5;
      const viewEnd = viewStart + viewSpan;

      const latestBins = latestSpectrumRef.current;
      const currentVersion = spectrumVersionRef.current;

      // Push new FFT row into WebGL2 waterfall ring buffer
      if (latestBins && currentVersion !== lastConsumedVersionRef.current) {
        lastConsumedVersionRef.current = currentVersion;
        frameSkipCounterRef.current++;
        if (frameSkipCounterRef.current >= Math.max(1, disp.waterfallSpeed)) {
          frameSkipCounterRef.current = 0;
          rendererRef.current?.pushRow(latestBins);
        }

        if (disp.showPeakHold) {
          if (!peakHoldRef.current || peakHoldRef.current.length !== latestBins.length) {
            peakHoldRef.current = new Float32Array(latestBins);
          } else {
            const peak = peakHoldRef.current;
            for (let i = 0; i < latestBins.length; i++) {
              if (latestBins[i] > peak[i]) peak[i] = latestBins[i];
            }
          }
        }
      }

      // 1. Render GPU Waterfall
      rendererRef.current?.render({
        minDb: disp.minDb,
        maxDb: disp.maxDb,
        viewStart,
        viewSpan,
      });

      // Helper: offsetHz (-fs/2..+fs/2) -> canvas X px
      const offsetToX = (offsetHz: number, widthPx: number): number => {
        const u = offsetHz / fs + 0.5;
        return ((u - viewStart) / viewSpan) * widthPx;
      };

      const { lowHz, highHz } = getPassbandBoundsHz(vfo, bw, meta.sideband);

      // 2. Render Spectrum + Axis (Canvas 2D)
      const specCanvas = spectrumCanvasRef.current;
      if (specCanvas) {
        const ctx = specCanvas.getContext('2d');
        if (ctx) {
          const w = specCanvas.width;
          const h = specCanvas.height;
          const dpr = Math.min(window.devicePixelRatio || 1, 2);
          const axisHeight = Math.round(24 * dpr);

          const visStartHz = cf + (viewStart - 0.5) * fs;
          const visEndHz = cf + (viewEnd - 0.5) * fs;
          const visSpanHz = visEndHz - visStartHz;

          // Compute visible band allocations for top bracket strip
          const visibleBands: BandAllocation[] = disp.showBandPlan
            ? getVisibleBands(visStartHz, visEndHz, activeRegionId)
            : [];
          const tier0Bands = visibleBands.filter((b) => b.tier === 0);
          const tier1Bands = visibleBands.filter((b) => {
            if (b.tier !== 1) return false;
            const x0 = Math.max(0, offsetToX(b.startHz - cf, w));
            const x1 = Math.min(w, offsetToX(b.endHz - cf, w));
            return x1 - x0 >= 6 * dpr;
          });
          const hasTier1 = tier1Bands.length > 0;
          const tier0H = Math.round(20 * dpr);
          const tier1H = Math.round(17 * dpr);
          const plotTop = disp.showBandPlan ? (hasTier1 ? tier0H + tier1H + Math.round(2 * dpr) : tier0H + Math.round(2 * dpr)) : 0;
          const plotBottom = Math.max(plotTop + 10, h - axisHeight);
          const plotH = Math.max(10, plotBottom - plotTop);

          ctx.fillStyle = '#090d16';
          ctx.fillRect(0, 0, w, h);

          // Horizontal dB grid lines
          const dbRange = Math.max(1, disp.maxDb - disp.minDb);
          const dbStep = dbRange > 80 ? 20 : dbRange > 40 ? 10 : 5;
          const firstDb = Math.ceil(disp.minDb / dbStep) * dbStep;

          ctx.font = `${Math.round(10 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
          ctx.lineWidth = Math.max(1, dpr * 0.75);

          for (let db = firstDb; db <= disp.maxDb; db += dbStep) {
            const y = plotBottom - ((db - disp.minDb) / dbRange) * plotH;
            ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
            ctx.beginPath();
            ctx.moveTo(0, y);
            ctx.lineTo(w, y);
            ctx.stroke();

            ctx.fillStyle = 'rgba(148, 163, 184, 0.72)';
            ctx.fillText(`${db} dB`, 6 * dpr, Math.max(plotTop + 11 * dpr, y - 3 * dpr));
          }

          // Vertical frequency grid lines + bottom frequency axis
          const approxTicks = Math.max(4, Math.floor(w / (110 * dpr)));
          const tickStep = chooseNiceStep(visSpanHz / approxTicks);
          const firstTick = Math.ceil(visStartHz / tickStep) * tickStep;

          ctx.fillStyle = '#0d1322';
          ctx.fillRect(0, plotBottom, w, axisHeight);
          ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
          ctx.beginPath();
          ctx.moveTo(0, plotBottom);
          ctx.lineTo(w, plotBottom);
          ctx.stroke();

          ctx.textAlign = 'center';
          for (let f = firstTick; f <= visEndHz; f += tickStep) {
            const x = offsetToX(f - cf, w);
            ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
            ctx.beginPath();
            ctx.moveTo(x, plotTop);
            ctx.lineTo(x, plotBottom);
            ctx.stroke();

            ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
            ctx.beginPath();
            ctx.moveTo(x, plotBottom);
            ctx.lineTo(x, plotBottom + 5 * dpr);
            ctx.stroke();

            ctx.fillStyle = '#cbd5e1';
            ctx.fillText(formatFreqTick(f, visSpanHz), x, plotBottom + 17 * dpr);
          }
          ctx.textAlign = 'left';

          // Common RFI frequency warning markers (HDMI, USB, Ethernet, RTL XO harmonics)
          if (disp.showRfiMarkers) {
            const visibleRfi = getVisibleRfiMarkers(visStartHz, visEndHz);
            if (visibleRfi.length > 0) {
              const rowRightEnds: number[] = [-Infinity, -Infinity, -Infinity];
              const pillH = 14 * dpr;
              const padX = 5 * dpr;

              for (const rfi of visibleRfi) {
                const rx = offsetToX(rfi.freqHz - cf, w);
                if (rx < -10 || rx > w + 10) continue;

                // Subtle dashed amber vertical warning line
                ctx.save();
                ctx.setLineDash([2 * dpr, 3 * dpr]);
                ctx.strokeStyle = 'rgba(249, 115, 22, 0.52)';
                ctx.lineWidth = Math.max(1, dpr);
                ctx.beginPath();
                ctx.moveTo(rx, plotTop);
                ctx.lineTo(rx, plotBottom);
                ctx.stroke();
                ctx.restore();

                // Compact warning pill anchored near bottom of spectrum plot (avoids top monitor pins)
                const label = `⚠ ${rfi.shortLabel}`;
                const textW = ctx.measureText(label).width;
                const pillW = textW + padX * 2;
                const pillX = Math.max(2 * dpr, Math.min(w - pillW - 2 * dpr, rx - pillW / 2));

                let row = 0;
                for (let r = 0; r < rowRightEnds.length; r++) {
                  if (pillX >= rowRightEnds[r] + 4 * dpr) {
                    row = r;
                    break;
                  }
                  row = Math.min(rowRightEnds.length - 1, r + 1);
                }
                rowRightEnds[row] = pillX + pillW;

                const pillY = Math.max(
                  plotTop + 20 * dpr,
                  plotBottom - (row + 1) * (pillH + 3 * dpr) - 2 * dpr,
                );

                ctx.fillStyle = 'rgba(124, 45, 18, 0.86)';
                ctx.fillRect(pillX, pillY, pillW, pillH);
                ctx.strokeStyle = 'rgba(251, 146, 60, 0.72)';
                ctx.lineWidth = Math.max(1, 0.8 * dpr);
                ctx.strokeRect(pillX, pillY, pillW, pillH);

                ctx.fillStyle = '#fed7aa';
                ctx.textAlign = 'center';
                ctx.fillText(label, pillX + pillW / 2, pillY + 10.5 * dpr);
                ctx.textAlign = 'left';
              }
            }
          }

          // Center DC marker (subtle dashed vertical line)
          const centerX = offsetToX(0, w);
          if (centerX >= 0 && centerX <= w) {
            ctx.save();
            ctx.setLineDash([3 * dpr, 4 * dpr]);
            ctx.strokeStyle = 'rgba(148, 163, 184, 0.28)';
            ctx.beginPath();
            ctx.moveTo(centerX, plotTop);
            ctx.lineTo(centerX, plotBottom);
            ctx.stroke();
            ctx.restore();
          }

          // Shaded VFO passband filter region
          const pbLeft = offsetToX(lowHz, w);
          const pbRight = offsetToX(highHz, w);
          const vfoX = offsetToX(vfo, w);

          ctx.fillStyle = 'rgba(56, 189, 248, 0.16)';
          ctx.fillRect(pbLeft, plotTop, Math.max(2 * dpr, pbRight - pbLeft), plotH);

          // Passband draggable edge highlights
          ctx.strokeStyle = 'rgba(56, 189, 248, 0.72)';
          ctx.lineWidth = Math.max(1, dpr);
          ctx.beginPath();
          ctx.moveTo(pbLeft, plotTop);
          ctx.lineTo(pbLeft, plotBottom);
          ctx.moveTo(pbRight, plotTop);
          ctx.lineTo(pbRight, plotBottom);
          ctx.stroke();

          // Live FFT trace
          if (latestBins && latestBins.length > 0) {
            const n = latestBins.length;
            const binStart = Math.max(0, Math.floor(viewStart * (n - 1)));
            const binEnd = Math.min(n - 1, Math.ceil(viewEnd * (n - 1)));

            // Optional peak hold trace
            if (disp.showPeakHold && peakHoldRef.current && peakHoldRef.current.length === n) {
              const peak = peakHoldRef.current;
              ctx.beginPath();
              for (let i = binStart; i <= binEnd; i++) {
                const u = i / (n - 1);
                const x = ((u - viewStart) / viewSpan) * w;
                const normY = Math.max(0, Math.min(1, (peak[i] - disp.minDb) / dbRange));
                const y = plotBottom - normY * plotH;
                if (i === binStart) ctx.moveTo(x, y);
                else ctx.lineTo(x, y);
              }
              ctx.strokeStyle = 'rgba(251, 191, 36, 0.55)';
              ctx.lineWidth = Math.max(1, dpr);
              ctx.stroke();
            }

            // Filled spectrum curve
            ctx.beginPath();
            let firstX = 0;
            let lastX = w;
            for (let i = binStart; i <= binEnd; i++) {
              const u = i / (n - 1);
              const x = ((u - viewStart) / viewSpan) * w;
              const normY = Math.max(0, Math.min(1, (latestBins[i] - disp.minDb) / dbRange));
              const y = plotBottom - normY * plotH;
              if (i === binStart) {
                firstX = x;
                ctx.moveTo(x, y);
              } else {
                ctx.lineTo(x, y);
              }
              lastX = x;
            }
            ctx.strokeStyle = '#38bdf8';
            ctx.lineWidth = Math.max(1.2, 1.3 * dpr);
            ctx.stroke();

            // Subtle area fill under trace
            ctx.lineTo(lastX, plotBottom);
            ctx.lineTo(firstX, plotBottom);
            ctx.closePath();
            const grad = ctx.createLinearGradient(0, plotTop, 0, plotBottom);
            grad.addColorStop(0, 'rgba(56, 189, 248, 0.30)');
            grad.addColorStop(1, 'rgba(56, 189, 248, 0.02)');
            ctx.fillStyle = grad;
            ctx.fill();
          }

          // VFO center tune hairline (red-orange)
          if (vfoX >= -2 && vfoX <= w + 2) {
            ctx.strokeStyle = '#f97316';
            ctx.lineWidth = Math.max(1.5, 1.5 * dpr);
            ctx.beginPath();
            ctx.moveTo(vfoX, plotTop);
            ctx.lineTo(vfoX, plotBottom);
            ctx.stroke();
          }

          // Monitor Threshold horizontal dashed line (only for real Monitor channels / Peak mode, not ephemeral DMR grant pins)
          const isPeakMonitor = monCfg.mode === 'peak';
          const hasRegularMonChannels = monChannels.some((c) => !c.id.startsWith('dmr-grant-'));
          if (monCfg.enabled || hasRegularMonChannels || isPeakMonitor) {
            const thNorm = (monCfg.thresholdDb - disp.minDb) / dbRange;
            if (thNorm >= 0 && thNorm <= 1) {
              const thY = plotBottom - thNorm * plotH;
              ctx.save();
              ctx.setLineDash([5 * dpr, 4 * dpr]);
              ctx.strokeStyle = monCfg.enabled
                ? 'rgba(52, 211, 153, 0.85)'
                : 'rgba(251, 191, 36, 0.45)';
              ctx.lineWidth = Math.max(1, 1.2 * dpr);
              ctx.beginPath();
              ctx.moveTo(0, thY);
              ctx.lineTo(w, thY);
              ctx.stroke();
              ctx.restore();

              ctx.fillStyle = monCfg.enabled ? '#34d399' : 'rgba(251, 191, 36, 0.72)';
              ctx.textAlign = 'right';
              ctx.fillText(
                `${isPeakMonitor ? 'PEAK' : 'MON'} ${monCfg.thresholdDb} dB`,
                w - 8 * dpr,
                Math.max(plotTop + 12 * dpr, thY - 4 * dpr),
              );
              ctx.textAlign = 'left';
            }
          }

          // Visible Peak Mode skipped/lockout notch markers
          if (isPeakMonitor && monCfg.peakIgnoredFreqsHz && monCfg.peakIgnoredFreqsHz.length > 0) {
            const skipRadiusHz = Math.max(8_000, bw * 0.6);
            ctx.save();
            ctx.fillStyle = 'rgba(239, 68, 68, 0.14)';
            ctx.strokeStyle = 'rgba(248, 113, 113, 0.45)';
            ctx.lineWidth = Math.max(1, dpr);
            for (const fSkip of monCfg.peakIgnoredFreqsHz) {
              const x0 = offsetToX(fSkip - skipRadiusHz - cf, w);
              const x1 = offsetToX(fSkip + skipRadiusHz - cf, w);
              if (x1 < 0 || x0 > w) continue;
              const rw = Math.max(4 * dpr, x1 - x0);
              ctx.fillRect(x0, plotTop, rw, plotH);
              ctx.beginPath();
              ctx.moveTo((x0 + x1) * 0.5, plotTop);
              ctx.lineTo((x0 + x1) * 0.5, plotBottom);
              ctx.stroke();
            }
            ctx.restore();
          }

          // Monitor channel vertical pins & label tags (M* user monitors + D* live DMR Tier III grants)
          for (const ch of monChannels) {
            const chOffset = ch.freqHz - cf;
            if (Math.abs(chOffset) > fs * 0.5) continue;
            const chX = offsetToX(chOffset, w);
            if (chX < -10 || chX > w + 10) continue;

            const isDmrGrant = ch.id.startsWith('dmr-grant-');
            const isPrimaryActive = ch.id === activeMonId;
            const isFollowed =
              isPrimaryActive ||
              (activeMonIds !== undefined && activeMonIds.includes(ch.id));

            if (isDmrGrant && isFollowed) {
              const halfBw = (ch.bandwidthHz || 12_500) * 0.5;
              const gx0 = offsetToX(chOffset - halfBw, w);
              const gx1 = offsetToX(chOffset + halfBw, w);
              ctx.fillStyle = isPrimaryActive
                ? 'rgba(16, 185, 129, 0.16)'
                : 'rgba(16, 185, 129, 0.09)';
              ctx.fillRect(gx0, plotTop, Math.max(2 * dpr, gx1 - gx0), plotH);
            }

            ctx.save();
            if (!isFollowed) {
              ctx.setLineDash([3 * dpr, 3 * dpr]);
            }
            ctx.strokeStyle = !ch.enabled
              ? 'rgba(148, 163, 184, 0.35)'
              : isPrimaryActive
                ? '#34d399'
                : isFollowed
                  ? 'rgba(52, 211, 153, 0.78)'
                  : isDmrGrant
                    ? 'rgba(34, 211, 238, 0.88)'
                    : 'rgba(251, 191, 36, 0.85)';
            ctx.lineWidth = isPrimaryActive
              ? Math.max(2, 2 * dpr)
              : isFollowed
                ? Math.max(1.5, 1.5 * dpr)
                : Math.max(1, dpr);
            ctx.beginPath();
            ctx.moveTo(chX, plotTop);
            ctx.lineTo(chX, plotBottom);
            ctx.stroke();
            ctx.restore();

            // Compact top tag pill
            const tagText = ch.label;
            const padX = 5 * dpr;
            const textW = ctx.measureText(tagText).width;
            const pillW = textW + padX * 2;
            const pillH = 15 * dpr;
            const pillX = Math.max(2 * dpr, Math.min(w - pillW - 2 * dpr, chX - pillW / 2));
            const pillY = plotTop + 4 * dpr;

            ctx.fillStyle = !ch.enabled
              ? 'rgba(30, 41, 59, 0.85)'
              : isPrimaryActive
                ? 'rgba(16, 185, 129, 0.95)'
                : isFollowed
                  ? 'rgba(16, 185, 129, 0.76)'
                  : isDmrGrant
                    ? 'rgba(8, 145, 178, 0.92)'
                    : 'rgba(217, 119, 6, 0.88)';
            ctx.fillRect(pillX, pillY, pillW, pillH);
            ctx.fillStyle = isFollowed ? '#052e16' : '#f8fafc';
            ctx.textAlign = 'center';
            ctx.fillText(tagText, pillX + pillW / 2, pillY + 11 * dpr);
            ctx.textAlign = 'left';
          }

          // User Frequency Labels (optional shaded bandwidth + dashed hairline + collision-packed pills)
          if (disp.showLabels && freqLabels.length > 0) {
            const visibleLabels: FrequencyLabel[] = [];
            for (let i = 0; i < freqLabels.length; i++) {
              const lbl = freqLabels[i];
              if (!lbl.visible) continue;
              const halfBw = lbl.bandwidthHz ? lbl.bandwidthHz * 0.5 : 0;
              if (lbl.freqHz + halfBw < visStartHz || lbl.freqHz - halfBw > visEndHz) continue;
              visibleLabels.push(lbl);
            }
            if (visibleLabels.length > 0) {
              visibleLabels.sort((a, b) => a.freqHz - b.freqHz);

              // Check if any monitor channel pin occupies the top strip so labels sit cleanly beneath
              let hasVisibleMonPin = false;
              for (let i = 0; i < monChannels.length; i++) {
                const f = monChannels[i].freqHz;
                if (f >= visStartHz && f <= visEndHz) {
                  hasVisibleMonPin = true;
                  break;
                }
              }

              const basePillY = plotTop + (hasVisibleMonPin ? 23 : 4) * dpr;
              const pillH = 15 * dpr;
              const padLeft = 7 * dpr;
              const padRight = 5 * dpr;
              const rowRightEnds: number[] = [-Infinity, -Infinity, -Infinity, -Infinity];

              // First pass: draw optional shaded bandwidth regions behind hairlines & pills
              for (const lbl of visibleLabels) {
                if (!lbl.bandwidthHz || lbl.bandwidthHz <= 0) continue;
                const pal = LABEL_COLOR_PALETTES[lbl.color];
                const isHl = lbl.id === highlightedLblId;
                const x0 = Math.max(0, offsetToX(lbl.freqHz - lbl.bandwidthHz * 0.5 - cf, w));
                const x1 = Math.min(w, offsetToX(lbl.freqHz + lbl.bandwidthHz * 0.5 - cf, w));
                if (x1 > x0) {
                  ctx.fillStyle = pal.bandFill;
                  ctx.fillRect(x0, plotTop, Math.max(2 * dpr, x1 - x0), plotH);
                  if (isHl) {
                    ctx.fillRect(x0, plotTop, Math.max(2 * dpr, x1 - x0), plotH);
                  }
                }
              }

              // Second pass: vertical hairlines + non-overlapping stacked pills
              ctx.font = `600 ${Math.round(9.5 * dpr)}px ui-sans-serif, system-ui, -apple-system, sans-serif`;
              for (const lbl of visibleLabels) {
                const lx = offsetToX(lbl.freqHz - cf, w);
                if (lx < -12 || lx > w + 12) continue;
                const pal = LABEL_COLOR_PALETTES[lbl.color];
                const isHl = lbl.id === highlightedLblId;

                ctx.save();
                if (!isHl) {
                  ctx.setLineDash([2 * dpr, 3 * dpr]);
                }
                ctx.strokeStyle = isHl ? pal.lineHighlight : pal.line;
                ctx.lineWidth = isHl ? Math.max(1.8, 1.8 * dpr) : Math.max(1, dpr);
                ctx.beginPath();
                ctx.moveTo(lx, plotTop);
                ctx.lineTo(lx, plotBottom);
                ctx.stroke();
                ctx.restore();

                const displayText =
                  lbl.name.length > 26 ? `${lbl.name.slice(0, 25)}…` : lbl.name;
                const textW = ctx.measureText(displayText).width;
                const pillW = textW + padLeft + padRight;
                const pillX = Math.max(2 * dpr, Math.min(w - pillW - 2 * dpr, lx - pillW / 2));

                let row = 0;
                for (let r = 0; r < rowRightEnds.length; r++) {
                  if (pillX >= rowRightEnds[r] + 4 * dpr) {
                    row = r;
                    break;
                  }
                  row = Math.min(rowRightEnds.length - 1, r + 1);
                }
                rowRightEnds[row] = pillX + pillW;

                const pillY = Math.min(
                  plotBottom - pillH - 4 * dpr,
                  basePillY + row * (pillH + 3 * dpr),
                );

                // Pill body + crisp colored border + left swatch bar
                ctx.fillStyle = pal.pillBg;
                ctx.fillRect(pillX, pillY, pillW, pillH);
                ctx.strokeStyle = isHl ? '#ffffff' : pal.pillBorder;
                ctx.lineWidth = isHl ? Math.max(1.4, 1.4 * dpr) : Math.max(0.9, 0.85 * dpr);
                ctx.strokeRect(pillX, pillY, pillW, pillH);

                ctx.fillStyle = pal.swatch;
                ctx.fillRect(pillX, pillY, 3 * dpr, pillH);

                ctx.fillStyle = pal.pillText;
                ctx.textAlign = 'left';
                ctx.fillText(displayText, pillX + padLeft, pillY + 11 * dpr);
              }
              ctx.font = `${Math.round(10 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
            }
          }

          // Top Band Plan Bracket Header Strip
          if (disp.showBandPlan && plotTop > 0) {
            ctx.fillStyle = '#070b14';
            ctx.fillRect(0, 0, w, plotTop);
            ctx.strokeStyle = 'rgba(148, 163, 184, 0.24)';
            ctx.lineWidth = Math.max(1, 0.8 * dpr);
            ctx.beginPath();
            ctx.moveTo(0, plotTop - 0.5 * dpr);
            ctx.lineTo(w, plotTop - 0.5 * dpr);
            ctx.stroke();

            const drawBracketRow = (
              bands: readonly BandAllocation[],
              yTop: number,
              rowH: number,
              fontPx: number,
            ) => {
              ctx.font = `600 ${Math.round(fontPx * dpr)}px ui-sans-serif, system-ui, -apple-system, sans-serif`;
              for (const band of bands) {
                const rawX0 = offsetToX(band.startHz - cf, w);
                const rawX1 = offsetToX(band.endHz - cf, w);
                const vx0 = Math.max(0, rawX0);
                const vx1 = Math.min(w, rawX1);
                const vw = vx1 - vx0;
                if (vw < 2 * dpr) continue;

                const colors = BAND_CATEGORY_COLORS[band.category];
                const leftClosed = rawX0 >= 0;
                const rightClosed = rawX1 <= w;

                // Soft translucent bracket fill
                ctx.fillStyle = colors.fill;
                ctx.fillRect(vx0, yTop + 2 * dpr, vw, rowH - 3 * dpr);

                // Crisp top bracket line + end-caps (┌───────┐)
                const barY = yTop + 2.5 * dpr;
                const tickBottom = yTop + rowH - 2 * dpr;
                ctx.strokeStyle = colors.stroke;
                ctx.lineWidth = Math.max(1.2, 1.3 * dpr);
                ctx.beginPath();
                ctx.moveTo(vx0 + (leftClosed ? 0.5 * dpr : 0), barY);
                ctx.lineTo(vx1 - (rightClosed ? 0.5 * dpr : 0), barY);
                if (leftClosed) {
                  ctx.moveTo(vx0 + 0.5 * dpr, barY);
                  ctx.lineTo(vx0 + 0.5 * dpr, tickBottom);
                }
                if (rightClosed) {
                  ctx.moveTo(vx1 - 0.5 * dpr, barY);
                  ctx.lineTo(vx1 - 0.5 * dpr, tickBottom);
                }
                ctx.stroke();

                // Center label cleanly inside visible bracket span (with continuation arrows if clipped)
                const fullW = ctx.measureText(band.label).width;
                const shortW = ctx.measureText(band.shortLabel).width;
                const arrowPad = ((!leftClosed ? 9 : 0) + (!rightClosed ? 9 : 0)) * dpr;
                const textToDraw =
                  fullW + 12 * dpr + arrowPad <= vw
                    ? band.label
                    : shortW + 8 * dpr + arrowPad <= vw
                      ? band.shortLabel
                      : null;

                ctx.fillStyle = colors.text;
                const textY = yTop + rowH - 4.5 * dpr;
                if (!leftClosed && vw > 18 * dpr) {
                  ctx.textAlign = 'left';
                  ctx.fillText('◂', vx0 + 3 * dpr, textY);
                }
                if (!rightClosed && vw > 18 * dpr) {
                  ctx.textAlign = 'right';
                  ctx.fillText('▸', vx1 - 3 * dpr, textY);
                }
                if (textToDraw) {
                  ctx.textAlign = 'center';
                  ctx.fillText(textToDraw, (vx0 + vx1) * 0.5, textY);
                }
                ctx.textAlign = 'left';
              }
            };

            drawBracketRow(tier0Bands, 1 * dpr, tier0H, 10);
            if (hasTier1) {
              drawBracketRow(tier1Bands, tier0H + 1 * dpr, tier1H, 9);
            }
          }
        }
      }

      // 3. Render Waterfall VFO & Passband Overlay
      const wfOverlay = waterfallOverlayRef.current;
      if (wfOverlay) {
        const ctx = wfOverlay.getContext('2d');
        if (ctx) {
          const w = wfOverlay.width;
          const h = wfOverlay.height;
          const dpr = Math.min(window.devicePixelRatio || 1, 2);
          ctx.clearRect(0, 0, w, h);

          // User frequency label faint vertical guides down the waterfall
          if (disp.showLabels && freqLabels.length > 0) {
            for (const lbl of freqLabels) {
              if (!lbl.visible) continue;
              const lblOffset = lbl.freqHz - cf;
              if (Math.abs(lblOffset) > fs * 0.5) continue;
              const lx = offsetToX(lblOffset, w);
              if (lx < -2 || lx > w + 2) continue;
              const pal = LABEL_COLOR_PALETTES[lbl.color];
              const isHl = lbl.id === highlightedLblId;
              ctx.save();
              if (!isHl) ctx.setLineDash([2 * dpr, 5 * dpr]);
              ctx.strokeStyle = isHl ? pal.lineHighlight : pal.wfLine;
              ctx.lineWidth = isHl ? Math.max(1.6, 1.6 * dpr) : Math.max(1, dpr);
              ctx.beginPath();
              ctx.moveTo(lx, 0);
              ctx.lineTo(lx, h);
              ctx.stroke();
              ctx.restore();
            }
          }

          // Monitor channel lines down the waterfall
          for (const ch of monChannels) {
            const chOffset = ch.freqHz - cf;
            if (Math.abs(chOffset) > fs * 0.5) continue;
            const chX = offsetToX(chOffset, w);
            if (chX < -2 || chX > w + 2) continue;
            const isActive = ch.id === activeMonId;
            ctx.save();
            if (!isActive) ctx.setLineDash([4 * dpr, 4 * dpr]);
            ctx.strokeStyle = !ch.enabled
              ? 'rgba(148, 163, 184, 0.25)'
              : isActive
                ? 'rgba(52, 211, 153, 0.9)'
                : 'rgba(251, 191, 36, 0.5)';
            ctx.lineWidth = isActive ? Math.max(1.8, 1.8 * dpr) : Math.max(1, dpr);
            ctx.beginPath();
            ctx.moveTo(chX, 0);
            ctx.lineTo(chX, h);
            ctx.stroke();
            ctx.restore();
          }

          const pbLeft = offsetToX(lowHz, w);
          const pbRight = offsetToX(highHz, w);
          const vfoX = offsetToX(vfo, w);

          // Subtle top passband bracket + faint edge guides over waterfall
          ctx.fillStyle = 'rgba(56, 189, 248, 0.14)';
          ctx.fillRect(pbLeft, 0, Math.max(2 * dpr, pbRight - pbLeft), 12 * dpr);

          ctx.strokeStyle = 'rgba(56, 189, 248, 0.42)';
          ctx.lineWidth = Math.max(1, dpr);
          ctx.beginPath();
          ctx.moveTo(pbLeft, 0);
          ctx.lineTo(pbLeft, h);
          ctx.moveTo(pbRight, 0);
          ctx.lineTo(pbRight, h);
          ctx.stroke();

          if (vfoX >= -2 && vfoX <= w + 2) {
            ctx.strokeStyle = 'rgba(249, 115, 22, 0.85)';
            ctx.lineWidth = Math.max(1.2, 1.2 * dpr);
            ctx.beginPath();
            ctx.moveTo(vfoX, 0);
            ctx.lineTo(vfoX, h);
            ctx.stroke();
          }
        }
      }

      rafId = requestAnimationFrame(draw);
    };

    rafId = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(rafId);
  }, [latestSpectrumRef, spectrumVersionRef]);

  // ---------------------------------------------------------------------------
  // Pointer & Wheel Interactions (Click-to-Tune, Bandwidth Drag, Zoom, Pan)
  // ---------------------------------------------------------------------------

  const xToOffsetHz = (clientX: number): { offsetHz: number; u: number; width: number; localX: number } => {
    const rect = containerRef.current!.getBoundingClientRect();
    const localX = Math.max(0, Math.min(rect.width, clientX - rect.left));
    const viewSpan = 1 / Math.max(1, display.zoom);
    const pan = clampPan(display.panNormalized, display.zoom);
    const viewStart = 0.5 + pan - viewSpan * 0.5;
    const u = viewStart + (localX / Math.max(1, rect.width)) * viewSpan;
    const offsetHz = (u - 0.5) * sampleRateHz;
    return { offsetHz, u, width: rect.width, localX };
  };

  const detectHitTarget = (clientX: number, pointerType: string = 'mouse'): DragMode => {
    const rect = containerRef.current!.getBoundingClientRect();
    const localX = clientX - rect.left;
    const viewSpan = 1 / Math.max(1, display.zoom);
    const pan = clampPan(display.panNormalized, display.zoom);
    const viewStart = 0.5 + pan - viewSpan * 0.5;

    const toPx = (hz: number) => ((hz / sampleRateHz + 0.5 - viewStart) / viewSpan) * rect.width;
    const { lowHz, highHz } = getPassbandBoundsHz(vfoOffsetHz, bandwidthHz, modeMeta.sideband);
    const leftPx = toPx(lowHz);
    const rightPx = toPx(highHz);
    const edgeTol = pointerType === 'touch' ? 20 : 7;

    if (Math.abs(localX - leftPx) <= edgeTol && modeMeta.sideband !== 'upper') {
      return 'bw-left';
    }
    if (Math.abs(localX - rightPx) <= edgeTol && modeMeta.sideband !== 'lower') {
      return 'bw-right';
    }
    return 'vfo';
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    setLongPressMenu(null);

    // Touch-specific multi-touch handler (1-finger tap/drag/long-press, 2-finger pinch + pan)
    if (e.pointerType === 'touch') {
      e.preventDefault();
      touchPointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Ignore capture failure on synthetic pointers
      }

      // 2+ fingers active -> enter simultaneous pinch-zoom + 2-finger pan
      if (touchPointersRef.current.size >= 2) {
        clearLongPressTimer();
        pendingTouchRef.current = null;
        if (dragRef.current.mode !== 'none') {
          dragRef.current.mode = 'none';
          dragRef.current.pendingCenterFreqHz = null;
        }
        suppressTouchUntilAllUpRef.current = true;
        setHoverInfo(null);

        const pts = Array.from(touchPointersRef.current.values());
        const p1 = pts[0];
        const p2 = pts[1];
        const rect = containerRef.current!.getBoundingClientRect();
        const width = Math.max(1, rect.width);
        const startDist = Math.max(12, Math.hypot(p2.x - p1.x, p2.y - p1.y));
        const startMidX = (p1.x + p2.x) * 0.5;
        const startZoom = Math.max(1, display.zoom);
        const startPan = clampPan(display.panNormalized, startZoom);
        const startSpan = 1 / startZoom;
        const startViewStart = 0.5 + startPan - startSpan * 0.5;
        const startFrac = Math.max(0, Math.min(1, (startMidX - rect.left) / width));
        const anchorU = startViewStart + startFrac * startSpan;

        pinchRef.current = {
          startDist,
          anchorU,
          startZoom,
          startCenterFreqHz: centerFreqHz,
          lastSentCenterFreqHz: centerFreqHz,
          lastCenterSendMs: 0,
          pendingCenterFreqHz: null,
        };
        return;
      }

      // Single finger down
      suppressTouchUntilAllUpRef.current = false;

      if (labelMode && onAddLabelAtFreq) {
        const { offsetHz } = xToOffsetHz(e.clientX);
        const halfFs = sampleRateHz * 0.49;
        const clampedOffset = Math.round(Math.max(-halfFs, Math.min(halfFs, offsetHz)));
        onAddLabelAtFreq(centerFreqHz + clampedOffset);
        return;
      }

      if (pinMode) {
        const { offsetHz } = xToOffsetHz(e.clientX);
        const halfFs = sampleRateHz * 0.49;
        const clampedOffset = Math.round(Math.max(-halfFs, Math.min(halfFs, offsetHz)));
        onAddMonitorAtFreq(centerFreqHz + clampedOffset);
        return;
      }

      if (canvasTool === 'pan') {
        dragRef.current = {
          mode: 'pan',
          startX: e.clientX,
          startPan: display.panNormalized,
          startCenterFreqHz: centerFreqHz,
          lastSentCenterFreqHz: centerFreqHz,
          lastCenterSendMs: 0,
          pendingCenterFreqHz: null,
        };
        return;
      }

      const target = detectHitTarget(e.clientX, 'touch');
      if (target === 'bw-left' || target === 'bw-right') {
        dragRef.current = {
          mode: target,
          startX: e.clientX,
          startPan: display.panNormalized,
          startCenterFreqHz: centerFreqHz,
          lastSentCenterFreqHz: centerFreqHz,
          lastCenterSendMs: 0,
          pendingCenterFreqHz: null,
        };
        return;
      }

      // Single-finger in Tune mode: wait briefly to distinguish tap / drag-tune vs 420ms long-press pill
      const rect = containerRef.current!.getBoundingClientRect();
      const { offsetHz, u, width, localX } = xToOffsetHz(e.clientX);
      const localY = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
      const halfFs = sampleRateHz * 0.49;
      const clampedOffset = Math.round(Math.max(-halfFs, Math.min(halfFs, offsetHz)));
      const freqHz = centerFreqHz + clampedOffset;

      const bins = latestSpectrumRef.current;
      let db: number | null = null;
      if (bins && bins.length > 0 && u >= 0 && u <= 1) {
        const idx = Math.max(0, Math.min(bins.length - 1, Math.round(u * (bins.length - 1))));
        db = bins[idx];
      }
      setHoverInfo({ freqHz, db, x: localX });

      pendingTouchRef.current = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        offsetHz: clampedOffset,
        freqHz,
      };

      clearLongPressTimer();
      longPressTimerRef.current = window.setTimeout(() => {
        longPressTimerRef.current = null;
        const pending = pendingTouchRef.current;
        if (!pending) return;
        pendingTouchRef.current = null;
        suppressTouchUntilAllUpRef.current = true;
        setHoverInfo(null);
        if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
          try {
            navigator.vibrate(12);
          } catch {
            // Ignore vibration permission errors
          }
        }
        setLongPressMenu({
          freqHz: pending.freqHz,
          offsetHz: pending.offsetHz,
          xPx: localX,
          yPx: localY,
          containerWidth: width,
          containerHeight: rect.height,
        });
      }, 420);
      return;
    }

    // Middle-click (button 1), Shift+Left-Drag, Space+Left-Drag, or active Pan tool pans the FFT
    if (
      e.button === 1 ||
      (e.button === 0 && (e.shiftKey || spaceHeld || (canvasTool === 'pan' && !pinMode && !labelMode)))
    ) {
      e.preventDefault();
      dragRef.current = {
        mode: 'pan',
        startX: e.clientX,
        startPan: display.panNormalized,
        startCenterFreqHz: centerFreqHz,
        lastSentCenterFreqHz: centerFreqHz,
        lastCenterSendMs: 0,
        pendingCenterFreqHz: null,
      };
      setCursorStyle('grabbing');
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }

    // Active Label Mode drops a Frequency Label at clicked frequency
    if (labelMode && e.button === 0 && onAddLabelAtFreq) {
      e.preventDefault();
      const { offsetHz } = xToOffsetHz(e.clientX);
      const halfFs = sampleRateHz * 0.49;
      const clampedOffset = Math.round(Math.max(-halfFs, Math.min(halfFs, offsetHz)));
      onAddLabelAtFreq(centerFreqHz + clampedOffset);
      return;
    }

    // Right-click, Alt+Click, or active Pin Mode drops a Monitor Point at clicked frequency
    if (e.button === 2 || e.altKey || (pinMode && e.button === 0)) {
      e.preventDefault();
      const { offsetHz } = xToOffsetHz(e.clientX);
      const halfFs = sampleRateHz * 0.49;
      const clampedOffset = Math.round(Math.max(-halfFs, Math.min(halfFs, offsetHz)));
      onAddMonitorAtFreq(centerFreqHz + clampedOffset);
      return;
    }

    if (e.button !== 0) return;

    const target = detectHitTarget(e.clientX, e.pointerType);
    dragRef.current = {
      mode: target,
      startX: e.clientX,
      startPan: display.panNormalized,
      startCenterFreqHz: centerFreqHz,
      lastSentCenterFreqHz: centerFreqHz,
      lastCenterSendMs: 0,
      pendingCenterFreqHz: null,
    };
    e.currentTarget.setPointerCapture(e.pointerId);

    if (target === 'vfo') {
      const { offsetHz } = xToOffsetHz(e.clientX);
      const halfFs = sampleRateHz * 0.49;
      onTuneVfoOffset(Math.round(Math.max(-halfFs, Math.min(halfFs, offsetHz))));
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    // Handle active touch pointers (pinch + 2-finger pan, or pending 1-finger long-press cancellation)
    if (e.pointerType === 'touch') {
      if (touchPointersRef.current.has(e.pointerId)) {
        touchPointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      }

      if (pinchRef.current && touchPointersRef.current.size >= 2) {
        const pinch = pinchRef.current;
        const pts = Array.from(touchPointersRef.current.values());
        const p1 = pts[0];
        const p2 = pts[1];
        const rect = containerRef.current!.getBoundingClientRect();
        const width = Math.max(1, rect.width);
        const currDist = Math.max(12, Math.hypot(p2.x - p1.x, p2.y - p1.y));
        const currMidX = (p1.x + p2.x) * 0.5;
        const scale = currDist / pinch.startDist;
        const nextZoom = Math.max(1, Math.min(32, Number((pinch.startZoom * scale).toFixed(2))));
        const nextSpan = 1 / nextZoom;
        const currFrac = Math.max(0, Math.min(1, (currMidX - rect.left) / width));
        const rawViewStart = pinch.anchorU - currFrac * nextSpan;
        const rawPan = rawViewStart + nextSpan * 0.5 - 0.5;
        const clampedPan = clampPan(rawPan, nextZoom);

        onChangeZoomPan(nextZoom, clampedPan);

        const overflowNorm = rawPan - clampedPan;
        if (
          onPanCenterFrequency &&
          (Math.abs(overflowNorm) > 1e-5 || pinch.lastSentCenterFreqHz !== pinch.startCenterFreqHz)
        ) {
          const rawCenter = pinch.startCenterFreqHz + overflowNorm * sampleRateHz;
          const targetCenter = Math.max(
            500_000,
            Math.min(1_750_000_000, Math.round(rawCenter / 1_000) * 1_000),
          );
          pinch.pendingCenterFreqHz = targetCenter;
          const now = performance.now();
          if (targetCenter !== pinch.lastSentCenterFreqHz && now - pinch.lastCenterSendMs >= 45) {
            pinch.lastSentCenterFreqHz = targetCenter;
            pinch.lastCenterSendMs = now;
            onPanCenterFrequency(targetCenter);
          }
        }
        return;
      }

      if (suppressTouchUntilAllUpRef.current) return;

      const pending = pendingTouchRef.current;
      if (pending && pending.pointerId === e.pointerId) {
        const moved = Math.hypot(e.clientX - pending.startX, e.clientY - pending.startY);
        if (moved <= 8) return;
        // Finger moved past stationary threshold -> cancel long-press and begin live VFO drag
        clearLongPressTimer();
        pendingTouchRef.current = null;
        dragRef.current = {
          mode: 'vfo',
          startX: pending.startX,
          startPan: display.panNormalized,
          startCenterFreqHz: centerFreqHz,
          lastSentCenterFreqHz: centerFreqHz,
          lastCenterSendMs: 0,
          pendingCenterFreqHz: null,
        };
      }
    }

    const { offsetHz, u, width, localX } = xToOffsetHz(e.clientX);

    // Compute hover readout
    const bins = latestSpectrumRef.current;
    let db: number | null = null;
    if (bins && bins.length > 0 && u >= 0 && u <= 1) {
      const idx = Math.max(0, Math.min(bins.length - 1, Math.round(u * (bins.length - 1))));
      db = bins[idx];
    }
    setHoverInfo({ freqHz: centerFreqHz + offsetHz, db, x: localX });

    const drag = dragRef.current;
    if (drag.mode === 'none') {
      const hit = detectHitTarget(e.clientX, e.pointerType);
      setCursorStyle(hit === 'bw-left' || hit === 'bw-right' ? 'ew-resize' : 'crosshair');
      return;
    }

    if (drag.mode === 'pan') {
      const dx = e.clientX - drag.startX;
      const viewSpan = 1 / Math.max(1, display.zoom);
      const maxPan = Math.max(0, 0.5 - viewSpan * 0.5);
      const rawPan = drag.startPan - (dx / Math.max(1, width)) * viewSpan;
      const clampedPan = Math.max(-maxPan, Math.min(maxPan, rawPan));

      if (display.zoom > 1 && clampedPan !== display.panNormalized) {
        onChangeZoomPan(display.zoom, clampedPan);
      }

      // If at 1x zoom or dragged past the zoomed span edge, pan the RF center frequency smoothly
      const overflowNorm = rawPan - clampedPan;
      if (onPanCenterFrequency && (Math.abs(overflowNorm) > 0 || drag.lastSentCenterFreqHz !== drag.startCenterFreqHz)) {
        const rawCenter = drag.startCenterFreqHz + overflowNorm * sampleRateHz;
        const targetCenter = Math.max(
          500_000,
          Math.min(1_750_000_000, Math.round(rawCenter / 1_000) * 1_000),
        );
        drag.pendingCenterFreqHz = targetCenter;
        const now = performance.now();
        if (
          targetCenter !== drag.lastSentCenterFreqHz &&
          now - drag.lastCenterSendMs >= 45
        ) {
          drag.lastSentCenterFreqHz = targetCenter;
          drag.lastCenterSendMs = now;
          onPanCenterFrequency(targetCenter);
        }
      }
    } else if (drag.mode === 'vfo') {
      const halfFs = sampleRateHz * 0.49;
      onTuneVfoOffset(Math.round(Math.max(-halfFs, Math.min(halfFs, offsetHz))));
    } else if (drag.mode === 'bw-left' || drag.mode === 'bw-right') {
      let newBw = bandwidthHz;
      if (modeMeta.sideband === 'symmetric') {
        newBw = Math.abs(offsetHz - vfoOffsetHz) * 2;
      } else if (modeMeta.sideband === 'upper') {
        newBw = Math.max(0, offsetHz - vfoOffsetHz);
      } else {
        newBw = Math.max(0, vfoOffsetHz - offsetHz);
      }
      const clamped = Math.round(
        Math.max(modeMeta.minBandwidthHz, Math.min(modeMeta.maxBandwidthHz, newBw)),
      );
      onChangeBandwidth(clamped);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'touch') {
      touchPointersRef.current.delete(e.pointerId);

      // Flush & exit pinch if fewer than 2 fingers remain
      if (pinchRef.current && touchPointersRef.current.size < 2) {
        const pinch = pinchRef.current;
        if (
          onPanCenterFrequency &&
          pinch.pendingCenterFreqHz !== null &&
          pinch.pendingCenterFreqHz !== pinch.lastSentCenterFreqHz
        ) {
          onPanCenterFrequency(pinch.pendingCenterFreqHz);
        }
        pinchRef.current = null;
      }

      const pending = pendingTouchRef.current;
      if (pending && pending.pointerId === e.pointerId) {
        clearLongPressTimer();
        pendingTouchRef.current = null;
        if (e.type === 'pointerup' && !suppressTouchUntilAllUpRef.current) {
          onTuneVfoOffset(pending.offsetHz);
        }
      }

      if (touchPointersRef.current.size === 0) {
        suppressTouchUntilAllUpRef.current = false;
        setHoverInfo(null);
      }
    }

    const drag = dragRef.current;
    if (drag.mode !== 'none') {
      if (
        drag.mode === 'pan' &&
        onPanCenterFrequency &&
        drag.pendingCenterFreqHz !== null &&
        drag.pendingCenterFreqHz !== drag.lastSentCenterFreqHz
      ) {
        drag.lastSentCenterFreqHz = drag.pendingCenterFreqHz;
        onPanCenterFrequency(drag.pendingCenterFreqHz);
      }
      drag.mode = 'none';
      drag.pendingCenterFreqHz = null;
      setCursorStyle('crosshair');
    }

    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const stepZoomAnchored = (factor: number) => {
    const nextZoom = Math.max(1, Math.min(32, Number((display.zoom * factor).toFixed(2))));
    // Anchor zoom on the current VFO if visible, else center of view
    const vfoU = vfoOffsetHz / Math.max(1, sampleRateHz) + 0.5;
    const viewSpan = 1 / Math.max(1, display.zoom);
    const pan = clampPan(display.panNormalized, display.zoom);
    const viewStart = 0.5 + pan - viewSpan * 0.5;
    const vfoInView = vfoU >= viewStart && vfoU <= viewStart + viewSpan;
    const anchorU = vfoInView ? vfoU : 0.5 + pan;
    const frac = (anchorU - viewStart) / viewSpan;
    const nextSpan = 1 / nextZoom;
    const nextViewStart = anchorU - frac * nextSpan;
    const nextPan = clampPan(nextViewStart + nextSpan * 0.5 - 0.5, nextZoom);
    onChangeZoomPan(nextZoom, nextPan);
  };

  const panModeActive = spaceHeld || (canvasTool === 'pan' && !pinMode && !labelMode);
  const resolvedCursor =
    dragRef.current.mode === 'pan'
      ? 'grabbing'
      : pinMode || labelMode
        ? 'cell'
        : panModeActive
          ? 'grab'
          : cursorStyle;

  return (
    <div
      ref={containerRef}
      className={`waterfall-container ${pinMode ? 'pin-mode' : ''} ${labelMode ? 'label-mode' : ''}`}
      style={{ cursor: resolvedCursor }}
      onContextMenu={(e) => e.preventDefault()}
      onMouseDown={(e) => {
        // Prevent browser middle-click autoscroll icon so middle-drag pans cleanly
        if (e.button === 1) e.preventDefault();
      }}
      onAuxClick={(e) => {
        if (e.button === 1) e.preventDefault();
      }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onPointerLeave={() => {
        if (dragRef.current.mode === 'none') setHoverInfo(null);
      }}
    >
      <div className="spectrum-pane">
        <canvas ref={spectrumCanvasRef} className="fill-canvas" />
        {/* Compact floating Tune / Pan / Zoom mini-bar for touchpad & touch ergonomics */}
        <div
          className="canvas-mini-bar"
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className={`canvas-mini-btn ${canvasTool === 'tune' && !spaceHeld ? 'active' : ''}`}
            onClick={() => setCanvasTool('tune')}
            title="Left-click/drag tunes VFO"
          >
            Tune
          </button>
          <button
            type="button"
            className={`canvas-mini-btn ${panModeActive ? 'active' : ''}`}
            onClick={() => setCanvasTool((m) => (m === 'pan' ? 'tune' : 'pan'))}
            title="Left-drag pans spectrum & RF center (or hold Space + Drag)"
          >
            Pan
          </button>
          <span className="canvas-mini-sep" />
          <button
            type="button"
            className="canvas-mini-btn"
            disabled={display.zoom <= 1}
            onClick={() => stepZoomAnchored(0.75)}
            title="Zoom out (-)"
            aria-label="Zoom out"
          >
            −
          </button>
          <span className="canvas-zoom-readout">{display.zoom.toFixed(1)}×</span>
          <button
            type="button"
            className="canvas-mini-btn"
            disabled={display.zoom >= 32}
            onClick={() => stepZoomAnchored(1.35)}
            title="Zoom in (+)"
            aria-label="Zoom in"
          >
            +
          </button>
          {display.zoom > 1 && (
            <button
              type="button"
              className="canvas-mini-btn"
              onClick={() => onChangeZoomPan(1, 0)}
              title="Reset zoom to 1× (0)"
            >
              1×
            </button>
          )}
        </div>
        {hoverInfo && (() => {
          const visSpanHz = sampleRateHz / Math.max(1, display.zoom);
          const nearLabel: FrequencyLabel | null = display.showLabels
            ? findNearestVisibleLabel(labels, hoverInfo.freqHz, Math.max(8_000, visSpanHz * 0.018))
            : null;
          const nearRfi: RfiMarker | null = display.showRfiMarkers
            ? findNearestRfiMarker(hoverInfo.freqHz, Math.max(8_000, visSpanHz * 0.018))
            : null;
          const hoverBands = display.showBandPlan
            ? findBandsAtFrequency(hoverInfo.freqHz, regionId)
            : [];
          const specificBand = hoverBands.length > 0 ? hoverBands[hoverBands.length - 1] : null;
          return (
            <div className={`hover-readout ${display.showBandPlan ? 'below-bands' : ''}`}>
              <span>{(hoverInfo.freqHz / 1_000_000).toFixed(6)} MHz</span>
              {hoverInfo.db !== null && <span>{hoverInfo.db.toFixed(1)} dBFS</span>}
              {nearLabel && (
                <span
                  className="hover-label-info"
                  style={{
                    borderColor: LABEL_COLOR_PALETTES[nearLabel.color].pillBorder,
                    background: LABEL_COLOR_PALETTES[nearLabel.color].pillBg,
                    color: LABEL_COLOR_PALETTES[nearLabel.color].pillText,
                  }}
                  title={nearLabel.notes || nearLabel.name}
                >
                  <span
                    className="hover-label-dot"
                    style={{ background: LABEL_COLOR_PALETTES[nearLabel.color].swatch }}
                  />
                  <strong>{nearLabel.name}</strong>
                  {nearLabel.bandwidthHz && nearLabel.bandwidthHz > 0
                    ? ` (${(nearLabel.bandwidthHz / 1000).toFixed(nearLabel.bandwidthHz % 1000 === 0 ? 0 : 1)}k)`
                    : ''}
                  {nearLabel.notes ? ` · ${nearLabel.notes}` : ''}
                </span>
              )}
              {specificBand && (
                <span className="hover-band-info" title={specificBand.usage}>
                  {hoverBands.map((b) => b.shortLabel).join(' › ')} · {specificBand.usage}
                </span>
              )}
              {nearRfi && (
                <span className="hover-rfi-warn" title={nearRfi.detail}>
                  ⚠ Likely RFI: {nearRfi.detail}
                </span>
              )}
            </div>
          );
        })()}
        <div className="interaction-hint">
          {labelMode
            ? 'LABEL MODE ACTIVE: Click anywhere on the spectrum to place a frequency label (Esc to exit)'
            : pinMode
              ? 'PIN MODE ACTIVE: Click anywhere to add a monitor point (Esc to exit)'
              : spaceHeld
                ? 'HAND-PAN ACTIVE: Drag left/right to pan spectrum & RF center'
                : 'Click: Tune · Space+Drag / 2-Finger Swipe: Pan · Pinch/Scroll: Zoom · Right-Click: Pin · ? Shortcuts'}
        </div>
      </div>

      <div className="waterfall-pane">
        <canvas ref={waterfallCanvasRef} className="fill-canvas" />
        <canvas ref={waterfallOverlayRef} className="fill-canvas overlay-canvas" />
        {glError && <div className="gl-error-banner">WebGL2 error: {glError}</div>}
      </div>

      {longPressMenu && (() => {
        const pillWidth = onAddLabelAtFreq ? 248 : 192;
        const left = Math.max(
          8,
          Math.min(longPressMenu.containerWidth - pillWidth - 8, longPressMenu.xPx - pillWidth * 0.5),
        );
        const top =
          longPressMenu.yPx > 82
            ? longPressMenu.yPx - 72
            : Math.min(longPressMenu.containerHeight - 70, longPressMenu.yPx + 18);
        const visSpanHz = sampleRateHz / Math.max(1, display.zoom);
        const nearLabel = display.showLabels
          ? findNearestVisibleLabel(labels, longPressMenu.freqHz, Math.max(8_000, visSpanHz * 0.025))
          : null;
        const matchedBands = display.showBandPlan
          ? findBandsAtFrequency(longPressMenu.freqHz, regionId)
          : [];
        const hintText = nearLabel
          ? nearLabel.name
          : matchedBands.length > 0
            ? matchedBands[matchedBands.length - 1].shortLabel
            : null;
        return (
          <div
            className="canvas-action-popover"
            style={{ left: `${left}px`, top: `${Math.max(8, top)}px` }}
            role="menu"
            aria-label="Frequency quick actions"
            onPointerDown={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="canvas-action-head">
              <span className="mono">{(longPressMenu.freqHz / 1_000_000).toFixed(4)} MHz</span>
              {hintText && <span className="canvas-action-hint">{hintText}</span>}
            </div>
            <div className="canvas-action-btns">
              <button
                type="button"
                className="canvas-action-btn pin"
                onClick={() => {
                  onAddMonitorAtFreq(longPressMenu.freqHz);
                  setLongPressMenu(null);
                }}
              >
                + Pin
              </button>
              {onAddLabelAtFreq && (
                <button
                  type="button"
                  className="canvas-action-btn label"
                  onClick={() => {
                    onAddLabelAtFreq(longPressMenu.freqHz);
                    setLongPressMenu(null);
                  }}
                >
                  + Label
                </button>
              )}
              <button
                type="button"
                className="canvas-action-btn tune"
                onClick={() => {
                  onTuneVfoOffset(longPressMenu.offsetHz);
                  setLongPressMenu(null);
                }}
              >
                Tune
              </button>
              <button
                type="button"
                className="canvas-action-btn close"
                aria-label="Dismiss"
                onClick={() => setLongPressMenu(null)}
              >
                ×
              </button>
            </div>
          </div>
        );
      })()}
    </div>
  );
};
