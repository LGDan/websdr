import React, { useEffect, useRef, useState } from 'react';
import type { DmrTransmissionRecord } from '../../decoders/types';
import {
  makeDmrBookKey,
  resolveDmrLabel,
  type DmrBookLabels,
  type DmrContact,
} from '../../decoders/dmr/dmrBook';
import type { SourceAliasColor } from '../../sdr/sourceAliasesStore';

const WINDOW_OPTIONS = [
  { label: '2m', ms: 2 * 60_000, tickMs: 30_000 },
  { label: '5m', ms: 5 * 60_000, tickMs: 60_000 },
  { label: '15m', ms: 15 * 60_000, tickMs: 3 * 60_000 },
  { label: '30m', ms: 30 * 60_000, tickMs: 5 * 60_000 },
] as const;

const COLOR_HEX: Record<SourceAliasColor, string> = {
  cyan: '#22d3ee',
  emerald: '#34d399',
  amber: '#fbbf24',
  violet: '#a78bfa',
  rose: '#fb7185',
  slate: '#94a3b8',
};

const TG_PALETTE = ['#22d3ee', '#a78bfa', '#34d399', '#38bdf8', '#fb923c', '#f472b6'];

interface DmrTimelineProps {
  transmissions: readonly DmrTransmissionRecord[];
  dmrBook: DmrBookLabels;
  dmrContacts: readonly DmrContact[];
  selectedTxId: string | null;
  onSelectTransmission: (tx: DmrTransmissionRecord) => void;
}

