import React, { useEffect, useMemo, useState } from 'react';
import { findBandsAtFrequency } from '../../data/bandPlan';
import type { QuickBandPreset, RegionId } from '../../data/regionProfiles';
import type { DemodulationMode, DemodulatorMetadata } from '../../types/sdr';

interface MobileFrequencyModalProps {
  open: boolean;
  centerFreqHz: number;
  vfoOffsetHz: number;
  mode: DemodulationMode;
  modes: readonly DemodulatorMetadata[];
  quickBands: readonly QuickBandPreset[];
  regionId: RegionId;
  bandwidthHz: number;
  activeModeMeta: DemodulatorMetadata;
  isCurrentFavourited: boolean;
  onClose: () => void;
  onSetTunedFrequency: (freqHz: number) => void;
  onRecenter: () => void;
  onQuickBookmark: () => void;
  onSelectMode: (mode: DemodulationMode) => void;
  onChangeBandwidth: (bwHz: number) => void;
}

function getFineStepHz(mode: DemodulationMode): { hz: number; label: string } {
  if (mode === 'WFM') return { hz: 100_000, label: '100k' };
  if (mode === 'NFM') return { hz: 12_500, label: '12.5k' };
  if (mode === 'AM') return { hz: 5_000, label: '5k' };
  return { hz: 1_000, label: '1k' };
}

function formatBandwidth(hz: number): string {
  if (hz >= 1000) return `${(hz / 1000).toFixed(1).replace(/\.0$/, '')} kHz`;
  return `${Math.round(hz)} Hz`;
}

