import React from 'react';

interface VoiceClarityPanelProps {
  bypass: boolean;
  voiceEqEnabled: boolean;
  voiceEqPresenceDb: number;
  autoNotchEnabled: boolean;
  noiseBlankerEnabled: boolean;
  noiseBlankerThreshold: number;
  denoiseEnabled: boolean;
  denoiseStrength: number;
  denoiseMix: number;
  onToggleBypass: () => void;
  onApplyVoicePreset: () => void;
  onToggleVoiceEq: (enabled: boolean) => void;
  onChangeVoicePresence: (db: number) => void;
  onToggleAutoNotch: (enabled: boolean) => void;
  onToggleNoiseBlanker: (enabled: boolean) => void;
  onChangeNoiseBlankerThreshold: (factor: number) => void;
  onToggleDenoise: (enabled: boolean) => void;
  onChangeDenoiseStrength: (strength: number) => void;
  onChangeDenoiseMix: (mix: number) => void;
  onResetNoiseProfile: () => void;
}

export const VoiceClarityPanel: React.FC<VoiceClarityPanelProps> = ({
  bypass,
  voiceEqEnabled,
  voiceEqPresenceDb,
  autoNotchEnabled,
  noiseBlankerEnabled,
  noiseBlankerThreshold,
  denoiseEnabled,
  denoiseStrength,
  denoiseMix,
  onToggleBypass,
  onApplyVoicePreset,
  onToggleVoiceEq,
  onChangeVoicePresence,
  onToggleAutoNotch,
  onToggleNoiseBlanker,
  onChangeNoiseBlankerThreshold,
  onToggleDenoise,
  onChangeDenoiseStrength,
  onChangeDenoiseMix,
  onResetNoiseProfile,
}) => {
  const anyEnabled =
    voiceEqEnabled || autoNotchEnabled || noiseBlankerEnabled || denoiseEnabled;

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
          <button
            className={`btn-tiny ${bypass ? 'btn-warn' : anyEnabled ? 'btn-play' : ''}`}
            disabled={!anyEnabled && !bypass}
            onClick={onToggleBypass}
            title="Instantly A/B compare processed audio vs raw unprocessed audio"
          >
            {bypass ? 'Bypassed (Raw)' : 'A/B Bypass'}
          </button>
        </div>
      </div>

      <div className={bypass ? 'clarity-bypassed' : ''}>
        {/* 1. Voice Clarity Bandpass + Presence EQ */}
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

        {/* 2. Adaptive Auto-Notch + Pre-FIR IQ Impulse Noise Blanker */}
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

        <div className="divider" />

        {/* 3. MMSE-LSA Spectral Denoiser + Phase-Aligned Wet/Dry Mix */}
        <div className="toggle-row">
          <label
            className="checkbox-label"
            title="Ephraim-Malah MMSE-LSA log-spectral noise reduction (smoother than Wiener on speech)"
          >
            <input
              type="checkbox"
              checked={denoiseEnabled}
              onChange={(e) => onToggleDenoise(e.target.checked)}
            />
            <span>MMSE-LSA Denoise</span>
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
            <span>NR Strength</span>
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

        <div className={`slider-field ${!denoiseEnabled ? 'disabled' : ''}`}>
          <div className="field-label-row">
            <span>Wet / Dry Mix</span>
            <span className="mono">{Math.round(denoiseMix * 100)}% wet</span>
          </div>
          <input
            type="range"
            min={0.2}
            max={1.0}
            step={0.05}
            disabled={!denoiseEnabled}
            value={denoiseMix}
            onChange={(e) => onChangeDenoiseMix(Number(e.target.value))}
          />
        </div>
      </div>
    </section>
  );
};
