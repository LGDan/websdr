import React from 'react';
import type { DirectSamplingMode } from '../../types/sdr';

interface GainPanelProps {
  gainsTenthsDb: readonly number[];
  gainTenthsDb: number;
  autoGain: boolean;
  ppmCorrection: number;
  dcRemoval: boolean;
  directSampling: DirectSamplingMode;
  biasTee: boolean;
  onChangeGain: (gainTenthsDb: number) => void;
  onToggleAutoGain: (enabled: boolean) => void;
  onChangePpm: (ppm: number) => void;
  onToggleDcRemoval: (enabled: boolean) => void;
  onChangeDirectSampling: (mode: DirectSamplingMode) => void;
  onToggleBiasTee: (enabled: boolean) => void;
}

export const GainPanel: React.FC<GainPanelProps> = ({
  gainsTenthsDb,
  gainTenthsDb,
  autoGain,
  ppmCorrection,
  dcRemoval,
  directSampling,
  biasTee,
  onChangeGain,
  onToggleAutoGain,
  onChangePpm,
  onToggleDcRemoval,
  onChangeDirectSampling,
  onToggleBiasTee,
}) => {
  // Find nearest discrete index in the R820T2 gain table
  let gainIndex = 0;
  let bestDiff = Infinity;
  for (let i = 0; i < gainsTenthsDb.length; i++) {
    const diff = Math.abs(gainsTenthsDb[i] - gainTenthsDb);
    if (diff < bestDiff) {
      bestDiff = diff;
      gainIndex = i;
    }
  }
  const activeGainDb = (gainsTenthsDb[gainIndex] ?? gainTenthsDb) / 10;

  return (
    <section className="control-card">
      <div className="card-header">
        <h3>RF Front-End (RTL-SDR V3)</h3>
      </div>

      <div className="toggle-row">
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={autoGain}
            onChange={(e) => onToggleAutoGain(e.target.checked)}
          />
          <span>Hardware AGC</span>
        </label>
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={dcRemoval}
            onChange={(e) => onToggleDcRemoval(e.target.checked)}
          />
          <span>DC Spike Removal</span>
        </label>
      </div>

      <div className={`slider-field ${autoGain ? 'disabled' : ''}`}>
        <div className="field-label-row">
          <span>R820T2 RF Gain</span>
          <span className="mono">{autoGain ? 'AUTO' : `${activeGainDb.toFixed(1)} dB`}</span>
        </div>
        <input
          type="range"
          min={0}
          max={Math.max(0, gainsTenthsDb.length - 1)}
          step={1}
          disabled={autoGain}
          value={gainIndex}
          onChange={(e) => {
            const idx = Number(e.target.value);
            const g = gainsTenthsDb[idx];
            if (g !== undefined) onChangeGain(g);
          }}
        />
      </div>

      <div className="two-col">
        <label className="stack-field">
          <span>Freq Correction (PPM)</span>
          <input
            type="number"
            min={-200}
            max={200}
            step={1}
            value={ppmCorrection}
            onChange={(e) => onChangePpm(Number(e.target.value) || 0)}
          />
        </label>

        <label className="stack-field">
          <span>Direct Sampling</span>
          <select
            value={directSampling}
            onChange={(e) => onChangeDirectSampling(Number(e.target.value) as DirectSamplingMode)}
          >
            <option value={0}>Off (Quadrature)</option>
            <option value={2}>Q-ADC (V3 HF)</option>
            <option value={1}>I-ADC</option>
          </select>
        </label>
      </div>

      <div className="toggle-row">
        <label
          className="checkbox-label"
          title="Injects 4.5V DC on antenna port via RTL-SDR Blog V3 GPIO 0. Only enable with a Bias-T LNA or DC block."
        >
          <input
            type="checkbox"
            checked={biasTee}
            onChange={(e) => onToggleBiasTee(e.target.checked)}
          />
          <span>4.5V Bias-T (GPIO 0)</span>
        </label>
      </div>
    </section>
  );
};
