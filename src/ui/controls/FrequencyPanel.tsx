import React, { useEffect, useState } from 'react';
import type { DemodulationMode, DemodulatorMetadata } from '../../types/sdr';

interface FrequencyPanelProps {
  centerFreqHz: number;
  vfoOffsetHz: number;
  mode: DemodulationMode;
  modes: DemodulatorMetadata[];
  activeModeMeta: DemodulatorMetadata;
  bandwidthHz: number;
  demodPlaying: boolean;
  volume: number;
  muted: boolean;
  onSetTunedFrequency: (freqHz: number) => void;
  onRecenter: () => void;
  onSelectMode: (mode: DemodulationMode) => void;
  onChangeBandwidth: (bwHz: number) => void;
  onToggleDemodPlay: () => void;
  onChangeVolume: (vol: number) => void;
  onToggleMute: () => void;
}

const BAND_PRESETS: readonly { label: string; freqHz: number; mode: DemodulationMode }[] = [
  { label: '95.8 FM', freqHz: 95_800_000, mode: 'WFM' },
  { label: 'Air 118.5', freqHz: 118_500_000, mode: 'AM' },
  { label: '2m 145.5', freqHz: 145_500_000, mode: 'NFM' },
  { label: 'LoRa 868.1', freqHz: 868_100_000, mode: 'NFM' },
  { label: 'Mesh 869.5', freqHz: 869_525_000, mode: 'NFM' },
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
  demodPlaying,
  volume,
  muted,
  onSetTunedFrequency,
  onRecenter,
  onSelectMode,
  onChangeBandwidth,
  onToggleDemodPlay,
  onChangeVolume,
  onToggleMute,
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
    <section className="control-card pinned-tuner">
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
        <button
          className="btn-tiny"
          onClick={onRecenter}
          disabled={vfoOffsetHz === 0}
          title="Recenter RF center frequency on current VFO"
        >
          Center
        </button>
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
            BW <strong className="mono">{formatBandwidth(bandwidthHz)}</strong>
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
          value={bandwidthHz}
          onChange={(e) => onChangeBandwidth(Number(e.target.value))}
        />
      </div>

      {/* Always-accessible inline Audio Play/Stop & Volume bar */}
      <div className="inline-audio-bar">
        <button
          className={`btn-tiny ${demodPlaying ? 'btn-stop' : 'btn-play'}`}
          onClick={onToggleDemodPlay}
          title={demodPlaying ? 'Stop audio demodulation' : 'Start audio demodulation'}
        >
          {demodPlaying ? '■' : '▶'}
        </button>
        <button
          className={`btn-tiny ${muted ? 'btn-warn' : ''}`}
          onClick={onToggleMute}
          disabled={!demodPlaying}
        >
          {muted ? 'Muted' : 'Vol'}
        </button>
        <input
          type="range"
          min={0}
          max={1}
          step={0.01}
          disabled={!demodPlaying}
          value={volume}
          onChange={(e) => onChangeVolume(Number(e.target.value))}
          aria-label="Audio volume"
        />
        <span className="mono vol-pct">
          {!demodPlaying ? 'OFF' : muted ? '0%' : `${Math.round(volume * 100)}%`}
        </span>
      </div>
    </section>
  );
};
