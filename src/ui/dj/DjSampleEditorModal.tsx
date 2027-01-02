import React, { useEffect, useRef, useState } from 'react';
import { findNearestZeroCrossing } from '../../dj/djAudioTools';
import type {
  DjClipData,
  DjSliceMode,
  DjWarpMode,
  RadioDjEngine,
} from '../../dj/djMixerEngine';

interface DjSampleEditorModalProps {
  clip: DjClipData | null;
  deckLabel: string;
  masterBpm: number;
  cueActive?: boolean;
  engine: RadioDjEngine;
  onClose: () => void;
}

type EditorPhase = 'crop' | 'beats' | 'slice';

const EQUAL_SLICE_COUNTS: Array<{ id: DjSliceMode; label: string }> = [
  { id: '1', label: '1' },
  { id: '2', label: '2' },
  { id: '4', label: '4' },
  { id: '8', label: '8' },
  { id: '16', label: '16' },
  { id: '32', label: '32' },
  { id: '64', label: '64' },
];

const BEAT_LENGTH_OPTIONS: Array<{ label: string; beats: number | null }> = [
  { label: '1 Beat', beats: 1 },
  { label: '2 Beats', beats: 2 },
  { label: '1 Bar (4)', beats: 4 },
  { label: '2 Bars (8)', beats: 8 },
  { label: '4 Bars (16)', beats: 16 },
  { label: '8 Bars (32)', beats: 32 },
  { label: 'Free (1.0×)', beats: null },
];

