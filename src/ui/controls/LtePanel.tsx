import React, { useState } from 'react';
import type { RegionProfile } from '../../data/regionProfiles';
import type { LteDecoderConfig, LteDecoderMode, LteLiveState } from '../../decoders/types';
import { ErrorStrip } from './ErrorStrip';
import { ToggleSwitch } from './ToggleSwitch';

interface LtePanelProps {
  regionProfile: RegionProfile;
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

export const LtePanel: React.FC<LtePanelProps> = ({
  regionProfile,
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
  const [copiedEnb, setCopiedEnb] = useState(false);
  const locked = Boolean(state?.locked);
  const tunedHz = config.mode === 'nbiot' ? centerFreqHz + vfoOffsetHz : centerFreqHz;
  const ppmError = state?.ppmError ?? null;
  const suggestedPpm =
    ppmError !== null ? Math.max(-100, Math.min(100, Math.round(currentPpm - ppmError))) : null;
  const rateTooLowForLte = config.mode === 'lte' && sampleRateHz < 1_900_000;

  const isNbIot = (state?.locked ? state.mode : config.mode) === 'nbiot';
  const hasSib1TowerIds =
    state?.mcc !== null &&
    state?.mcc !== undefined &&
    state?.mnc !== null &&
    state?.mnc !== undefined &&
    state?.enbId !== null &&
    state?.enbId !== undefined;

  const handleCopyEnb = () => {
    if (!hasSib1TowerIds || !state) return;
    void navigator.clipboard?.writeText(String(state.enbId));
    setCopiedEnb(true);
    window.setTimeout(() => setCopiedEnb(false), 1800);
  };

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
        <ErrorStrip
          message={`4G LTE PSS/PBCH requires ≥ 1.92 MSPS (currently ${(sampleRateHz / 1_000_000).toFixed(3)} MSPS). Click Start or set Sample Rate to 2.048 MSPS.`}
        />
      )}

