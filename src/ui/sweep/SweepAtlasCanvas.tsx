import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BAND_CATEGORY_COLORS, findBandsAtFrequency, getVisibleBands } from '../../data/bandPlan';
import type { RegionId } from '../../data/regionProfiles';
import {
  sampleSnapshotMaxDbAt,
  type SweepPeak,
  type SweepSnapshot,
} from '../../sdr/sweepEngine';

export interface SweepAtlasCanvasProps {
  snapshot: SweepSnapshot | null;
  baseline: SweepSnapshot | null;
  peaks: readonly SweepPeak[];
  regionId: RegionId;
  heightPx: number;
  /** Viewport window in Hz (controlled by SweepView so Band Matrix Zoom integrates seamlessly). */
  viewStartHz: number;
  viewEndHz: number;
  onChangeViewport: (startHz: number, endHz: number) => void;
  /** Active sweep head frequency in Hz when sweeping, or null when idle. */
  sweepHeadHz: number | null;
  showMaxHold: boolean;
  showAvg: boolean;
  showRfiPins: boolean;
  showBaseline: boolean;
  selectedPeakId: string | null;
  onSelectPeak: (peak: SweepPeak) => void;
  onTuneFreq: (freqHz: number, peak?: SweepPeak) => void;
  /** Incremented by parent when user clicks Export PNG. */
  exportPngSignal?: number;
}

function heatColor(norm: number): string {
  const t = Math.max(0, Math.min(1, norm));
  if (t < 0.2) return '#09152a';
  if (t < 0.4) return '#0369a1';
  if (t < 0.6) return '#06b6d4';
  if (t < 0.78) return '#34d399';
  if (t < 0.92) return '#fbbf24';
  return '#f43f5e';
}

function formatFreqAxis(hz: number, spanHz: number): string {
  const mhz = hz / 1e6;
  if (spanHz >= 200_000_000) return `${Math.round(mhz)} MHz`;
  if (spanHz >= 20_000_000) return `${mhz.toFixed(1)} MHz`;
  if (spanHz >= 2_000_000) return `${mhz.toFixed(2)} MHz`;
  return `${mhz.toFixed(3)} MHz`;
}

