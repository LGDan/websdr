import React, { useRef, useState } from 'react';

export type MobileSheetDetent = 'closed' | 'half' | 'full';
export type MobileControlTabId =
  | 'audio'
  | 'decoders'
  | 'favourites'
  | 'monitor'
  | 'labels'
  | 'rf'
  | 'tune';

interface MobileControlSheetProps {
  detent: MobileSheetDetent;
  activeTab: MobileControlTabId;
  tunedFreqHz: number;
  mode: string;
  demodPlaying: boolean;
  volume: number;
  muted: boolean;
  favouritesCount: number;
  labelsCount: number;
  monitorLive: boolean;
  decodersLive: boolean;
  packetsCount: number;
  tunerLive: boolean;
  onChangeDetent: (detent: MobileSheetDetent) => void;
  onSelectTab: (tab: MobileControlTabId) => void;
  onToggleDemodPlay: () => void;
  onChangeVolume: (vol: number) => void;
  onToggleMute: () => void;
  onOpenFrequencyModal: () => void;
  children: React.ReactNode;
}

const SHEET_TABS: Array<{ id: MobileControlTabId; label: string }> = [
  { id: 'audio', label: 'Audio' },
  { id: 'decoders', label: 'Decode' },
  { id: 'favourites', label: 'Favs' },
  { id: 'monitor', label: 'Monitor' },
  { id: 'labels', label: 'Labels' },
  { id: 'rf', label: 'RF' },
  { id: 'tune', label: 'Tune' },
];

export const MobileControlSheet: React.FC<MobileControlSheetProps> = ({
  detent,
  activeTab,
  tunedFreqHz,
  mode,
  demodPlaying,
  volume,
  muted,
  favouritesCount,
  labelsCount,
  monitorLive,
  decodersLive,
  packetsCount,
  tunerLive,
  onChangeDetent,
  onSelectTab,
  onToggleDemodPlay,
  onChangeVolume,
  onToggleMute,
  onOpenFrequencyModal,
  children,
}) => {
  const [dragOffsetPx, setDragOffsetPx] = useState(0);
  const dragRef = useRef<{
    pointerId: number;
    startY: number;
    startTime: number;
  } | null>(null);

  if (detent === 'closed') return null;

  const handleDragStart = (e: React.PointerEvent<HTMLDivElement>) => {
    dragRef.current = {
      pointerId: e.pointerId,
      startY: e.clientY,
      startTime: performance.now(),
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleDragMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    const dy = e.clientY - d.startY;
    setDragOffsetPx(Math.max(-220, Math.min(360, dy)));
  };

  const handleDragEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    const dy = e.clientY - d.startY;
    const dt = Math.max(1, performance.now() - d.startTime);
    const velocity = dy / dt; // px/ms (+ down, - up)
    dragRef.current = null;
    setDragOffsetPx(0);

    if (detent === 'half') {
      if (dy < -60 || velocity < -0.45) {
        onChangeDetent('full');
      } else if (dy > 70 || velocity > 0.45) {
        onChangeDetent('closed');
      }
    } else if (detent === 'full') {
      if (dy > 180 || velocity > 0.9) {
        onChangeDetent('closed');
      } else if (dy > 60 || velocity > 0.35) {
        onChangeDetent('half');
      }
    }
  };

  return (
    <section
      className={`m-control-sheet detent-${detent} ${dragOffsetPx !== 0 ? 'dragging' : ''}`}
      style={
        dragOffsetPx !== 0
          ? { transform: `translateY(${dragOffsetPx}px)` }
          : undefined
      }
      aria-label="Radio controls sheet"
    >
      {/* Draggable Grabber + Compact Live Header */}
      <div
        className="m-sheet-drag-zone"
        onPointerDown={handleDragStart}
        onPointerMove={handleDragMove}
        onPointerUp={handleDragEnd}
        onPointerCancel={handleDragEnd}
      >
        <div className="m-sheet-grabber-row">
          <span className="m-sheet-grabber" />
        </div>

        <div className="m-sheet-header-row">
          <button
            type="button"
            className="m-sheet-freq-pill"
            onClick={(e) => {
              e.stopPropagation();
              onOpenFrequencyModal();
            }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <span className="mono m-sheet-freq-val">
              {(tunedFreqHz / 1_000_000).toFixed(4)} MHz
            </span>
            <span className="m-sheet-mode-tag">{mode}</span>
          </button>

          <div className="m-sheet-header-actions" onPointerDown={(e) => e.stopPropagation()}>
            <button
              type="button"
              className={`m-sheet-play-btn ${demodPlaying ? 'playing' : ''}`}
              onClick={onToggleDemodPlay}
              aria-label={demodPlaying ? 'Stop audio' : 'Play audio'}
            >
              {demodPlaying ? '■' : '▶'}
            </button>
            <button
              type="button"
              className="m-sheet-detent-btn"
              onClick={() => onChangeDetent(detent === 'full' ? 'half' : 'full')}
              aria-label={detent === 'full' ? 'Split view' : 'Expand sheet'}
              title={detent === 'full' ? 'Split view (show waterfall)' : 'Expand sheet'}
            >
              {detent === 'full' ? '⤓' : '⤒'}
            </button>
            <button
              type="button"
              className="m-sheet-close-btn"
              onClick={() => onChangeDetent('closed')}
              aria-label="Close controls sheet"
            >
              ✕
            </button>
          </div>
        </div>
      </div>

      {/* Quick Inline Volume Strip */}
      <div className="m-sheet-vol-row">
        <button
          type="button"
          className={`m-sheet-mute-btn ${muted ? 'muted' : ''}`}
          onClick={onToggleMute}
          aria-label={muted ? 'Unmute audio' : 'Mute audio'}
        >
          {muted || volume === 0 ? '🔇' : '🔊'}
        </button>
        <input
          type="range"
          className="m-chunky-slider"
          min={0}
          max={1}
          step={0.01}
          value={muted ? 0 : volume}
          onChange={(e) => onChangeVolume(Number(e.target.value))}
          aria-label="Audio volume"
        />
        <span className="m-sheet-vol-pct mono">
          {muted ? 'MUTE' : `${Math.round(volume * 100)}%`}
        </span>
      </div>

      {/* Single-Row Scrollable Section Pill Rail */}
      <nav className="m-sheet-tab-rail" role="tablist" aria-label="Control sections">
        {SHEET_TABS.map((t) => {
          const isActive = activeTab === t.id;
          const showDot =
            (t.id === 'monitor' && monitorLive) ||
            (t.id === 'decoders' && decodersLive) ||
            (t.id === 'tune' && tunerLive);
          const count =
            t.id === 'favourites'
              ? favouritesCount
              : t.id === 'labels'
                ? labelsCount
                : t.id === 'decoders'
                  ? packetsCount
                  : 0;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              className={`m-sheet-tab-pill ${isActive ? 'active' : ''}`}
              onClick={() => onSelectTab(t.id)}
            >
              <span>{t.label}</span>
              {showDot && <span className="tab-dot live" />}
              {count > 0 && <span className="m-pill-count">{count}</span>}
            </button>
          );
        })}
      </nav>

      {/* Scrollable Body hosting the active control panel */}
      <div className="m-sheet-body">{children}</div>
    </section>
  );
};
