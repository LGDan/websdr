import React from 'react';
import { ToggleSwitch } from './ToggleSwitch';
import { APRS_REGIONAL_FREQS } from '../../decoders/aprs/aprsDissector';
import type { AprsDecoderConfig, AprsLiveState } from '../../decoders/types';

interface AprsPanelProps {
  config: AprsDecoderConfig;
  state: AprsLiveState | null;
  tunedFreqHz: number;
  packetsDecoded: number;
  onUpdateConfig: (partial: Partial<AprsDecoderConfig>) => void;
  onTuneAprsFreq: (freqHz?: number) => void;
  onClearAprs: () => void;
  onRunLoopback: () => void;
}

export const AprsPanel: React.FC<AprsPanelProps> = ({
  config,
  state,
  tunedFreqHz,
  packetsDecoded,
  onUpdateConfig,
  onTuneAprsFreq,
  onClearAprs,
  onRunLoopback,
}) => {
  const hasData = Boolean(
    state && (state.packetsDecoded > 0 || state.stations.length > 0 || state.recentMessages.length > 0),
  );

  return (
    <>
      <div className="card-header">
        <span className="device-meta">APRS / AX.25 (1200 bps Bell 202 AFSK)</span>
        <div className="header-actions">
          {hasData && (
            <button className="btn-tiny" onClick={onClearAprs} title="Clear APRS session">
              Reset
            </button>
          )}
          <ToggleSwitch
            checked={config.enabled}
            onChange={(enabled) => onUpdateConfig({ enabled })}
            onLabel="Listening"
            offLabel="Off"
            ariaLabel="Enable APRS decoder"
          />
        </div>
      </div>

      <button
        className="btn btn-primary"
        onClick={() => onTuneAprsFreq()}
        title="Set 12.5 kHz NFM on current VFO and enable Bell 202 1200 bps APRS decoding"
      >
        {config.enabled
          ? `Monitoring ${(tunedFreqHz / 1_000_000).toFixed(3)} MHz`
          : `Start APRS at ${(tunedFreqHz / 1_000_000).toFixed(3)} MHz`}
      </button>

      {/* Regional APRS Channel Presets */}
      <div className="preset-row">
        {APRS_REGIONAL_FREQS.map((f) => (
          <button
            key={f.label}
            className={`btn-chip ${Math.abs(tunedFreqHz - f.freqHz) < 5_000 ? 'active' : ''}`}
            onClick={() => onTuneAprsFreq(f.freqHz)}
            title={`Tune to ${(f.freqHz / 1_000_000).toFixed(3)} MHz NFM`}
          >
            {f.label}
          </button>
        ))}
      </div>

      {/* Live APRS Summary Card */}
      <div className={`tetra-cell-box ${config.enabled && packetsDecoded > 0 ? 'is-locked' : ''}`}>
        <div className="tetra-cell-head">
          <span className={`tetra-lock-badge ${config.enabled ? 'locked' : ''}`}>
            {config.enabled ? (packetsDecoded > 0 ? 'AX.25 ACTIVE' : 'MONITORING') : 'STANDBY'}
          </span>
          <span className="tetra-enc-badge clear mono">
            {state?.packetsDecoded ?? packetsDecoded} pkts
          </span>
        </div>

        <div className="tetra-metrics-strip mono">
          <div className="tetra-metric">
            <span>POSITIONS</span>
            <strong className="tetra-snr-val">{state?.positionCount ?? 0}</strong>
          </div>
          <div className="tetra-metric">
            <span>WEATHER</span>
            <strong>{state?.weatherCount ?? 0}</strong>
          </div>
          <div className="tetra-metric">
            <span>MESSAGES</span>
            <strong>{state?.messageCount ?? 0}</strong>
          </div>
        </div>
      </div>

      {/* Recent APRS Text Messages */}
      {state && state.recentMessages.length > 0 && (
        <div className="tetra-section-box">
          <div className="field-label-row">
            <span>APRS Messages ({state.recentMessages.length})</span>
          </div>
          <div className="tetra-entity-list mono">
            {state.recentMessages.slice(0, 6).map((m) => (
              <div key={m.id} className="tetra-entity-row">
                <span className="tetra-entity-id">
                  {m.from} → {m.to}
                </span>
                <span className="tetra-entity-act">{m.text}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Heard APRS Stations */}
      {state && state.stations.length > 0 ? (
        <div className="tetra-section-box">
          <div className="field-label-row">
            <span>Heard Stations ({state.stations.length})</span>
          </div>
          <div className="tetra-entity-list mono">
            {state.stations.slice(0, 14).map((st) => (
              <div key={st.callsign} className="tetra-entity-row">
                <span className={`vdl2-kind-tag ${st.kind === 'weather' ? 'ground' : 'air'}`}>
                  {st.kind === 'weather' ? 'WX' : st.kind === 'message' ? 'MSG' : 'POS'}
                </span>
                <span className="tetra-entity-id">{st.callsign}</span>
                <span className="tetra-entity-act">
                  {st.weatherSummary ??
                    (st.lat !== null && st.lon !== null
                      ? `${st.symbolName} · ${st.lat.toFixed(3)}, ${st.lon.toFixed(3)}`
                      : st.lastSummary)}
                </span>
                <span className="tetra-entity-hits">×{st.packetsCount}</span>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <p className="monitor-empty">
          Tune to your regional APRS frequency (<strong>144.800 MHz</strong> EU/UK,{' '}
          <strong>144.390 MHz</strong> US/NA, or <strong>145.825 MHz</strong> ISS) to decode
          positions, Mic-E mobiles, weather stations, and messages using triple-twist Bell 202 AFSK
          slicing.
        </p>
      )}

      <div className="toggle-row">
        <span className="device-meta">Bell 202 AFSK · NRZI + AX.25 CRC-16</span>
        <button
          className="btn-tiny"
          onClick={onRunLoopback}
          title="Synthesize Bell 202 AFSK APRS position, weather, and message packets and decode through worker"
        >
          Test APRS
        </button>
      </div>
    </>
  );
};
