import React from 'react';
import { ToggleSwitch } from './ToggleSwitch';
import type { DenoiseEngine, RnnoiseStatus } from '../../types/sdr';

interface VoiceClarityPanelProps {
  bypass: boolean;
  voiceEqEnabled: boolean;
  voiceEqPresenceDb: number;
  autoNotchEnabled: boolean;
  noiseBlankerEnabled: boolean;
  noiseBlankerThreshold: number;
  denoiseEngine: DenoiseEngine;
  denoiseStrength: number;
  denoiseMix: number;
  rnnoiseStatus: RnnoiseStatus;
  rnnoiseError: string | null;
  voiceActivity: number;
  onToggleBypass: () => void;
  onApplyVoicePreset: () => void;
  onToggleVoiceEq: (enabled: boolean) => void;
  onChangeVoicePresence: (db: number) => void;
  onToggleAutoNotch: (enabled: boolean) => void;
  onToggleNoiseBlanker: (enabled: boolean) => void;
  onChangeNoiseBlankerThreshold: (factor: number) => void;
  onChangeDenoiseEngine: (engine: DenoiseEngine) => void;
  onChangeDenoiseStrength: (strength: number) => void;
  onChangeDenoiseMix: (mix: number) => void;
  onResetNoiseProfile: () => void;
}

const DENOISE_ENGINES: readonly { id: DenoiseEngine; label: string; title: string }[] = [
  { id: 'off', label: 'Off', title: 'Disable spectral / AI noise reduction' },
  {
    id: 'mmse',
    label: 'MMSE-LSA',
    title: 'Classical Ephraim-Malah log-spectral denoiser (~5 ms latency)',
  },
  {
    id: 'rnnoise',
    label: 'RNNoise AI',
    title: 'Xiph 48 kHz neural GRU speech denoiser in WebAssembly (~10 ms latency)',
  },
];

