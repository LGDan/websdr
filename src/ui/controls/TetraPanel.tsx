import React from 'react';
import { ToggleSwitch } from './ToggleSwitch';
import type { TetraDecoderConfig, TetraLiveState } from '../../decoders/types';

interface TetraPanelProps {
  config: TetraDecoderConfig;
  state: TetraLiveState | null;
  tunedFreqHz: number;
  packetsDecoded: number;
  onUpdateConfig: (partial: Partial<TetraDecoderConfig>) => void;
  onTuneTetraFreq: (freqHz?: number) => void;
  onClearTetra: () => void;
  onRunLoopback: () => void;
}

const TETRA_BAND_PRESETS = [
  { label: '390.0 Emg', freqHz: 390_000_000 },
  { label: '420.0 Com', freqHz: 420_000_000 },
  { label: '440.6 UHF', freqHz: 440_650_000 },
] as const;

export const TetraPanel: React.FC<TetraPanelProps> = ({
  config,
  state,
  tunedFreqHz,
  packetsDecoded,
  onUpdateConfig,
  onTuneTetraFreq,
  onClearTetra,
  onRunLoopback,
}) => {
  const locked = Boolean(state?.locked);
  const encFlag = state?.airEncryption;
  const hasStats = Boolean(
    state &&
      (state.bschDecoded > 0 ||
        state.macDecoded > 0 ||
        state.seenEntities.length > 0 ||
        state.sdsMessages.length > 0),
  );

  return (
    <>
      <div className="card-header">
        <span className="device-meta">TETRA V+D (18 ksps π/4-DQPSK)</span>
        <div className="header-actions">
          {hasStats && (
            <button className="btn-tiny" onClick={onClearTetra} title="Reset TETRA session">
              Reset
            </button>
          )}
          <ToggleSwitch
            checked={config.enabled}
            onChange={(enabled) => onUpdateConfig({ enabled })}
            onLabel="Listening"
            offLabel="Off"
            ariaLabel="Enable TETRA decoder"
          />
        </div>
      </div>

      <button
        className="btn btn-primary"
        onClick={() => onTuneTetraFreq()}
        title="Center VFO with 25 kHz bandwidth and start TETRA demodulator"
      >
        Start TETRA at {(tunedFreqHz / 1_000_000).toFixed(4)} MHz
      </button>

      {/* Base Station Status Card */}
      <div className={`tetra-cell-box ${locked ? 'is-locked' : ''}`}>
        <div className="tetra-cell-head">
          <span className={`tetra-lock-badge ${locked ? 'locked' : ''}`}>
            {locked ? 'BSCH LOCK' : config.enabled ? 'SEARCHING' : 'STANDBY'}
          </span>
          {encFlag !== null && encFlag !== undefined ? (
            <span className={`tetra-enc-badge ${encFlag ? 'enc' : 'clear'}`}>
              {encFlag ? 'ENCRYPTED (AIE)' : 'CLEAR'}
            </span>
          ) : (
            <span className="tetra-enc-badge pending">AIE —</span>
          )}
        </div>

        {/* Fixed-height single-line telemetry strip (tabular-nums prevents jitter/wrapping) */}
        <div className="tetra-metrics-strip mono">
          <div className="tetra-metric">
            <span>SNR</span>
            <strong className={locked ? 'tetra-snr-val' : ''}>
              {locked && state ? `+${state.snrDb.toFixed(1)} dB` : '—'}
            </strong>
          </div>
          <div className="tetra-metric">
            <span>CFO</span>
            <strong>
              {locked && state
                ? `${state.cfoHz >= 0 ? '+' : ''}${state.cfoHz} Hz`
                : '—'}
            </strong>
          </div>
          <div className="tetra-metric">
            <span>TDMA</span>
            <strong>
              {locked && state
                ? `FN ${String(state.frameNum ?? 0).padStart(2, '0')} · MN ${String(state.multiframeNum ?? 0).padStart(2, '0')}`
                : '—'}
            </strong>
          </div>
        </div>

        {locked && state ? (
          <>
            <div className="tetra-net-title">
              {state.networkHint ?? `MCC ${state.mcc ?? '?'} / MNC ${state.mnc ?? '?'}`}
            </div>
            <div className="tetra-kv-grid mono">
              <div className="tetra-kv-row">
                <span>MCC / MNC</span>
                <strong>
                  {state.mcc ?? '?'} / {state.mnc ?? '?'}
                  {state.countryName ? ` (${state.countryName})` : ''}
                </strong>
              </div>
              <div className="tetra-kv-row">
                <span>Color / LA</span>
                <strong>
                  CC{state.colorCode ?? '?'} · LA {state.locationArea ?? '—'}
                </strong>
              </div>
              {state.mainCarrierFreqHz !== null && (
                <div className="tetra-kv-row">
                  <span>Main Carrier</span>
                  <strong>
                    <button
                      className="tetra-link-btn mono"
                      onClick={() => onTuneTetraFreq(state.mainCarrierFreqHz!)}
                      title="Tune to this cell's Main Control Carrier"
                    >
                      {(state.mainCarrierFreqHz / 1_000_000).toFixed(4)} MHz
                    </button>
                    {state.duplexSpacingMhz !== null ? ` (-${state.duplexSpacingMhz}M)` : ''}
                  </strong>
                </div>
              )}
              <div className="tetra-kv-row">
                <span>Decoded</span>
                <strong>
                  BSCH {state.bschDecoded} · MAC {state.macDecoded}
                </strong>
              </div>
            </div>
          </>
        ) : (
          <div className="pager-sync-idle">
            Tune onto a 25 kHz flat-topped TETRA carrier (380–470 MHz) to decode BSCH, SYSINFO,
            encryption status, 4-slot TDMA activity, neighbour cells, and clear SDS messages.
          </div>
        )}
      </div>

      {/* 4-Timeslot Live TDMA Activity Matrix (fixed 3-line height per card) */}
      {state && (
        <div className="tetra-slots-grid">
          {state.slots.map((slot) => (
            <div key={slot.timeslot} className={`tetra-slot-card usage-${slot.usage}`}>
              <div className="tetra-slot-top">
                <span className="mono tetra-ts-num">TS{slot.timeslot}</span>
                <span className={`tetra-slot-pill usage-${slot.usage}`}>
                  {slot.usage.toUpperCase()}
                </span>
              </div>
              <div className="tetra-slot-label">{slot.label}</div>
              <div className={`mono tetra-slot-ssi ${slot.ssi === null ? 'empty' : ''}`}>
                {slot.ssi !== null ? `SSI ${slot.ssi}` : '—'}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Neighbour Cells (clickable quick-tune) */}
      {state && state.neighbours.length > 0 && (
        <div className="tetra-section-box">
          <div className="field-label-row">
            <span>Neighbour Cells ({state.neighbours.length})</span>
          </div>
          <div className="preset-row">
            {state.neighbours.map((n) => (
              <button
                key={n.freqHz}
                className="btn-chip mono"
                onClick={() => onTuneTetraFreq(n.freqHz)}
                title={`Carrier #${n.carrier}${n.locationArea !== null ? ` · LA ${n.locationArea}` : ''}`}
              >
                {(n.freqHz / 1_000_000).toFixed(4)}
                {n.locationArea !== null ? ` · LA${n.locationArea}` : ''}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Active Radios / Talkgroups */}
      {state && state.seenEntities.length > 0 && (
        <div className="tetra-section-box">
          <div className="field-label-row">
            <span>Seen SSIs / Talkgroups ({state.seenEntities.length})</span>
            <span className="mono">{packetsDecoded} pkts</span>
          </div>
          <div className="tetra-entity-list mono">
            {state.seenEntities.slice(0, 10).map((e) => (
              <div key={e.ssi} className="tetra-entity-row">
                <span className="tetra-entity-id">
                  {e.kind} {e.ssi}
                </span>
                <span className="tetra-entity-act">{e.lastActivity}</span>
                <span className="tetra-entity-hits">×{e.hits}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Clear SDS Text / LIP GPS Messages */}
      {state && state.sdsMessages.length > 0 && (
        <div className="tetra-section-box">
          <div className="field-label-row">
            <span>Clear SDS / LIP GPS ({state.sdsMessages.length})</span>
          </div>
          <div className="pager-msg-list">
            {state.sdsMessages.map((m) => (
              <div key={m.id} className="pager-msg-item">
                <div className="pager-msg-head mono">
                  <span className="pager-msg-cap">
                    {m.srcSsi ?? '?'} → {m.dstSsi ?? '?'}
                  </span>
                  <span className="pager-msg-baud">{m.protocol}</span>
                </div>
                <div className="pager-msg-text">{m.text}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="field-label-row">
        <span>Common TETRA Bands (25 kHz grid)</span>
      </div>
      <div className="preset-row">
        {TETRA_BAND_PRESETS.map((p) => (
          <button
            key={p.label}
            className="btn-chip"
            onClick={() => onTuneTetraFreq(p.freqHz)}
            title={`Jump to ${(p.freqHz / 1_000_000).toFixed(4)} MHz and start TETRA decoding`}
          >
            {p.label}
          </button>
        ))}
      </div>

      <div className="toggle-row">
        <span className="device-meta">ETSI EN 300 392-2 · 4-Slot TDMA</span>
        <button
          className="btn-tiny"
          onClick={onRunLoopback}
          title="Synthesize TETRA BSCH + SYSINFO π/4-DQPSK IQ bursts and decode through the worker"
        >
          Test TETRA
        </button>
      </div>
    </>
  );
};
