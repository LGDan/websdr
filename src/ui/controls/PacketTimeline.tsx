import React, { useEffect, useRef, useState } from 'react';
import type { DecodedPacket } from '../../decoders/types';

interface PacketTimelineProps {
  packets: readonly DecodedPacket[];
  selectedId: string | null;
  onSelectPacket: (id: string | null) => void;
  resolveSourceName?: (pkt: DecodedPacket) => string;
  windowIdx?: number;
  onChangeWindowIdx?: (idx: number) => void;
  hideWindowControls?: boolean;
}

export const TIMELINE_WINDOW_OPTIONS = [
  { label: '1m', ms: 60_000, tickMs: 10_000, showSec: true },
  { label: '5m', ms: 5 * 60_000, tickMs: 60_000, showSec: false },
  { label: '15m', ms: 15 * 60_000, tickMs: 3 * 60_000, showSec: false },
  { label: '30m', ms: 30 * 60_000, tickMs: 5 * 60_000, showSec: false },
] as const;

const WINDOW_OPTIONS = TIMELINE_WINDOW_OPTIONS;

const PROTOCOL_COLORS: Record<string, string> = {
  adsb: '#c084fc',
  acars: '#fbbf24',
  vdl2: '#818cf8',
  pocsag: '#fb923c',
  flex: '#22d3ee',
  aprs: '#4ade80',
  dmr: '#d8b4fe',
  tetra: '#34d399',
  mpt1327: '#f59e0b',
  ism: '#2dd4bf',
  tpms: '#fb7185',
  geo: '#10b981',
  meshtastic: '#4ade80',
  lorawan: '#38bdf8',
  lora: '#fbbf24',
  sstv: '#f472b6',
  lrpt: '#38bdf8',
};

function getProtocolColor(protocol: string): string {
  return PROTOCOL_COLORS[protocol] ?? '#38bdf8';
}

