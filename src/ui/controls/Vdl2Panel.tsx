import React from 'react';
import { ToggleSwitch } from './ToggleSwitch';
import { VDL2_REGION_PRESETS } from '../../decoders/vdl2/vdl2Dissector';
import type {
  Vdl2DecoderConfig,
  Vdl2LiveState,
  Vdl2RegionPresetId,
} from '../../decoders/types';

interface Vdl2PanelProps {
  config: Vdl2DecoderConfig;
  state: Vdl2LiveState | null;
  centerFreqHz: number;
  sampleRateHz: number;
  framesDecoded: number;
  onUpdateConfig: (partial: Partial<Vdl2DecoderConfig>) => void;
  onTuneVdl2Preset: (region: Exclude<Vdl2RegionPresetId, 'vfo'>) => void;
  onClearVdl2: () => void;
  onRunLoopback: () => void;
}

export const Vdl2Panel: React.FC<Vdl2PanelProps> = ({
  config,
  state,
  centerFreqHz,
  sampleRateHz,
  framesDecoded,
  onUpdateConfig,
  onTuneVdl2Preset,
  onClearVdl2,
  onRunLoopback,
}) => {
  const halfSpan = sampleRateHz * 0.45;
  const inSpanChannels = config.channelsHz.filter(
    (f) => Math.abs(f - centerFreqHz) <= halfSpan,
  );
  const hasStats = Boolean(state && (state.framesDecoded > 0 || state.stations.length > 0));

  return (
    <>
      <div className="card-header">
        <span className="device-meta">VDL Mode 2 (31.5 kbps D8PSK)</span>
        <div className="header-actions">
          {hasStats && (
            <button className="btn-tiny" onClick={onClearVdl2} title="Reset VDL2 session">
              Reset
            </button>
          )}
          <ToggleSwitch
            checked={config.enabled}
            onChange={(enabled) => onUpdateConfig({ enabled })}
            onLabel="Listening"
            offLabel="Off"
            ariaLabel="Enable VDL2 decoder"
          />
        </div>
      </div>

      <button
        className="btn btn-primary"
        onClick={() =>
          onTuneVdl2Preset(config.region === 'vfo' ? 'europe' : config.region)
        }
        title="Tune 1.024 MSPS span across regional VDL2 channels and start multi-channel D8PSK decoding"
      >
        Tune {config.region === 'vfo' ? 'Europe (5 ch)' : VDL2_REGION_PRESETS[config.region].label} &amp; Start
      </button>

      {/* Regional Channel Presets */}
      <div className="field-label-row">
        <span>Regional Multi-Channel Presets</span>
        <span className="mono">{inSpanChannels.length}/{config.channelsHz.length} in span</span>
      </div>
      <div className="preset-row">
        {(['europe', 'north_america', 'global'] as const).map((rId) => (
          <button
            key={rId}
            className={`btn-chip ${config.region === rId ? 'active' : ''}`}
            onClick={() => onTuneVdl2Preset(rId)}
          >
            {VDL2_REGION_PRESETS[rId].label}
          </button>
        ))}
        <button
          className={`btn-chip ${config.region === 'vfo' ? 'active' : ''}`}
          onClick={() =>
            onUpdateConfig({ enabled: true, region: 'vfo', channelsHz: [] })
          }
          title="Monitor only the single tuned VFO frequency"
        >
          VFO Only
        </button>
      </div>

      {/* Live Telemetry Summary Card */}
      <div className={`tetra-cell-box ${config.enabled && framesDecoded > 0 ? 'is-locked' : ''}`}>
        <div className="tetra-cell-head">
          <span className={`tetra-lock-badge ${config.enabled ? 'locked' : ''}`}>
            {config.enabled ? (framesDecoded > 0 ? 'AVLC ACTIVE' : 'MONITORING') : 'STANDBY'}
          </span>
          <span className="tetra-enc-badge clear mono">
            {framesDecoded} frames
          </span>
        </div>

        <div className="tetra-metrics-strip mono">
          <div className="tetra-metric">
            <span>ACARS</span>
            <strong className="tetra-snr-val">{state?.acarsFrames ?? 0}</strong>
          </div>
          <div className="tetra-metric">
            <span>ATN/CPDLC</span>
            <strong>{state?.cpdlcFrames ?? 0}</strong>
          </div>
          <div className="tetra-metric">
            <span>XID / RS</span>
            <strong>
              {state?.xidFrames ?? 0} · {state?.rsCorrectedBytes ?? 0}B
            </strong>
          </div>
        </div>

        {config.channelsHz.length > 0 && (
          <div className="vdl2-ch-chips mono">
            {config.channelsHz.map((f) => {
              const ok = Math.abs(f - centerFreqHz) <= halfSpan;
              return (
                <span key={f} className={`vdl2-ch-pill ${ok ? 'in-span' : 'out'}`}>
                  {(f / 1_000_000).toFixed(3)}
                </span>
              );
            })}
          </div>
        )}
      </div>

      {/* Active Aircraft & Ground Stations */}
      {state && state.stations.length > 0 ? (
        <div className="tetra-section-box">
          <div className="field-label-row">
            <span>Aircraft &amp; Ground Stations ({state.stations.length})</span>
          </div>
          <div className="tetra-entity-list mono">
            {state.stations.slice(0, 12).map((st) => (
              <div key={st.icaoHex} className="tetra-entity-row">
                <span className={`vdl2-kind-tag ${st.kind}`}>
                  {st.kind === 'ground' ? 'GND' : 'AIR'}
                </span>
                <span className="tetra-entity-id">
                  {st.icaoHex}
                  {st.label ? ` ${st.label}` : ''}
                </span>
                <span className="tetra-entity-act">{st.lastSummary}</span>
                <span className="tetra-entity-hits">×{st.framesCount}</span>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <p className="monitor-empty">
          VDL Mode 2 operates on <strong>136.725–136.975 MHz</strong> carrying ACARS, Ground
          Station XID beacons, and ATN/CPDLC air-traffic-control data. Click{' '}
          <strong>Tune Europe (5 ch)</strong> to monitor all 5 European channels simultaneously!
        </p>
      )}

      <div className="toggle-row">
        <span className="device-meta">ICAO Doc 9776 · RS(255,249) + AVLC</span>
        <button
          className="btn-tiny"
          onClick={onRunLoopback}
          title="Synthesize VDL2 D8PSK burst (EGLL Ground XID + BAW ACARS) and decode through worker"
        >
          Test VDL2
        </button>
      </div>
    </>
  );
};
