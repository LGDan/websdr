import React from 'react';
import type { LteDecoderConfig, LteDecoderMode, LteLiveState } from '../../decoders/types';
import { ToggleSwitch } from './ToggleSwitch';

interface LtePanelProps {
  config: LteDecoderConfig;
  state: LteLiveState | null;
  centerFreqHz: number;
  vfoOffsetHz: number;
  sampleRateHz: number;
  currentPpm: number;
  packetsDecoded: number;
  onUpdateConfig: (partial: Partial<LteDecoderConfig>) => void;
  onTuneLteFreq: (freqHz?: number, mode?: LteDecoderMode) => void;
  onJumpToFreq: (freqHz: number) => void;
  onApplyPpm: (ppm: number) => void;
  onClearLte: () => void;
  onRunLoopback: (kind: 'lte' | 'nbiot') => void;
}

const LTE_BAND_PRESETS = [
  { label: 'UK B20 O2 806M', freqHz: 806_000_000, hint: 'UK Band 20 O2 10 MHz (EARFCN 6300)' },
  { label: 'UK B20 Voda 816M', freqHz: 816_000_000, hint: 'UK Band 20 Vodafone 10 MHz (EARFCN 6400)' },
  { label: 'UK B20 EE 796M', freqHz: 796_000_000, hint: 'UK Band 20 EE 5 MHz (EARFCN 6200)' },
  { label: 'UK B8 930.1M', freqHz: 930_100_000, hint: 'UK Band 8 900 MHz LTE center (EARFCN 3501)' },
  { label: 'UK B8 945.1M', freqHz: 945_100_000, hint: 'UK Band 8 900 MHz LTE center (EARFCN 3651)' },
] as const;