export const DjSampleEditorModal: React.FC<DjSampleEditorModalProps> = ({
  clip,
  deckLabel,
  masterBpm,
  cueActive = false,
  engine,
  onClose,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const gridBpmWheelRef = useRef<HTMLDivElement | null>(null);
  const dragHandleRef = useRef<'in' | 'out' | null>(null);
  const tapTimesRef = useRef<number[]>([]);

  // Distinct sequential phases: 1. Trim & Crop -> 2. Beat Markers -> 3. Beat Slicer
  const [phase, setPhase] = useState<EditorPhase>('crop');
  const [zoom, setZoom] = useState(1);
  const [auditioning, setAuditioning] = useState(false);
  const [auditionWarped, setAuditionWarped] = useState(false);
  const [slicePreviewMode, setSlicePreviewMode] = useState<DjSliceMode>('4');
  const [sliceNotice, setSliceNotice] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      engine.stopAudition();
    };
  }, [engine]);

  // Stop audition when switching phases so user hears the right speed mode cleanly
  useEffect(() => {
    if (phase !== 'beats' && auditionWarped) {
      setAuditionWarped(false);
    }
  }, [phase, auditionWarped]);

  // Compute slice preview boundaries (in raw sample coordinates) for Phase 3
  const computeSliceBoundsRaw = (c: DjClipData, mode: DjSliceMode): number[] => {
    const start = c.trimStart;
    const end = c.trimEnd;
    const len = Math.max(1, end - start);
    const maxDynamic = Math.min(64, Math.max(16, engine.getSnapshot().pads.length));
    const bounds: number[] = [start];
    if (mode === 'grid') {
      const bpm = Math.max(40, Math.min(260, c.gridBpm || masterBpm || 120));
      const spb = (60 / bpm) * c.sampleRate;
      const firstB = Math.ceil((start + c.sampleRate * 0.08 - c.gridOffsetSamples) / spb);
      for (let b = firstB; bounds.length < maxDynamic; b++) {
        const pos = Math.round(c.gridOffsetSamples + b * spb);
        if (pos >= end - c.sampleRate * 0.08) break;
        if (pos > bounds[bounds.length - 1] + 256) bounds.push(pos);
      }
      if (bounds.length < 2) {
        for (let i = 1; i < 4; i++) bounds.push(Math.round(start + (len * i) / 4));
      }
    } else if (mode === 'transients') {
      const trans = c.transientSamples
        .filter((s) => s > start + c.sampleRate * 0.08 && s < end - c.sampleRate * 0.08)
        .slice(0, maxDynamic - 1);
      if (trans.length >= 2) {
        bounds.push(...trans);
      } else {
        for (let i = 1; i < 4; i++) bounds.push(Math.round(start + (len * i) / 4));
      }
    } else {
      const count = Math.max(1, Math.min(64, Number(mode) || 4));
      for (let i = 1; i < count; i++) bounds.push(Math.round(start + (len * i) / count));
    }
    bounds.push(end);
    return bounds;
  };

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
    const inX = sToX(clip.trimStart);
    const outX = sToX(clip.trimEnd);

    ctx.fillStyle = '#050912';
    ctx.fillRect(0, 0, w, h);

    // Center axis
    const midY = h * 0.5;
    ctx.strokeStyle = 'rgba(30, 45, 74, 0.8)';
    ctx.lineWidth = Math.max(1, dpr);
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
      ctx.fillStyle = inBounds ? clip.color : 'rgba(100, 116, 139, 0.32)';
      const yTop = midY - maxV * (h * 0.43);
      const yBot = midY - minV * (h * 0.43);
      ctx.fillRect(c * colW, yTop, Math.max(1, colW), Math.max(1.5 * dpr, yBot - yTop));
    }

    // Discarded tail darkening
    ctx.fillStyle = 'rgba(2, 6, 17, 0.65)';
    if (inX > 0) ctx.fillRect(0, 0, inX, h);
    if (outX < w) ctx.fillRect(outX, 0, w - outX, h);

    // Phase-specific overlays
    if (phase === 'crop') {
      // Crossfade wedge visual + draggable IN/OUT trim handles ONLY (clean, zero grid clutter!)
      const fadePx = (((clip.fadeMs / 1000) * clip.sampleRate) / Math.max(1, v1 - v0)) * w;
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
    } else if (phase === 'beats') {
      // Locked sample bounds + Beat Grid markers anchored to original sample length!
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.55)';
      ctx.lineWidth = Math.max(1, 1.5 * dpr);
      ctx.beginPath();
      ctx.moveTo(inX, 0);
      ctx.lineTo(inX, h);
      ctx.moveTo(outX, 0);
      ctx.lineTo(outX, h);
      ctx.stroke();

      // Transient ticks at top for visual reference
      ctx.fillStyle = 'rgba(251, 191, 36, 0.75)';
      for (const tr of clip.transientSamples) {
        if (tr < v0 || tr > v1) continue;
        const tx = sToX(tr);
        ctx.fillRect(tx - dpr, 0, 2 * dpr, 8 * dpr);
      }

      // Draw Beat Markers across trimmed region using clip.gridBpm + clip.gridOffsetSamples
      const gridBpmSafe = Math.max(40, Math.min(260, clip.gridBpm || masterBpm || 120));
      const spb = (60 / gridBpmSafe) * clip.sampleRate;
      const firstBeat = Math.floor((v0 - clip.gridOffsetSamples) / spb);
      const lastBeat = Math.ceil((v1 - clip.gridOffsetSamples) / spb);

      ctx.font = `700 ${Math.round(9 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      for (let b = firstBeat; b <= lastBeat; b++) {
        const samplePos = clip.gridOffsetSamples + b * spb;
        const bx = sToX(samplePos);
        if (bx < -2 || bx > w + 2) continue;
        const isAnchor = b === 0;
        const isBar = ((b % 4) + 4) % 4 === 0;
        ctx.strokeStyle = isAnchor
          ? '#22d3ee'
          : isBar
            ? 'rgba(56, 189, 248, 0.62)'
            : 'rgba(148, 163, 184, 0.35)';
        ctx.lineWidth = isAnchor
          ? Math.max(2, 2.2 * dpr)
          : isBar
            ? Math.max(1, 1.4 * dpr)
            : Math.max(1, 0.9 * dpr);
        ctx.beginPath();
        ctx.moveTo(bx, 0);
        ctx.lineTo(bx, h);
        ctx.stroke();

        if (isBar && b >= 0) {
          const barNum = Math.floor(b / 4) + 1;
          ctx.fillStyle = isAnchor ? '#67e8f9' : '#bae6fd';
          ctx.fillText(isAnchor ? '1.1' : `B${barNum}`, bx + 3 * dpr, h - 6 * dpr);
        } else if (b > 0) {
          const beatInBar = (b % 4) + 1;
          ctx.fillStyle = 'rgba(148, 163, 184, 0.7)';
          ctx.fillText(`.${beatInBar}`, bx + 2 * dpr, h - 6 * dpr);
        }
      }
    } else {
      // Phase 3: Beat Slicer preview overlay
      const bounds = computeSliceBoundsRaw(clip, slicePreviewMode);
      const sliceColors = ['#22d3ee', '#a78bfa', '#34d399', '#fbbf24', '#fb7185', '#38bdf8'];
      ctx.font = `800 ${Math.round(9.5 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      for (let i = 0; i < bounds.length - 1; i++) {
        const x0 = sToX(bounds[i]);
        const x1 = sToX(bounds[i + 1]);
        const col = sliceColors[i % sliceColors.length];
        ctx.fillStyle = `${col}18`;
        ctx.fillRect(x0, 0, Math.max(1, x1 - x0), h);
        ctx.strokeStyle = col;
        ctx.lineWidth = Math.max(1, (bounds.length > 24 ? 1 : 1.4) * dpr);
        ctx.beginPath();
        ctx.moveTo(x0, 0);
        ctx.lineTo(x0, h);
        ctx.stroke();
        const sliceW = x1 - x0;
        if (sliceW >= 20 * dpr || (bounds.length > 32 && i % 4 === 0) || (bounds.length > 16 && bounds.length <= 32 && i % 2 === 0)) {
          ctx.fillStyle = col;
          ctx.fillText(`S${i + 1}`, x0 + 3 * dpr, 13 * dpr);
        }
      }
    }
  }, [clip, zoom, phase, masterBpm, slicePreviewMode]);

  const gridBpmWheelRefState = useRef<{ clip: DjClipData | null; engine: RadioDjEngine }>({
    clip,
    engine,
  });
  gridBpmWheelRefState.current = { clip, engine };

  useEffect(() => {
    const el = gridBpmWheelRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const { clip: c, engine: eng } = gridBpmWheelRefState.current;
      if (!c || Math.abs(e.deltaY) < 0.01) return;
      e.preventDefault();
      const step = e.shiftKey ? 1 : 0.1;
      const dir = e.deltaY < 0 ? 1 : -1;
      const clamped = Math.max(40, Math.min(260, Math.round((c.gridBpm + dir * step) * 10) / 10));
      const durSec = Math.max(0.05, (c.trimEnd - c.trimStart) / c.sampleRate);
      const impliedBeats = (durSec * clamped) / 60;
      const roundedHalfBeat = Math.max(0.5, Math.round(impliedBeats * 2) / 2);
      eng.updateClip(c.id, () => ({
        gridBpm: clamped,
        targetBeats: c.targetBeats !== null ? roundedHalfBeat : null,
      }));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [phase, clip?.id]);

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
    const s = clientXToRawSample(e.clientX);
    if (phase === 'beats') {
      // Clicking on the waveform in Phase 2 directly places Beat 1.1 anchor without touching trim/speed!
      const clamped = Math.max(clip.trimStart, Math.min(clip.trimEnd - 64, s));
      engine.updateClip(clip.id, () => ({ gridOffsetSamples: clamped }), false);
      return;
    }
    if (phase !== 'crop') return;

    e.currentTarget.setPointerCapture(e.pointerId);
    const dIn = Math.abs(s - clip.trimStart);
    const dOut = Math.abs(s - clip.trimEnd);
    dragHandleRef.current = dIn <= dOut ? 'in' : 'out';
    applyTrimHandleMove(s);
  };

  // Trimming in Phase 1 NEVER changes speed or tempo — keeps targetBeats null while reshaping!
  const applyTrimHandleMove = (sample: number) => {
    const minLen = Math.round(clip.sampleRate * 0.08);
    if (dragHandleRef.current === 'in') {
      let nextIn = Math.max(0, Math.min(clip.trimEnd - minLen, sample));
      if (clip.zeroCrossSnap) nextIn = findNearestZeroCrossing(clip.rawSamples, nextIn);
      engine.updateClip(clip.id, () => ({
        trimStart: nextIn,
        targetBeats: null,
        gridOffsetSamples: nextIn,
      }));
    } else if (dragHandleRef.current === 'out') {
      let nextOut = Math.max(clip.trimStart + minLen, Math.min(clip.rawSamples.length, sample));
      if (clip.zeroCrossSnap) nextOut = findNearestZeroCrossing(clip.rawSamples, nextOut);
      engine.updateClip(clip.id, () => ({
        trimEnd: nextOut,
        targetBeats: null,
      }));
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragHandleRef.current || phase !== 'crop') return;
    applyTrimHandleMove(clientXToRawSample(e.clientX));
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
      engine.updateClip(clip.id, () => ({
        trimStart: next,
        targetBeats: null,
        gridOffsetSamples: next,
      }));
    } else {
      const next = Math.max(clip.trimStart + minLen, Math.min(clip.rawSamples.length, clip.trimEnd + deltaS));
      engine.updateClip(clip.id, () => ({
        trimEnd: next,
        targetBeats: null,
      }));
    }
  };

  // Phase 2: Anchor is ALWAYS the original trimmed sample length!
  const nativeDurSec = Math.max(0.05, (clip.trimEnd - clip.trimStart) / clip.sampleRate);

  const mapBeatsToSampleLength = (beats: number | null) => {
    if (beats === null) {
      engine.updateClip(clip.id, () => ({ targetBeats: null }));
      return;
    }
    // Derive native BPM directly from the original sample length (sample length stays untouched!)
    const derivedBpm = Math.max(40, Math.min(260, Math.round(((beats * 60) / nativeDurSec) * 10) / 10));
    engine.updateClip(clip.id, () => ({
      targetBeats: beats,
      gridBpm: derivedBpm,
      gridOffsetSamples: clip.trimStart,
    }));
  };

  const setGridBpmManual = (bpm: number) => {
    const clamped = Math.max(40, Math.min(260, Math.round(bpm * 10) / 10));
    // Re-derive musical beat count from fixed sample length so length stays the anchor!
    const impliedBeats = (nativeDurSec * clamped) / 60;
    const roundedHalfBeat = Math.max(0.5, Math.round(impliedBeats * 2) / 2);
    engine.updateClip(clip.id, () => ({
      gridBpm: clamped,
      targetBeats: clip.targetBeats !== null ? roundedHalfBeat : null,
    }));
  };

  const nudgeGridOffset = (deltaMs: number) => {
    const deltaS = Math.round((deltaMs / 1000) * clip.sampleRate);
    const next = Math.max(
      clip.trimStart,
      Math.min(clip.trimEnd - 64, clip.gridOffsetSamples + deltaS),
    );
    engine.updateClip(clip.id, () => ({ gridOffsetSamples: next }), false);
  };

  const handleTapGridBpm = () => {
    const now = performance.now();
    const taps = tapTimesRef.current;
    if (taps.length > 0 && now - taps[taps.length - 1] > 2200) taps.length = 0;
    taps.push(now);
    if (taps.length > 6) taps.shift();
    if (taps.length >= 2) {
      let sum = 0;
      for (let i = 1; i < taps.length; i++) sum += taps[i] - taps[i - 1];
      const avgMs = sum / (taps.length - 1);
      if (avgMs > 230 && avgMs < 1500) {
        setGridBpmManual(60_000 / avgMs);
      }
    }
  };

  const toggleAudition = (useMaster = auditionWarped) => {
    if (auditioning && useMaster === auditionWarped) {
      engine.stopAudition();
      setAuditioning(false);
      return;
    }
    setAuditionWarped(useMaster);
    void engine.ensureStarted().then(() => {
      engine.auditionClip(clip, true, phase === 'beats' && useMaster);
      setAuditioning(true);
    });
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

  const warpPct =
    clip.targetBeats && clip.gridBpm > 0
      ? ((masterBpm / clip.gridBpm - 1) * 100)
      : 0;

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
              {clip.sourceFreqHz > 0
                ? `${(clip.sourceFreqHz / 1e6).toFixed(3)} MHz ${clip.sourceMode}`
                : `Imported ${clip.sourceMode}`}{' '}
              · Original Length <strong>{nativeDurSec.toFixed(3)}s</strong>
              {clip.targetBeats ? ` · ${clip.targetBeats} bt (${clip.gridBpm.toFixed(1)} BPM)` : ' · 1.0× Native'}
            </span>
          </div>
          <div className="dj-editor-head-actions">
            <button
              type="button"
              className={`btn-tiny ${auditioning ? 'btn-stop' : 'btn-play'}`}
              title={
                phase === 'beats' && auditionWarped
                  ? `Auditioning warped to Master ${masterBpm.toFixed(1)} BPM`
                  : cueActive
                    ? 'Auditioning at 1.0× original recorded speed in Headphone Cue'
                    : 'Auditioning at 1.0× original recorded speed'
              }
              onClick={() => toggleAudition(phase === 'beats' ? auditionWarped : false)}
            >
              {auditioning
                ? '■ Stop Audition'
                : cueActive
                  ? phase === 'beats' && auditionWarped
                    ? '▶ Audition @ Master 🎧'
                    : '▶ Audition 1.0× 🎧'
                  : phase === 'beats' && auditionWarped
                    ? '▶ Audition @ Master'
                    : '▶ Audition 1.0×'}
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

        {/* 3-Phase Step Switcher (Start with Crop -> Beat Markers -> Slicer) */}
        <div className="dj-editor-phase-tabs" role="tablist" aria-label="Sample editor phases">
          <button
            type="button"
            role="tab"
            aria-selected={phase === 'crop'}
            className={`dj-editor-phase-tab ${phase === 'crop' ? 'active' : ''}`}
            onClick={() => setPhase('crop')}
          >
            <span className="dj-phase-num mono">1</span>
            <span>Trim &amp; Crop</span>
            <small>Original 1.0× speed</small>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={phase === 'beats'}
            className={`dj-editor-phase-tab ${phase === 'beats' ? 'active' : ''}`}
            onClick={() => setPhase('beats')}
          >
            <span className="dj-phase-num mono">2</span>
            <span>Beat Markers &amp; Sync</span>
            <small>Map beats to {nativeDurSec.toFixed(2)}s</small>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={phase === 'slice'}
            className={`dj-editor-phase-tab ${phase === 'slice' ? 'active' : ''}`}
            onClick={() => setPhase('slice')}
          >
            <span className="dj-phase-num mono">3</span>
            <span>Beat Slicer</span>
            <small>Chop → Sample Pads</small>
          </button>
        </div>

        {/* High-Res Interactive Waveform (adapts to active phase!) */}
        <div className="dj-editor-wave-wrap">
          <canvas
            ref={canvasRef}
            className="dj-editor-canvas"
            style={{
              cursor: phase === 'crop' ? 'ew-resize' : phase === 'beats' ? 'crosshair' : 'default',
            }}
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
            {phase === 'crop' ? (
              <span className="device-meta">
                Drag green IN / amber OUT handles · Trimming &amp; cropping keeps original 1.0× speed
              </span>
            ) : phase === 'beats' ? (
              <span className="device-meta">
                Click anywhere on waveform to place Beat 1.1 · Sample length ({nativeDurSec.toFixed(3)}s) stays locked
              </span>
            ) : (
              <span className="device-meta">
                Previewing slice boundaries across {nativeDurSec.toFixed(3)}s sample
              </span>
            )}
          </div>
        </div>

        {/* PHASE 1: TRIM & CROP (1.0x Original Speed — Zero Tempo Stretching!) */}
        {phase === 'crop' && (
          <div className="dj-editor-phase-panel">
            <div className="dj-editor-two-col">
              <section className="dj-editor-col">
                <h4>Trim Boundaries &amp; Crop</h4>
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

                <label className="dj-check-inline">
                  <input
                    type="checkbox"
                    checked={clip.zeroCrossSnap}
                    onChange={(e) =>
                      engine.updateClip(clip.id, () => ({ zeroCrossSnap: e.target.checked }))
                    }
                  />
                  <span>Zero-Crossing Snap (prevents loop clicks)</span>
                </label>

                <div className="dj-btn-grid-3">
                  <button
                    type="button"
                    className="btn-tiny btn-play"
                    onClick={() => engine.applyClipTransform(clip.id, 'crop')}
                    title="Permanently crop to IN/OUT at original 1.0x speed"
                  >
                    ✂ Crop Selection
                  </button>
                  <button
                    type="button"
                    className="btn-tiny"
                    onClick={() => engine.applyClipTransform(clip.id, 'normalize')}
                  >
                    Normalize (0 dB)
                  </button>
                  <button
                    type="button"
                    className="btn-tiny"
                    onClick={() => engine.applyClipTransform(clip.id, 'reverse')}
                  >
                    ⇄ Reverse
                  </button>
                </div>
              </section>

              <section className="dj-editor-col">
                <h4>Loop Polish &amp; Phase</h4>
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

                <label className="dj-slider-field">
                  <div className="field-label-row">
                    <span>Phase Rotate (Wrap Start/End)</span>
                    <span className="mono">
                      {Math.abs(clip.rotationNorm) < 0.004
                        ? '0%'
                        : `${clip.rotationNorm > 0 ? '+' : ''}${Math.round(clip.rotationNorm * 100)}%`}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={-0.5}
                    max={0.5}
                    step={0.005}
                    value={clip.rotationNorm}
                    onChange={(e) => engine.setClipRotation(clip.id, Number(e.target.value))}
                    onDoubleClick={() => engine.setClipRotation(clip.id, 0)}
                  />
                </label>

                <div className="dj-phase-foot-nav">
                  <span className="mono device-meta">
                    Anchored length: <strong>{nativeDurSec.toFixed(3)}s</strong>
                  </span>
                  <button
                    type="button"
                    className="btn-tiny btn-play"
                    onClick={() => setPhase('beats')}
                  >
                    Next: Add Beat Markers →
                  </button>
                </div>
              </section>
            </div>
          </div>
        )}

        {/* PHASE 2: BEAT MARKERS & PERFORMANCE SYNC (Anchored to Original Sample Length!) */}
        {phase === 'beats' && (
          <div className="dj-editor-phase-panel">
            <div className="dj-editor-two-col">
              <section className="dj-editor-col">
                <div className="field-label-row">
                  <h4>Assign Beats to Sample Length</h4>
                  <span className="mono dj-warp-pill">Anchor: {nativeDurSec.toFixed(3)}s</span>
                </div>
                <p className="device-meta" style={{ margin: 0 }}>
                  Tell WebSDR how many musical beats are inside your <strong>{nativeDurSec.toFixed(2)}s</strong>{' '}
                  sample. Its native BPM is calculated automatically without altering your crop:
                </p>

                <div className="dj-btn-grid-4 mono">
                  {BEAT_LENGTH_OPTIONS.map((opt) => (
                    <button
                      key={opt.label}
                      type="button"
                      className={`btn-tiny ${clip.targetBeats === opt.beats ? 'btn-play' : ''}`}
                      onClick={() => mapBeatsToSampleLength(opt.beats)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                <div className="dj-sub-label">Or Fine-Tune Native Beat Grid BPM Directly</div>
                <div
                  ref={gridBpmWheelRef}
                  className="dj-grid-bpm-row mono"
                  title="Scroll mouse wheel up/down for ±0.1 BPM (Shift+Wheel for ±1.0)"
                >
                  <button type="button" className="btn-tiny" onClick={() => setGridBpmManual(clip.gridBpm / 2)}>
                    ÷2
                  </button>
                  <button type="button" className="btn-tiny" onClick={() => setGridBpmManual(clip.gridBpm - 1)}>
                    −1
                  </button>
                  <button type="button" className="btn-tiny" onClick={() => setGridBpmManual(clip.gridBpm - 0.1)}>
                    −.1
                  </button>
                  <input
                    type="number"
                    className="dj-grid-bpm-input mono"
                    min={40}
                    max={260}
                    step={0.1}
                    value={Number(clip.gridBpm.toFixed(1))}
                    onChange={(e) => {
                      const v = Number.parseFloat(e.target.value);
                      if (Number.isFinite(v)) setGridBpmManual(v);
                    }}
                    aria-label="Sample native beat grid BPM"
                  />
                  <button type="button" className="btn-tiny" onClick={() => setGridBpmManual(clip.gridBpm + 0.1)}>
                    +.1
                  </button>
                  <button type="button" className="btn-tiny" onClick={() => setGridBpmManual(clip.gridBpm + 1)}>
                    +1
                  </button>
                  <button type="button" className="btn-tiny" onClick={() => setGridBpmManual(clip.gridBpm * 2)}>
                    ×2
                  </button>
                  <button type="button" className="btn-tiny" onClick={handleTapGridBpm}>
                    Tap
                  </button>
                </div>

                <div className="dj-sub-label">Nudge Beat 1.1 Marker (or click waveform above)</div>
                <div className="dj-btn-grid-4 mono">
                  <button type="button" className="btn-tiny" onClick={() => nudgeGridOffset(-25)}>
                    −25ms
                  </button>
                  <button type="button" className="btn-tiny" onClick={() => nudgeGridOffset(-5)}>
                    −5ms
                  </button>
                  <button type="button" className="btn-tiny" onClick={() => nudgeGridOffset(5)}>
                    +5ms
                  </button>
                  <button type="button" className="btn-tiny" onClick={() => nudgeGridOffset(25)}>
                    +25ms
                  </button>
                </div>
              </section>

              <section className="dj-editor-col">
                <h4>Live Performance Sync (When Played on Deck)</h4>
                <div className="dj-editor-anchor-card mono">
                  <div>
                    <span className="device-meta">Sample Native</span>
                    <strong>{clip.gridBpm.toFixed(1)} BPM</strong>
                  </div>
                  <span className="device-meta">→</span>
                  <div>
                    <span className="device-meta">Master Clock</span>
                    <strong className="accent-text">{masterBpm.toFixed(1)} BPM</strong>
                  </div>
                  <div>
                    <span className="device-meta">Live Warp</span>
                    <strong>
                      {clip.targetBeats
                        ? `${warpPct >= 0 ? '+' : ''}${warpPct.toFixed(1)}%`
                        : 'OFF (1.0×)'}
                    </strong>
                  </div>
                </div>

                <div className="dj-sub-label">Performance Time-Sync Mode (only active when Deck Sync is ON)</div>
                <div className="dj-btn-grid-2">
                  {(['stretch', 'repitch'] as DjWarpMode[]).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      className={`btn-tiny ${clip.warpMode === mode ? 'btn-play' : ''}`}
                      onClick={() => engine.updateClip(clip.id, () => ({ warpMode: mode }))}
                    >
                      {mode === 'stretch' ? 'Time-Stretch (Keep Pitch)' : 'Repitch (Vinyl)'}
                    </button>
                  ))}
                </div>

                <div className="dj-sub-label">Audition Comparison</div>
                <div className="dj-btn-grid-2">
                  <button
                    type="button"
                    className={`btn-tiny ${auditioning && !auditionWarped ? 'btn-play' : ''}`}
                    onClick={() => toggleAudition(false)}
                  >
                    ▶ Original 1.0× Speed
                  </button>
                  <button
                    type="button"
                    className={`btn-tiny ${auditioning && auditionWarped ? 'btn-play' : ''}`}
                    disabled={!clip.targetBeats}
                    onClick={() => toggleAudition(true)}
                  >
                    ▶ Preview @ {masterBpm.toFixed(1)} BPM
                  </button>
                </div>

                <div className="dj-phase-foot-nav">
                  <button type="button" className="btn-tiny" onClick={() => setPhase('crop')}>
                    ← Back to Crop
                  </button>
                  <button type="button" className="btn-tiny btn-play" onClick={() => setPhase('slice')}>
                    Next: Beat Slicer →
                  </button>
                </div>
              </section>
            </div>
          </div>
        )}

        {/* PHASE 3: BEAT SLICER → SAMPLE PADS */}
        {phase === 'slice' &&
          (() => {
            const previewBounds = computeSliceBoundsRaw(clip, slicePreviewMode);
            const sliceCount = Math.max(1, previewBounds.length - 1);
            const avgSliceSec = nativeDurSec / sliceCount;
            const padSnap = engine.getSnapshot();
            const emptyPads = padSnap.pads.filter((p) => !p.clip).length;
            return (
              <div className="dj-editor-phase-panel">
                <section className="dj-editor-col">
                  <div className="dj-pad-cfg-title-row">
                    <h4>Chop Sample into Playable Pad Slices</h4>
                    <span className="mono device-meta">
                      <strong>{sliceCount}</strong> slice{sliceCount === 1 ? '' : 's'} (~
                      {avgSliceSec.toFixed(2)}s avg) ·{' '}
                      <strong className={emptyPads < sliceCount ? 'warn-text' : 'accent-text'}>
                        {emptyPads}
                      </strong>{' '}
                      empty pad{emptyPads === 1 ? '' : 's'} free ({padSnap.padRows}×{padSnap.padCols})
                    </span>
                  </div>
                  <p className="device-meta" style={{ margin: 0 }}>
                    Choose equal chop divisions (1–64), beat markers, or transients to preview cuts
                    on the waveform above, then drop them onto empty Sample Pads (sliced at original
                    1.0× speed):
                  </p>

                  <div className="dj-sub-label">Equal Chops</div>
                  <div className="dj-btn-grid-7 mono">
                    {EQUAL_SLICE_COUNTS.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        className={`btn-tiny ${slicePreviewMode === opt.id ? 'btn-play' : ''}`}
                        onClick={() => {
                          setSlicePreviewMode(opt.id);
                          setSliceNotice(null);
                        }}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  <div className="dj-sub-label">Smart / Musical Cuts</div>
                  <div className="dj-btn-grid-2 mono">
                    {(
                      [
                        { id: 'grid', label: 'By Beat Markers' },
                        { id: 'transients', label: 'By Transients' },
                      ] as Array<{ id: DjSliceMode; label: string }>
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        className={`btn-tiny ${slicePreviewMode === opt.id ? 'btn-play' : ''}`}
                        onClick={() => {
                          setSlicePreviewMode(opt.id);
                          setSliceNotice(null);
                        }}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  <div className="dj-phase-foot-nav">
                    <button type="button" className="btn-tiny" onClick={() => setPhase('beats')}>
                      ← Back to Beat Markers
                    </button>
                    <button
                      type="button"
                      className="btn-tiny btn-play"
                      onClick={() => {
                        const n = engine.sliceClipToPads(clip, slicePreviewMode);
                        setSliceNotice(
                          n > 0
                            ? n < sliceCount
                              ? `✓ Dropped ${n} of ${sliceCount} slices (bank full — expand grid in ⚙ Config up to 8×8 to fit all)`
                              : `✓ Dropped ${n} slice${n === 1 ? '' : 's'} onto empty Sample Pads`
                            : 'Pad Bank is full — clear a pad or expand grid size in ⚙ Config',
                        );
                      }}
                    >
                      Drop {sliceCount} Slice{sliceCount === 1 ? '' : 's'} onto Sample Pads
                    </button>
                  </div>
                  {sliceNotice && <div className="qr-share-status mono">{sliceNotice}</div>}
                </section>
              </div>
            );
          })()}
      </div>
    </div>
  );
};