export const SweepAtlasCanvas: React.FC<SweepAtlasCanvasProps> = ({
  snapshot,
  baseline,
  peaks,
  regionId,
  heightPx,
  viewStartHz,
  viewEndHz,
  onChangeViewport,
  sweepHeadHz,
  showMaxHold,
  showAvg,
  showRfiPins,
  showBaseline,
  selectedPeakId,
  onSelectPeak,
  onTuneFreq,
  exportPngSignal = 0,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ w: 960, h: heightPx });
  const [hoverX, setHoverX] = useState<number | null>(null);
  const dragModeRef = useRef<
    | null
    | {
        kind: 'pan-plot' | 'pan-brush' | 'resize-left' | 'resize-right';
        startClientX: number;
        origStartHz: number;
        origEndHz: number;
      }
  >(null);

  // Track container width cleanly via ResizeObserver
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 40) {
        setSize({ w: Math.round(rect.width), h: heightPx });
      }
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [heightPx]);

  // Layout geometry constants (in CSS pixels)
  const padL = 52;
  const padR = 14;
  const ribbonTop = 6;
  const ribbonH = 20;
  const plotTop = ribbonTop + ribbonH + 6;
  const axisH = 20;
  const miniH = 24;
  const miniGap = 8;
  const padB = 6;
  const plotH = Math.max(72, size.h - plotTop - axisH - miniH - miniGap - padB);
  const plotBottom = plotTop + plotH;
  const axisTop = plotBottom;
  const miniTop = axisTop + axisH + 4;
  const plotW = Math.max(80, size.w - padL - padR);

  const fullStartHz = snapshot?.startFreqHz ?? 24_000_000;
  const fullEndHz = snapshot?.endFreqHz ?? 1_766_000_000;
  const fullSpanHz = Math.max(100_000, fullEndHz - fullStartHz);
  const vStart = Math.max(fullStartHz, Math.min(fullEndHz - 50_000, viewStartHz));
  const vEnd = Math.min(fullEndHz, Math.max(vStart + 50_000, viewEndHz));
  const vSpan = Math.max(50_000, vEnd - vStart);

  // Export PNG when parent increments exportPngSignal
  const lastExportRef = useRef(exportPngSignal);
  useEffect(() => {
    if (exportPngSignal <= lastExportRef.current) return;
    lastExportRef.current = exportPngSignal;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const url = canvas.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = url;
    a.download = `websdr-sweep-${(vStart / 1e6).toFixed(0)}-${(vEnd / 1e6).toFixed(0)}MHz.png`;
    a.click();
  }, [exportPngSignal, vStart, vEnd]);

  // Draw the full RF Atlas canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(size.w * dpr);
    canvas.height = Math.round(size.h * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);

    // 1. Background
    const bgGrad = ctx.createLinearGradient(0, 0, 0, size.h);
    bgGrad.addColorStop(0, '#050a14');
    bgGrad.addColorStop(1, '#081020');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, size.w, size.h);

    const freqToX = (hz: number) => padL + ((hz - vStart) / vSpan) * plotW;

    // 2. Band Allocation Ribbon along the top
    const visBands = getVisibleBands(vStart, vEnd, regionId).filter((b) => b.tier === 0);
    ctx.fillStyle = '#070e1d';
    ctx.fillRect(padL, ribbonTop, plotW, ribbonH);
    ctx.strokeStyle = 'rgba(30, 45, 74, 0.9)';
    ctx.lineWidth = 1;
    ctx.strokeRect(padL + 0.5, ribbonTop + 0.5, plotW - 1, ribbonH - 1);

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL + 1, ribbonTop + 1, plotW - 2, ribbonH - 2);
    ctx.clip();
    ctx.font = '600 9.5px ui-sans-serif, system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    for (const band of visBands) {
      const x0 = Math.max(padL, freqToX(band.startHz));
      const x1 = Math.min(padL + plotW, freqToX(band.endHz));
      const bw = x1 - x0;
      if (bw < 3) continue;
      const palette = BAND_CATEGORY_COLORS[band.category];
      ctx.fillStyle = palette.fill;
      ctx.fillRect(x0, ribbonTop + 2, bw, ribbonH - 4);
      ctx.strokeStyle = palette.stroke;
      ctx.strokeRect(x0 + 0.5, ribbonTop + 2.5, Math.max(1, bw - 1), ribbonH - 5);
      if (bw >= 30) {
        ctx.fillStyle = palette.text;
        const lbl = bw >= 82 ? band.label : band.shortLabel;
        ctx.textAlign = 'center';
        ctx.fillText(lbl, x0 + bw * 0.5, ribbonTop + ribbonH * 0.5 + 0.5, bw - 6);
      }
    }
    ctx.restore();
    ctx.textAlign = 'left';

    // 3. Plot frame & auto-scaled Y range
    ctx.fillStyle = '#040913';
    ctx.fillRect(padL, plotTop, plotW, plotH);

    let minDb = -75;
    let maxDbVal = -5;
    if (snapshot && snapshot.numBins > 0) {
      const i0 = Math.max(0, Math.floor((vStart - snapshot.startFreqHz) / snapshot.binWidthHz));
      const i1 = Math.min(
        snapshot.numBins - 1,
        Math.ceil((vEnd - snapshot.startFreqHz) / snapshot.binWidthHz),
      );
      let lo = Infinity;
      let hi = -Infinity;
      const stride = Math.max(1, Math.floor((i1 - i0) / 1600));
      for (let i = i0; i <= i1; i += stride) {
        const fl = snapshot.floorDb[i];
        const m = snapshot.maxDb[i];
        const a = snapshot.avgDb[i];
        if (Number.isFinite(fl) && fl < lo) lo = fl;
        if (Number.isFinite(a) && a < lo) lo = a;
        if (Number.isFinite(m) && m > hi) hi = m;
        if (Number.isFinite(a) && a > hi) hi = a;
      }
      if (Number.isFinite(lo) && Number.isFinite(hi)) {
        minDb = Math.floor((lo - 8) / 10) * 10;
        maxDbVal = Math.ceil((hi + 8) / 10) * 10;
        if (maxDbVal - minDb < 35) maxDbVal = minDb + 40;
      }
    }
    const dbRange = Math.max(20, maxDbVal - minDb);
    const dbToY = (db: number) =>
      plotBottom - Math.max(0, Math.min(1, (db - minDb) / dbRange)) * plotH;

    // Horizontal dB gridlines
    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textBaseline = 'middle';
    const dbStep = dbRange > 80 ? 20 : 10;
    for (let db = Math.ceil(minDb / dbStep) * dbStep; db <= maxDbVal; db += dbStep) {
      const y = dbToY(db);
      if (y < plotTop + 4 || y > plotBottom - 4) continue;
      ctx.strokeStyle = 'rgba(30, 45, 74, 0.55)';
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#64748b';
      ctx.textAlign = 'right';
      ctx.fillText(`${db} dB`, padL - 6, y);
    }
    ctx.textAlign = 'left';

    // Vertical frequency gridlines + axis labels
    const tickCount = Math.max(4, Math.min(10, Math.floor(plotW / 115)));
    ctx.textBaseline = 'top';
    for (let t = 0; t <= tickCount; t++) {
      const f = vStart + (t / tickCount) * vSpan;
      const x = freqToX(f);
      if (t > 0 && t < tickCount) {
        ctx.strokeStyle = 'rgba(30, 45, 74, 0.42)';
        ctx.beginPath();
        ctx.moveTo(x, plotTop);
        ctx.lineTo(x, plotBottom);
        ctx.stroke();
      }
      ctx.fillStyle = '#94a3b8';
      ctx.textAlign = t === 0 ? 'left' : t === tickCount ? 'right' : 'center';
      ctx.fillText(formatFreqAxis(f, vSpan), x, axisTop + 5);
    }
    ctx.textAlign = 'left';

    // 4. Spectrum Traces (peak-preserving per-pixel downsampling so zero narrowband peaks disappear!)
    if (snapshot && snapshot.numBins > 0) {
      const pxCols = Math.max(64, Math.floor(plotW));
      const maxTrace = new Float32Array(pxCols);
      const avgTrace = new Float32Array(pxCols);
      const floorTrace = new Float32Array(pxCols);
      const baseTrace = new Float32Array(pxCols);
      maxTrace.fill(Number.NaN);
      avgTrace.fill(Number.NaN);
      floorTrace.fill(Number.NaN);
      baseTrace.fill(Number.NaN);

      for (let col = 0; col < pxCols; col++) {
        const f0 = vStart + (col / pxCols) * vSpan;
        const f1 = vStart + ((col + 1) / pxCols) * vSpan;
        const b0 = Math.max(0, Math.floor((f0 - snapshot.startFreqHz) / snapshot.binWidthHz));
        const b1 = Math.min(
          snapshot.numBins - 1,
          Math.max(b0, Math.floor((f1 - snapshot.startFreqHz) / snapshot.binWidthHz)),
        );
        let mBest = -Infinity;
        let aBest = -Infinity;
        let flSum = 0;
        let flCnt = 0;
        for (let b = b0; b <= b1; b++) {
          const mv = snapshot.maxDb[b];
          const av = snapshot.avgDb[b];
          const fv = snapshot.floorDb[b];
          if (Number.isFinite(mv) && mv > mBest) mBest = mv;
          if (Number.isFinite(av) && av > aBest) aBest = av;
          if (Number.isFinite(fv)) {
            flSum += fv;
            flCnt++;
          }
        }
        if (Number.isFinite(mBest)) maxTrace[col] = mBest;
        if (Number.isFinite(aBest)) avgTrace[col] = aBest;
        if (flCnt > 0) floorTrace[col] = flSum / flCnt;

        if (showBaseline && baseline) {
          const bv = sampleSnapshotMaxDbAt(baseline, (f0 + f1) * 0.5);
          if (bv !== null) baseTrace[col] = bv;
        }
      }

      const drawTrace = (
        arr: Float32Array,
        stroke: string,
        lineWidth: number,
        fillGrad?: CanvasGradient,
        dash?: number[],
      ) => {
        ctx.save();
        if (dash) ctx.setLineDash(dash);
        ctx.strokeStyle = stroke;
        ctx.lineWidth = lineWidth;

        let segStart = -1;
        for (let col = 0; col <= pxCols; col++) {
          const v = col < pxCols ? arr[col] : Number.NaN;
          if (Number.isFinite(v)) {
            const x = padL + (col / pxCols) * plotW;
            const y = dbToY(v);
            if (segStart < 0) {
              segStart = col;
              ctx.beginPath();
              ctx.moveTo(x, y);
            } else {
              ctx.lineTo(x, y);
            }
          } else if (segStart >= 0) {
            ctx.stroke();
            if (fillGrad) {
              const xEnd = padL + ((col - 1) / pxCols) * plotW;
              const xBegin = padL + (segStart / pxCols) * plotW;
              ctx.lineTo(xEnd, plotBottom);
              ctx.lineTo(xBegin, plotBottom);
              ctx.closePath();
              ctx.fillStyle = fillGrad;
              ctx.fill();
            }
            segStart = -1;
          }
        }
        ctx.restore();
      };

      // Local Noise Floor dashed line
      drawTrace(floorTrace, 'rgba(100, 116, 139, 0.72)', 1.1, undefined, [5, 4]);

      // Optional Baseline comparison trace
      if (showBaseline && baseline) {
        drawTrace(baseTrace, 'rgba(251, 113, 133, 0.72)', 1.2, undefined, [3, 3]);
      }

      // Max-Hold trace (emerald)
      if (showMaxHold) {
        const maxGrad = ctx.createLinearGradient(0, plotTop, 0, plotBottom);
        maxGrad.addColorStop(0, 'rgba(52, 211, 153, 0.16)');
        maxGrad.addColorStop(1, 'rgba(52, 211, 153, 0.0)');
        drawTrace(maxTrace, 'rgba(52, 211, 153, 0.88)', 1.35, maxGrad);
      }

      // Average trace (cyan filled)
      if (showAvg) {
        const avgGrad = ctx.createLinearGradient(0, plotTop, 0, plotBottom);
        avgGrad.addColorStop(0, 'rgba(34, 211, 238, 0.30)');
        avgGrad.addColorStop(1, 'rgba(2, 132, 199, 0.02)');
        drawTrace(avgTrace, '#22d3ee', 1.4, avgGrad);
      }
    } else {
      // Empty prompt
      ctx.fillStyle = '#64748b';
      ctx.font = '600 12px ui-sans-serif, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(
        'Connect an RTL-SDR or Demo Simulator and press Start Sweep to map the RF spectrum',
        padL + plotW * 0.5,
        plotTop + plotH * 0.5,
      );
      ctx.textAlign = 'left';
    }

    // 5. Active Sweep Head Beam
    if (sweepHeadHz !== null && sweepHeadHz >= vStart && sweepHeadHz <= vEnd) {
      const hx = freqToX(sweepHeadHz);
      ctx.fillStyle = 'rgba(52, 211, 153, 0.14)';
      ctx.fillRect(Math.max(padL, hx - 7), plotTop, 14, plotH);
      ctx.strokeStyle = '#34d399';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(hx, plotTop);
      ctx.lineTo(hx, plotBottom);
      ctx.stroke();

      const lbl = `${(sweepHeadHz / 1e6).toFixed(2)} MHz`;
      ctx.font = '700 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      const tw = ctx.measureText(lbl).width + 10;
      const px = Math.max(padL + 2, Math.min(padL + plotW - tw - 2, hx - tw / 2));
      ctx.fillStyle = '#065f46';
      ctx.strokeStyle = '#34d399';
      ctx.lineWidth = 1;
      ctx.fillRect(px, plotTop + 4, tw, 16);
      ctx.strokeRect(px + 0.5, plotTop + 4.5, tw - 1, 15);
      ctx.fillStyle = '#d1fae5';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(lbl, px + tw / 2, plotTop + 12.5);
      ctx.textAlign = 'left';
    }

    // 6. Collision-Packed Peak Callouts (top visible peaks + selected peak)
    const visPeaks = peaks
      .filter((p) => p.freqHz >= vStart && p.freqHz <= vEnd && (showRfiPins || !p.isSuspectedRfi))
      .sort((a, b) => {
        if (a.id === selectedPeakId) return -1;
        if (b.id === selectedPeakId) return 1;
        return b.snrDb - a.snrDb;
      })
      .slice(0, 18);

    const occupiedBoxes: Array<{ x0: number; x1: number; y0: number; y1: number }> = [];
    ctx.font = '700 9px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textBaseline = 'middle';
    for (const pk of visPeaks) {
      const x = freqToX(pk.freqHz);
      const y = dbToY(pk.peakDb);
      const isSel = pk.id === selectedPeakId;
      const dotCol = isSel
        ? '#ffffff'
        : pk.isSuspectedRfi
          ? '#fb7185'
          : pk.baselineStatus === 'new' || pk.baselineStatus === 'stronger'
            ? '#34d399'
            : pk.burstinessDb >= 6
              ? '#fbbf24'
              : '#22d3ee';

      // Dot on peak
      ctx.fillStyle = dotCol;
      ctx.beginPath();
      ctx.arc(x, y, isSel ? 4.5 : 3, 0, Math.PI * 2);
      ctx.fill();

      const tag = pk.isSuspectedRfi
        ? `⚠ ${(pk.freqHz / 1e6).toFixed(2)}`
        : `${(pk.freqHz / 1e6).toFixed(2)} +${Math.round(pk.snrDb)}dB`;
      const tw = ctx.measureText(tag).width + 8;
      const th = 14;
      const bx0 = Math.max(padL + 2, Math.min(padL + plotW - tw - 2, x - tw / 2));
      const by0 = Math.max(plotTop + 22, y - 22);
      const overlaps = occupiedBoxes.some(
        (b) => !(bx0 + tw + 3 < b.x0 || bx0 > b.x1 + 3 || by0 + th + 2 < b.y0 || by0 > b.y1 + 2),
      );
      if (overlaps && !isSel) continue;
      occupiedBoxes.push({ x0: bx0, x1: bx0 + tw, y0: by0, y1: by0 + th });

      ctx.fillStyle = isSel
        ? '#0e7490'
        : pk.isSuspectedRfi
          ? 'rgba(76, 5, 25, 0.9)'
          : 'rgba(15, 23, 42, 0.9)';
      ctx.strokeStyle = dotCol;
      ctx.lineWidth = isSel ? 1.5 : 1;
      ctx.fillRect(bx0, by0, tw, th);
      ctx.strokeRect(bx0 + 0.5, by0 + 0.5, tw - 1, th - 1);
      ctx.fillStyle = isSel ? '#ffffff' : dotCol;
      ctx.textAlign = 'center';
      ctx.fillText(tag, bx0 + tw / 2, by0 + th / 2 + 0.5);
    }
    ctx.textAlign = 'left';

    // 7. Hover Crosshair + Inspector Pill
    if (hoverX !== null && hoverX >= padL && hoverX <= padL + plotW) {
      const hoverHz = vStart + ((hoverX - padL) / plotW) * vSpan;
      ctx.strokeStyle = 'rgba(226, 232, 240, 0.45)';
      ctx.setLineDash([2, 3]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(hoverX, plotTop);
      ctx.lineTo(hoverX, plotBottom);
      ctx.stroke();
      ctx.setLineDash([]);

      let readout = `${(hoverHz / 1e6).toFixed(4)} MHz`;
      if (snapshot && hoverHz >= snapshot.startFreqHz && hoverHz <= snapshot.endFreqHz) {
        const idx = Math.max(
          0,
          Math.min(
            snapshot.numBins - 1,
            Math.floor((hoverHz - snapshot.startFreqHz) / snapshot.binWidthHz),
          ),
        );
        const mv = snapshot.maxDb[idx];
        const fl = snapshot.floorDb[idx];
        if (Number.isFinite(mv) && Number.isFinite(fl)) {
          readout += ` · Max ${mv.toFixed(1)} dB · SNR ${(mv - fl) >= 0 ? '+' : ''}${(mv - fl).toFixed(1)} dB`;
        }
      }
      const bds = findBandsAtFrequency(hoverHz, regionId);
      if (bds.length > 0) {
        readout += ` · ${bds[bds.length - 1].shortLabel}`;
      }
      ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
      const rw = ctx.measureText(readout).width + 12;
      const rx = Math.max(padL + 4, Math.min(padL + plotW - rw - 4, hoverX + 10));
      const ry = plotBottom - 22;
      ctx.fillStyle = 'rgba(8, 15, 29, 0.94)';
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.65)';
      ctx.fillRect(rx, ry, rw, 18);
      ctx.strokeRect(rx + 0.5, ry + 0.5, rw - 1, 17);
      ctx.fillStyle = '#e2e8f0';
      ctx.textBaseline = 'middle';
      ctx.fillText(readout, rx + 6, ry + 9.5);
    }

    // Plot border
    ctx.strokeStyle = '#1e2d4a';
    ctx.lineWidth = 1;
    ctx.strokeRect(padL + 0.5, plotTop + 0.5, plotW - 1, plotH - 1);

    // 8. Full-Span Heatmap Mini-Map & Zoom Brush Bar
    ctx.fillStyle = '#060b16';
    ctx.fillRect(padL, miniTop, plotW, miniH);
    if (snapshot && snapshot.numBins > 0) {
      const cells = Math.min(360, Math.floor(plotW / 2));
      const cellW = plotW / cells;
      for (let c = 0; c < cells; c++) {
        const b0 = Math.floor((c / cells) * snapshot.numBins);
        const b1 = Math.max(b0 + 1, Math.floor(((c + 1) / cells) * snapshot.numBins));
        let maxSnr = -Infinity;
        let measured = false;
        for (let b = b0; b < b1 && b < snapshot.numBins; b++) {
          const mv = snapshot.maxDb[b];
          const fv = snapshot.floorDb[b];
          if (Number.isFinite(mv) && Number.isFinite(fv)) {
            measured = true;
            const s = mv - fv;
            if (s > maxSnr) maxSnr = s;
          }
        }
        if (measured) {
          ctx.fillStyle = heatColor(maxSnr / 38);
          ctx.fillRect(padL + c * cellW, miniTop + 3, Math.ceil(cellW), miniH - 6);
        }
      }
    }

    // Dim outside zoom brush
    const brushX0 = padL + ((vStart - fullStartHz) / fullSpanHz) * plotW;
    const brushX1 = padL + ((vEnd - fullStartHz) / fullSpanHz) * plotW;
    ctx.fillStyle = 'rgba(4, 8, 18, 0.68)';
    if (brushX0 > padL) ctx.fillRect(padL, miniTop, brushX0 - padL, miniH);
    if (brushX1 < padL + plotW) ctx.fillRect(brushX1, miniTop, padL + plotW - brushX1, miniH);

    // Brush viewport box + drag handles
    ctx.strokeStyle = '#22d3ee';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(brushX0 + 0.5, miniTop + 0.5, Math.max(8, brushX1 - brushX0 - 1), miniH - 1);
    ctx.fillStyle = '#22d3ee';
    ctx.fillRect(brushX0, miniTop + 3, 5, miniH - 6);
    ctx.fillRect(Math.max(brushX0 + 5, brushX1 - 5), miniTop + 3, 5, miniH - 6);

    ctx.fillStyle = '#64748b';
    ctx.font = '600 9px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText('ATLAS', padL - 6, miniTop + miniH / 2);

    ctx.restore();
  }, [
    snapshot,
    baseline,
    peaks,
    regionId,
    size,
    vStart,
    vEnd,
    vSpan,
    fullStartHz,
    fullEndHz,
    fullSpanHz,
    sweepHeadHz,
    showMaxHold,
    showAvg,
    showRfiPins,
    showBaseline,
    selectedPeakId,
    hoverX,
    plotW,
    plotH,
    plotTop,
    plotBottom,
    axisTop,
    miniTop,
  ]);

  // Pointer interactions (Band Ribbon click, Peak click, Plot drag pan, Mini-map brush resize/pan)
  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      const rect = e.currentTarget.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;

      // 1. Click inside Band Allocation Ribbon -> zoom smoothly to that band
      if (y >= ribbonTop && y <= ribbonTop + ribbonH && x >= padL && x <= padL + plotW) {
        const clickedHz = vStart + ((x - padL) / plotW) * vSpan;
        const bands = findBandsAtFrequency(clickedHz, regionId);
        const target = bands[0];
        if (target) {
          const pad = Math.max(500_000, (target.endHz - target.startHz) * 0.08);
          onChangeViewport(
            Math.max(fullStartHz, target.startHz - pad),
            Math.min(fullEndHz, target.endHz + pad),
          );
        }
        return;
      }

      // 2. Drag inside Mini-Map Brush Bar
      if (y >= miniTop - 2 && y <= miniTop + miniH + 2 && x >= padL && x <= padL + plotW) {
        const brushX0 = padL + ((vStart - fullStartHz) / fullSpanHz) * plotW;
        const brushX1 = padL + ((vEnd - fullStartHz) / fullSpanHz) * plotW;
        if (Math.abs(x - brushX0) <= 9) {
          dragModeRef.current = {
            kind: 'resize-left',
            startClientX: e.clientX,
            origStartHz: vStart,
            origEndHz: vEnd,
          };
        } else if (Math.abs(x - brushX1) <= 9) {
          dragModeRef.current = {
            kind: 'resize-right',
            startClientX: e.clientX,
            origStartHz: vStart,
            origEndHz: vEnd,
          };
        } else if (x >= brushX0 && x <= brushX1) {
          dragModeRef.current = {
            kind: 'pan-brush',
            startClientX: e.clientX,
            origStartHz: vStart,
            origEndHz: vEnd,
          };
        } else {
          // Click outside brush -> center current zoom window on click
          const clickHz = fullStartHz + ((x - padL) / plotW) * fullSpanHz;
          let ns = clickHz - vSpan * 0.5;
          let ne = clickHz + vSpan * 0.5;
          if (ns < fullStartHz) {
            ne += fullStartHz - ns;
            ns = fullStartHz;
          }
          if (ne > fullEndHz) {
            ns -= ne - fullEndHz;
            ne = fullEndHz;
          }
          onChangeViewport(Math.max(fullStartHz, ns), Math.min(fullEndHz, ne));
          return;
        }
        e.currentTarget.setPointerCapture(e.pointerId);
        return;
      }

      // 3. Inside main spectrum plot -> check near peak click OR start horizontal pan
      if (y >= plotTop && y <= plotBottom && x >= padL && x <= padL + plotW) {
        const clickedHz = vStart + ((x - padL) / plotW) * vSpan;
        let nearest: SweepPeak | null = null;
        let nearestPx = 14;
        for (const pk of peaks) {
          if (!showRfiPins && pk.isSuspectedRfi) continue;
          if (pk.freqHz < vStart || pk.freqHz > vEnd) continue;
          const px = padL + ((pk.freqHz - vStart) / vSpan) * plotW;
          const d = Math.abs(px - x);
          if (d < nearestPx) {
            nearestPx = d;
            nearest = pk;
          }
        }
        if (nearest) {
          onSelectPeak(nearest);
        }
        dragModeRef.current = {
          kind: 'pan-plot',
          startClientX: e.clientX,
          origStartHz: vStart,
          origEndHz: vEnd,
        };
        void clickedHz;
        e.currentTarget.setPointerCapture(e.pointerId);
      }
    },
    [
      vStart,
      vEnd,
      vSpan,
      fullStartHz,
      fullEndHz,
      fullSpanHz,
      plotW,
      plotTop,
      plotBottom,
      miniTop,
      peaks,
      showRfiPins,
      regionId,
      onChangeViewport,
      onSelectPeak,
    ],
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      const rect = e.currentTarget.getBoundingClientRect();
      const x = e.clientX - rect.left;
      setHoverX(x);

      const drag = dragModeRef.current;
      if (!drag) return;
      const dx = e.clientX - drag.startClientX;
      const origSpan = drag.origEndHz - drag.origStartHz;

      if (drag.kind === 'pan-plot') {
        const deltaHz = -(dx / plotW) * origSpan;
        let ns = drag.origStartHz + deltaHz;
        let ne = drag.origEndHz + deltaHz;
        if (ns < fullStartHz) {
          ne += fullStartHz - ns;
          ns = fullStartHz;
        }
        if (ne > fullEndHz) {
          ns -= ne - fullEndHz;
          ne = fullEndHz;
        }
        onChangeViewport(Math.max(fullStartHz, ns), Math.min(fullEndHz, ne));
      } else if (drag.kind === 'pan-brush') {
        const deltaHz = (dx / plotW) * fullSpanHz;
        let ns = drag.origStartHz + deltaHz;
        let ne = drag.origEndHz + deltaHz;
        if (ns < fullStartHz) {
          ne += fullStartHz - ns;
          ns = fullStartHz;
        }
        if (ne > fullEndHz) {
          ns -= ne - fullEndHz;
          ne = fullEndHz;
        }
        onChangeViewport(Math.max(fullStartHz, ns), Math.min(fullEndHz, ne));
      } else if (drag.kind === 'resize-left') {
        const deltaHz = (dx / plotW) * fullSpanHz;
        const ns = Math.max(fullStartHz, Math.min(drag.origEndHz - 200_000, drag.origStartHz + deltaHz));
        onChangeViewport(ns, drag.origEndHz);
      } else if (drag.kind === 'resize-right') {
        const deltaHz = (dx / plotW) * fullSpanHz;
        const ne = Math.min(fullEndHz, Math.max(drag.origStartHz + 200_000, drag.origEndHz + deltaHz));
        onChangeViewport(drag.origStartHz, ne);
      }
    },
    [plotW, fullStartHz, fullEndHz, fullSpanHz, onChangeViewport],
  );

  const handlePointerUp = useCallback((e: React.PointerEvent<HTMLCanvasElement>) => {
    if (dragModeRef.current) {
      dragModeRef.current = null;
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }
  }, []);

  const handleWheel = useCallback(
    (e: React.WheelEvent<HTMLCanvasElement>) => {
      e.preventDefault();
      const rect = e.currentTarget.getBoundingClientRect();
      const x = Math.max(padL, Math.min(padL + plotW, e.clientX - rect.left));
      const frac = (x - padL) / plotW;
      const anchorHz = vStart + frac * vSpan;
      const factor = e.deltaY > 0 ? 1.28 : 0.78;
      const nextSpan = Math.max(200_000, Math.min(fullSpanHz, vSpan * factor));
      let ns = anchorHz - frac * nextSpan;
      let ne = ns + nextSpan;
      if (ns < fullStartHz) {
        ne += fullStartHz - ns;
        ns = fullStartHz;
      }
      if (ne > fullEndHz) {
        ns -= ne - fullEndHz;
        ne = fullEndHz;
      }
      onChangeViewport(Math.max(fullStartHz, ns), Math.min(fullEndHz, ne));
    },
    [vStart, vSpan, fullStartHz, fullEndHz, fullSpanHz, plotW, onChangeViewport],
  );

  const handleDoubleClick = useCallback(
    (e: React.MouseEvent<HTMLCanvasElement>) => {
      const rect = e.currentTarget.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      if (y >= miniTop) {
        // Double-click mini-map -> reset zoom to full sweep span
        onChangeViewport(fullStartHz, fullEndHz);
        return;
      }
      if (y >= plotTop && y <= plotBottom && x >= padL && x <= padL + plotW) {
        const clickedHz = vStart + ((x - padL) / plotW) * vSpan;
        let nearest: SweepPeak | undefined;
        let bestPx = 14;
        for (const pk of peaks) {
          if (pk.freqHz < vStart || pk.freqHz > vEnd) continue;
          const px = padL + ((pk.freqHz - vStart) / vSpan) * plotW;
          if (Math.abs(px - x) < bestPx) {
            bestPx = Math.abs(px - x);
            nearest = pk;
          }
        }
        onTuneFreq(nearest ? nearest.freqHz : Math.round(clickedHz), nearest);
      }
    },
    [
      miniTop,
      plotTop,
      plotBottom,
      plotW,
      vStart,
      vEnd,
      vSpan,
      fullStartHz,
      fullEndHz,
      peaks,
      onChangeViewport,
      onTuneFreq,
    ],
  );

  return (
    <div ref={containerRef} className="sweep-atlas-canvas-wrap" style={{ height: heightPx }}>
      <canvas
        ref={canvasRef}
        className="sweep-atlas-canvas"
        style={{ width: '100%', height: '100%' }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onPointerLeave={() => setHoverX(null)}
        onWheel={handleWheel}
        onDoubleClick={handleDoubleClick}
      />
    </div>
  );
};
