import React from 'react';
import { ToggleSwitch } from './ToggleSwitch';
import { formatMpt1327Ident } from '../../decoders/mpt1327/mpt1327Dissector';
import type { Mpt1327DecoderConfig, Mpt1327LiveState } from '../../decoders/types';

interface Mpt1327PanelProps {
  config: Mpt1327DecoderConfig;
  state: Mpt1327LiveState | null;
  tunedFreqHz: number;
  packetsDecoded: number;
  onUpdateConfig: (partial: Partial<Mpt1327DecoderConfig>) => void;
  onTuneMpt1327Freq: (freqHz?: number) => void;
  onClearMpt1327: () => void;
  onRunLoopback: () => void;
}

const MPT1327_BAND_HINTS = [
  { label: '162–165 VHF', freqHz: 163_000_000 },
  { label: '175–183 Band III', freqHz: 177_200_000 },
  { label: '410–430 UHF', freqHz: 425_000_000 },
  { label: '450–460 PMR', freqHz: 453_500_000 },
] as const;

export const Mpt1327Panel: React.FC<Mpt1327PanelProps> = ({
  config,
  state,
  tunedFreqHz,
  packetsDecoded,
  onUpdateConfig,
  onTuneMpt1327Freq,
  onClearMpt1327,
  onRunLoopback,
}) => {
  const locked = Boolean(state?.locked);
  const sysHex =
    state?.sysId !== null && state?.sysId !== undefined
      ? `0x${state.sysId.toString(16).toUpperCase().padStart(4, '0')}`
      : '—';
  const hasStats = Boolean(
    state && (state.ccscCount > 0 || state.codewordsDecoded > 0 || state.grants.length > 0),
  );

  return (
    <>
      <div className="card-header">
        <span className="device-meta">MPT-1327 Trunking (1200 bps FFSK)</span>
        <div className="header-actions">
          {hasStats && (
            <button className="btn-tiny" onClick={onClearMpt1327} title="Reset MPT-1327 state">
              Reset
            </button>
          )}
          <ToggleSwitch
            checked={config.enabled}
            onChange={(enabled) => onUpdateConfig({ enabled })}
            onLabel="Listening"
            offLabel="Off"
            ariaLabel="Enable MPT-1327 decoder"
          />
        </div>
      </div>

      <button
        className="btn btn-primary"
        onClick={() => onTuneMpt1327Freq()}
        title="Set 12.5 kHz NFM channel on current VFO and start MPT-1327 control channel decoding"
      >
        {config.enabled
          ? `Monitoring ${(tunedFreqHz / 1_000_000).toFixed(4)} MHz`
          : `Start MPT-1327 at ${(tunedFreqHz / 1_000_000).toFixed(4)} MHz`}
      </button>

      {/* Common MPT-1327 Trunking Bands */}
      <div className="preset-row">
        {MPT1327_BAND_HINTS.map((b) => (
          <button
            key={b.label}
            className="btn-chip"
            onClick={() => onTuneMpt1327Freq(b.freqHz)}
            title={`Jump to ${(b.freqHz / 1_000_000).toFixed(3)} MHz`}
          >
            {b.label}
          </button>
        ))}
      </div>

      {/* Static-Height Control Channel Lock Card */}
      <div className={`tetra-cell-box ${locked ? 'is-locked' : ''}`}>
        <div className="tetra-cell-head">
          <span className={`tetra-lock-badge ${locked ? 'locked' : ''}`}>
            {locked ? 'CCSC LOCK' : config.enabled ? 'SEARCHING' : 'STANDBY'}
          </span>
          <span className="tetra-enc-badge clear mono">
            SYSID {sysHex}
          </span>
        </div>

        <div className="tetra-metrics-strip mono">
          <div className="tetra-metric">
            <span>FFSK SNR</span>
            <strong className="tetra-snr-val">
              {locked && state ? `+${state.snrDb.toFixed(1)} dB` : '—'}
            </strong>
          </div>
          <div className="tetra-metric">
            <span>CFO</span>
            <strong>
              {locked && state ? `${state.cfoHz >= 0 ? '+' : ''}${state.cfoHz} Hz` : '—'}
            </strong>
          </div>
          <div className="tetra-metric">
            <span>ALOHA</span>
            <strong>
              {state?.alohaLabel
                ? `${state.alohaLabel} WT${state.alohaWaitTime ?? 0} N${state.alohaFrameLen ?? 0}`
                : '—'}
            </strong>
          </div>
        </div>

        <div className="tetra-kv-grid mono">
          <div className="tetra-kv-row">
            <span>Codewords</span>
            <strong>
              {state?.codewordsDecoded ?? 0}
              {state && state.bchCorrected > 0 ? ` (${state.bchCorrected} fix)` : ''}
            </strong>
          </div>
          <div className="tetra-kv-row">
            <span>Grants / BCAST</span>
            <strong>
              {state?.grantsCount ?? 0} · {state?.bcastCount ?? 0}
            </strong>
          </div>
          <div className="tetra-kv-row">
            <span>CCSC Syncs</span>
            <strong>{state?.ccscCount ?? 0}</strong>
          </div>
          <div className="tetra-kv-row">
            <span>Logged Pkts</span>
            <strong>{packetsDecoded}</strong>
          </div>
        </div>
      </div>

      {/* Active / Recent Voice Channel Grants (GTC) */}
      {state && state.grants.length > 0 && (
        <div className="tetra-section-box">
          <div className="field-label-row">
            <span>Traffic Channel Grants ({state.grants.length})</span>
            <span className="device-meta">GTC</span>
          </div>
          <div className="tetra-entity-list mono">
            {state.grants.slice(0, 8).map((g) => (
              <div key={g.channel} className="tetra-entity-row">
                <span className="vdl2-kind-tag air">CH {g.channel}</span>
                <span className="tetra-entity-id">
                  {formatMpt1327Ident(g.prefix, g.ident1)}
                </span>
                <span className="tetra-entity-act">
                  {g.ident2 ? `← ${formatMpt1327Ident(g.prefix, g.ident2)}` : g.isGroup ? 'Group Call' : 'Voice Call'}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Adjacent Sites (BCAST / Vote Now) */}
      {state && state.adjacentSites.length > 0 && (
        <div className="tetra-section-box">
          <div className="field-label-row">
            <span>Adjacent Sites ({state.adjacentSites.length})</span>
            <span className="device-meta">BCAST</span>
          </div>
          <div className="tetra-entity-list mono">
            {state.adjacentSites.map((s) => (
              <div key={`${s.sysId}-${s.channel}`} className="tetra-entity-row">
                <span className="vdl2-kind-tag ground">
                  0x{s.sysId.toString(16).toUpperCase().padStart(4, '0')}
                </span>
                <span className="tetra-entity-id">CH {s.channel}</span>
                <span className="tetra-entity-act">
                  Site #{s.adjSite} · {s.kind}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Seen Radio Idents (PFIX-IDENT) */}
      {state && state.seenIdents.length > 0 ? (
        <div className="tetra-section-box">
          <div className="field-label-row">
            <span>Seen Units &amp; Groups ({state.seenIdents.length})</span>
          </div>
          <div className="tetra-entity-list mono">
            {state.seenIdents.slice(0, 10).map((u) => (
              <div key={u.key} className="tetra-entity-row">
                <span className="tetra-entity-id">{u.key}</span>
                <span className="tetra-entity-act">{u.lastActivity}</span>
                <span className="tetra-entity-hits">×{u.hits}</span>
              </div>
            ))}
          </div>
        </div>
      ) : (
        !locked && (
          <p className="monitor-empty">
            Tune onto a continuous 12.5 kHz <strong>MPT-1327</strong> control channel (sounds like
            a rhythmic 1200/1800 Hz buzzing data stream in NFM) to lock <strong>SYSID</strong>,{' '}
            <strong>Aloha</strong>, <strong>Adjacent Sites</strong>, and live{' '}
            <strong>GTC channel grants</strong>.
          </p>
        )
      )}

      <div className="toggle-row">
        <span className="device-meta">UK DTI MPT-1327 · BCH(63,48)+1</span>
        <button
          className="btn-tiny"
          onClick={onRunLoopback}
          title="Synthesize a 1200 bps FFSK MPT-1327 control channel (SYSID 0x2A4F, ALH, BCAST, GTC, AHY) and decode through worker"
        >
          Test MPT-1327
        </button>
      </div>
    </>
  );
};
