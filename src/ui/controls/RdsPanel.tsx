import React from 'react';
import {
  decodeRbdsCallsign,
  getRdsPtyName,
  type RdsSnapshot,
} from '../../dsp/rds/rdsParser';

interface RdsPanelProps {
  isConnected: boolean;
  demodPlaying: boolean;
  rds: RdsSnapshot | null;
  useRbds: boolean;
  onTuneFrequency: (freqHz: number) => void;
  onResetRds: () => void;
}

export const RdsPanel: React.FC<RdsPanelProps> = ({
  isConnected,
  demodPlaying,
  rds,
  useRbds,
  onTuneFrequency,
  onResetRds,
}) => {
  const active = isConnected && demodPlaying && rds !== null;
  const synced = active && rds.synced;
  const ptyName = rds ? getRdsPtyName(rds.pty, useRbds) : null;
  const callsign = useRbds && rds ? decodeRbdsCallsign(rds.pi) : null;
  const piHex =
    rds && rds.pi !== null ? rds.pi.toString(16).toUpperCase().padStart(4, '0') : null;

  return (
    <section className="control-card rds-card">
      <div className="card-header">
        <h3>{useRbds ? 'FM RBDS / RDS' : 'FM RDS'}</h3>
        <div className="header-actions">
          <span className={`rds-pilot-badge ${active && rds.stereoPilot ? 'stereo' : 'mono-mode'}`}>
            {active && rds.stereoPilot ? 'STEREO' : 'MONO'}
          </span>
          <span className={`rds-lock-badge ${synced ? 'locked' : ''}`}>
            {!active
              ? 'IDLE'
              : synced
                ? `LOCK ${rds.qualityPct}%`
                : 'SCAN 57k'}
          </span>
          {active && (rds.groupsDecoded > 0 || synced) && (
            <button
              className="btn-tiny"
              onClick={onResetRds}
              title="Clear decoded RDS station data and re-acquire lock"
            >
              Reset
            </button>
          )}
        </div>
      </div>

      <div className="rds-ps-row">
        <div className={`rds-ps-display mono ${rds?.ps ? 'has-text' : ''}`}>
          {rds?.ps ?? (active ? '--------' : 'Play WFM')}
        </div>
        <div className="rds-pi-block mono">
          {callsign && <span className="rds-callsign">{callsign}</span>}
          {piHex && <span className="rds-pi-code">PI {piHex}</span>}
        </div>
      </div>

      {(ptyName || rds?.tp || rds?.ta || rds?.isMusic !== null || rds?.clockTime) && (
        <div className="rds-meta-row">
          {ptyName && <span className="rds-tag pty">{ptyName}</span>}
          {rds?.isMusic !== null && rds && (
            <span className="rds-tag">{rds.isMusic ? 'Music' : 'Speech'}</span>
          )}
          {rds?.tp && <span className="rds-tag tp">TP</span>}
          {rds?.ta && <span className="rds-tag ta">TA</span>}
          {rds?.clockTime && <span className="rds-tag clock mono">{rds.clockTime}</span>}
        </div>
      )}

      {rds?.rt ? (
        <div className="rds-rt-box" title={rds.rt}>
          {rds.rt}
        </div>
      ) : (
        <div className="rds-rt-placeholder">
          {!active
            ? 'Tune a broadcast FM station (87.5–108 MHz) with audio playing to decode 57 kHz RDS.'
            : synced
              ? 'Waiting for RadioText (Group 2A/2B)…'
              : 'Listening for 57 kHz RDS subcarrier…'}
        </div>
      )}

      {rds && rds.afListHz.length > 0 && (
        <div className="rds-af-block">
          <span className="rds-af-label">Alt Freqs (AF)</span>
          <div className="rds-af-chips">
            {rds.afListHz.map((freqHz) => (
              <button
                key={freqHz}
                className="btn-chip rds-af-chip mono"
                onClick={() => onTuneFrequency(freqHz)}
                title={`Tune to alternative frequency ${(freqHz / 1_000_000).toFixed(1)} MHz`}
              >
                {(freqHz / 1_000_000).toFixed(1)}
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
};
