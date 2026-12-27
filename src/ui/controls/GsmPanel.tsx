import React, { useState } from 'react';
import type { RegionProfile } from '../../data/regionProfiles';
import { gsmArfcnToFreqHz } from '../../decoders/gsm/gsmDissector';
import type { GsmDecoderConfig, GsmLiveState } from '../../decoders/types';
import { ToggleSwitch } from './ToggleSwitch';

interface GsmPanelProps {
  regionProfile: RegionProfile;
  config: GsmDecoderConfig;
  state: GsmLiveState | null;
  tunedFreqHz: number;
  currentPpm: number;
  packetsDecoded: number;
  onUpdateConfig: (partial: Partial<GsmDecoderConfig>) => void;
  onTuneGsmFreq: (freqHz?: number) => void;
  onJumpToFreq: (freqHz: number) => void;
  onApplyPpm: (ppm: number) => void;
  onClearGsm: () => void;
  onRunLoopback: () => void;
}

export const GsmPanel: React.FC<GsmPanelProps> = ({
  regionProfile,
  config,
  state,
  tunedFreqHz,
  currentPpm,
  packetsDecoded,
  onUpdateConfig,
  onTuneGsmFreq,
  onJumpToFreq,
  onApplyPpm,
  onClearGsm,
  onRunLoopback,
}) => {
  const [copiedId, setCopiedId] = useState(false);
  const fcchLocked = Boolean(state?.fcchLocked);
  const schLocked = Boolean(state?.schLocked);
  const locked = fcchLocked || schLocked;
  const ppmError = state?.ppmError ?? null;
  const suggestedPpm =
    ppmError !== null ? Math.max(-100, Math.min(100, Math.round(currentPpm - ppmError))) : null;
  const hasTowerIds =
    state?.mcc !== null &&
    state?.mcc !== undefined &&
    state?.mnc !== null &&
    state?.mnc !== undefined &&
    state?.lac !== null &&
    state?.lac !== undefined &&
    state?.cellId !== null &&
    state?.cellId !== undefined;

  const handleCopyTowerIds = () => {
    if (!hasTowerIds || !state) return;
    const text = `MCC ${state.mcc} MNC ${String(state.mnc).padStart(2, '0')} LAC ${state.lac} CID ${state.cellId}`;
    void navigator.clipboard?.writeText(text);
    setCopiedId(true);
    window.setTimeout(() => setCopiedId(false), 1800);
  };

  return (
    <>
      <div className="card-header">
        <span className="device-meta">2G GSM-900 BCCH &amp; PPM Calibrator</span>
        <div className="header-actions">
          {(locked || packetsDecoded > 0) && (
            <button className="btn-tiny" onClick={onClearGsm} title="Clear GSM cell session">
              Clear
            </button>
          )}
          <ToggleSwitch
            checked={config.enabled}
            onChange={(enabled) => onUpdateConfig({ enabled })}
            onLabel="Scanning"
            offLabel="Off"
            ariaLabel="Enable 2G GSM decoder"
          />
        </div>
      </div>

      <button
        className="btn btn-primary"
        onClick={() => onTuneGsmFreq()}
        title="Enable 2G GSM-900 BCCH decoder on the current VFO frequency (click a 200 kHz GSM beacon peak on the waterfall)"
      >
        {config.enabled
          ? `Decoding ${(tunedFreqHz / 1_000_000).toFixed(3)} MHz`
          : `Start GSM at ${(tunedFreqHz / 1_000_000).toFixed(3)} MHz`}
      </button>

      {regionProfile.gsm.note && (
        <div className="monitor-empty">{regionProfile.gsm.note}</div>
      )}

      <div className="field-label-row">
        <span>{regionProfile.name} Presets</span>
      </div>
      <div className="preset-row">
        {regionProfile.gsm.presets.map((p) => (
          <button
            key={p.label}
            className="btn-chip"
            onClick={() => onTuneGsmFreq(p.freqHz)}
            title={p.hint}
          >
            {p.label}
          </button>
        ))}
      </div>

      {/* Live Cell & Frequency Lock Card */}
      <div className={`tetra-cell-box ${locked ? 'is-locked' : ''}`}>
        <div className="tetra-cell-head">
          <span className={`tetra-lock-badge ${locked ? 'locked' : ''}`}>
            {schLocked
              ? 'SCH LOCK'
              : fcchLocked
                ? 'FCCH TONE'
                : config.enabled
                  ? 'SEARCHING'
                  : 'STANDBY'}
          </span>
          <span className="tetra-enc-badge clear mono">
            {state?.arfcn !== null && state?.arfcn !== undefined
              ? `ARFCN ${state.arfcn}${state.band ? ` · ${state.band}` : ''}`
              : '200 kHz GMSK'}
          </span>
        </div>

        <div className="tetra-metrics-strip mono">
          <div className="tetra-metric">
            <span>SNR</span>
            <strong className="tetra-snr-val">
              {locked ? `+${(state?.snrDb ?? 0).toFixed(1)} dB` : '—'}
            </strong>
          </div>
          <div className="tetra-metric">
            <span>CFO</span>
            <strong>
              {locked
                ? `${(state?.cfoHz ?? 0) >= 0 ? '+' : ''}${state?.cfoHz ?? 0} Hz`
                : '—'}
            </strong>
          </div>
          <div className="tetra-metric">
            <span>PPM ERR</span>
            <strong>
              {ppmError !== null ? `${ppmError >= 0 ? '+' : ''}${ppmError.toFixed(1)}` : '—'}
            </strong>
          </div>
        </div>

        {/* One-Click GPS-Disciplined RTL-SDR PPM Calibrator */}
        {ppmError !== null && suggestedPpm !== null && (
          <div className="toggle-row" style={{ marginTop: 6 }}>
            <span className="device-meta mono">
              RTL PPM {currentPpm} → <strong>{suggestedPpm}</strong>
            </span>
            <button
              className="btn-tiny btn-primary"
              onClick={() => onApplyPpm(suggestedPpm)}
              title="Apply tower-measured FCCH frequency correction to your RTL-SDR hardware PPM setting"
            >
              Calibrate PPM
            </button>
          </div>
        )}

        <div className="tetra-kv-list mono">
          <div className="tetra-kv-row">
            <span>Operator</span>
            <strong>
              {state?.operator ??
                (state?.mcc !== null && state?.mcc !== undefined
                  ? `MCC ${state.mcc} / MNC ${String(state.mnc ?? 0).padStart(2, '0')}`
                  : '—')}
            </strong>
          </div>
          <div className="tetra-kv-row">
            <span>MCC / MNC</span>
            <strong>
              {state?.mcc !== null && state?.mcc !== undefined
                ? `${state.mcc} / ${String(state.mnc ?? 0).padStart(2, '0')}${state.country ? ` (${state.country})` : ''}`
                : '—'}
            </strong>
          </div>
          <div className="tetra-kv-row">
            <span>LAC / Cell ID</span>
            <strong>
              {state?.lac !== null && state?.lac !== undefined
                ? `LAC ${state.lac} · CI ${state.cellId ?? '—'}`
                : '—'}
            </strong>
          </div>
          <div className="tetra-kv-row">
            <span>BSIC / FN</span>
            <strong>
              {state?.bsic !== null && state?.bsic !== undefined
                ? `NCC ${state.ncc} · BCC ${state.bcc} · FN ${state.frameNumber ?? '—'}`
                : '—'}
            </strong>
          </div>
          <div className="tetra-kv-row">
            <span>Bursts</span>
            <strong>
              FCCH {state?.fcchCount ?? 0} · SCH {state?.schCount ?? 0} · SI {state?.bcchCount ?? 0}
              {(state?.pagingCount ?? 0) > 0 ? ` · Page ${state?.pagingCount}` : ''}
            </strong>
          </div>
        </div>

        {/* One-Click Tower Location Lookups */}
        {hasTowerIds && state && (
          <div className="preset-row" style={{ marginTop: 8 }}>
            <a
              className="btn-chip"
              href={`https://www.cellmapper.net/map?MCC=${state.mcc}&MNC=${state.mnc}&type=GSM`}
              target="_blank"
              rel="noopener noreferrer"
              title={`Open CellMapper for ${state.operator ?? `${state.mcc}/${state.mnc}`} (search LAC ${state.lac} / CID ${state.cellId})`}
            >
              CellMapper ↗
            </a>
            <a
              className="btn-chip"
              href={`https://opencellid.org/#zoom=12&mcc=${state.mcc}&mnc=${state.mnc}&lac=${state.lac}&cid=${state.cellId}`}
              target="_blank"
              rel="noopener noreferrer"
              title={`Look up MCC ${state.mcc} MNC ${state.mnc} LAC ${state.lac} CID ${state.cellId} on OpenCelliD`}
            >
              OpenCelliD ↗
            </a>
            <button
              type="button"
              className="btn-chip"
              onClick={handleCopyTowerIds}
              title="Copy MCC / MNC / LAC / CID to clipboard"
            >
              {copiedId ? 'Copied!' : `Copy CID ${state.cellId}`}
            </button>
          </div>
        )}
      </div>

      {/* Neighbour Cell ARFCNs (click to jump!) */}
      {state && state.neighbourArfcns.length > 0 && (
        <div className="tetra-section-box">
          <div className="field-label-row">
            <span>Neighbour ARFCNs ({state.neighbourArfcns.length})</span>
            <span className="device-meta">Click to tune</span>
          </div>
          <div className="preset-row">
            {state.neighbourArfcns.slice(0, 12).map((arfcn) => {
              const fHz = gsmArfcnToFreqHz(arfcn);
              return (
                <button
                  key={arfcn}
                  className="btn-chip mono"
                  disabled={!fHz}
                  onClick={() => fHz && onJumpToFreq(fHz)}
                  title={fHz ? `Tune to ARFCN ${arfcn} (${(fHz / 1e6).toFixed(1)} MHz)` : `ARFCN ${arfcn}`}
                >
                  {arfcn}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Seen Cells History */}
      {state && state.seenCells.length > 0 && (
        <div className="tetra-section-box">
          <div className="field-label-row">
            <span>Seen GSM Towers ({state.seenCells.length})</span>
            <span className="device-meta">{packetsDecoded} pkts</span>
          </div>
          <div className="tetra-entity-list mono">
            {state.seenCells.slice(0, 8).map((cell) => (
              <div
                key={cell.key}
                className="tetra-entity-row"
                style={{ cursor: 'pointer' }}
                onClick={() => onJumpToFreq(cell.freqHz)}
                title={`Jump to ${(cell.freqHz / 1e6).toFixed(3)} MHz`}
              >
                <span className="tetra-ssi">
                  {cell.arfcn !== null ? `CH ${cell.arfcn}` : `${(cell.freqHz / 1e6).toFixed(1)}M`}
                </span>
                <span className="tetra-entity-desc">
                  {cell.operator ?? (cell.mcc ? `${cell.mcc}/${cell.mnc}` : `BSIC ${cell.ncc}-${cell.bcc}`)}
                  {cell.cellId !== null ? ` · CI ${cell.cellId}` : ''}
                </span>
                <span className="tetra-entity-hits">×{cell.hits}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="toggle-row">
        <span className="device-meta">Public BCCH/SCH only (unencrypted)</span>
        <button
          className="btn-tiny"
          onClick={onRunLoopback}
          title="Synthesize a 940 MHz GSM-900 FCCH + SCH + SI3 GMSK signal (+12.5 ppm offset) and decode end-to-end"
        >
          Loopback
        </button>
      </div>

      <p className="monitor-empty">
        Tune the VFO directly onto a narrow <strong>200 kHz</strong> GSM BCCH beacon spike. Locks
        onto the <strong>+67.7 kHz FCCH</strong> tone for instant RTL-SDR PPM calibration, then
        decodes <strong>SCH</strong> and <strong>SI1–SI4</strong> cell info. Select a Region in the
        top bar for local band presets.
      </p>
    </>
  );
};
