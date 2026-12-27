import React from 'react';
import { ToggleSwitch } from './ToggleSwitch';
import { TPMS_REGIONAL_FREQS } from '../../decoders/tpms/tpmsDissector';
import type { TpmsDecoderConfig, TpmsLiveState } from '../../decoders/types';

interface TpmsPanelProps {
  config: TpmsDecoderConfig;
  state: TpmsLiveState | null;
  tunedFreqHz: number;
  packetsDecoded: number;
  onUpdateConfig: (partial: Partial<TpmsDecoderConfig>) => void;
  onTuneTpmsFreq: (freqHz?: number) => void;
  onClearTpms: () => void;
  onRunLoopback: () => void;
}

export const TpmsPanel: React.FC<TpmsPanelProps> = ({
  config,
  state,
  tunedFreqHz,
  packetsDecoded,
  onUpdateConfig,
  onTuneTpmsFreq,
  onClearTpms,
  onRunLoopback,
}) => {
  const hasData = Boolean(
    state && (state.burstsSeen > 0 || state.packetsDecoded > 0 || state.sensors.length > 0),
  );

  return (
    <>
      <div className="card-header">
        <span className="device-meta">TPMS Tire Sensors (FSK + OOK)</span>
        <div className="header-actions">
          {hasData && (
            <button className="btn-tiny" onClick={onClearTpms} title="Clear TPMS sensors">
              Reset
            </button>
          )}
          <ToggleSwitch
            checked={config.enabled}
            onChange={(enabled) => onUpdateConfig({ enabled })}
            onLabel="Listening"
            offLabel="Off"
            ariaLabel="Enable TPMS decoder"
          />
        </div>
      </div>

      <button
        className="btn btn-primary"
        onClick={() => onTuneTpmsFreq()}
        title="Tune 140 kHz wideband TPMS tap and enable FSK + OOK Manchester tire sensor decoding"
      >
        {config.enabled
          ? `Monitoring ${(tunedFreqHz / 1_000_000).toFixed(2)} MHz`
          : `Start TPMS at ${(tunedFreqHz / 1_000_000).toFixed(2)} MHz`}
      </button>

      {/* Regional TPMS Bands + Pressure Unit Toggle */}
      <div className="preset-row">
        {TPMS_REGIONAL_FREQS.map((f) => (
          <button
            key={f.label}
            className={`btn-chip ${Math.abs(tunedFreqHz - f.freqHz) < 50_000 ? 'active' : ''}`}
            onClick={() => onTuneTpmsFreq(f.freqHz)}
          >
            {f.label}
          </button>
        ))}
        <button
          className={`btn-chip ${config.unit === 'psi' ? 'active' : ''}`}
          onClick={() => onUpdateConfig({ unit: config.unit === 'psi' ? 'bar' : 'psi' })}
          title="Toggle pressure display between PSI and bar"
        >
          Unit: {config.unit.toUpperCase()}
        </button>
      </div>

      {/* Live TPMS Telemetry Card */}
      <div className={`tetra-cell-box ${config.enabled && (state?.sensors.length ?? 0) > 0 ? 'is-locked' : ''}`}>
        <div className="tetra-cell-head">
          <span className={`tetra-lock-badge ${config.enabled ? 'locked' : ''}`}>
            {config.enabled
              ? (state?.sensors.length ?? 0) > 0
                ? 'SENSORS ACTIVE'
                : 'MONITORING'
              : 'STANDBY'}
          </span>
          <span className="tetra-enc-badge clear mono">
            {state?.sensors.length ?? 0} sensors
          </span>
        </div>

        <div className="tetra-metrics-strip mono">
          <div className="tetra-metric">
            <span>DECODED</span>
            <strong className="tetra-snr-val">{state?.packetsDecoded ?? packetsDecoded}</strong>
          </div>
          <div className="tetra-metric">
            <span>RF BURSTS</span>
            <strong>{state?.burstsSeen ?? 0}</strong>
          </div>
          <div className="tetra-metric">
            <span>SPAN BW</span>
            <strong>140 kHz</strong>
          </div>
        </div>
      </div>

      {/* Detected Tire Sensors */}
      {state && state.sensors.length > 0 ? (
        <div className="tetra-section-box">
          <div className="field-label-row">
            <span>Tire Sensors ({state.sensors.length})</span>
            <span className="device-meta">{config.unit.toUpperCase()} · °C</span>
          </div>
          <div className="tetra-entity-list mono">
            {state.sensors.slice(0, 14).map((s) => {
              const pStr =
                s.pressurePsi !== null && s.pressureKpa !== null
                  ? config.unit === 'psi'
                    ? `${s.pressurePsi.toFixed(1)} PSI`
                    : `${(s.pressureKpa / 100).toFixed(2)} bar`
                  : '—';
              const tStr = s.tempC !== null ? `${s.tempC}°C` : '—';
              const flags = [
                s.fastLeak ? 'LEAK!' : '',
                s.batteryLow ? 'LOW BAT' : '',
              ]
                .filter(Boolean)
                .join(' ');
              return (
                <div key={s.sensorId} className="tetra-entity-row">
                  <span className={`vdl2-kind-tag ${s.modulation === 'FSK' ? 'air' : 'ground'}`}>
                    {s.modulation}
                  </span>
                  <span className="tetra-entity-id">{s.sensorId}</span>
                  <span className="tetra-entity-act">
                    {pStr} · {tStr} · {s.protocol}
                    {flags ? ` · ${flags}` : ''}
                  </span>
                  <span className="tetra-entity-hits">×{s.hits}</span>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <p className="monitor-empty">
          Passing vehicles transmit short <strong>433.92 MHz</strong> (EU/UK) or{' '}
          <strong>315 MHz</strong> (US/JP) FSK/OOK Manchester bursts every ~60 s. Decodes{' '}
          <strong>Schrader</strong>, <strong>Toyota/Pacific</strong>,{' '}
          <strong>Ford/Continental</strong>, and <strong>Renault/Nissan</strong> sensors.
        </p>
      )}

      <div className="toggle-row">
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={config.includeUnknown}
            onChange={(e) => onUpdateConfig({ includeUnknown: e.target.checked })}
          />
          <span>Log unknown bursts</span>
        </label>
        <button
          className="btn-tiny"
          onClick={onRunLoopback}
          title="Synthesize Schrader FSK, Toyota/Pacific, Ford/Continental, and Schrader OOK tire bursts and decode through worker"
        >
          Test TPMS
        </button>
      </div>
    </>
  );
};
