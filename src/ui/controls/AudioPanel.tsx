import React from 'react';
import type { AudioAgcSpeed, DspTelemetry } from '../../types/sdr';

interface AudioPanelProps {
  isConnected: boolean;
  demodPlaying: boolean;
  volume: number;
  muted: boolean;
  squelchEnabled: boolean;
  squelchDb: number;
  audioAgc: AudioAgcSpeed;
  denoiseEnabled: boolean;
  denoiseStrength: number;
  telemetry: DspTelemetry;
  onToggleDemodPlay: () => void;
  onChangeVolume: (vol: number) => void;
  onToggleMute: () => void;
  onToggleSquelch: (enabled: boolean) => void;
  onChangeSquelch: (db: number) => void;
  onChangeAudioAgc: (speed: AudioAgcSpeed) => void;
  onToggleDenoise: (enabled: boolean) => void;
  onChangeDenoiseStrength: (strength: number) => void;
  onResetNoiseProfile: () => void;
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
  volume,
  muted,
  squelchEnabled,
  squelchDb,
  audioAgc,
  denoiseEnabled,
  denoiseStrength,
  telemetry,
  onToggleDemodPlay,
  onChangeVolume,
  onToggleMute,
  onToggleSquelch,
  onChangeSquelch,
  onChangeAudioAgc,
  onToggleDenoise,
  onChangeDenoiseStrength,
  onResetNoiseProfile,
}) => {
  // Normalize S-meter power from [-120, -10] dBFS -> 0..100%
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
        <h3>Audio &amp; Demodulation</h3>
        <div className="header-actions">
          <button
            className={`btn-tiny ${demodPlaying ? 'btn-stop' : 'btn-play'}`}
            onClick={onToggleDemodPlay}
            title={
              demodPlaying
                ? 'Stop audio demodulation (waterfall continues running)'
                : 'Start audio demodulation'
            }
          >
            {demodPlaying ? '■ Stop' : '▶ Play'}
          </button>
          <button
            className={`btn-tiny ${muted ? 'btn-warn' : ''}`}
            onClick={onToggleMute}
            disabled={!demodPlaying}
          >
            {muted ? 'Unmute' : 'Mute'}
          </button>
        </div>
      </div>

      {/* Volume Control */}
      <div className={`slider-field ${!demodPlaying ? 'disabled' : ''}`}>
        <div className="field-label-row">
          <span>Volume</span>
          <span className="mono">
            {!demodPlaying
              ? 'STOPPED'
              : muted
                ? 'MUTED'
                : `${Math.round(volume * 100)}%`}
          </span>
        </div>
        <input
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={volume}
          onChange={(e) => onChangeVolume(Number(e.target.value))}
        />
      </div>

      {/* S-Meter & Squelch */}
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

      {/* Audio Hang-AGC */}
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

      <div className="divider" />

      {/* Optional Spectral Denoise */}
      <div className="toggle-row">
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={denoiseEnabled}
            onChange={(e) => onToggleDenoise(e.target.checked)}
          />
          <span>Spectral Denoise (NR)</span>
        </label>
        <button
          className="btn-tiny"
          disabled={!denoiseEnabled}
          onClick={onResetNoiseProfile}
          title="Re-estimate background noise floor from current audio"
        >
          Re-learn
        </button>
      </div>

      <div className={`slider-field ${!denoiseEnabled ? 'disabled' : ''}`}>
        <div className="field-label-row">
          <span>Denoise Strength</span>
          <span className="mono">{Math.round(denoiseStrength * 100)}%</span>
        </div>
        <input
          type="range"
          min={0.1}
          max={1.0}
          step={0.05}
          disabled={!denoiseEnabled}
          value={denoiseStrength}
          onChange={(e) => onChangeDenoiseStrength(Number(e.target.value))}
        />
      </div>
    </section>
  );
};
