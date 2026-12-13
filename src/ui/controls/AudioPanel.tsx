import React from 'react';
import type { AudioAgcSpeed, DspTelemetry } from '../../types/sdr';

interface AudioPanelProps {
  isConnected: boolean;
  demodPlaying: boolean;
  squelchEnabled: boolean;
  squelchDb: number;
  audioAgc: AudioAgcSpeed;
  telemetry: DspTelemetry;
  onToggleSquelch: (enabled: boolean) => void;
  onChangeSquelch: (db: number) => void;
  onChangeAudioAgc: (speed: AudioAgcSpeed) => void;
}

const AGC_SPEEDS: readonly { id: AudioAgcSpeed; label: string }[] = [
  { id: 'off', label: 'Off' },
  { id: 'fast', label: 'Fast' },
  { id: 'medium', label: 'Med' },
  { id: 'slow', label: 'Slow' },
];

export const AudioPanel: React.FC<AudioPanelProps> = ({
  isConnected,
  demodPlaying,
  squelchEnabled,
  squelchDb,
  audioAgc,
  telemetry,
  onToggleSquelch,
  onChangeSquelch,
  onChangeAudioAgc,
}) => {
  const powerPct = Math.max(0, Math.min(100, ((telemetry.signalPowerDb + 120) / 110) * 100));
  const squelchPct = Math.max(0, Math.min(100, ((squelchDb + 120) / 110) * 100));

  const sqLabel = !demodPlaying
    ? 'STOPPED'
    : !squelchEnabled
      ? 'SQ OFF'
      : telemetry.squelchOpen
        ? 'SQ OPEN'
        : 'SQ CLOSED';

  const sqClass = !demodPlaying
    ? 'closed'
    : !squelchEnabled || telemetry.squelchOpen
      ? 'open'
      : 'closed';

  return (
    <section className="control-card">
      <div className="card-header">
        <h3>Squelch &amp; Hang-AGC</h3>
      </div>

      <div className="meter-block">
        <div className="field-label-row">
          <span>Signal Power</span>
          <span className="mono">
            {isConnected && demodPlaying ? `${telemetry.signalPowerDb.toFixed(1)} dBFS` : '—'}
            <span className={`sq-pill ${sqClass}`}>{sqLabel}</span>
          </span>
        </div>
        <div className="s-meter-track">
          <div
            className="s-meter-fill"
            style={{ width: `${isConnected && demodPlaying ? powerPct : 0}%` }}
          />
          {squelchEnabled && (
            <div className="s-meter-squelch-marker" style={{ left: `${squelchPct}%` }} />
          )}
        </div>
      </div>

      <div className="toggle-row">
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={squelchEnabled}
            onChange={(e) => onToggleSquelch(e.target.checked)}
          />
          <span>Squelch Gate</span>
        </label>
        <span className="mono">{squelchEnabled ? `${squelchDb} dBFS` : 'Bypassed'}</span>
      </div>

      <div className={`slider-field ${!squelchEnabled ? 'disabled' : ''}`}>
        <input
          type="range"
          min={-120}
          max={-10}
          step={1}
          disabled={!squelchEnabled}
          value={squelchDb}
          onChange={(e) => onChangeSquelch(Number(e.target.value))}
          aria-label="Squelch threshold in dBFS"
        />
      </div>

      <div className="divider" />

      <div className="field-label-row">
        <span>Audio AGC (Hang)</span>
        <span className="mono">
          {audioAgc === 'off'
            ? 'OFF'
            : `${telemetry.agcGainDb >= 0 ? '+' : ''}${telemetry.agcGainDb.toFixed(1)} dB`}
        </span>
      </div>
      <div className="agc-grid">
        {AGC_SPEEDS.map((sp) => (
          <button
            key={sp.id}
            className={`mode-btn ${audioAgc === sp.id ? 'active' : ''}`}
            onClick={() => onChangeAudioAgc(sp.id)}
          >
            {sp.label}
          </button>
        ))}
      </div>
    </section>
  );
};