      <div className="field-label-row">
        <span>{regionProfile.name} Presets</span>
      </div>
      <div className="preset-row">
        {regionProfile.lte.presets.map((p) => (
          <button
            key={p.label}
            className="btn-chip"
            onClick={() => onTuneLteFreq(p.freqHz, p.mode)}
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
              ? state?.sib1Count
                ? 'SIB1-NB LOCK'
                : state?.mibCount
                  ? isNbIot
                    ? 'MIB-NB LOCK'
                    : 'MIB LOCK'
                  : isNbIot
                    ? 'NSSS LOCK'
                    : 'PSS/SSS LOCK'
              : config.enabled
                ? 'SEARCHING'
                : 'STANDBY'}
          </span>
          <span className="tetra-enc-badge clear mono">
            {state?.pci !== null && state?.pci !== undefined
              ? isNbIot
                ? `NCellID ${state.pci}`
                : `PCI ${state.pci} (${state.nId1}/${state.nId2})`
              : config.mode === 'nbiot'
                ? 'NPSS / MIB / SIB1'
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
          {isNbIot && (
            <>
              <div className="tetra-kv-row">
                <span>Operator</span>
                <strong>
                  {state?.operator
                    ? `${state.operator} (${state.mcc}/${String(state.mnc ?? 0).padStart(2, '0')})`
                    : state?.mcc !== null && state?.mcc !== undefined
                      ? `MCC ${state.mcc} / MNC ${String(state.mnc ?? 0).padStart(2, '0')}${state.country ? ` (${state.country})` : ''}`
                      : '—'}
                </strong>
              </div>
              <div className="tetra-kv-row">
                <span>eNB / Sector</span>
                <strong
                  title={
                    state?.cellIdentity !== null && state?.cellIdentity !== undefined
                      ? `28-bit E-UTRAN Cell Identity: ${state.cellIdentity} (0x${state.cellIdentity.toString(16).toUpperCase()})`
                      : undefined
                  }
                >
                  {state?.enbId !== null && state?.enbId !== undefined
                    ? `eNB ${state.enbId} · Sec ${state.sectorId ?? '—'}`
                    : '—'}
                </strong>
              </div>
              <div className="tetra-kv-row">
                <span>TAC / RxMin</span>
                <strong>
                  {state?.tac !== null && state?.tac !== undefined
                    ? `TAC ${state.tac}${state.qRxLevMinDbm !== null ? ` · ${state.qRxLevMinDbm} dBm` : ''}`
                    : '—'}
                </strong>
              </div>
            </>
          )}
          <div className="tetra-kv-row">
            <span>Band / EARFCN</span>
            <strong>
              {state?.band !== null && state?.band !== undefined
                ? `B${state.band} · EARFCN ${state.earfcn ?? '—'}`
                : '—'}
            </strong>
          </div>
          <div className="tetra-kv-row">
            <span>{isNbIot ? 'Op Mode' : 'DL Bandwidth'}</span>
            <strong>
              {isNbIot
                ? state?.nbOperationMode ??
                  (state?.locked ? '180 kHz (1 PRB NB-IoT)' : '—')
                : state?.dlBandwidthMhz !== null && state?.dlBandwidthMhz !== undefined
                  ? `${state.dlBandwidthMhz} MHz (${state.dlPrbs} PRBs)`
                  : '—'}
            </strong>
          </div>
          <div className="tetra-kv-row">
            <span>Tx Ports / SFN</span>
            <strong>
              {state?.txPorts !== null && state?.txPorts !== undefined
                ? `${state.txPorts}T${state.txPorts > 1 ? ' MIMO' : ''} · SFN ${state.sfn ?? '—'}${
                    isNbIot && state.nbHyperSfnLsb !== null
                      ? ` · HSFN ${state.nbHyperSfnLsb}`
                      : ''
                  }`
                : '—'}
            </strong>
          </div>
          {isNbIot ? (
            <div className="tetra-kv-row">
              <span>SIB1 / SI Tag</span>
              <strong>
                {state?.nbSib1Sched !== null && state?.nbSib1Sched !== undefined
                  ? `SIB1 #${state.nbSib1Sched} · Tag ${state.nbSiValueTag ?? '—'} · AB ${
                      state.nbAccessBarring ? 'On' : 'Off'
                    }`
                  : '—'}
              </strong>
            </div>
          ) : (
            <div className="tetra-kv-row">
              <span>PHICH</span>
              <strong>
                {state?.phichDuration ? `${state.phichDuration} · Ng=${state.phichNg}` : '—'}
              </strong>
            </div>
          )}
          <div className="tetra-kv-row">
            <span>{isNbIot ? 'Sync / MIB / SIB1' : 'Syncs / MIBs'}</span>
            <strong>
              {isNbIot
                ? `${state?.syncCount ?? 0} · ${state?.mibCount ?? 0} · ${state?.sib1Count ?? 0}`
                : `${state?.syncCount ?? 0} sync · ${state?.mibCount ?? 0} MIB`}
            </strong>
          </div>
        </div>

        {/* One-Click Tower Location Lookups */}
        {hasSib1TowerIds && state ? (
          <div className="preset-row" style={{ marginTop: 8 }}>
            <a
              className="btn-chip"
              href={`https://www.cellmapper.net/map?MCC=${state.mcc}&MNC=${state.mnc}&type=LTE`}
              target="_blank"
              rel="noopener noreferrer"
              title={`Open CellMapper for ${state.operator ?? `${state.mcc}/${state.mnc}`} — paste eNB ${state.enbId} into Tower Search to pinpoint this exact mast`}
            >
              CellMapper ↗
            </a>
            <a
              className="btn-chip"
              href={`https://opencellid.org/#zoom=12&mcc=${state.mcc}&mnc=${state.mnc}&lac=${state.tac ?? 0}&cid=${state.cellIdentity ?? 0}`}
              target="_blank"
              rel="noopener noreferrer"
              title={`Look up MCC ${state.mcc} MNC ${state.mnc} TAC ${state.tac} CID ${state.cellIdentity} on OpenCelliD`}
            >
              OpenCelliD ↗
            </a>
            <button
              type="button"
              className="btn-chip"
              onClick={handleCopyEnb}
              title={`Copy eNB ID ${state.enbId} to clipboard for CellMapper Tower Search`}
            >
              {copiedEnb ? 'Copied!' : `Copy eNB ${state.enbId}`}
            </button>
          </div>
        ) : locked && state?.pci !== null && state?.pci !== undefined ? (
          <div className="preset-row" style={{ marginTop: 8 }}>
            <a
              className="btn-chip"
              href="https://www.cellmapper.net/map?type=LTE"
              target="_blank"
              rel="noopener noreferrer"
              title={`Open CellMapper LTE map (filter by Band ${state.band ?? '?'} · EARFCN ${state.earfcn ?? '?'} · PCI ${state.pci})`}
            >
              CellMapper (PCI {state.pci}) ↗
            </a>
          </div>
        ) : null}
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
                <span className="tetra-ssi">
                  {cell.enbId !== null && cell.enbId !== undefined
                    ? `eNB ${cell.enbId}`
                    : cell.mode === 'nbiot'
                      ? `NB ${cell.pci}`
                      : `PCI ${cell.pci}`}
                </span>
                <span className="tetra-entity-desc">
                  {cell.mode === 'nbiot'
                    ? cell.operator
                      ? `${cell.operator} · Sec ${cell.sectorId ?? '?'}`
                      : cell.nbOperationMode
                        ? `${cell.nbOperationMode.split(' ')[0]} ${cell.txPorts ?? '?'}T`
                        : 'NB-IoT'
                    : cell.dlBandwidthMhz
                      ? `${cell.dlBandwidthMhz}M ${cell.txPorts ?? '?'}T`
                      : 'LTE'}{' '}
                  · {(cell.freqHz / 1e6).toFixed(2)} MHz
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
            title="Synthesize a 180 kHz NB-IoT Guard-Band NPSS/NSSS/NRS/MIB-NB/SIB1-NB signal (NCellID 284, 2T) and decode"
          >
            Test NB-IoT
          </button>
        </div>
      </div>

      <p className="monitor-empty">
        {config.mode === 'nbiot' ? (
          <>
            Place the <strong>VFO cursor</strong> directly on a narrow <strong>180 kHz</strong>{' '}
            NB-IoT carrier (often tucked into the guard-band edges of a 10 MHz LTE carrier, ±4.5975
            MHz from center). Decodes <strong>NPSS</strong>, <strong>NSSS</strong>,{' '}
            <strong>MIB-NB</strong>, and <strong>SIB1-NB</strong> (Operator, TAC &amp; eNB mast ID).
          </>
        ) : (
          <>
            Tune the <strong>center frequency</strong> to the exact middle of a wide 4G LTE block at{' '}
            <strong>2.048 MSPS</strong> — PSS, SSS, and PBCH live inside the central 1.4 MHz
            regardless of whether the cell is 5, 10, or 20 MHz wide. Select a Region in the top bar
            for local carrier presets.
          </>
        )}
      </p>
    </>
  );
};