export const LtePanel: React.FC<LtePanelProps> = ({
  config,
  state,
  centerFreqHz,
  vfoOffsetHz,
  sampleRateHz,
  currentPpm,
  packetsDecoded,
  onUpdateConfig,
  onTuneLteFreq,
  onJumpToFreq,
  onApplyPpm,
  onClearLte,
  onRunLoopback,
}) => {
  const locked = Boolean(state?.locked);
  const tunedHz = config.mode === 'nbiot' ? centerFreqHz + vfoOffsetHz : centerFreqHz;
  const ppmError = state?.ppmError ?? null;
  const suggestedPpm =
    ppmError !== null ? Math.max(-100, Math.min(100, Math.round(currentPpm - ppmError))) : null;
  const rateTooLowForLte = config.mode === 'lte' && sampleRateHz < 1_900_000;

  return (
    <>
      <div className="card-header">
        <span className="device-meta">4G LTE &amp; NB-IoT Cell Scanner</span>
        <div className="header-actions">
          {(locked || packetsDecoded > 0) && (
            <button className="btn-tiny" onClick={onClearLte} title="Clear LTE cell session">
              Clear
            </button>
          )}
          <ToggleSwitch
            checked={config.enabled}
            onChange={(enabled) => onUpdateConfig({ enabled })}
            onLabel="Scanning"
            offLabel="Off"
            ariaLabel="Enable 4G LTE decoder"
          />
        </div>
      </div>

      {/* Mode Switch: Standard 4G LTE vs 180 kHz NB-IoT */}
      <div className="mode-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
        <button
          className={`mode-btn ${config.mode === 'lte' ? 'active' : ''}`}
          onClick={() => onUpdateConfig({ mode: 'lte' })}
          title="Standard 4G FDD LTE PSS/SSS/PBCH MIB scanner (uses 2.048 MSPS centered on the carrier)"
        >
          4G LTE (PSS/MIB)
        </button>
        <button
          className={`mode-btn ${config.mode === 'nbiot' ? 'active' : ''}`}
          onClick={() => onUpdateConfig({ mode: 'nbiot' })}
          title="4G NB-IoT 180 kHz single-PRB NPSS/NSSS scanner (tracks the VFO cursor)"
        >
          NB-IoT (180 kHz)
        </button>
      </div>

      <button
        className="btn btn-primary"
        onClick={() => onTuneLteFreq(undefined, config.mode)}
        title={
          config.mode === 'lte'
            ? 'Set 2.048 MSPS and scan the center of the current 4G LTE carrier for PSS, SSS, and PBCH MIB'
            : 'Scan the 180 kHz NB-IoT PRB at the current VFO frequency for NPSS and NSSS'
        }
      >
        {config.enabled
          ? `Scanning ${config.mode === 'nbiot' ? 'NB-IoT' : '4G LTE'} @ ${(tunedHz / 1_000_000).toFixed(3)} MHz`
          : `Start ${config.mode === 'nbiot' ? 'NB-IoT' : '4G LTE'} Scan`}
      </button>

      {rateTooLowForLte && (
        <div className="error-strip">
          4G LTE PSS/PBCH requires ≥ 1.92 MSPS (currently {(sampleRateHz / 1_000_000).toFixed(3)}{' '}
          MSPS). Click Start or set Sample Rate to 2.048 MSPS.
        </div>
      )}

      <div className="preset-row">
        {LTE_BAND_PRESETS.map((p) => (
          <button
            key={p.label}
            className="btn-chip"
            onClick={() => onTuneLteFreq(p.freqHz, 'lte')}
            title={p.hint}
          >
            {p.label}
          </button>
        ))}
      </div>

      {/* Live Cell Sync & MIB Card */}
      <div className={`tetra-cell-box ${locked ? 'is-locked' : ''}`}>
        <div className="tetra-cell-head">
          <span className={`tetra-lock-badge ${locked ? 'locked' : ''}`}>
            {locked
              ? state?.mibCount
                ? 'MIB LOCK'
                : config.mode === 'nbiot'
                  ? 'NSSS LOCK'
                  : 'PSS/SSS LOCK'
              : config.enabled
                ? 'SEARCHING'
                : 'STANDBY'}
          </span>
          <span className="tetra-enc-badge clear mono">
            {state?.pci !== null && state?.pci !== undefined
              ? `PCI ${state.pci} (${state.nId1}/${state.nId2})`
              : config.mode === 'nbiot'
                ? 'NPSS / NSSS'
                : 'PSS / SSS / MIB'}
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

        {ppmError !== null && suggestedPpm !== null && (
          <div className="toggle-row" style={{ marginTop: 6 }}>
            <span className="device-meta mono">
              RTL PPM {currentPpm} → <strong>{suggestedPpm}</strong>
            </span>
            <button
              className="btn-tiny btn-primary"
              onClick={() => onApplyPpm(suggestedPpm)}
              title="Apply tower-measured LTE sync frequency error to your RTL-SDR hardware PPM"
            >
              Calibrate PPM
            </button>
          </div>
        )}

        <div className="tetra-kv-list mono">
          <div className="tetra-kv-row">
            <span>Band / EARFCN</span>
            <strong>
              {state?.band !== null && state?.band !== undefined
                ? `B${state.band} · EARFCN ${state.earfcn ?? '—'}`
                : '—'}
            </strong>
          </div>
          <div className="tetra-kv-row">
            <span>DL Bandwidth</span>
            <strong>
              {state?.dlBandwidthMhz !== null && state?.dlBandwidthMhz !== undefined
                ? state.mode === 'nbiot'
                  ? '180 kHz (1 PRB NB-IoT)'
                  : `${state.dlBandwidthMhz} MHz (${state.dlPrbs} PRBs)`
                : '—'}
            </strong>
          </div>
          <div className="tetra-kv-row">
            <span>Tx Ports / SFN</span>
            <strong>
              {state?.txPorts !== null && state?.txPorts !== undefined
                ? `${state.txPorts}T MIMO · SFN ${state.sfn ?? '—'}`
                : '—'}
            </strong>
          </div>
          <div className="tetra-kv-row">
            <span>PHICH</span>
            <strong>
              {state?.phichDuration ? `${state.phichDuration} · Ng=${state.phichNg}` : '—'}
            </strong>
          </div>
          <div className="tetra-kv-row">
            <span>Syncs / MIBs</span>
            <strong>
              {state?.syncCount ?? 0} sync · {state?.mibCount ?? 0} MIB
            </strong>
          </div>
        </div>
      </div>

      {/* Seen Cells List */}
      {state && state.seenCells.length > 0 && (
        <div className="tetra-section-box">
          <div className="field-label-row">
            <span>Seen 4G Cells ({state.seenCells.length})</span>
            <span className="device-meta">{packetsDecoded} pkts</span>
          </div>
          <div className="tetra-entity-list mono">
            {state.seenCells.slice(0, 8).map((cell) => (
              <div
                key={cell.key}
                className="tetra-entity-row"
                style={{ cursor: 'pointer' }}
                onClick={() => onJumpToFreq(cell.freqHz)}
                title={`Tune to ${(cell.freqHz / 1e6).toFixed(3)} MHz`}
              >
                <span className="tetra-ssi">PCI {cell.pci}</span>
                <span className="tetra-entity-desc">
                  {cell.mode === 'nbiot'
                    ? 'NB-IoT'
                    : cell.dlBandwidthMhz
                      ? `${cell.dlBandwidthMhz}M ${cell.txPorts ?? '?'}T`
                      : 'LTE'}{' '}
                  · {(cell.freqHz / 1e6).toFixed(1)} MHz
                </span>
                <span className="tetra-entity-hits">×{cell.hits}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="toggle-row">
        <span className="device-meta">Loopback self-test</span>
        <div className="header-actions">
          <button
            className="btn-tiny"
            onClick={() => onRunLoopback('lte')}
            title="Synthesize a 4G LTE Band 20 PSS/SSS/PBCH MIB frame (PCI 347, 10 MHz, 2T) and decode"
          >
            Test LTE
          </button>
          <button
            className="btn-tiny"
            onClick={() => onRunLoopback('nbiot')}
            title="Synthesize a 180 kHz NB-IoT NPSS/NSSS signal (NCellID 284) and decode"
          >
            Test NB-IoT
          </button>
        </div>
      </div>

      <p className="monitor-empty">
        Tune the <strong>center frequency</strong> to the exact middle of a wide 4G LTE block (e.g.
        806 / 816 / 930.1 MHz) at <strong>2.048 MSPS</strong> — PSS, SSS, and PBCH live inside the
        central 1.4 MHz regardless of whether the cell is 5, 10, or 20 MHz wide!
      </p>
    </>
  );
};
