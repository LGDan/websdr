import React, { useEffect, useState } from 'react';
import type { DemodulationMode, DemodulatorMetadata } from '../../types/sdr';

interface FrequencyPanelProps {
  centerFreqHz: number;
  vfoOffsetHz: number;
  mode: DemodulationMode;
  modes: DemodulatorMetadata[];
  activeModeMeta: DemodulatorMetadata;
  bandwidthHz: number;
  onSetTunedFrequency: (freqHz: number) => void;
  onRecenter: () => void;
  onSelectMode: (mode: DemodulationMode) => void;
  onChangeBandwidth: (bwHz: number) => void;
}

const BAND_PRESETS: readonly { label: string; freqHz: number; mode: DemodulationMode }[] = [
  { label: 'FM 100.1', freqHz: 100_100_000, mode: 'WFM' },
  { label: 'Air 121.5', freqHz: 121_500_000, mode: 'AM' },
  { label: '2m 146.52', freqHz: 146_520_000, mode: 'NFM' },
  { label: 'WX 162.55', freqHz: 162_550_000, mode: 'NFM' },
  { label: 'ISM 433.92', freqHz: 433_920_000, mode: 'NFM' },
  { label: 'HF 14.10', freqHz: 14_100_000, mode: 'USB' },
];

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
  bandwidthHz,
  onSetTunedFrequency,
  onRecenter,
  onSelectMode,
  onChangeBandwidth,
}) => {
  const tunedFreqHz = centerFreqHz + vfoOffsetHz;
  const [inputVal, setInputVal] = useState(() => formatMhzInput(tunedFreqHz));
  const [editing, setEditing] = useState(false);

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
    <section className="control-card">
      <div className="card-header">
        <h3>Frequency &amp; Modulation</h3>
        <button
          className="btn-tiny"
          onClick={onRecenter}
          disabled={vfoOffsetHz === 0}
          title="Move RF center frequency to current VFO frequency"
        >
          Recenter
        </button>
      </div>

      <div className="freq-readout-row">
        <input
          className="freq-input"
          type="text"
          value={inputVal}
          onFocus={() => setEditing(true)}
          onChange={(e) => setInputVal(e.target.value)}
          onBlur={commitFrequencyInput}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              commitFrequencyInput();
              (e.target as HTMLInputElement).blur();
            } else if (e.key === 'Escape') {
              setEditing(false);
              setInputVal(formatMhzInput(tunedFreqHz));
            }
          }}
          aria-label="Tuned frequency in MHz"
        />
        <span className="freq-unit">MHz</span>
      </div>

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

      <div className="kv-row">
        <span>RF Center</span>
        <span className="mono">{(centerFreqHz / 1_000_000).toFixed(4)} MHz</span>
      </div>
      <div className="kv-row">
        <span>VFO Offset</span>
        <span className="mono">
          {vfoOffsetHz >= 0 ? '+' : ''}
          {(vfoOffsetHz / 1_000).toFixed(2)} kHz
        </span>
      </div>

      <div className="preset-row">
        {BAND_PRESETS.map((p) => (
          <button
            key={p.label}
            className="btn-chip"
            onClick={() => {
              onSelectMode(p.mode);
              onSetTunedFrequency(p.freqHz);
            }}
          >
            {p.label}
          </button>
        ))}
      </div>

      <div className="divider" />

      <div className="field-label-row">
        <span>Demodulator Mode</span>
        {!activeModeMeta.implemented && (
          <span className="badge badge-skeleton" title={activeModeMeta.description}>
            SKELETON
          </span>
        )}
      </div>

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
          <span>Filter Bandwidth</span>
          <span className="mono">{formatBandwidth(bandwidthHz)}</span>
        </div>
        <input
          type="range"
          min={activeModeMeta.minBandwidthHz}
          max={activeModeMeta.maxBandwidthHz}
          step={activeModeMeta.maxBandwidthHz > 50_000 ? 1_000 : 100}
          value={bandwidthHz}
          onChange={(e) => onChangeBandwidth(Number(e.target.value))}
        />
      </div>
    </section>
  );
};
