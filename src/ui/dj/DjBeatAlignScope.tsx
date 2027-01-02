import React, { useEffect, useRef, useState } from 'react';
import type { RadioDjEngine } from '../../dj/djMixerEngine';

interface DjBeatAlignScopeProps {
  engine: RadioDjEngine;
  masterBpm: number;
  autoBpm: boolean;
  hoverGrabBeats?: number | null;
}

/**
 * Ultra-zoomed (2s / 4s / 8s) raw-PCM beat-grid alignment scope centered around the Playhead.
 * - Drag horizontally or scroll mouse wheel on the scope to slip the Beat Grid directly onto
 *   kick transients (±5 ms per tick, Shift + Wheel = ±20 ms).
 */
export const DjBeatAlignScope: React.FC<DjBeatAlignScopeProps> = ({
  engine,
  masterBpm,
  autoBpm,
  hoverGrabBeats = null,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [zoomSec, setZoomSec] = useState<2 | 4 | 8>(4);
  const dragRef = useRef<{ lastX: number; active: boolean }>({ lastX: 0, active: false });

  const stateRef = useRef({ engine, masterBpm, zoomSec, hoverGrabBeats });
  stateRef.current = { engine, masterBpm, zoomSec, hoverGrabBeats };

  // Non-passive mouse wheel -> fine beat-grid phase alignment (±5 ms, Shift = ±20 ms)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) < 0.01) return;
      e.preventDefault();
      const { engine: eng } = stateRef.current;
      const stepMs = e.shiftKey ? 20 : 5;
      const dir = e.deltaY < 0 ? 1 : -1;
      eng.nudgeGridAnchorSamples((dir * stepMs / 1000) * eng.sampleRate);
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, []);

  // 60 fps raw-PCM zoomed waveform + locked beat-grid renderer
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let rafId = 0;

    const draw = () => {
      const {
        engine: eng,
        masterBpm: bpm,
        zoomSec: spanSec,
        hoverGrabBeats: grabBeats,
      } = stateRef.current;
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
        // Put playhead at 30% from left -> shows 30% past + 70% upcoming kicks!
        const pastSec = spanSec * 0.3;
        const leftSample = Math.floor(playhead - pastSec * sr);
        const totalSamples = Math.max(1, Math.round(spanSec * sr));
        const rightSample = leftSample + totalSamples;
        const sampleToX = (s: number) => ((s - leftSample) / totalSamples) * w;
        const playheadX = sampleToX(playhead);

        // Background
        ctx.fillStyle = '#040811';
        ctx.fillRect(0, 0, w, h);

        // Subtle future lookahead tint right of playhead
        const grad = ctx.createLinearGradient(playheadX, 0, w, 0);
        grad.addColorStop(0, 'rgba(34, 211, 238, 0.08)');
        grad.addColorStop(1, 'rgba(52, 211, 153, 0.04)');
        ctx.fillStyle = grad;
        ctx.fillRect(playheadX, 0, w - playheadX, h);

        // Center hairline
        const midY = h * 0.54;
        ctx.strokeStyle = 'rgba(30, 45, 74, 0.75)';
        ctx.lineWidth = Math.max(1, dpr);
        ctx.beginPath();
        ctx.moveTo(0, midY);
        ctx.lineTo(w, midY);
        ctx.stroke();

        // Draw high-res raw PCM waveform directly from 60s ring buffer (~2 ms crisp kicks!)
        const pcm = ring.readChunkZeroPadded(leftSample, totalSamples);
        const cols = Math.floor(w / Math.max(1, Math.round(1.5 * dpr)));
        const colW = w / Math.max(1, cols);
        const halfH = h * 0.4;
        const spBin = ring.samplesPerBin;
        const binTmp = { peak: 0, low: 0, mid: 0, high: 0 };

        for (let c = 0; c < cols; c++) {
          const i0 = Math.floor((c / cols) * pcm.length);
          const i1 = Math.min(pcm.length, Math.max(i0 + 1, Math.floor(((c + 1) / cols) * pcm.length)));
          let minV = 0;
          let maxV = 0;
          const stride = Math.max(1, Math.floor((i1 - i0) / 24));
          for (let i = i0; i < i1; i += stride) {
            const v = pcm[i];
            if (v < minV) minV = v;
            if (v > maxV) maxV = v;
          }
          if (maxV - minV < 0.002) continue;

          // Color by 3-band spectral envelope so bass kicks pop in warm coral/amber!
          const absBin = Math.floor((leftSample + i0) / spBin);
          ring.getEnvelopeBin(absBin, binTmp);
          const eSum = binTmp.low + binTmp.mid + binTmp.high + 1e-6;
          const wLow = binTmp.low / eSum;
          const wMid = binTmp.mid / eSum;
          const wHigh = binTmp.high / eSum;
          const r = Math.round(Math.min(255, wLow * 251 + wMid * 34 + wHigh * 140));
          const g = Math.round(Math.min(255, wLow * 113 + wMid * 211 + wHigh * 245));
          const b = Math.round(Math.min(255, wLow * 133 + wMid * 238 + wHigh * 210));

          const x = c * colW;
          const isFuture = x >= playheadX;
          ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${isFuture ? 0.92 : 0.62})`;
          const yTop = midY - Math.min(1, maxV * 1.05) * halfH;
          const yBot = midY - Math.max(-1, minV * 1.05) * halfH;
          ctx.fillRect(x, yTop, Math.max(1, colW), Math.max(1.5 * dpr, yBot - yTop));
        }

        // Draw PERSISTENT, NON-JUMPING Beat Grid (bright emerald Bar 1, cyan Beats 2/3/4, dashed half-beats)
        const spb = (60 / Math.max(45, bpm)) * sr;
        const anchor = eng.tapeGridAnchorSampleAbs;
        const firstBeat = Math.floor((leftSample - anchor) / spb) - 1;
        const lastBeat = Math.ceil((rightSample - anchor) / spb) + 1;

        ctx.font = `800 ${Math.round(9.5 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
        ctx.textAlign = 'left';

        for (let b = firstBeat; b <= lastBeat; b++) {
          const beatS = anchor + b * spb;
          const bx = sampleToX(beatS);
          const beatInBar = ((b % 4) + 4) % 4; // 0 = Bar 1, 1 = Beat 2, 2 = Beat 3, 3 = Beat 4
          const isBar = beatInBar === 0;

          if (bx >= -2 && bx <= w + 2) {
            ctx.strokeStyle = isBar ? '#34d399' : 'rgba(56, 189, 248, 0.58)';
            ctx.lineWidth = isBar ? Math.max(1.8, 2.2 * dpr) : Math.max(1, 1.2 * dpr);
            ctx.beginPath();
            ctx.moveTo(bx, 0);
            ctx.lineTo(bx, h);
            ctx.stroke();

            // Beat number badge at top of line
            if (isBar) {
              ctx.fillStyle = '#34d399';
              ctx.fillRect(bx, 0, 15 * dpr, 13 * dpr);
              ctx.fillStyle = '#03140e';
              ctx.fillText('1', bx + 4 * dpr, 10 * dpr);
            } else {
              ctx.fillStyle = 'rgba(125, 211, 252, 0.9)';
              ctx.fillText(`${beatInBar + 1}`, bx + 3 * dpr, 10 * dpr);
            }
          }

          // Subtle half-beat tick when zoomed in closely (2s or 4s)
          if (spanSec <= 4) {
            const halfX = sampleToX(beatS + spb * 0.5);
            if (halfX >= 0 && halfX <= w) {
              ctx.strokeStyle = 'rgba(100, 116, 139, 0.25)';
              ctx.lineWidth = Math.max(1, 0.8 * dpr);
              ctx.setLineDash([3 * dpr, 3 * dpr]);
              ctx.beginPath();
              ctx.moveTo(halfX, 14 * dpr);
              ctx.lineTo(halfX, h);
              ctx.stroke();
              ctx.setLineDash([]);
            }
          }
        }

        // Hover preview highlight for Instant Beat Grab buttons on zoomed scope
        if (grabBeats && grabBeats > 0) {
          const { startSampleAbs, endSampleAbs } = eng.getInstantGrabWindow(grabBeats);
          const gx0 = Math.max(0, sampleToX(startSampleAbs));
          const gx1 = Math.min(w, sampleToX(endSampleAbs));
          if (gx1 > gx0 + 1) {
            ctx.fillStyle = 'rgba(52, 211, 153, 0.20)';
            ctx.fillRect(gx0, 0, gx1 - gx0, h);
            ctx.strokeStyle = '#34d399';
            ctx.lineWidth = Math.max(1.5, 2 * dpr);
            ctx.beginPath();
            if (startSampleAbs >= leftSample) {
              ctx.moveTo(gx0, 0);
              ctx.lineTo(gx0, h);
            }
            if (endSampleAbs <= rightSample) {
              ctx.moveTo(gx1, 0);
              ctx.lineTo(gx1, h);
            }
            ctx.stroke();
          }
        }

        // Playhead hairline (0s NOW)
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = Math.max(2, 2.2 * dpr);
        ctx.beginPath();
        ctx.moveTo(playheadX, 0);
        ctx.lineTo(playheadX, h);
        ctx.stroke();

        // Top-right playhead label
        ctx.fillStyle = '#f8fafc';
        ctx.fillRect(playheadX - 18 * dpr, h - 14 * dpr, 36 * dpr, 14 * dpr);
        ctx.fillStyle = '#040811';
        ctx.font = `800 ${Math.round(8.5 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
        ctx.textAlign = 'center';
        ctx.fillText('NOW', playheadX, h - 4 * dpr);
      }

      rafId = window.requestAnimationFrame(draw);
    };

    rafId = window.requestAnimationFrame(draw);
    return () => window.cancelAnimationFrame(rafId);
  }, []);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { lastX: e.clientX, active: true };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragRef.current.active) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const dx = e.clientX - dragRef.current.lastX;
    dragRef.current.lastX = e.clientX;
    const deltaSamples = (dx / Math.max(1, rect.width)) * zoomSec * engine.sampleRate;
    engine.nudgeGridAnchorSamples(deltaSamples);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    dragRef.current.active = false;
  };

  const nudgeMs = (ms: number) => {
    engine.nudgeGridAnchorSamples((ms / 1000) * engine.sampleRate);
  };

  return (
    <div className="dj-align-scope">
      <div className="dj-align-head">
        <div className="dj-align-head-left">
          <span className="dj-align-title">🎯 Beat Align Zoom</span>
          <span className="mono device-meta">
            Drag / Wheel = shift grid (±5ms) · {masterBpm.toFixed(1)} BPM
            {autoBpm ? ' Auto' : ' Manual'}
          </span>
        </div>

        <div className="dj-align-controls mono">
          <button
            type="button"
            className="btn-tiny"
            onClick={() => nudgeMs(-10)}
            title="Slide beat grid 10 ms earlier"
          >
            ◄ −10ms
          </button>
          <button
            type="button"
            className="btn-tiny"
            onClick={() => nudgeMs(10)}
            title="Slide beat grid 10 ms later"
          >
            +10ms ►
          </button>
          <button
            type="button"
            className="btn-tiny btn-play"
            onClick={() => engine.setGridAnchorToPlayhead(true)}
            title="Drop green Bar-1 line right onto the playhead NOW and sync Master Beat 1"
          >
            ▼ Beat 1 Here
          </button>
          <button
            type="button"
            className="btn-tiny"
            onClick={() => engine.shiftGridDownbeat(-1)}
            title="Move green Bar-1 label left by 1 beat"
          >
            ◄ Bar 1
          </button>
          <button
            type="button"
            className="btn-tiny"
            onClick={() => engine.shiftGridDownbeat(1)}
            title="Move green Bar-1 label right by 1 beat"
          >
            Bar 1 ►
          </button>
          <div className="dj-view-zoom" role="group" aria-label="Beat align zoom window">
            {([2, 4, 8] as const).map((s) => (
              <button
                key={s}
                type="button"
                className={`btn-tiny ${zoomSec === s ? 'btn-play' : ''}`}
                onClick={() => setZoomSec(s)}
              >
                {s}s
              </button>
            ))}
          </div>
        </div>
      </div>

      <canvas
        ref={canvasRef}
        className="dj-align-canvas"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        aria-label="Zoomed beat alignment scope"
      />
    </div>
  );
};
