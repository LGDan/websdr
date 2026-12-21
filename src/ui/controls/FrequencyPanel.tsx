import React, { useEffect, useState } from 'react';
import type { QuickBandPreset } from '../../data/regionProfiles';
import type { DemodulationMode, DemodulatorMetadata, RdsSnapshot } from '../../types/sdr';

interface FrequencyPanelProps {
  centerFreqHz: number;
  vfoOffsetHz: number;
  mode: DemodulationMode;
  modes: DemodulatorMetadata[];
  activeModeMeta: DemodulatorMetadata;
  quickBands: readonly QuickBandPreset[];
  bandwidthHz: number;
  bandwidthLabel?: string;
  demodPlaying: boolean;
  digitalAudioActive?: boolean;
  volume: number;
  muted: boolean;
  rds?: RdsSnapshot | null;
  isCurrentFavourited?: boolean;
  freqInputRef?: React.RefObject<HTMLInputElement | null>;
  onSetTunedFrequency: (freqHz: number) => void;
  onRecenter: () => void;
  onQuickBookmark: () => void;
  onSelectMode: (mode: DemodulationMode) => void;
  onChangeBandwidth: (bwHz: number) => void;
  onToggleDemodPlay: () => void;
  onChangeVolume: (vol: number) => void;
  onToggleMute: () => void;
}

function formatMhzInput(hz: number): string {
  return (hz / 1_000_000).toFixed(6);
}

function formatBandwidth(hz: number): string {
  if (hz >= 1_000) return `${(hz / 1_000).toFixed(1)} kHz`;
  return `${Math.round(hz)} Hz`;
}