export const MobileFrequencyModal: React.FC<MobileFrequencyModalProps> = ({
  open,
  centerFreqHz,
  vfoOffsetHz,
  mode,
  modes,
  quickBands,
  regionId,
  bandwidthHz,
  activeModeMeta,
  isCurrentFavourited,
  onClose,
  onSetTunedFrequency,
  onRecenter,
  onQuickBookmark,
  onSelectMode,
  onChangeBandwidth,
}) => {
  const tunedFreqHz = centerFreqHz + vfoOffsetHz;
  const [unit, setUnit] = useState<'MHz' | 'kHz'>('MHz');
  const [draft, setDraft] = useState<string>('');
  const [dirty, setDirty] = useState<boolean>(false);

  useEffect(() => {
    if (open) {
      setDirty(false);
      setDraft('');
    }
  }, [open]);

  const parsedHz = useMemo(() => {
    if (!dirty || draft.length === 0) return tunedFreqHz;
    const val = Number(draft);
    if (!Number.isFinite(val) || val <= 0) return null;
    const hz = unit === 'MHz' ? Math.round(val * 1_000_000) : Math.round(val * 1_000);
    if (hz < 100_000 || hz > 1_760_000_000) return null;
    return hz;
  }, [dirty, draft, unit, tunedFreqHz]);

  const previewFreqHz = parsedHz ?? tunedFreqHz;

  const bandMatch = useMemo(() => {
    const matches = findBandsAtFrequency(previewFreqHz, regionId);
    return matches.length > 0 ? matches[0] : null;
  }, [previewFreqHz, regionId]);

  if (!open) return null;

  const fineStep = getFineStepHz(mode);

  const handleDigit = (ch: string) => {
    setDirty(true);
    setDraft((prev) => {
      const base = dirty ? prev : '';
      if (ch === '.') {
        if (base.includes('.')) return base;
        return base.length === 0 ? '0.' : `${base}.`;
      }
      if (base.length >= 11) return base;
      return `${base}${ch}`;
    });
  };

  const handleBackspace = () => {
    if (!dirty) {
      const initial =
        unit === 'MHz'
          ? (tunedFreqHz / 1_000_000).toFixed(4).replace(/0+$/, '').replace(/\.$/, '')
          : String(Math.round(tunedFreqHz / 1_000));
      setDirty(true);
      setDraft(initial.slice(0, -1));
      return;
    }
    setDraft((prev) => prev.slice(0, -1));
  };

  const handleClear = () => {
    setDirty(true);
    setDraft('');
  };

  const handleCommit = () => {
    if (parsedHz !== null) {
      onSetTunedFrequency(parsedHz);
    }
    setDirty(false);
    setDraft('');
    onClose();
  };

  const handleStep = (deltaHz: number) => {
    const next = Math.max(100_000, Math.min(1_760_000_000, previewFreqHz + deltaHz));
    onSetTunedFrequency(next);
    setDirty(false);
    setDraft('');
  };

  const displayText = dirty
    ? draft || '0'
    : unit === 'MHz'
      ? (tunedFreqHz / 1_000_000).toFixed(4)
      : (tunedFreqHz / 1_000).toFixed(1);

  return (
    <div className="m-modal-backdrop" role="dialog" aria-modal="true" aria-label="Direct frequency entry">
      <div className="m-freq-modal">
        <div className="m-sheet-grabber-row">
          <span className="m-sheet-grabber" />
        </div>

        <div className="m-modal-header">
          <h2>Direct Frequency</h2>
          <button type="button" className="m-pill-done-btn" onClick={onClose}>
            Done
          </button>
        </div>

        {/* Digital Frequency Display Card */}
        <div className="m-freq-display-card">
          <div className="m-freq-display-top">
            <span className="m-freq-band-tag">
              {bandMatch ? bandMatch.label : 'RF Spectrum'}
            </span>
            <span className="m-freq-vfo-tag mono">
              VFO {vfoOffsetHz >= 0 ? '+' : ''}
              {(vfoOffsetHz / 1000).toFixed(1)} kHz
            </span>
          </div>

          <div className="m-freq-digits-row">
            <span className={`m-freq-big-digits mono ${dirty ? 'editing' : ''}`}>
              {displayText}
            </span>
            <span className="m-freq-big-unit">{unit}</span>
          </div>

          <div className="m-freq-card-utils">
            <button type="button" className="m-util-chip" onClick={onRecenter}>
              Center RF
            </button>
            <button
              type="button"
              className={`m-util-chip ${isCurrentFavourited ? 'saved' : ''}`}
              onClick={onQuickBookmark}
            >
              {isCurrentFavourited ? '★ Saved' : '☆ Save Fav'}
            </button>
            <button
              type="button"
              className="m-util-chip accent"
              onClick={() => {
                setUnit((u) => (u === 'MHz' ? 'kHz' : 'MHz'));
                setDirty(false);
                setDraft('');
              }}
            >
              {unit === 'MHz' ? 'Unit: MHz' : 'Unit: kHz'}
            </button>
          </div>
        </div>

        {/* Modulation Mode Segmented Control */}
        <div className="m-mode-segment" role="radiogroup" aria-label="Demodulation mode">
          {modes.map((m) => (
            <button
              key={m.id}
              type="button"
              role="radio"
              aria-checked={mode === m.id}
              className={`m-mode-seg-btn ${mode === m.id ? 'active' : ''}`}
              onClick={() => onSelectMode(m.id)}
            >
              {m.label}
            </button>
          ))}
        </div>

        {/* Compact Bandwidth Slider */}
        <div className="m-freq-bw-row">
          <span className="m-freq-bw-lbl">Bandwidth</span>
          <input
            type="range"
            className="m-chunky-slider"
            min={activeModeMeta.minBandwidthHz}
            max={activeModeMeta.maxBandwidthHz}
            step={activeModeMeta.maxBandwidthHz > 50_000 ? 1000 : 200}
            value={bandwidthHz}
            onChange={(e) => onChangeBandwidth(Number(e.target.value))}
            aria-label="Filter bandwidth"
          />
          <span className="m-freq-bw-val mono">{formatBandwidth(bandwidthHz)}</span>
        </div>

        {/* Adaptive Channel Step Bar */}
        <div className="m-step-row mono">
          <button type="button" onClick={() => handleStep(-1_000_000)}>-1M</button>
          <button type="button" onClick={() => handleStep(-100_000)}>-100k</button>
          <button type="button" onClick={() => handleStep(-fineStep.hz)}>-{fineStep.label}</button>
          <button type="button" onClick={() => handleStep(fineStep.hz)}>+{fineStep.label}</button>
          <button type="button" onClick={() => handleStep(100_000)}>+100k</button>
          <button type="button" onClick={() => handleStep(1_000_000)}>+1M</button>
        </div>

        {/* Quick Bands Horizontal Rail */}
        <div className="m-quick-bands-rail" aria-label="Quick bands">
          {quickBands.map((b) => {
            const isNear = Math.abs(tunedFreqHz - b.freqHz) < 150_000;
            return (
              <button
                key={`${b.label}-${b.freqHz}`}
                type="button"
                className={`m-quick-band-pill ${isNear ? 'active' : ''}`}
                onClick={() => {
                  onSelectMode(b.mode);
                  onSetTunedFrequency(b.freqHz);
                  setDirty(false);
                  setDraft('');
                }}
              >
                {b.label}
              </button>
            );
          })}
        </div>

        {/* Custom 4x3 RF Numeric Keypad */}
        <div className="m-keypad-grid" role="group" aria-label="Frequency keypad">
          {['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0'].map((key) => (
            <button
              key={key}
              type="button"
              className={`m-keypad-key ${key === '.' ? 'secondary' : ''}`}
              onClick={() => handleDigit(key)}
            >
              {key}
            </button>
          ))}
          <button
            type="button"
            className="m-keypad-key secondary"
            onClick={handleBackspace}
            onDoubleClick={handleClear}
            aria-label="Backspace"
          >
            ⌫
          </button>
        </div>

        {/* Primary Tune CTA */}
        <button
          type="button"
          className="m-keypad-tune-cta"
          disabled={dirty && parsedHz === null}
          onClick={handleCommit}
        >
          {dirty && parsedHz === null
            ? 'Enter valid frequency (0.1 – 1760 MHz)'
            : `Tune to ${(previewFreqHz / 1_000_000).toFixed(4)} MHz`}
        </button>
      </div>
    </div>
  );
};
