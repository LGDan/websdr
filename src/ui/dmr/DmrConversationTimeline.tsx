import React, { useEffect, useMemo, useState } from 'react';
import type { DmrVoiceClip } from '../../decoders/dmr/dmrAudioRecorder';
import {
  makeDmrBookKey,
  resolveDmrLabel,
  type DmrBookLabels,
  type DmrContact,
  type DmrEntityKind,
} from '../../decoders/dmr/dmrBook';
import type { DmrTransmissionRecord } from '../../decoders/types';
import type { SourceAliasColor } from '../../sdr/sourceAliasesStore';

const COLOR_HEX: Record<SourceAliasColor, string> = {
  cyan: '#22d3ee',
  emerald: '#34d399',
  amber: '#fbbf24',
  violet: '#a78bfa',
  rose: '#fb7185',
  slate: '#94a3b8',
};

const RADIO_PALETTE = [
  '#22d3ee',
  '#34d399',
  '#a78bfa',
  '#38bdf8',
  '#f472b6',
  '#fb923c',
  '#4ade80',
  '#60a5fa',
];

function formatClock(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

function formatSpan(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (min < 60) return sec > 0 ? `${min}m ${sec}s` : `${min}m`;
  const hr = Math.floor(min / 60);
  const remMin = min % 60;
  return `${hr}h ${remMin}m`;
}

export interface DmrConversationTimelineProps {
  items: readonly DmrTransmissionRecord[];
  active: boolean;
  dmrBook: DmrBookLabels;
  contactByKey: ReadonlyMap<string, DmrContact>;
  clipById: ReadonlyMap<string, DmrVoiceClip>;
  selectedTxId: string | null;
  playingClipId: string | null;
  onSelectTx: (tx: DmrTransmissionRecord) => void;
  onTogglePlayClip: (clip: DmrVoiceClip) => void;
  onEditRadio: (kind: DmrEntityKind, id: number, currentAlias: string) => void;
}

interface RadioLane {
  key: string;
  radioId: number | null;
  label: string;
  color: string;
  active: boolean;
  speaking: boolean;
  overs: DmrTransmissionRecord[];
}

export const DmrConversationTimeline: React.FC<DmrConversationTimelineProps> = ({
  items,
  active,
  dmrBook,
  contactByKey,
  clipById,
  selectedTxId,
  playingClipId,
  onSelectTx,
  onTogglePlayClip,
  onEditRadio,
}) => {
  // Only tick while this conversation is live; once ended, the timeline freezes completely.
  const [liveNowMs, setLiveNowMs] = useState<number>(() => Date.now());
  const [hoveredTx, setHoveredTx] = useState<DmrTransmissionRecord | null>(null);

  useEffect(() => {
    if (!active) return;
    setLiveNowMs(Date.now());
    const id = window.setInterval(() => setLiveNowMs(Date.now()), 250);
    return () => window.clearInterval(id);
  }, [active]);

  // Group overs by speaking radio in stable first-seen chronological order
  const { lanes, startMs, endMs, rawSpanMs } = useMemo(() => {
    const chrono = [...items].sort((a, b) => a.startedAtMs - b.startedAtMs);
    let minStart = Infinity;
    let maxEnd = 0;
    const laneMap = new Map<string, RadioLane>();

    for (const tx of chrono) {
      if (tx.startedAtMs < minStart) minStart = tx.startedAtMs;
      if (tx.endedAtMs > maxEnd) maxEnd = tx.endedAtMs;

      const laneKey = tx.srcId !== null ? `r:${tx.srcId}` : `ts:${tx.timeslot}`;
      let lane = laneMap.get(laneKey);
      if (!lane) {
        const contact =
          tx.srcId !== null ? contactByKey.get(makeDmrBookKey('radio', tx.srcId)) : undefined;
        const resolved = resolveDmrLabel('radio', tx.srcId, dmrBook, tx.talkerAlias);
        const color = contact
          ? COLOR_HEX[contact.color]
          : tx.srcId !== null
            ? RADIO_PALETTE[Math.abs(tx.srcId) % RADIO_PALETTE.length]
            : '#22d3ee';
        lane = {
          key: laneKey,
          radioId: tx.srcId,
          label: resolved ?? (tx.srcId !== null ? `Radio ${tx.srcId}` : `TS${tx.timeslot}`),
          color,
          active: false,
          speaking: false,
          overs: [],
        };
        laneMap.set(laneKey, lane);
      }
      lane.overs.push(tx);
      if (tx.active) {
        lane.active = true;
        if (tx.isSpeakingLive) lane.speaking = true;
      }
    }

    if (!Number.isFinite(minStart)) {
      const fallback = Date.now();
      return { lanes: [], startMs: fallback, endMs: fallback + 5_000, rawSpanMs: 0 };
    }

    const effectiveEnd = active ? Math.max(maxEnd, liveNowMs) : maxEnd;
    const actualSpan = Math.max(0, effectiveEnd - minStart);
    // Keep at least a 4s visual span so a brand-new 0.5s burst grows naturally left-to-right
    const displayEnd = minStart + Math.max(4_000, actualSpan);

    return {
      lanes: Array.from(laneMap.values()),
      startMs: minStart,
      endMs: displayEnd,
      rawSpanMs: actualSpan,
    };
  }, [items, active, liveNowMs, contactByKey, dmrBook]);

  const spanMs = Math.max(1, endMs - startMs);
  const midMs = startMs + spanMs * 0.5;

  const focusedTx = useMemo(() => {
    if (hoveredTx) return hoveredTx;
    if (selectedTxId) {
      return items.find((t) => t.id === selectedTxId) ?? null;
    }
    return null;
  }, [hoveredTx, selectedTxId, items]);

  const focusedClip = focusedTx?.clipId ? clipById.get(focusedTx.clipId) ?? null : null;
  const focusedClipPlaying = focusedClip !== null && playingClipId === focusedClip.id;

  return (
    <div className={`dmr-conv-tl ${active ? 'is-live' : 'is-stopped'}`}>
      <div className="dmr-conv-tl-rows">
        {lanes.map((lane) => (
          <div key={lane.key} className={`dmr-conv-tl-row ${lane.active ? 'is-live' : ''}`}>
            <div className="dmr-conv-tl-label">
              <span
                className={`dmr-conv-tl-dot ${lane.speaking ? 'speaking' : lane.active ? 'live' : ''}`}
                style={{ backgroundColor: lane.color }}
              />
              <span
                className="dmr-conv-tl-name"
                title={
                  lane.radioId !== null
                    ? `${lane.label} (ID ${lane.radioId}) · ${lane.overs.length} over${lane.overs.length === 1 ? '' : 's'}`
                    : lane.label
                }
              >
                {lane.label}
              </span>
              {lane.speaking && (
                <span className="dmr-conv-tl-air" title="Currently speaking on live audio">
                  🔊
                </span>
              )}
              <span className="dmr-conv-tl-cnt mono" title={`${lane.overs.length} overs`}>
                {lane.overs.length}
              </span>
              {lane.radioId !== null && (
                <button
                  type="button"
                  className="dmr-conv-tl-edit"
                  onClick={() =>
                    onEditRadio(
                      'radio',
                      lane.radioId!,
                      resolveDmrLabel('radio', lane.radioId, dmrBook) ?? '',
                    )
                  }
                  title={`Rename Radio ${lane.radioId}`}
                  aria-label={`Rename Radio ${lane.radioId}`}
                >
                  ✎
                </button>
              )}
            </div>

            <div className="dmr-conv-tl-track">
              <span className="dmr-conv-tl-grid" style={{ left: '25%' }} aria-hidden="true" />
              <span className="dmr-conv-tl-grid" style={{ left: '50%' }} aria-hidden="true" />
              <span className="dmr-conv-tl-grid" style={{ left: '75%' }} aria-hidden="true" />

              {lane.overs.map((tx) => {
                const txEnd = tx.active && active ? Math.max(tx.endedAtMs, liveNowMs) : tx.endedAtMs;
                const leftPct = Math.max(0, Math.min(99, ((tx.startedAtMs - startMs) / spanMs) * 100));
                const rawWidthPct = ((Math.max(txEnd, tx.startedAtMs + 80) - tx.startedAtMs) / spanMs) * 100;
                const widthPct = Math.min(100 - leftPct, Math.max(0.6, rawWidthPct));
                const durSec = Math.max(0.1, (txEnd - tx.startedAtMs) / 1000);
                const clip = tx.clipId ? clipById.get(tx.clipId) ?? null : null;
                const isSelected = selectedTxId === tx.id;
                const isClipPlaying = clip !== null && playingClipId === clip.id;
                const blockBg = tx.encrypted ? '#f59e0b' : lane.color;
                const locTag =
                  tx.lpcn !== null && tx.lpcn < 4095
                    ? `${tx.siteLabel ? `${tx.siteLabel} · ` : ''}LCN ${tx.lpcn} · `
                    : '';
                const tooltip = `${lane.label} · ${locTag}TS${tx.timeslot} CC${tx.colorCode} · ${tx.active ? 'LIVE' : `${durSec.toFixed(1)}s`} · ${formatClock(tx.startedAtMs)}${tx.encrypted ? ' · Encrypted' : ''}${clip ? ' · Click to play clip' : ''}`;

                return (
                  <button
                    key={tx.id}
                    type="button"
                    className={`dmr-conv-tl-block ${tx.active ? 'is-live' : ''} ${tx.encrypted ? 'is-enc' : ''} ${isSelected ? 'is-selected' : ''} ${clip ? 'has-clip' : ''} ${isClipPlaying ? 'is-playing' : ''}`}
                    style={{
                      left: `${leftPct}%`,
                      width: `${widthPct}%`,
                      backgroundColor: blockBg,
                    }}
                    title={tooltip}
                    onMouseEnter={() => setHoveredTx(tx)}
                    onMouseLeave={() => setHoveredTx((cur) => (cur?.id === tx.id ? null : cur))}
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectTx(tx);
                      if (clip) {
                        onTogglePlayClip(clip);
                      }
                    }}
                  >
                    {widthPct >= 10 && (
                      <span className="dmr-conv-tl-block-txt mono">
                        {isClipPlaying ? '■ ' : clip ? '▶ ' : ''}
                        {tx.active ? 'LIVE' : `${durSec.toFixed(1)}s`}
                      </span>
                    )}
                  </button>
                );
              })}

              {active && <span className="dmr-conv-tl-now" aria-hidden="true" />}
            </div>
          </div>
        ))}
      </div>

      {/* Compact Time Axis + Hover / Selected Over Readout */}
      <div className="dmr-conv-tl-axis mono">
        <div className="dmr-conv-tl-axis-left">
          {focusedTx ? (
            <span className="dmr-conv-tl-inspect">
              <strong>
                {resolveDmrLabel('radio', focusedTx.srcId, dmrBook, focusedTx.talkerAlias) ??
                  (focusedTx.srcId !== null ? `Radio ${focusedTx.srcId}` : 'Voice')}
              </strong>
              {' · '}TS{focusedTx.timeslot}
              {focusedTx.lpcn !== null && focusedTx.lpcn < 4095 ? ` · LCN ${focusedTx.lpcn}` : ''}
              {' · '}
              {focusedTx.active
                ? 'LIVE'
                : `${Math.max(0.1, (focusedTx.endedAtMs - focusedTx.startedAtMs) / 1000).toFixed(1)}s`}
              {' · '}
              {formatClock(focusedTx.startedAtMs)}
              {focusedClip && (
                <button
                  type="button"
                  className={`dmr-conv-tl-play ${focusedClipPlaying ? 'playing' : ''}`}
                  onClick={() => onTogglePlayClip(focusedClip)}
                >
                  {focusedClipPlaying ? '■ Stop' : '▶ Play'}
                </button>
              )}
            </span>
          ) : (
            <span className="dmr-conv-tl-status">
              {active ? '● LIVE' : `Ended · ${formatSpan(rawSpanMs)}`}
            </span>
          )}
        </div>
        <div className="dmr-conv-tl-ticks">
          <span>{formatClock(startMs)}</span>
          <span className="dmr-conv-tl-tick-mid">{formatClock(midMs)}</span>
          <span>
            {active ? `Now (${formatSpan(rawSpanMs)})` : formatClock(endMs)}
          </span>
        </div>
      </div>
    </div>
  );
};