export const FrequencyPanel: React.FC<FrequencyPanelProps> = ({
  centerFreqHz,
  vfoOffsetHz,
  mode,
  modes,
  activeModeMeta,
  quickBands,
  bandwidthHz,
  bandwidthLabel = 'BW',
  demodPlaying,
  digitalAudioActive = false,
  volume,
  muted,
  rds = null,
  isCurrentFavourited = false,
  freqInputRef,
  onSetTunedFrequency,
  onRecenter,
  onQuickBookmark,
  onSelectMode,
  onChangeBandwidth,
  onToggleDemodPlay,
  onChangeVolume,
  onToggleMute,
}) => {
  const tunedFreqHz = centerFreqHz + vfoOffsetHz;
  const [inputVal, setInputVal] = useState(() => formatMhzInput(tunedFreqHz));
  const [editing, setEditing] = useState(false);
  const [compact, setCompact] = useState<boolean>(() => {
    try {
      return localStorage.getItem('websdr.tunerCompact.v1') === '1';
    } catch {
      return false;
    }
  });

  const toggleCompact = () => {
    setCompact((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('websdr.tunerCompact.v1', next ? '1' : '0');
      } catch {
        // ignore
      }
      return next;
    });
  };

  useEffect(() => {
    if (!editing) {
      setInputVal(formatMhzInput(tunedFreqHz));
    }
  }, [tunedFreqHz, editing]);

  const commitFrequencyInput = () => {
    setEditing(false);
    const parsedMhz = Number.parseFloat(inputVal);
    if (Number.isFinite(parsedMhz) && parsedMhz > 0.05 && parsedMhz < 2200) {
      onSetTunedFrequency(Math.round(parsedMhz * 1_000_000));
    } else {
      setInputVal(formatMhzInput(tunedFreqHz));
    }
  };

  return (
    <section className="control-card pinned-tuner">
      <div className="freq-readout-row">
        <input
          ref={freqInputRef}
          className="freq-input"
          type="text"
          value={inputVal}
          onFocus={(e) => {
            setEditing(true);
            e.target.select();
          }}
          onChange={(e) => setInputVal(e.target.value)}
          onBlur={commitFrequencyInput}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              commitFrequencyInput();
              (e.target as HTMLInputElement).blur();
            } else if (e.key === 'Escape') {
              setEditing(false);
              setInputVal(formatMhzInput(tunedFreqHz));
              (e.target as HTMLInputElement).blur();
            }
          }}
          aria-label="Tuned frequency in MHz"
        />
        <span className="freq-unit">MHz</span>
        <button
          className="btn-tiny"
          onClick={onRecenter}
          disabled={vfoOffsetHz === 0}
          title="Recenter RF center frequency on current VFO (C)"
        >
          Center
        </button>
        <button
          className={`btn-tiny btn-fav-quick ${isCurrentFavourited ? 'saved' : ''}`}
          onClick={onQuickBookmark}
          title={
            isCurrentFavourited
              ? 'Open Favourites (current frequency & mode saved)'
              : 'Quick-save current setup to Favourites (B)'
          }
          aria-label="Save current setup to Favourites"
        >
          {isCurrentFavourited ? '★' : '☆'}
        </button>
        <button
          className="btn-tiny btn-tuner-collapse"
          onClick={toggleCompact}
          title={compact ? 'Expand step & quick-band buttons' : 'Compact tuner (hide step & quick-band rows for more sidebar space)'}
          aria-label={compact ? 'Expand tuner controls' : 'Compact tuner controls'}
          aria-expanded={!compact}
        >
          {compact ? '▾' : '▴'}
        </button>
      </div>

      {!compact && (
        <>
          <div className="step-row">
            {[-1_000_000, -100_000, -10_000, 10_000, 100_000, 1_000_000].map((step) => (
              <button
                key={step}
                className="btn-tiny"
                onClick={() => onSetTunedFrequency(Math.max(100_000, tunedFreqHz + step))}
              >
                {step > 0 ? '+' : ''}
                {Math.abs(step) >= 1_000_000 ? `${step / 1_000_000}M` : `${step / 1_000}k`}
              </button>
            ))}
          </div>

          <div className="preset-row">
            {quickBands.map((p) => (
              <button
                key={p.label}
                className="btn-chip"
                title={
                  p.title
                    ? `${p.title} (${(p.freqHz / 1_000_000).toFixed(3)} MHz ${p.mode})`
                    : `${(p.freqHz / 1_000_000).toFixed(3)} MHz (${p.mode})`
                }
                onClick={() => {
                  onSelectMode(p.mode);
                  onSetTunedFrequency(p.freqHz);
                }}
              >
                {p.label}
              </button>
            ))}
          </div>
        </>
      )}

      <div className="mode-grid">
        {modes.map((m) => (
          <button
            key={m.id}
            className={`mode-btn ${m.id === mode ? 'active' : ''}`}
            onClick={() => onSelectMode(m.id)}
            title={m.description}
          >
            {m.label}
          </button>
        ))}
      </div>

      <div className="slider-field">
        <div className="field-label-row">
          <span>
            {bandwidthLabel} <strong className="mono">{formatBandwidth(bandwidthHz)}</strong>
          </span>
          <span className="mono">
            VFO {vfoOffsetHz >= 0 ? '+' : ''}
            {(vfoOffsetHz / 1_000).toFixed(1)} kHz
          </span>
        </div>
        <input
          type="range"
          min={activeModeMeta.minBandwidthHz}
          max={activeModeMeta.maxBandwidthHz}
          step={activeModeMeta.maxBandwidthHz > 50_000 ? 1_000 : 100}
          value={Math.max(
            activeModeMeta.minBandwidthHz,
            Math.min(activeModeMeta.maxBandwidthHz, bandwidthHz),
          )}
          onChange={(e) => onChangeBandwidth(Number(e.target.value))}
        />
      </div>

      {/* Always-accessible inline Audio Play/Stop & Volume bar */}
      {(() => {
        const audioOutActive = demodPlaying || digitalAudioActive;
        return (
          <div className={`inline-audio-bar ${!audioOutActive ? 'is-stopped' : ''}`}>
            <button
              className={`audio-play-btn ${demodPlaying ? 'playing' : 'stopped'}`}
              onClick={onToggleDemodPlay}
              title={demodPlaying ? 'Stop analog audio demodulation' : 'Start analog audio demodulation'}
            >
              <span className="audio-play-icon" aria-hidden="true">
                {demodPlaying ? '■' : '▶'}
              </span>
              <span>{demodPlaying ? 'Stop' : 'Play'}</span>
            </button>
            <button
              className={`audio-mute-btn ${muted ? 'muted' : ''}`}
              onClick={onToggleMute}
              disabled={!audioOutActive}
              title={muted ? 'Unmute speaker' : 'Mute speaker'}
              aria-label={muted ? 'Unmute speaker' : 'Mute speaker'}
            >
              {muted || volume === 0 ? (
                <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M2.5 6H5L8.5 3v10L5 10H2.5z" fill="currentColor" />
                  <path d="M11 5.5l3.5 5M14.5 5.5L11 10.5" />
                </svg>
              ) : (
                <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M2.5 6H5L8.5 3v10L5 10H2.5z" fill="currentColor" />
                  <path d="M11 5.5a3.5 3.5 0 0 1 0 5M13 3.5a6.2 6.2 0 0 1 0 9" />
                </svg>
              )}
            </button>
            <input
              className="audio-vol-slider"
              type="range"
              min={0}
              max={1}
              step={0.01}
              disabled={!audioOutActive}
              value={muted ? 0 : volume}
              onChange={(e) => onChangeVolume(Number(e.target.value))}
              aria-label="Audio volume"
            />
            <span className="mono vol-pct">
              {!audioOutActive ? 'OFF' : muted ? 'MUTE' : `${Math.round(volume * 100)}%`}
            </span>
          </div>
        );
      })()}

      {/* Always-present fixed-height RDS / Stereo Pilot strip (greyed out when inactive) */}
      {(() => {
        const isWfmActive = mode === 'WFM' && demodPlaying && rds !== null;
        const isLocked = isWfmActive && rds.synced;
        const hasRdsText = isWfmActive && (rds.ps !== null || rds.pi !== null);
        const hasPilot = isWfmActive && rds.stereoPilot;
        const isLit = isLocked || hasRdsText || hasPilot;

        const badgeLabel = isLocked || hasRdsText ? 'RDS' : mode === 'WFM' ? 'ST' : 'RDS';
        const tooltip =
          isWfmActive && rds.rt
            ? `${rds.ps ?? ''} — ${rds.rt}`
            : isWfmActive && rds.ps
              ? rds.ps
              : mode !== 'WFM'
                ? 'RDS & Stereo Pilot are only active in WFM mode'
                : 'FM RDS / 19 kHz Stereo Pilot status';

        return (
          <div
            className={`freq-rds-strip ${isLocked ? 'locked' : isLit ? 'pilot' : 'inactive'}`}
            title={tooltip}
          >
            <span
              className={`freq-rds-badge ${isLocked ? 'locked' : isLit ? 'pilot' : 'inactive'}`}
            >
              {badgeLabel}
            </span>
            {isWfmActive && rds.ps ? (
              <strong className="freq-rds-ps mono">{rds.ps}</strong>
            ) : isWfmActive && rds.pi !== null ? (
              <strong className="freq-rds-ps mono">
                PI {rds.pi.toString(16).toUpperCase().padStart(4, '0')}
              </strong>
            ) : (
              <span className="freq-rds-rt">
                {mode !== 'WFM'
                  ? 'RDS · WFM only'
                  : !demodPlaying
                    ? 'RDS · Audio stopped'
                    : hasPilot
                      ? 'Stereo Pilot'
                      : 'No RDS / Stereo Pilot'}
              </span>
            )}
            {isWfmActive && rds.rt && <span className="freq-rds-rt">{rds.rt}</span>}
          </div>
        );
      })()}
    </section>
  );
};