function formatClock(ms: number, includeSec: boolean): string {
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  if (!includeSec) return `${hh}:${mm}`;
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

interface RenderedTick {
  pkt: DecodedPacket;
  xCss: number;
  color: string;
}

export const PacketTimeline: React.FC<PacketTimelineProps> = ({
  packets,
  selectedId,
  onSelectPacket,
  resolveSourceName,
  windowIdx: controlledWindowIdx,
  onChangeWindowIdx,
  hideWindowControls = false,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const renderedTicksRef = useRef<RenderedTick[]>([]);
  const [internalWindowIdx, setInternalWindowIdx] = useState<number>(1); // Default 5m
  const windowIdx = controlledWindowIdx ?? internalWindowIdx;
  const setWindowIdx = (idx: number) => {
    if (onChangeWindowIdx) onChangeWindowIdx(idx);
    else setInternalWindowIdx(idx);
  };
  const [paused, setPaused] = useState<boolean>(false);
  const pausedAtRef = useRef<number>(Date.now());
  const [hoveredPkt, setHoveredPkt] = useState<{
    pkt: DecodedPacket;
    xCss: number;
    stageW: number;
  } | null>(null);

  const stateRef = useRef({
    packets,
    selectedId,
    windowOpt: WINDOW_OPTIONS[windowIdx],
    paused,
    hoveredId: hoveredPkt?.pkt.id ?? null,
    resolveSourceName,
  });
  stateRef.current = {
    packets,
    selectedId,
    windowOpt: WINDOW_OPTIONS[windowIdx],
    paused,
    hoveredId: hoveredPkt?.pkt.id ?? null,
    resolveSourceName,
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
      if (!ctx) return;

      const {
        packets: pkts,
        selectedId: selId,
        windowOpt,
        paused: isPaused,
        hoveredId,
        resolveSourceName: resolveName,
      } = stateRef.current;

      const nowMs = isPaused ? pausedAtRef.current : Date.now();
      const startMs = nowMs - windowOpt.ms;

      const padLeft = 8 * dpr;
      const padRight = 14 * dpr;
      const axisH = 16 * dpr;
      const plotTop = 5 * dpr;
      const plotBottom = h - axisH;
      const plotH = Math.max(10 * dpr, plotBottom - plotTop);
      const plotW = Math.max(1, w - padLeft - padRight);

      const timeToX = (ts: number) => padLeft + ((ts - startMs) / windowOpt.ms) * plotW;

      // 1. Background
      ctx.fillStyle = '#060b14';
      ctx.fillRect(0, 0, w, h);

      // Subtle horizontal baseline & midline
      ctx.strokeStyle = 'rgba(30, 45, 74, 0.55)';
      ctx.lineWidth = Math.max(1, dpr);
      ctx.beginPath();
      ctx.moveTo(0, plotBottom);
      ctx.lineTo(w, plotBottom);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(30, 45, 74, 0.25)';
      ctx.setLineDash([3 * dpr, 4 * dpr]);
      ctx.beginPath();
      ctx.moveTo(0, plotTop + plotH * 0.5);
      ctx.lineTo(w, plotTop + plotH * 0.5);
      ctx.stroke();
      ctx.setLineDash([]);

      // 2. Smoothly scrolling wall-clock vertical grid lines + labels
      const firstTick = Math.ceil(startMs / windowOpt.tickMs) * windowOpt.tickMs;
      ctx.font = `${Math.round(9.5 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      ctx.textBaseline = 'top';
      ctx.textAlign = 'center';

      for (let t = firstTick; t <= nowMs; t += windowOpt.tickMs) {
        const x = timeToX(t);
        if (x < padLeft + 18 * dpr || x > w - padRight - 22 * dpr) continue;
        ctx.strokeStyle = 'rgba(30, 45, 74, 0.55)';
        ctx.lineWidth = Math.max(1, dpr);
        ctx.beginPath();
        ctx.moveTo(x, plotTop);
        ctx.lineTo(x, plotBottom + 3 * dpr);
        ctx.stroke();

        ctx.fillStyle = 'rgba(139, 155, 184, 0.72)';
        ctx.fillText(formatClock(t, windowOpt.showSec), x, plotBottom + 3 * dpr);
      }

      // 3. "NOW" playhead pinned at right edge
      const nowX = padLeft + plotW;
      ctx.strokeStyle = isPaused ? 'rgba(251, 191, 36, 0.65)' : 'rgba(56, 189, 248, 0.65)';
      ctx.lineWidth = Math.max(1.2, 1.4 * dpr);
      ctx.beginPath();
      ctx.moveTo(nowX, plotTop);
      ctx.lineTo(nowX, plotBottom + 2 * dpr);
      ctx.stroke();

      ctx.textAlign = 'right';
      ctx.fillStyle = isPaused ? '#fde68a' : '#7dd3fc';
      ctx.fillText(isPaused ? 'PAUSED' : 'NOW', w - 4 * dpr, plotBottom + 3 * dpr);

      // 4. Packet arrival vertical lines
      const ticks: RenderedTick[] = [];
      let selectedRendered: { pkt: DecodedPacket; x: number; color: string } | null = null;
      let selectedOlder = false;

      // Draw oldest first so newest & selected sit cleanly on top
      for (let i = pkts.length - 1; i >= 0; i--) {
        const pkt = pkts[i];
        if (pkt.timestampMs < startMs) {
          if (pkt.id === selId) selectedOlder = true;
          continue;
        }
        if (pkt.timestampMs > nowMs + 500) continue;

        const x = timeToX(Math.min(nowMs, pkt.timestampMs));
        const color = getProtocolColor(pkt.protocol);
        const isSel = pkt.id === selId;
        const isHov = pkt.id === hoveredId;

        ticks.push({ pkt, xCss: x / dpr, color });

        if (isSel) {
          selectedRendered = { pkt, x, color };
          continue; // Draw selected line last on top of everything
        }

        // Height subtly reflects SNR (55%..94% of plot height)
        const snrNorm = Math.max(0, Math.min(1, (pkt.snrDb - 2) / 22));
        const lineFrac = 0.56 + snrNorm * 0.36;
        const topY = plotBottom - plotH * lineFrac;

        ctx.save();
        if (isHov) {
          ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
          ctx.fillRect(x - 4 * dpr, plotTop, 8 * dpr, plotH);
        }
        ctx.strokeStyle = isHov ? '#ffffff' : color;
        ctx.globalAlpha = isHov ? 1 : 0.85;
        ctx.lineWidth = Math.max(1.2, (isHov ? 2.2 : 1.6) * dpr);
        ctx.beginPath();
        ctx.moveTo(x, plotBottom);
        ctx.lineTo(x, topY);
        ctx.stroke();

        // Crisp cap dot
        ctx.fillStyle = isHov ? '#ffffff' : color;
        ctx.beginPath();
        ctx.arc(x, topY, (isHov ? 2.6 : 1.8) * dpr, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // 5. Highlighted Selected Packet Line
      if (selectedRendered) {
        const { pkt, x } = selectedRendered;
        ctx.save();

        // Vertical cyan glow column
        const glow = ctx.createLinearGradient(x - 10 * dpr, 0, x + 10 * dpr, 0);
        glow.addColorStop(0, 'rgba(56, 189, 248, 0)');
        glow.addColorStop(0.5, 'rgba(56, 189, 248, 0.32)');
        glow.addColorStop(1, 'rgba(56, 189, 248, 0)');
        ctx.fillStyle = glow;
        ctx.fillRect(x - 10 * dpr, plotTop, 20 * dpr, plotH);

        // Full-height crisp selected line
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = Math.max(2, 2.4 * dpr);
        ctx.beginPath();
        ctx.moveTo(x, plotBottom);
        ctx.lineTo(x, plotTop + 2 * dpr);
        ctx.stroke();

        // Top downward pointer triangle
        ctx.fillStyle = '#38bdf8';
        ctx.beginPath();
        ctx.moveTo(x, plotTop + 6 * dpr);
        ctx.lineTo(x - 4.5 * dpr, plotTop);
        ctx.lineTo(x + 4.5 * dpr, plotTop);
        ctx.closePath();
        ctx.fill();

        // Compact floating tag beside selected line
        const srcText = resolveName ? resolveName(pkt) : pkt.sourceLabel;
        const tagText = `${formatClock(pkt.timestampMs, true)} · ${srcText}`;
        ctx.font = `600 ${Math.round(9.5 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
        const textW = ctx.measureText(tagText).width;
        const tagW = textW + 10 * dpr;
        const tagH = 15 * dpr;
        const placeLeft = x + tagW + 10 * dpr > w - padRight;
        const tagX = placeLeft
          ? Math.max(padLeft, x - tagW - 6 * dpr)
          : Math.min(w - padRight - tagW, x + 6 * dpr);
        const tagY = plotTop + 3 * dpr;

        ctx.fillStyle = 'rgba(7, 13, 24, 0.92)';
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.85)';
        ctx.lineWidth = Math.max(1, dpr);
        ctx.fillRect(tagX, tagY, tagW, tagH);
        ctx.strokeRect(tagX, tagY, tagW, tagH);

        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#e0f2fe';
        ctx.fillText(tagText, tagX + 5 * dpr, tagY + tagH * 0.5);
        ctx.restore();
      } else if (selectedOlder) {
        // Subtle left-edge pill indicating selected packet scrolled outside current window
        ctx.save();
        ctx.font = `600 ${Math.round(9.5 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
        const label = '◀ Selected (older)';
        const lw = ctx.measureText(label).width + 10 * dpr;
        const lh = 15 * dpr;
        ctx.fillStyle = 'rgba(7, 13, 24, 0.9)';
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.6)';
        ctx.lineWidth = Math.max(1, dpr);
        ctx.fillRect(padLeft, plotTop + 3 * dpr, lw, lh);
        ctx.strokeRect(padLeft, plotTop + 3 * dpr, lw, lh);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#7dd3fc';
        ctx.fillText(label, padLeft + 5 * dpr, plotTop + 3 * dpr + lh * 0.5);
        ctx.restore();
      }

      renderedTicksRef.current = ticks;

      if (!isPaused) {
        rafId = requestAnimationFrame(draw);
      }
    };

    const kick = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(draw);
    };

    kick();
    const resizeObserver =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(kick) : null;
    resizeObserver?.observe(canvas);

    return () => {
      cancelAnimationFrame(rafId);
      resizeObserver?.disconnect();
    };
  }, [windowIdx, paused, packets, selectedId, hoveredPkt]);

  const findNearestTick = (clientX: number): RenderedTick | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const localX = clientX - rect.left;
    let best: RenderedTick | null = null;
    let bestDist = 11;
    // Iterate newest-first (end of array) so overlapping ticks prefer newest
    const ticks = renderedTicksRef.current;
    for (let i = ticks.length - 1; i >= 0; i--) {
      const d = Math.abs(ticks[i].xCss - localX);
      if (d < bestDist) {
        bestDist = d;
        best = ticks[i];
      }
    }
    return best;
  };

  const handleCanvasMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const hit = findNearestTick(e.clientX);
    if (hit) {
      const stageW = canvasRef.current?.getBoundingClientRect().width ?? 600;
      setHoveredPkt({ pkt: hit.pkt, xCss: hit.xCss, stageW });
    } else if (hoveredPkt !== null) {
      setHoveredPkt(null);
    }
  };

  const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const hit = findNearestTick(e.clientX);
    if (hit) {
      onSelectPacket(hit.pkt.id);
    } else {
      onSelectPacket(null);
    }
  };

  const handleTogglePause = () => {
    setPaused((wasPaused) => {
      if (!wasPaused) pausedAtRef.current = Date.now();
      return !wasPaused;
    });
  };

  const currentWindow = WINDOW_OPTIONS[windowIdx];
  const visibleCount = packets.filter(
    (p) => p.timestampMs >= (paused ? pausedAtRef.current : Date.now()) - currentWindow.ms,
  ).length;

  return (
    <div className="packet-timeline">
      <div className="packet-timeline-bar">
        <div className="packet-timeline-left">
          <span className="packet-timeline-title">Arrival Timeline</span>
          <span className="mono device-meta">
            {visibleCount} in last {currentWindow.label}
          </span>
        </div>
        <div className="packet-timeline-controls">
          {!hideWindowControls && (
            <div className="packet-timeline-windows" role="group" aria-label="Timeline window">
              {WINDOW_OPTIONS.map((opt, idx) => (
                <button
                  key={opt.label}
                  type="button"
                  className={`btn-chip ${windowIdx === idx ? 'active' : ''}`}
                  onClick={() => setWindowIdx(idx)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}
          <button
            type="button"
            className={`btn-chip ${paused ? 'active' : ''}`}
            onClick={handleTogglePause}
            title={paused ? 'Resume live timeline scrolling' : 'Freeze timeline scroll'}
          >
            {paused ? '▶ Resume' : '⏸ Pause'}
          </button>
        </div>
      </div>

      <div className="packet-timeline-stage">
        <canvas
          ref={canvasRef}
          className="packet-timeline-canvas"
          style={{ cursor: hoveredPkt ? 'pointer' : 'crosshair' }}
          onMouseMove={handleCanvasMove}
          onMouseLeave={() => setHoveredPkt(null)}
          onClick={handleCanvasClick}
        />
        {hoveredPkt && hoveredPkt.pkt.id !== selectedId && (
          <div
            className="packet-timeline-tooltip mono"
            style={{
              left: `${Math.max(115, Math.min(hoveredPkt.stageW - 115, hoveredPkt.xCss))}px`,
            }}
          >
            <span>{formatClock(hoveredPkt.pkt.timestampMs, true)}</span>
            <span className={`proto-pill proto-${hoveredPkt.pkt.protocol}`}>
              {hoveredPkt.pkt.protocol === 'adsb'
                ? 'ADS-B'
                : hoveredPkt.pkt.protocol.toUpperCase()}
            </span>
            <strong>
              {resolveSourceName ? resolveSourceName(hoveredPkt.pkt) : hoveredPkt.pkt.sourceLabel}
            </strong>
            <span>+{hoveredPkt.pkt.snrDb.toFixed(1)} dB</span>
          </div>
        )}
      </div>
    </div>
  );
};