export const VoiceClarityPanel: React.FC<VoiceClarityPanelProps> = ({
  bypass,
  voiceEqEnabled,
  voiceEqPresenceDb,
  autoNotchEnabled,
  noiseBlankerEnabled,
  noiseBlankerThreshold,
  denoiseEngine,
  denoiseStrength,
  denoiseMix,
  rnnoiseStatus,
  rnnoiseError,
  voiceActivity,
  onToggleBypass,
  onApplyVoicePreset,
  onToggleVoiceEq,
  onChangeVoicePresence,
  onToggleAutoNotch,
  onToggleNoiseBlanker,
  onChangeNoiseBlankerThreshold,
  onChangeDenoiseEngine,
  onChangeDenoiseStrength,
  onChangeDenoiseMix,
  onResetNoiseProfile,
}) => {
  const anyEnabled =
    voiceEqEnabled ||
    autoNotchEnabled ||
    noiseBlankerEnabled ||
    denoiseEngine !== 'off';

  const vadPct = Math.round(Math.max(0, Math.min(1, voiceActivity)) * 100);

  return (
    <section className="control-card">
      <div className="card-header">
        <h3>Voice Clarity &amp; NR</h3>
        <div className="header-actions">
          <button
            className="btn-tiny"
            onClick={onApplyVoicePreset}
            title="Enable recommended AM/SSB speech clarity settings (Voice EQ + Auto-Notch + MMSE-LSA)"
          >
            Voice Preset
          </button>
          <ToggleSwitch
            checked={bypass}
            disabled={!anyEnabled && !bypass}
            onChange={() => onToggleBypass()}
            onLabel="Raw"
            offLabel="Bypass"
            variant="warn"
            ariaLabel="A/B Bypass voice clarity processing"
            title="Instantly A/B compare processed audio vs raw unprocessed audio"
          />
        </div>
      </div>

      <div className={bypass ? 'clarity-stack clarity-bypassed' : 'clarity-stack'}>
        {/* 1. Noise Reduction Engine Selector: Off / MMSE-LSA / RNNoise AI */}
        <div className="field-label-row">
          <span>Noise Reduction Engine</span>
          {denoiseEngine === 'mmse' && (
            <button
              className="btn-tiny"
              onClick={onResetNoiseProfile}
              title="Re-estimate background noise floor from current audio"
            >
              Re-learn
            </button>
          )}
          {denoiseEngine === 'rnnoise' && (
            <span
              className={`badge ${
                rnnoiseStatus === 'ready'
                  ? 'badge-live'
                  : rnnoiseStatus === 'error'
                    ? 'badge-err'
                    : 'badge-scan'
              }`}
            >
              {rnnoiseStatus === 'loading'
                ? 'LOADING AI…'
                : rnnoiseStatus === 'ready'
                  ? 'WASM READY'
                  : rnnoiseStatus === 'error'
                    ? 'LOAD ERROR'
                    : 'AI'}
            </span>
          )}
        </div>

        <div className="nr-grid">
          {DENOISE_ENGINES.map((eng) => (
            <button
              key={eng.id}
              className={`mode-btn ${denoiseEngine === eng.id ? 'active' : ''}`}
              onClick={() => onChangeDenoiseEngine(eng.id)}
              title={eng.title}
            >
              {eng.label}
            </button>
          ))}
        </div>

        {denoiseEngine === 'rnnoise' && rnnoiseError && (
          <div className="error-strip">{rnnoiseError}</div>
        )}

        {denoiseEngine === 'rnnoise' && rnnoiseStatus === 'ready' && (
          <div className="meter-block">
            <div className="field-label-row">
              <span>AI Voice Activity (VAD)</span>
              <span className="mono">{vadPct}%</span>
            </div>
            <div className="vad-track">
              <div className="vad-fill" style={{ width: `${vadPct}%` }} />
            </div>
          </div>
        )}

        {denoiseEngine === 'mmse' && (
          <div className="slider-field">
            <div className="field-label-row">
              <span>MMSE-LSA Strength</span>
              <span className="mono">{Math.round(denoiseStrength * 100)}%</span>
            </div>
            <input
              type="range"
              min={0.1}
              max={1.0}
              step={0.05}
              value={denoiseStrength}
              onChange={(e) => onChangeDenoiseStrength(Number(e.target.value))}
            />
          </div>
        )}

        {denoiseEngine !== 'off' && (
          <div className="slider-field">
            <div className="field-label-row">
              <span>Wet / Dry Mix</span>
              <span className="mono">{Math.round(denoiseMix * 100)}% wet</span>
            </div>
            <input
              type="range"
              min={0.2}
              max={1.0}
              step={0.05}
              value={denoiseMix}
              onChange={(e) => onChangeDenoiseMix(Number(e.target.value))}
            />
          </div>
        )}

        <div className="divider" />

        {/* 2. Voice Clarity Bandpass + Presence EQ */}
        <div className="toggle-row">
          <label
            className="checkbox-label"
            title="4th-order 300–3000 Hz speech bandpass + consonant presence boost at 2.2 kHz"
          >
            <input
              type="checkbox"
              checked={voiceEqEnabled}
              onChange={(e) => onToggleVoiceEq(e.target.checked)}
            />
            <span>Voice EQ (300–3k Hz)</span>
          </label>
          <span className="mono">+{voiceEqPresenceDb.toFixed(1)} dB</span>
        </div>

        <div className={`slider-field ${!voiceEqEnabled ? 'disabled' : ''}`}>
          <div className="field-label-row">
            <span>Presence Boost (2.2 kHz)</span>
            <span className="mono">+{voiceEqPresenceDb.toFixed(1)} dB</span>
          </div>
          <input
            type="range"
            min={0}
            max={8}
            step={0.5}
            disabled={!voiceEqEnabled}
            value={voiceEqPresenceDb}
            onChange={(e) => onChangeVoicePresence(Number(e.target.value))}
          />
        </div>

        <div className="divider" />

        {/* 3. Adaptive Auto-Notch + Pre-FIR IQ Impulse Noise Blanker */}
        <div className="toggle-row">
          <label
            className="checkbox-label"
            title="NLMS adaptive notch filter that automatically cancels carrier whistles, heterodynes, and tonal hum"
          >
            <input
              type="checkbox"
              checked={autoNotchEnabled}
              onChange={(e) => onToggleAutoNotch(e.target.checked)}
            />
            <span>Auto-Notch (Whistles)</span>
          </label>
          <label
            className="checkbox-label"
            title="Pre-FIR complex IQ impulse blanker to suppress static crashes & ignition pops"
          >
            <input
              type="checkbox"
              checked={noiseBlankerEnabled}
              onChange={(e) => onToggleNoiseBlanker(e.target.checked)}
            />
            <span>Noise Blanker</span>
          </label>
        </div>

        {noiseBlankerEnabled && (
          <div className="slider-field">
            <div className="field-label-row">
              <span>NB Trigger Ratio (lower = stronger)</span>
              <span className="mono">{noiseBlankerThreshold}×</span>
            </div>
            <input
              type="range"
              min={4}
              max={24}
              step={1}
              value={noiseBlankerThreshold}
              onChange={(e) => onChangeNoiseBlankerThreshold(Number(e.target.value))}
            />
          </div>
        )}
      </div>
    </section>
  );
};