interface HitBar {
  tx: DmrTransmissionRecord;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

function formatClock(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

export const DmrTimeline: React.FC<DmrTimelineProps> = ({
  transmissions,
  dmrBook,
  dmrContacts,
  selectedTxId,
  onSelectTransmission,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const hitBarsRef = useRef<HitBar[]>([]);
  const [windowIdx, setWindowIdx] = useState(1); // Default 5m
  const [paused, setPaused] = useState(false);
  const pausedAtRef = useRef(Date.now());
  const [hovered, setHovered] = useState<{
    tx: DmrTransmissionRecord;
    xCss: number;
    stageW: number;
  } | null>(null);

  const colorMapRef = useRef<Map<string, string>>(new Map());
  useEffect(() => {
    const m = new Map<string, string>();
    for (const c of dmrContacts) m.set(c.key, COLOR_HEX[c.color] ?? '#22d3ee');
    colorMapRef.current = m;
  }, [dmrContacts]);

  const stateRef = useRef({
    transmissions,
    dmrBook,
    selectedTxId,
    windowOpt: WINDOW_OPTIONS[windowIdx],
    paused,
    hoveredId: hovered?.tx.id ?? null,
  });
  stateRef.current = {
    transmissions,
    dmrBook,
    selectedTxId,
    windowOpt: WINDOW_OPTIONS[windowIdx],
    paused,
    hoveredId: hovered?.tx.id ?? null,
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let rafId = 0;

    const draw = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(1, Math.round(rect.width * dpr));
      const h = Math.max(1, Math.round(rect.height * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }

      const ctx = canvas.getContext('2d');
      if (!ctx) {
        rafId = window.requestAnimationFrame(draw);
        return;
      }

      const { transmissions: txs, dmrBook: book, selectedTxId: selId, windowOpt, paused: isPaused, hoveredId } =
        stateRef.current;
      const colorMap = colorMapRef.current;
      const nowMs = isPaused ? pausedAtRef.current : Date.now();
      const startMs = nowMs - windowOpt.ms;

      const hasTrafficLane = txs.some((t) => t.source === 'traffic');
      const lanes = hasTrafficLane
        ? ([
            { id: 'traffic', label: 'TCH' },
            { id: 'ts1', label: 'TS1' },
            { id: 'ts2', label: 'TS2' },
          ] as const)
        : ([
            { id: 'ts1', label: 'TS1' },
            { id: 'ts2', label: 'TS2' },
          ] as const);

      const padLeft = 36 * dpr;
      const padRight = 10 * dpr;
      const axisH = 16 * dpr;
      const plotTop = 5 * dpr;
      const plotBottom = h - axisH;
      const plotH = Math.max(16 * dpr, plotBottom - plotTop);
      const plotW = Math.max(1, w - padLeft - padRight);
      const laneH = plotH / lanes.length;

      const timeToX = (ts: number) => padLeft + ((ts - startMs) / windowOpt.ms) * plotW;

      ctx.fillStyle = '#060b14';
      ctx.fillRect(0, 0, w, h);

      // Lane backgrounds & labels
      ctx.font = `700 ${Math.round(9 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      for (let i = 0; i < lanes.length; i++) {
        const y0 = plotTop + i * laneH;
        if (i % 2 === 1) {
          ctx.fillStyle = 'rgba(30, 41, 59, 0.22)';
          ctx.fillRect(padLeft, y0, plotW, laneH);
        }
        ctx.strokeStyle = 'rgba(30, 45, 74, 0.55)';
        ctx.lineWidth = Math.max(1, dpr);
        ctx.beginPath();
        ctx.moveTo(0, y0 + laneH);
        ctx.lineTo(w, y0 + laneH);
        ctx.stroke();

        ctx.fillStyle = lanes[i].id === 'traffic' ? '#67e8f9' : '#94a3b8';
        ctx.textAlign = 'left';
        ctx.fillText(lanes[i].label, 6 * dpr, y0 + laneH * 0.5 + 3 * dpr);
      }

      // Time grid ticks
      const firstTick = Math.ceil(startMs / windowOpt.tickMs) * windowOpt.tickMs;
      ctx.font = `${Math.round(9 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      for (let t = firstTick; t <= nowMs; t += windowOpt.tickMs) {
        const x = timeToX(t);
        ctx.strokeStyle = 'rgba(30, 45, 74, 0.45)';
        ctx.beginPath();
        ctx.moveTo(x, plotTop);
        ctx.lineTo(x, plotBottom);
        ctx.stroke();

        const d = new Date(t);
        const lbl = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
        ctx.fillStyle = '#64748b';
        ctx.textAlign = 'center';
        ctx.fillText(lbl, x, h - 4 * dpr);
      }

      // Draw transmission duration bars
      const nextHits: HitBar[] = [];
      const barPadY = Math.max(3 * dpr, laneH * 0.16);
      const barH = Math.max(8 * dpr, laneH - barPadY * 2);

      for (const tx of txs) {
        const endT = tx.active ? nowMs : tx.endedAtMs;
        if (endT < startMs || tx.startedAtMs > nowMs) continue;

        const laneIdx =
          hasTrafficLane && tx.source === 'traffic'
            ? 0
            : (hasTrafficLane ? 1 : 0) + (tx.timeslot === 2 ? 1 : 0);
        const y0 = plotTop + laneIdx * laneH + barPadY;
        const rawX0 = timeToX(Math.max(startMs, tx.startedAtMs));
        const rawX1 = timeToX(Math.min(nowMs, endT));
        const x0 = Math.max(padLeft, rawX0);
        const x1 = Math.max(x0 + 5 * dpr, rawX1);
        const bw = x1 - x0;

        const targetKey =
          tx.dstId !== null ? makeDmrBookKey(tx.dstIsGroup ? 'tg' : 'radio', tx.dstId) : '';
        const baseColor = tx.encrypted
          ? '#fbbf24'
          : (targetKey && colorMap.get(targetKey)) ||
            TG_PALETTE[Math.abs(tx.dstId ?? tx.timeslot) % TG_PALETTE.length];

        const isSel = tx.id === selId;
        const isHov = tx.id === hoveredId;

        ctx.save();
        ctx.fillStyle = baseColor;
        ctx.globalAlpha = tx.active ? 0.92 : isSel || isHov ? 0.88 : 0.62;
        ctx.fillRect(x0, y0, bw, barH);

        if (isSel || isHov || tx.active) {
          ctx.globalAlpha = 1;
          ctx.strokeStyle = tx.active ? '#ecfdf5' : '#f8fafc';
          ctx.lineWidth = Math.max(1, 1.3 * dpr);
          ctx.strokeRect(x0, y0, bw, barH);
        }

        // Inline bar label if wide enough
        if (bw >= 44 * dpr) {
          const srcLabel =
            resolveDmrLabel('radio', tx.srcId, book, tx.talkerAlias) ??
            (tx.srcId !== null ? String(tx.srcId) : 'Voice');
          ctx.globalAlpha = 0.95;
          ctx.fillStyle = '#040812';
          ctx.font = `700 ${Math.round(8.5 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
          ctx.textAlign = 'left';
          ctx.beginPath();
          ctx.rect(x0 + 3 * dpr, y0, bw - 6 * dpr, barH);
          ctx.clip();
          ctx.fillText(
            `${tx.clipId ? '▶ ' : ''}${srcLabel}`,
            x0 + 4 * dpr,
            y0 + barH * 0.5 + 3 * dpr,
          );
        } else if (tx.clipId) {
          ctx.globalAlpha = 1;
          ctx.fillStyle = '#ffffff';
          ctx.beginPath();
          ctx.arc(x0 + bw * 0.5, y0 + barH * 0.5, 2 * dpr, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();

        nextHits.push({
          tx,
          x0: x0 / dpr,
          x1: x1 / dpr,
          y0: y0 / dpr,
          y1: (y0 + barH) / dpr,
        });
      }

      // Live "Now" hairline on right edge
      const nowX = timeToX(nowMs);
      ctx.strokeStyle = isPaused ? 'rgba(251, 191, 36, 0.7)' : 'rgba(52, 211, 153, 0.85)';
      ctx.lineWidth = Math.max(1, 1.5 * dpr);
      ctx.beginPath();
      ctx.moveTo(nowX, plotTop);
      ctx.lineTo(nowX, plotBottom);
      ctx.stroke();

      hitBarsRef.current = nextHits;
      rafId = window.requestAnimationFrame(draw);
    };

    rafId = window.requestAnimationFrame(draw);
    return () => window.cancelAnimationFrame(rafId);
  }, []);

  const findBarAt = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    for (let i = hitBarsRef.current.length - 1; i >= 0; i--) {
      const b = hitBarsRef.current[i];
      if (x >= b.x0 - 3 && x <= b.x1 + 3 && y >= b.y0 - 2 && y <= b.y1 + 2) {
        return { tx: b.tx, xCss: x, stageW: rect.width };
      }
    }
    return null;
  };

  return (
    <div className="dmr-timeline-card">
      <div className="dmr-timeline-head">
        <span className="dmr-timeline-title">
          Transmission Timeline
          <span className="dmr-timeline-count mono"> ({transmissions.length})</span>
        </span>
        <div className="dmr-timeline-controls">
          <div className="dmr-tl-win-group">
            {WINDOW_OPTIONS.map((opt, idx) => (
              <button
                key={opt.label}
                type="button"
                className={`btn-tiny ${windowIdx === idx ? 'btn-play' : ''}`}
                onClick={() => setWindowIdx(idx)}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            className={`btn-tiny ${paused ? 'btn-stop' : ''}`}
            onClick={() => {
              if (!paused) pausedAtRef.current = Date.now();
              setPaused((p) => !p);
            }}
          >
            {paused ? 'Paused' : 'Live'}
          </button>
        </div>
      </div>

      <div className="dmr-timeline-stage">
        <canvas
          ref={canvasRef}
          className="dmr-timeline-canvas"
          onMouseMove={(e) => setHovered(findBarAt(e))}
          onMouseLeave={() => setHovered(null)}
          onClick={(e) => {
            const hit = findBarAt(e);
            if (hit) onSelectTransmission(hit.tx);
          }}
          aria-label="DMR transmission timeline"
        />
        {hovered && (
          <div
            className="dmr-tl-tooltip"
            style={{
              left: Math.max(8, Math.min(hovered.stageW - 220, hovered.xCss - 90)),
            }}
          >
            <div className="mono dmr-tl-tt-main">
              {resolveDmrLabel('radio', hovered.tx.srcId, dmrBook, hovered.tx.talkerAlias) ??
                hovered.tx.srcId ??
                'Voice'}{' '}
              →{' '}
              {resolveDmrLabel(
                hovered.tx.dstIsGroup ? 'tg' : 'radio',
                hovered.tx.dstId,
                dmrBook,
              ) ?? `${hovered.tx.dstIsGroup ? 'TG ' : ''}${hovered.tx.dstId ?? '—'}`}
            </div>
            <div className="mono dmr-tl-tt-sub">
              {formatClock(hovered.tx.startedAtMs)} ·{' '}
              {Math.max(
                0.2,
                ((hovered.tx.active ? Date.now() : hovered.tx.endedAtMs) -
                  hovered.tx.startedAtMs) /
                  1000,
              ).toFixed(1)}
              s · TS{hovered.tx.timeslot}
              {hovered.tx.lpcn !== null && hovered.tx.lpcn < 4095
                ? ` · LCN ${hovered.tx.lpcn}`
                : ''}
              {hovered.tx.clipId ? ' · ▶ Clip ready' : ''}
            </div>
          </div>
        )}
      </div>

      <div className="dmr-legend-bar" aria-label="Transmission timeline key">
        <span className="dmr-legend-heading">KEY</span>
        <span className="dmr-legend-item" title="Swimlane labels: Tier III Dual-Tap Traffic Channel and Main VFO Timeslots 1 & 2">
          <span className="dmr-key-lane tch mono">TCH</span>
          Traffic
          <span className="dmr-key-lane mono">TS1/2</span>
          VFO slots
        </span>
        <span className="dmr-legend-sep" aria-hidden="true">·</span>
        <span className="dmr-legend-item" title="Bar fill colour identifies the Talkgroup or saved Contact colour">
          <span className="dmr-key-bar multi" aria-hidden="true" />
          Talkgroup / Contact
        </span>
        <span className="dmr-legend-item" title="Encrypted transmission (no clear voice decoded)">
          <span className="dmr-key-bar enc" aria-hidden="true" />
          Encrypted
        </span>
        <span className="dmr-legend-item" title="Bright border highlights live or selected bars">
          <span className="dmr-key-bar live" aria-hidden="true" />
          Live / selected
        </span>
        <span className="dmr-legend-item" title="Click bar to play its recorded WAV clip">
          <span className="dmr-key-play" aria-hidden="true">▶</span>
          Clip ready
        </span>
        <span className="dmr-legend-sep" aria-hidden="true">·</span>
        <span className="dmr-legend-item" title="Right-edge playhead hairline: green when live scrolling, amber when paused">
          <span className="dmr-key-hairline live" aria-hidden="true" />
          Now
          <span className="dmr-key-hairline paused" aria-hidden="true" />
          Paused
        </span>
      </div>
    </div>
  );
};
