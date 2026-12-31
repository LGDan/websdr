import React, { useEffect, useRef, useState } from 'react';
import { findNearestZeroCrossing } from '../../dj/djAudioTools';
import type { DjClipData, DjWarpMode, RadioDjEngine } from '../../dj/djMixerEngine';

interface DjSampleEditorModalProps {
  clip: DjClipData | null;
  deckLabel: string;
  masterBpm: number;
  engine: RadioDjEngine;
  onClose: () => void;
}

const BEAT_GRID_OPTIONS: Array<{ label: string; beats: number | null }> = [
  { label: '1 Beat', beats: 1 },
  { label: '1 Bar', beats: 4 },
  { label: '2 Bars', beats: 8 },
  { label: '4 Bars', beats: 16 },
  { label: '8 Bars', beats: 32 },
  { label: 'Free', beats: null },
];

export const DjSampleEditorModal: React.FC<DjSampleEditorModalProps> = ({
  clip,
  deckLabel,
  masterBpm,
  engine,
  onClose,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragHandleRef = useRef<'in' | 'out' | null>(null);
  const [zoom, setZoom] = useState(1);
  const [auditioning, setAuditioning] = useState(false);
  const [sliceNotice, setSliceNotice] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      engine.stopAudition();
    };
  }, [engine]);

  useEffect(() => {
    if (!clip) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width * dpr));
    const h = Math.max(1, Math.round(rect.height * dpr));
    canvas.width = w;
    canvas.height = h;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const raw = clip.rawSamples;
    const total = Math.max(1, raw.length);
    const center = (clip.trimStart + clip.trimEnd) * 0.5;
    const viewLen = Math.max(256, total / zoom);
    const v0 = Math.max(0, Math.min(total - viewLen, center - viewLen * 0.5));
    const v1 = Math.min(total, v0 + viewLen);
    const sToX = (s: number) => ((s - v0) / Math.max(1, v1 - v0)) * w;

    ctx.fillStyle = '#050912';
    ctx.fillRect(0, 0, w, h);

    // Beat grid inside trimmed window
    const inX = sToX(clip.trimStart);
    const outX = sToX(clip.trimEnd);
    const trimLen = Math.max(1, clip.trimEnd - clip.trimStart);
    const beatsCount = clip.targetBeats ?? Math.max(1, Math.round((trimLen / clip.sampleRate) * (masterBpm / 60)));
    for (let b = 0; b <= beatsCount; b++) {
      const bx = inX + (b / beatsCount) * (outX - inX);
      const isBar = b % 4 === 0;
      ctx.strokeStyle = isBar ? 'rgba(56, 189, 248, 0.36)' : 'rgba(30, 45, 74, 0.65)';
      ctx.lineWidth = isBar ? Math.max(1, 1.3 * dpr) : Math.max(1, 0.8 * dpr);
      ctx.beginPath();
      ctx.moveTo(bx, 0);
      ctx.lineTo(bx, h);
      ctx.stroke();
    }

    // Center axis
    const midY = h * 0.5;
    ctx.strokeStyle = 'rgba(30, 45, 74, 0.8)';
    ctx.beginPath();
    ctx.moveTo(0, midY);
    ctx.lineTo(w, midY);
    ctx.stroke();

    // Waveform
    const cols = Math.floor(w / Math.max(1, Math.round(1.5 * dpr)));
    const colW = w / Math.max(1, cols);
    for (let c = 0; c < cols; c++) {
      const s0 = Math.floor(v0 + (c / cols) * (v1 - v0));
      const s1 = Math.min(total, Math.max(s0 + 1, Math.floor(v0 + ((c + 1) / cols) * (v1 - v0))));
      let minV = 0;
      let maxV = 0;
      const step = Math.max(1, Math.floor((s1 - s0) / 32));
      for (let i = s0; i < s1; i += step) {
        const v = raw[i];
        if (v < minV) minV = v;
        if (v > maxV) maxV = v;
      }
      const inBounds = s0 >= clip.trimStart && s0 <= clip.trimEnd;
      ctx.fillStyle = inBounds ? clip.color : 'rgba(100, 116, 139, 0.35)';
      const yTop = midY - maxV * (h * 0.44);
      const yBot = midY - minV * (h * 0.44);
      ctx.fillRect(c * colW, yTop, Math.max(1, colW), Math.max(1.5 * dpr, yBot - yTop));
    }

    // Discarded tail darkening
    ctx.fillStyle = 'rgba(2, 6, 17, 0.62)';
    if (inX > 0) ctx.fillRect(0, 0, inX, h);
    if (outX < w) ctx.fillRect(outX, 0, w - outX, h);

    // Transient markers
    ctx.fillStyle = '#fbbf24';
    for (const tr of clip.transientSamples) {
      if (tr < v0 || tr > v1) continue;
      const tx = sToX(tr);
      ctx.fillRect(tx - dpr, 0, 2 * dpr, 9 * dpr);
    }

    // Crossfade wedge visual
    const fadePx = ((clip.fadeMs / 1000) * clip.sampleRate / Math.max(1, v1 - v0)) * w;
    if (fadePx > 2) {
      ctx.fillStyle = 'rgba(251, 191, 36, 0.2)';
      ctx.beginPath();
      ctx.moveTo(outX, h);
      ctx.lineTo(outX, 0);
      ctx.lineTo(Math.max(inX, outX - fadePx), 0);
      ctx.closePath();
      ctx.fill();
    }

    // IN handle (emerald)
    ctx.strokeStyle = '#34d399';
    ctx.lineWidth = Math.max(2, 2.5 * dpr);
    ctx.beginPath();
    ctx.moveTo(inX, 0);
    ctx.lineTo(inX, h);
    ctx.stroke();
    ctx.fillStyle = '#34d399';
    ctx.fillRect(inX, 0, 24 * dpr, 15 * dpr);
    ctx.fillStyle = '#04120c';
    ctx.font = `800 ${Math.round(9 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    ctx.fillText('IN', inX + 5 * dpr, 11 * dpr);

    // OUT handle (amber)
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = Math.max(2, 2.5 * dpr);
    ctx.beginPath();
    ctx.moveTo(outX, 0);
    ctx.lineTo(outX, h);
    ctx.stroke();
    ctx.fillStyle = '#fbbf24';
    ctx.fillRect(Math.max(0, outX - 30 * dpr), 0, 30 * dpr, 15 * dpr);
    ctx.fillStyle = '#1a1204';
    ctx.fillText('OUT', Math.max(3 * dpr, outX - 26 * dpr), 11 * dpr);
  }, [clip, zoom, masterBpm]);

  if (!clip) return null;

  const clientXToRawSample = (clientX: number): number => {
    const canvas = canvasRef.current;
    if (!canvas) return 0;
    const rect = canvas.getBoundingClientRect();
    const norm = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    const total = clip.rawSamples.length;
    const center = (clip.trimStart + clip.trimEnd) * 0.5;
    const viewLen = Math.max(256, total / zoom);
    const v0 = Math.max(0, Math.min(total - viewLen, center - viewLen * 0.5));
    const v1 = Math.min(total, v0 + viewLen);
    return Math.round(v0 + norm * (v1 - v0));
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const s = clientXToRawSample(e.clientX);
    const dIn = Math.abs(s - clip.trimStart);
    const dOut = Math.abs(s - clip.trimEnd);
    dragHandleRef.current = dIn <= dOut ? 'in' : 'out';
    applyHandleMove(s);
  };

  const applyHandleMove = (sample: number) => {
    const minLen = Math.round(clip.sampleRate * 0.08);
    if (dragHandleRef.current === 'in') {
      let nextIn = Math.max(0, Math.min(clip.trimEnd - minLen, sample));
      if (clip.zeroCrossSnap) nextIn = findNearestZeroCrossing(clip.rawSamples, nextIn);
      engine.updateClip(clip.id, () => ({ trimStart: nextIn }));
    } else if (dragHandleRef.current === 'out') {
      let nextOut = Math.max(clip.trimStart + minLen, Math.min(clip.rawSamples.length, sample));
      if (clip.zeroCrossSnap) nextOut = findNearestZeroCrossing(clip.rawSamples, nextOut);
      engine.updateClip(clip.id, () => ({ trimEnd: nextOut }));
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragHandleRef.current) return;
    applyHandleMove(clientXToRawSample(e.clientX));
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    dragHandleRef.current = null;
  };

  const nudgeHandle = (which: 'in' | 'out', deltaMs: number) => {
    const deltaS = Math.round((deltaMs / 1000) * clip.sampleRate);
    const minLen = Math.round(clip.sampleRate * 0.08);
    if (which === 'in') {
      const next = Math.max(0, Math.min(clip.trimEnd - minLen, clip.trimStart + deltaS));
      engine.updateClip(clip.id, () => ({ trimStart: next }));
    } else {
      const next = Math.max(clip.trimStart + minLen, Math.min(clip.rawSamples.length, clip.trimEnd + deltaS));
      engine.updateClip(clip.id, () => ({ trimEnd: next }));
    }
  };

  const scaleLoopLength = (factor: 0.5 | 2) => {
    const curLen = clip.trimEnd - clip.trimStart;
    const nextLen = Math.max(Math.round(clip.sampleRate * 0.08), Math.round(curLen * factor));
    const nextEnd = Math.min(clip.rawSamples.length, clip.trimStart + nextLen);
    const nextBeats = clip.targetBeats ? Math.max(0.5, clip.targetBeats * factor) : null;
    engine.updateClip(clip.id, () => ({ trimEnd: nextEnd, targetBeats: nextBeats }));
  };

  const handleAutoQuantiseDownbeat = () => {
    const firstTrans = clip.transientSamples.find(
      (s) => s >= clip.trimStart && s < clip.trimEnd - clip.sampleRate * 0.25,
    );
    const nextStart = firstTrans !== undefined ? firstTrans : clip.trimStart;
    const curSec = (clip.trimEnd - nextStart) / clip.sampleRate;
    const rawBeats = (curSec * masterBpm) / 60;
    const snapCandidates = [1, 2, 4, 8, 16, 32];
    let bestBeats = 4;
    let bestDiff = Infinity;
    for (const b of snapCandidates) {
      const d = Math.abs(b - rawBeats);
      if (d < bestDiff) {
        bestDiff = d;
        bestBeats = b;
      }
    }
    const desiredSamples = Math.round(((bestBeats * 60) / masterBpm) * clip.sampleRate);
    const nextEnd = Math.min(clip.rawSamples.length, nextStart + desiredSamples);
    engine.updateClip(clip.id, () => ({
      trimStart: nextStart,
      trimEnd: nextEnd,
      targetBeats: bestBeats,
    }));
  };

  const handleExportWav = () => {
    const wav = engine.exportClipWav(clip);
    const blob = new Blob([wav], { type: 'audio/wav' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const safeName = clip.name.replace(/[^a-z0-9-_]+/gi, '_').toLowerCase();
    a.download = `websdr-dj-${safeName}.wav`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const trimDurSec = (clip.trimEnd - clip.trimStart) / clip.sampleRate;
  const renderedSec = clip.renderedSamples.length / clip.sampleRate / clip.playbackRate;

  return (
    <div
      className="modal-backdrop sweep-id-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Radio DJ Sample Editor"
      onClick={() => {
        engine.stopAudition();
        onClose();
      }}
    >
      <div className="dj-editor-modal" onClick={(e) => e.stopPropagation()}>
        {/* Header */}
        <div className="dj-editor-head">
          <div className="dj-editor-title-block">
            <span className="sweep-pill emerald">{deckLabel}</span>
            <input
              type="text"
              className="dj-editor-name-input"
              value={clip.name}
              onChange={(e) => engine.updateClip(clip.id, () => ({ name: e.target.value }), false)}
              aria-label="Clip name"
            />
            <span className="mono device-meta">
              {(clip.sourceFreqHz / 1e6).toFixed(3)} MHz {clip.sourceMode} · Trim{' '}
              {trimDurSec.toFixed(3)}s → Loop {renderedSec.toFixed(3)}s
            </span>
          </div>
          <div className="dj-editor-head-actions">
            <button
              type="button"
              className={`btn-tiny ${auditioning ? 'btn-stop' : 'btn-play'}`}
              onClick={() => {
                if (auditioning) {
                  engine.stopAudition();
                  setAuditioning(false);
                } else {
                  void engine.ensureStarted().then(() => {
                    engine.auditionClip(clip, true);
                    setAuditioning(true);
                  });
                }
              }}
            >
              {auditioning ? '■ Stop Audition' : '▶ Audition Loop'}
            </button>
            <button type="button" className="btn-tiny" onClick={handleExportWav}>
              ⬇ Export WAV
            </button>
            <button
              type="button"
              className="btn-tiny btn-play"
              onClick={() => {
                engine.stopAudition();
                onClose();
              }}
            >
              Done ✓
            </button>
          </div>
        </div>

        {/* High-Res Interactive Waveform */}
        <div className="dj-editor-wave-wrap">
          <canvas
            ref={canvasRef}
            className="dj-editor-canvas"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
          />
          <div className="dj-editor-wave-foot mono">
            <div className="dj-editor-zoom-row">
              <span>Zoom:</span>
              <button
                type="button"
                className="btn-tiny"
                onClick={() => setZoom((z) => Math.max(1, Number((z / 1.5).toFixed(1))))}
              >
                −
              </button>
              <span>{zoom.toFixed(1)}×</span>
              <button
                type="button"
                className="btn-tiny"
                onClick={() => setZoom((z) => Math.min(16, Number((z * 1.5).toFixed(1))))}
              >
                +
              </button>
              <button type="button" className="btn-tiny" onClick={() => setZoom(1)}>
                Fit
              </button>
            </div>
            <label className="dj-check-inline">
              <input
                type="checkbox"
                checked={clip.zeroCrossSnap}
                onChange={(e) =>
                  engine.updateClip(clip.id, () => ({ zeroCrossSnap: e.target.checked }))
                }
              />
              Zero-Crossing Snap
            </label>
            <span className="device-meta">
              IN {(clip.trimStart / clip.sampleRate).toFixed(3)}s · OUT{' '}
              {(clip.trimEnd / clip.sampleRate).toFixed(3)}s
            </span>
          </div>
        </div>

        {/* 3-Column Editing Toolkit */}
        <div className="dj-editor-cols">
          {/* Col 1: Trim, Crop & Polish */}
          <section className="dj-editor-col">
            <h4>1. Trim, Crop &amp; Loop Polish</h4>
            <label className="dj-slider-field">
              <div className="field-label-row">
                <span>Loop Seam Crossfade</span>
                <span className="mono">{clip.fadeMs} ms</span>
              </div>
              <input
                type="range"
                min={0}
                max={50}
                step={2}
                value={clip.fadeMs}
                onChange={(e) =>
                  engine.updateClip(clip.id, () => ({ fadeMs: Number(e.target.value) }))
                }
              />
            </label>

            <div className="dj-btn-grid-4 mono">
              <button type="button" className="btn-tiny" onClick={() => nudgeHandle('in', -15)}>
                ← IN
              </button>
              <button type="button" className="btn-tiny" onClick={() => nudgeHandle('in', 15)}>
                IN →
              </button>
              <button type="button" className="btn-tiny" onClick={() => nudgeHandle('out', -15)}>
                ← OUT
              </button>
              <button type="button" className="btn-tiny" onClick={() => nudgeHandle('out', 15)}>
                OUT →
              </button>
            </div>

            <div className="dj-btn-grid-3">
              <button
                type="button"
                className="btn-tiny btn-play"
                onClick={() => engine.applyClipTransform(clip.id, 'crop')}
                title="Permanently discard audio outside IN/OUT handles"
              >
                ✂ Crop
              </button>
              <button
                type="button"
                className="btn-tiny"
                onClick={() => engine.applyClipTransform(clip.id, 'normalize')}
                title="Normalize peak level to -0.7 dBFS"
              >
                Normalize
              </button>
              <button
                type="button"
                className="btn-tiny"
                onClick={() => engine.applyClipTransform(clip.id, 'reverse')}
                title="Reverse trimmed clip in time"
              >
                ⇄ Reverse
              </button>
            </div>

            <div className="dj-btn-grid-2 mono">
              <button type="button" className="btn-tiny" onClick={() => scaleLoopLength(0.5)}>
                ÷2 Halve Loop
              </button>
              <button type="button" className="btn-tiny" onClick={() => scaleLoopLength(2)}>
                ×2 Double Loop
              </button>
            </div>
          </section>

          {/* Col 2: Quantise & BPM Warp */}
          <section className="dj-editor-col">
            <h4>2. Quantise, BPM &amp; Time-Warp</h4>
            <div className="dj-bpm-compare mono">
              <div>
                <span className="device-meta">Clip BPM</span>
                <strong>{clip.detectedBpm.toFixed(1)}</strong>
              </div>
              <span className="device-meta">→</span>
              <div>
                <span className="device-meta">Master BPM</span>
                <strong className="accent-text">{masterBpm.toFixed(1)}</strong>
              </div>
            </div>

            <div className="dj-sub-label">Snap Loop Length to Musical Grid</div>
            <div className="dj-btn-grid-3 mono">
              {BEAT_GRID_OPTIONS.map((opt) => (
                <button
                  key={opt.label}
                  type="button"
                  className={`btn-tiny ${clip.targetBeats === opt.beats ? 'btn-play' : ''}`}
                  onClick={() => engine.updateClip(clip.id, () => ({ targetBeats: opt.beats }))}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="dj-sub-label">Tempo Sync Mode</div>
            <div className="dj-btn-grid-2">
              {(['stretch', 'repitch'] as DjWarpMode[]).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  className={`btn-tiny ${clip.warpMode === mode ? 'btn-play' : ''}`}
                  onClick={() => engine.updateClip(clip.id, () => ({ warpMode: mode }))}
                >
                  {mode === 'stretch' ? 'Time-Stretch (Pitch Lock)' : 'Repitch (Vinyl)'}
                </button>
              ))}
            </div>

            <button
              type="button"
              className="btn-tiny btn-warn"
              style={{ width: '100%', padding: '7px 8px' }}
              onClick={handleAutoQuantiseDownbeat}
            >
              ⚡ Auto-Quantise Start to Downbeat &amp; Snap Bars
            </button>
          </section>

          {/* Col 3: Beat Slicer → Sample Pads */}
          <section className="dj-editor-col">
            <h4>3. Beat Slicer → Sample Pads</h4>
            <p className="device-meta" style={{ margin: 0 }}>
              Chop this clip into rhythmic slices and drop them onto empty Pad Bank slots:
            </p>
            <div className="dj-btn-grid-3 mono">
              <button
                type="button"
                className="btn-tiny btn-play"
                onClick={() => {
                  const n = engine.sliceClipToPads(clip, '4');
                  setSliceNotice(n > 0 ? `Dropped ${n} slices onto Pad Bank` : 'Pad Bank is full');
                }}
              >
                4 Slices
              </button>
              <button
                type="button"
                className="btn-tiny"
                onClick={() => {
                  const n = engine.sliceClipToPads(clip, '8');
                  setSliceNotice(n > 0 ? `Dropped ${n} slices onto Pad Bank` : 'Pad Bank is full');
                }}
              >
                8 Slices
              </button>
              <button
                type="button"
                className="btn-tiny"
                onClick={() => {
                  const n = engine.sliceClipToPads(clip, 'transients');
                  setSliceNotice(
                    n > 0 ? `Dropped ${n} transient slices onto Pads` : 'Pad Bank is full',
                  );
                }}
              >
                Transients
              </button>
            </div>
            {sliceNotice && <div className="qr-share-status mono">{sliceNotice}</div>}
          </section>
        </div>
      </div>
    </div>
  );
};
