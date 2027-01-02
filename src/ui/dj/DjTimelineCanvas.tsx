import React, { useEffect, useRef, useState } from 'react';
import type { RadioDjEngine } from '../../dj/djMixerEngine';
import { DJ_GRAB_TAIL_SECONDS, DJ_LOOKAHEAD_SECONDS } from '../../dj/djRingBuffer';

export interface TapeSelection {
  startSampleAbs: number;
  endSampleAbs: number;
}

interface DjTimelineCanvasProps {
  engine: RadioDjEngine;
  masterBpm: number;
  activeDelaySeconds: number;
  bufferedSeconds: number;
  lookaheadReadyRatio: number;
  tapeFrozen: boolean;
  viewSpanSec: 60 | 30 | 15;
  selection: TapeSelection | null;
  liveRecording?: { deckIdx: number; startSampleAbs: number } | null;
  hoverGrabBeats?: number | null;
  targetDeckIdx?: number;
  onChangeSelection: (sel: TapeSelection | null) => void;
  onSendSelectionToDeck: (deckIdx: number) => void;
  onSendSelectionToPad: () => void;
  onEditSelection: () => void;
  onStartMonitoringEarly: () => void;
}

export const DjTimelineCanvas: React.FC<DjTimelineCanvasProps> = ({
  engine,
  masterBpm,
  activeDelaySeconds,
  bufferedSeconds,
  lookaheadReadyRatio,
  tapeFrozen,
  viewSpanSec,
  selection,
  liveRecording = null,
  hoverGrabBeats = null,
  targetDeckIdx = 0,
  onChangeSelection,
  onSendSelectionToDeck,
  onSendSelectionToPad,
  onEditSelection,
  onStartMonitoringEarly,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragRef = useRef<{ anchorSampleAbs: number; active: boolean } | null>(null);
  const [hoverSec, setHoverSec] = useState<number | null>(null);

  const propsRef = useRef({
    engine,
    masterBpm,
    activeDelaySeconds,
    viewSpanSec,
    selection,
    liveRecording,
    hoverGrabBeats,
    targetDeckIdx,
  });
  propsRef.current = {
    engine,
    masterBpm,
    activeDelaySeconds,
    viewSpanSec,
    selection,
    liveRecording,
    hoverGrabBeats,
    targetDeckIdx,
  };

  // Helper: map visible time window relative to playhead (0s):
  // For 60s view: [-40s .. +20s] -> playhead sits at 2/3 width (exact 40s grab / 20s lookahead!)
  // For 30s view: [-20s .. +10s] -> playhead sits at 2/3 width
  // For 15s view: [-10s .. +5s]  -> playhead sits at 2/3 width
  const getWindowRangeSamples = () => {
    const { engine: eng, viewSpanSec: span } = propsRef.current;
    const sr = eng.sampleRate;
    const playhead = eng.playheadSampleAbs;
    const futureSec = span * (DJ_LOOKAHEAD_SECONDS / 60); // 20s, 10s, or 5s
    const pastSec = span * (DJ_GRAB_TAIL_SECONDS / 60); // 40s, 20s, or 10s
    return {
      playhead,
      leftSample: playhead - pastSec * sr,
      rightSample: playhead + futureSec * sr,
      pastSec,
      futureSec,
      sr,
    };
  };

  const clientXToSampleAbs = (clientX: number): number => {
    const canvas = canvasRef.current;
    if (!canvas) return engine.playheadSampleAbs;
    const rect = canvas.getBoundingClientRect();
    const norm = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    const { leftSample, rightSample } = getWindowRangeSamples();
    return Math.round(leftSample + norm * (rightSample - leftSample));
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let rafId = 0;
    const binTmp = { peak: 0, low: 0, mid: 0, high: 0 };

    const draw = () => {
      const {
        engine: eng,
        masterBpm: bpm,
        viewSpanSec: span,
        selection: sel,
        liveRecording: liveRec,
        hoverGrabBeats: grabBeats,
        targetDeckIdx: deckIdx,
      } = propsRef.current;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      const w = Math.max(1, Math.round(rect.width * dpr));
      const h = Math.max(1, Math.round(rect.height * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }

      const ctx = canvas.getContext('2d');
      if (ctx) {
        const ring = eng.ring;
        const sr = ring.sampleRate;
        const playhead = eng.playheadSampleAbs;
        const futureSec = span * (DJ_LOOKAHEAD_SECONDS / 60);
        const pastSec = span * (DJ_GRAB_TAIL_SECONDS / 60);
        const leftSample = playhead - pastSec * sr;
        const rightSample = playhead + futureSec * sr;
        const totalSpanSamples = rightSample - leftSample;

        const sampleToX = (s: number) => ((s - leftSample) / totalSpanSamples) * w;
        const playheadX = sampleToX(playhead);
        const rulerH = 20 * dpr;
        const waveTop = 22 * dpr;
        const waveBot = h - rulerH;
        const waveH = Math.max(20, waveBot - waveTop);
        const midY = waveTop + waveH * 0.5;

        // Background
        ctx.fillStyle = '#050912';
        ctx.fillRect(0, 0, w, h);

        // Overwrite Horizon warning tint (oldest 10s near oldestSampleAbs)
        const oldestX = sampleToX(ring.oldestSampleAbs);
        const dangerEndX = sampleToX(ring.oldestSampleAbs + 10 * sr);
        if (dangerEndX > 0 && ring.bufferedSeconds > 45) {
          const grad = ctx.createLinearGradient(Math.max(0, oldestX), 0, dangerEndX, 0);
          grad.addColorStop(0, 'rgba(244, 63, 94, 0.32)');
          grad.addColorStop(0.5, 'rgba(245, 158, 11, 0.12)');
          grad.addColorStop(1, 'rgba(245, 158, 11, 0)');
          ctx.fillStyle = grad;
          ctx.fillRect(Math.max(0, oldestX), 0, Math.max(0, dangerEndX - Math.max(0, oldestX)), waveBot);
        }

        // Lookahead (+20s future) shading right of Playhead
        const lookGrad = ctx.createLinearGradient(playheadX, 0, w, 0);
        lookGrad.addColorStop(0, 'rgba(34, 211, 238, 0.08)');
        lookGrad.addColorStop(1, 'rgba(52, 211, 153, 0.14)');
        ctx.fillStyle = lookGrad;
        ctx.fillRect(playheadX, 0, w - playheadX, waveBot);

        // Beat grid lines projected from PERSISTENT non-jumping Bar-1.1 anchor!
        const analysis = eng.lastAnalysis;
        const spb = (60 / Math.max(45, bpm)) * sr;
        const anchor = eng.tapeGridAnchorSampleAbs;
        const firstBeatIdx = Math.ceil((leftSample - anchor) / spb);
        const lastBeatIdx = Math.floor((rightSample - anchor) / spb);
        for (let b = firstBeatIdx; b <= lastBeatIdx; b++) {
          const bx = sampleToX(anchor + b * spb);
          const isBar = ((b % 4) + 4) % 4 === 0;
          const isFuture = bx >= playheadX;
          ctx.strokeStyle = isBar
            ? isFuture
              ? 'rgba(52, 211, 153, 0.48)'
              : 'rgba(148, 163, 184, 0.34)'
            : isFuture
              ? 'rgba(34, 211, 238, 0.14)'
              : 'rgba(51, 65, 85, 0.18)';
          ctx.lineWidth = isBar ? Math.max(1, 1.4 * dpr) : Math.max(1, 0.7 * dpr);
          ctx.beginPath();
          ctx.moveTo(bx, waveTop);
          ctx.lineTo(bx, waveBot);
          ctx.stroke();
        }

        // Center zero hairline
        ctx.strokeStyle = 'rgba(30, 45, 74, 0.75)';
        ctx.lineWidth = Math.max(1, dpr);
        ctx.beginPath();
        ctx.moveTo(0, midY);
        ctx.lineTo(w, midY);
        ctx.stroke();

        // Draw RGB Spectral Waveform (Low=coral/red, Mid=cyan, High=emerald/bright)
        const barStepPx = Math.max(2, Math.round(2.5 * dpr));
        const spBin = ring.samplesPerBin;
        const halfH = waveH * 0.44;
        const newestWritten = ring.totalSamplesWritten;
        const oldestValid = ring.oldestSampleAbs;

        for (let px = 0; px < w; px += barStepPx) {
          const s0 = leftSample + (px / w) * totalSpanSamples;
          const s1 = leftSample + ((px + barStepPx) / w) * totalSpanSamples;
          if (s1 < oldestValid || s0 > newestWritten) continue;

          const bin0 = Math.floor(Math.max(oldestValid, s0) / spBin);
          const bin1 = Math.max(bin0, Math.floor(Math.min(newestWritten - 1, s1) / spBin));

          let peak = 0;
          let low = 0;
          let mid = 0;
          let high = 0;
          const count = Math.min(12, bin1 - bin0 + 1);
          const stride = Math.max(1, Math.floor((bin1 - bin0 + 1) / count));
          for (let b = bin0; b <= bin1; b += stride) {
            ring.getEnvelopeBin(b, binTmp);
            if (binTmp.peak > peak) peak = binTmp.peak;
            if (binTmp.low > low) low = binTmp.low;
            if (binTmp.mid > mid) mid = binTmp.mid;
            if (binTmp.high > high) high = binTmp.high;
          }

          if (peak < 0.002) continue;
          const amp = Math.min(1, Math.pow(peak, 0.72) * 1.15);
          const barH = Math.max(2 * dpr, amp * halfH);

          // Spectral color blend: Bass -> Rose/Coral, Mid -> Cyan, High -> Emerald/White
          const energySum = low + mid + high + 1e-6;
          const wLow = low / energySum;
          const wMid = mid / energySum;
          const wHigh = high / energySum;
          const r = Math.round(Math.min(255, wLow * 251 + wMid * 34 + wHigh * 140));
          const g = Math.round(Math.min(255, wLow * 113 + wMid * 211 + wHigh * 245));
          const b = Math.round(Math.min(255, wLow * 133 + wMid * 238 + wHigh * 210));
          const isFuture = px >= playheadX;

          ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${isFuture ? 0.94 : 0.78})`;
          ctx.fillRect(px, midY - barH, Math.max(1, barStepPx - dpr * 0.6), barH * 2);
        }

        // Detected Beat Onset Diamonds in Lookahead
        if (analysis.onsetsAbs.length > 0) {
          ctx.fillStyle = '#fbbf24';
          for (const onsetS of analysis.onsetsAbs) {
            if (onsetS < playhead || onsetS > rightSample) continue;
            const ox = sampleToX(onsetS);
            const oy = waveTop + 6 * dpr;
            const sz = 3.5 * dpr;
            ctx.beginPath();
            ctx.moveTo(ox, oy - sz);
            ctx.lineTo(ox + sz, oy);
            ctx.lineTo(ox, oy + sz);
            ctx.lineTo(ox - sz, oy);
            ctx.closePath();
            ctx.fill();
          }
        }

        // Frequency Retune Stamp Markers
        ctx.font = `700 ${Math.round(9 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
        for (const st of ring.freqStamps) {
          if (st.samplePos < leftSample || st.samplePos > rightSample) continue;
          const sx = sampleToX(st.samplePos);
          ctx.strokeStyle = 'rgba(251, 191, 36, 0.55)';
          ctx.lineWidth = Math.max(1, dpr);
          ctx.setLineDash([4 * dpr, 3 * dpr]);
          ctx.beginPath();
          ctx.moveTo(sx, waveTop);
          ctx.lineTo(sx, waveBot);
          ctx.stroke();
          ctx.setLineDash([]);

          const lbl = `${(st.freqHz / 1e6).toFixed(2)} MHz ${st.mode}`;
          const tw = ctx.measureText(lbl).width + 10 * dpr;
          const bx = Math.min(w - tw - 4 * dpr, sx + 4 * dpr);
          ctx.fillStyle = 'rgba(15, 35, 56, 0.9)';
          ctx.fillRect(bx, waveTop + 2 * dpr, tw, 15 * dpr);
          ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
          ctx.strokeRect(bx, waveTop + 2 * dpr, tw, 15 * dpr);
          ctx.fillStyle = '#7dd3fc';
          ctx.fillText(lbl, bx + 5 * dpr, waveTop + 12.5 * dpr);
        }

        // Active User Drag Selection Overlay
        if (sel) {
          const s0 = Math.min(sel.startSampleAbs, sel.endSampleAbs);
          const s1 = Math.max(sel.startSampleAbs, sel.endSampleAbs);
          const x0 = Math.max(0, sampleToX(s0));
          const x1 = Math.min(w, sampleToX(s1));
          if (x1 > x0 + 2) {
            ctx.fillStyle = 'rgba(167, 139, 250, 0.24)';
            ctx.fillRect(x0, waveTop, x1 - x0, waveH);
            ctx.strokeStyle = '#a78bfa';
            ctx.lineWidth = Math.max(1.5, 2 * dpr);
            ctx.strokeRect(x0, waveTop, x1 - x0, waveH);
            // Handles
            ctx.fillStyle = '#c4b5fd';
            ctx.fillRect(x0 - 2 * dpr, waveTop, 4 * dpr, waveH);
            ctx.fillRect(x1 - 2 * dpr, waveTop, 4 * dpr, waveH);
          }
        }

        // Hover Preview Overlay for Instant Beat Grab buttons (shows exact region that will be grabbed!)
        if (grabBeats && grabBeats > 0) {
          const { startSampleAbs, endSampleAbs } = eng.getInstantGrabWindow(grabBeats);
          const gx0 = Math.max(0, sampleToX(startSampleAbs));
          const gx1 = Math.min(w, sampleToX(endSampleAbs));
          if (gx1 > gx0 + 2) {
            ctx.fillStyle = 'rgba(52, 211, 153, 0.22)';
            ctx.fillRect(gx0, waveTop, gx1 - gx0, waveH);
            ctx.strokeStyle = '#34d399';
            ctx.lineWidth = Math.max(1.5, 2 * dpr);
            ctx.setLineDash([5 * dpr, 3 * dpr]);
            ctx.strokeRect(gx0, waveTop, gx1 - gx0, waveH);
            ctx.setLineDash([]);

            const grabLabel =
              grabBeats >= 4
                ? `⚡ GRAB ${grabBeats / 4} BAR${grabBeats === 4 ? '' : 'S'} → D${deckIdx + 1}`
                : `⚡ GRAB ${grabBeats} BEAT → D${deckIdx + 1}`;
            ctx.font = `800 ${Math.round(9.5 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
            const tw = ctx.measureText(grabLabel).width + 12 * dpr;
            const lx = Math.max(4 * dpr, Math.min(w - tw - 4 * dpr, (gx0 + gx1) * 0.5 - tw * 0.5));
            const ly = waveBot - 22 * dpr;
            ctx.fillStyle = 'rgba(6, 46, 36, 0.94)';
            ctx.fillRect(lx, ly, tw, 17 * dpr);
            ctx.strokeStyle = '#34d399';
            ctx.lineWidth = Math.max(1, dpr);
            ctx.strokeRect(lx, ly, tw, 17 * dpr);
            ctx.fillStyle = '#6ee7b7';
            ctx.textAlign = 'left';
            ctx.fillText(grabLabel, lx + 6 * dpr, ly + 12 * dpr);
          }
        }

        // Active Hold-to-Record Deck Overlay (grows live behind playhead)
        if (liveRec) {
          const rx0 = Math.max(0, sampleToX(liveRec.startSampleAbs));
          const rx1 = Math.min(w, playheadX);
          if (rx1 > rx0 + 1) {
            ctx.fillStyle = 'rgba(244, 63, 94, 0.24)';
            ctx.fillRect(rx0, waveTop, rx1 - rx0, waveH);
            ctx.strokeStyle = '#fb7185';
            ctx.lineWidth = Math.max(1.5, 2 * dpr);
            ctx.strokeRect(rx0, waveTop, rx1 - rx0, waveH);
            ctx.fillStyle = '#fda4af';
            ctx.font = `700 ${Math.round(9 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
            ctx.textAlign = 'left';
            ctx.fillText(`● REC D${liveRec.deckIdx + 1}`, rx0 + 5 * dpr, waveBot - 8 * dpr);
          }
        }

        // Live RF Ingest Edge Marker (at totalSamplesWritten)
        const liveX = sampleToX(newestWritten);
        if (liveX >= 0 && liveX <= w + 2) {
          ctx.strokeStyle = '#34d399';
          ctx.lineWidth = Math.max(1.5, 2 * dpr);
          ctx.beginPath();
          ctx.moveTo(liveX, 0);
          ctx.lineTo(liveX, waveBot);
          ctx.stroke();
        }

        // PLAYHEAD (T = 0s NOW, 20s delayed behind Live RF)
        ctx.strokeStyle = '#f8fafc';
        ctx.lineWidth = Math.max(2, 2.2 * dpr);
        ctx.beginPath();
        ctx.moveTo(playheadX, 0);
        ctx.lineTo(playheadX, waveBot);
        ctx.stroke();
        // Playhead top triangle
        ctx.fillStyle = '#34d399';
        ctx.beginPath();
        ctx.moveTo(playheadX - 6 * dpr, 0);
        ctx.lineTo(playheadX + 6 * dpr, 0);
        ctx.lineTo(playheadX, 9 * dpr);
        ctx.closePath();
        ctx.fill();

        // Top Zone Labels
        ctx.font = `700 ${Math.round(9 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
        ctx.fillStyle = 'rgba(253, 164, 175, 0.9)';
        ctx.textAlign = 'left';
        ctx.fillText(
          ring.bufferedSeconds > 45 ? '⚠ OVERWRITE HORIZON (-40s)' : '← GRAB ZONE (PAST AUDIO)',
          8 * dpr,
          14 * dpr,
        );

        ctx.fillStyle = '#67e8f9';
        ctx.fillText(
          analysis.confidence >= 0.28
            ? `COMING UP (+${Math.round(futureSec)}s LOOKAHEAD · ${analysis.bpm.toFixed(1)} BPM LOCKED · ${Math.round(analysis.confidence * 100)}%)`
            : `COMING UP (+${Math.round(futureSec)}s LOOKAHEAD)`,
          playheadX + 10 * dpr,
          14 * dpr,
        );

        // Bottom Time Ruler
        ctx.fillStyle = '#070d19';
        ctx.fillRect(0, waveBot, w, rulerH);
        ctx.strokeStyle = 'rgba(30, 45, 74, 0.85)';
        ctx.lineWidth = Math.max(1, dpr);
        ctx.beginPath();
        ctx.moveTo(0, waveBot);
        ctx.lineTo(w, waveBot);
        ctx.stroke();

        const tickSec = span >= 60 ? 10 : span >= 30 ? 5 : 2;
        ctx.font = `${Math.round(9.5 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
        ctx.textAlign = 'center';
        for (let s = -Math.floor(pastSec / tickSec) * tickSec; s <= futureSec; s += tickSec) {
          const tx = sampleToX(playhead + s * sr);
          if (tx < 18 * dpr || tx > w - 18 * dpr) continue;
          ctx.fillStyle = s === 0 ? '#34d399' : s > 0 ? '#67e8f9' : '#64748b';
          const txt = s === 0 ? '0s NOW' : s > 0 ? `+${s}s` : `${s}s`;
          ctx.fillText(txt, tx, h - 5 * dpr);
        }
      }

      rafId = window.requestAnimationFrame(draw);
    };

    rafId = window.requestAnimationFrame(draw);
    return () => window.cancelAnimationFrame(rafId);
  }, []);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    let sample = clientXToSampleAbs(e.clientX);
    // Optional beat snap unless Shift is held
    if (!e.shiftKey) {
      const spb = (60 / masterBpm) * engine.sampleRate;
      const anchor = engine.tapeGridAnchorSampleAbs;
      sample = Math.round(anchor + Math.round((sample - anchor) / spb) * spb);
    }
    dragRef.current = { anchorSampleAbs: sample, active: true };
    onChangeSelection({ startSampleAbs: sample, endSampleAbs: sample });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const sample = clientXToSampleAbs(e.clientX);
    setHoverSec((sample - engine.playheadSampleAbs) / engine.sampleRate);
    if (!dragRef.current?.active) return;

    let endS = sample;
    if (!e.shiftKey) {
      const spb = (60 / masterBpm) * engine.sampleRate;
      const anchor = engine.tapeGridAnchorSampleAbs;
      endS = Math.round(anchor + Math.round((sample - anchor) / spb) * spb);
    }
    onChangeSelection({
      startSampleAbs: dragRef.current.anchorSampleAbs,
      endSampleAbs: endS,
    });
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (!dragRef.current?.active) return;
    dragRef.current.active = false;
    if (selection) {
      const lenSamples = Math.abs(selection.endSampleAbs - selection.startSampleAbs);
      if (lenSamples < engine.sampleRate * 0.1) {
        onChangeSelection(null);
      } else {
        onChangeSelection({
          startSampleAbs: Math.min(selection.startSampleAbs, selection.endSampleAbs),
          endSampleAbs: Math.max(selection.startSampleAbs, selection.endSampleAbs),
        });
      }
    }
  };

  const selDurSec = selection
    ? Math.abs(selection.endSampleAbs - selection.startSampleAbs) / engine.sampleRate
    : 0;
  const selBars = selDurSec > 0 ? (selDurSec * masterBpm) / 240 : 0;
  const isWarmingUp = lookaheadReadyRatio < 0.995 && !tapeFrozen;

  return (
    <div className="dj-tape-stage">
      <canvas
        ref={canvasRef}
        className="dj-tape-canvas"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={() => setHoverSec(null)}
        aria-label="60 second live radio tape timeline"
      />

      {/* 20s Lookahead Warm-Up Overlay */}
      {isWarmingUp && (
        <div className="dj-warmup-banner">
          <div className="dj-warmup-main">
            <span className="dj-warmup-dot" />
            <span className="mono">
              Filling {activeDelaySeconds.toFixed(0)}s lookahead buffer:{' '}
              <strong>
                {Math.min(activeDelaySeconds, bufferedSeconds).toFixed(1)}s /{' '}
                {activeDelaySeconds.toFixed(0)}s
              </strong>
            </span>
            <div className="dj-warmup-bar">
              <div
                className="dj-warmup-fill"
                style={{ width: `${Math.round(lookaheadReadyRatio * 100)}%` }}
              />
            </div>
          </div>
          {bufferedSeconds >= 1.5 && (
            <button
              type="button"
              className="btn-tiny btn-play"
              onClick={onStartMonitoringEarly}
              title="Start monitoring delayed radio right now with the current lookahead amount"
            >
              Monitor Now ({bufferedSeconds.toFixed(0)}s delay)
            </button>
          )}
        </div>
      )}

      {/* Floating Selection Action Bar */}
      {selection && selDurSec >= 0.1 && (
        <div className="dj-selection-bar">
          <span className="mono dj-sel-meta">
            Selected: <strong>{selDurSec.toFixed(2)}s</strong> ({selBars.toFixed(2)} bars)
          </span>
          <div className="dj-sel-actions">
            <span className="device-meta">Send →</span>
            {[0, 1, 2, 3].map((idx) => (
              <button
                key={idx}
                type="button"
                className="btn-tiny btn-play"
                onClick={() => onSendSelectionToDeck(idx)}
              >
                D{idx + 1}
              </button>
            ))}
            <button type="button" className="btn-tiny" onClick={onSendSelectionToPad}>
              + Pad
            </button>
            <button type="button" className="btn-tiny" onClick={onEditSelection}>
              Edit ✎
            </button>
            <button
              type="button"
              className="btn-tiny"
              onClick={() => onChangeSelection(null)}
              aria-label="Clear selection"
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {hoverSec !== null && !selection && (
        <div className="dj-tape-hover-readout mono">
          {hoverSec >= 0 ? `+${hoverSec.toFixed(1)}s upcoming` : `${hoverSec.toFixed(1)}s ago`} ·
          Drag to capture (Shift = free snap)
        </div>
      )}
    </div>
  );
};
