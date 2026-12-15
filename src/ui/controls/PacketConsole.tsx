import React, { useState } from 'react';
import type {
  AdsbAircraftState,
  BurstDiagnostic,
  DecodedPacket,
} from '../../decoders/types';

interface PacketConsoleProps {
  packets: readonly DecodedPacket[];
  aircraft: readonly AdsbAircraftState[];
  burstLogs: readonly BurstDiagnostic[];
  burstsDetected: number;
  loraEnabled: boolean;
  adsbEnabled: boolean;
  acarsEnabled: boolean;
  vdl2Enabled: boolean;
  aprsEnabled: boolean;
  tpmsEnabled: boolean;
  geoEnabled?: boolean;
  ismEnabled: boolean;
  dmrEnabled: boolean;
  tetraEnabled: boolean;
  mpt1327Enabled: boolean;
  pagerEnabled: boolean;
  sstvEnabled: boolean;
  lrptEnabled: boolean;
  onClearPackets: () => void;
  onExportBurst: (burstId: string) => void;
  hasSavedBurst: (burstId: string) => boolean;
  onClose: () => void;
}

function formatTime(ms: number): string {
  const d = new Date(ms);
  return d.toTimeString().slice(0, 8);
}

export const PacketConsole: React.FC<PacketConsoleProps> = ({
  packets,
  aircraft,
  burstLogs,
  burstsDetected,
  loraEnabled,
  adsbEnabled,
  acarsEnabled,
  vdl2Enabled,
  aprsEnabled,
  tpmsEnabled,
  geoEnabled = false,
  ismEnabled,
  dmrEnabled,
  tetraEnabled,
  mpt1327Enabled,
  pagerEnabled,
  sstvEnabled,
  lrptEnabled,
  onClearPackets,
  onExportBurst,
  hasSavedBurst,
  onClose,
}) => {
  const [view, setView] = useState<'packets' | 'aircraft' | 'bursts'>('packets');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selectedPacket = selectedId
    ? packets.find((p) => p.id === selectedId) ?? null
    : null;

  const latestSavedBurst = burstLogs.find((b) => hasSavedBurst(b.burstId));
  const activeLabels: string[] = [];
  if (adsbEnabled) activeLabels.push('ADS-B');
  if (acarsEnabled) activeLabels.push('ACARS');
  if (vdl2Enabled) activeLabels.push('VDL2');
  if (aprsEnabled) activeLabels.push('APRS');
  if (tpmsEnabled) activeLabels.push('TPMS');
  if (geoEnabled) activeLabels.push('GEO');
  if (dmrEnabled) activeLabels.push('DMR');
  if (tetraEnabled) activeLabels.push('TETRA');
  if (mpt1327Enabled) activeLabels.push('MPT1327');
  if (pagerEnabled) activeLabels.push('PAGER');
  if (sstvEnabled) activeLabels.push('SSTV');
  if (lrptEnabled) activeLabels.push('METEOR');
  if (ismEnabled) activeLabels.push('ISM');
  if (loraEnabled) activeLabels.push('LORA');
  const statusBadge = activeLabels.length > 0 ? `${activeLabels.join(' + ')} LIVE` : 'STANDBY';
  const anyActive = activeLabels.length > 0;

  return (
    <section className="packet-console">
      <div className="packet-console-header">
        <div className="packet-console-title">
          <strong>Packet Console</strong>
          <span className={`badge ${anyActive ? 'badge-live' : 'badge-scan'}`}>
            {statusBadge}
          </span>
          <div className="console-subtabs">
            <button
              className={`btn-tiny ${view === 'packets' ? 'btn-play' : ''}`}
              onClick={() => setView('packets')}
            >
              Packets ({packets.length})
            </button>
            <button
              className={`btn-tiny ${view === 'aircraft' ? 'btn-play' : ''}`}
              onClick={() => setView('aircraft')}
            >
              Aircraft ({aircraft.length})
            </button>
            <button
              className={`btn-tiny ${view === 'bursts' ? 'btn-play' : ''}`}
              onClick={() => setView('bursts')}
            >
              LoRa Bursts ({burstsDetected})
            </button>
          </div>
        </div>
        <div className="header-actions">
          {latestSavedBurst && view === 'bursts' && (
            <button
              className="btn-tiny btn-warn"
              onClick={() => onExportBurst(latestSavedBurst.burstId)}
              title="Download the most recent captured LoRa IQ burst as JSON"
            >
              Save Last Burst JSON
            </button>
          )}
          {(packets.length > 0 || burstLogs.length > 0 || aircraft.length > 0) && (
            <button className="btn-tiny" onClick={onClearPackets}>
              Clear
            </button>
          )}
          <button className="btn-tiny" onClick={onClose}>
            Collapse
          </button>
        </div>
      </div>

      <div className="packet-console-body">
        {view === 'packets' && (
          <>
            {packets.length === 0 ? (
              <div className="packet-empty">
                No decoded packets yet. Tune to <strong>1090 MHz (ADS-B)</strong>,{' '}
                <strong>131 MHz (ACARS)</strong>, <strong>DMR</strong>,{' '}
                <strong>POCSAG / FLEX Pager</strong>, <strong>433.92 MHz (ISM)</strong>, or{' '}
                <strong>868 MHz (LoRa)</strong> in the Decoders tab, or click a{' '}
                <strong>Test</strong> loopback button.
              </div>
            ) : (
              <table className="packet-table">
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Proto</th>
                    <th>Freq / PHY</th>
                    <th>SNR</th>
                    <th>CRC</th>
                    <th>Source</th>
                    <th>Summary</th>
                  </tr>
                </thead>
                <tbody>
                  {packets.map((pkt) => {
                    const isSel = pkt.id === selectedId;
                    const phyText =
                      pkt.phyLabel ??
                      `SF${pkt.sf}/${pkt.bandwidthHz / 1000}k · ${pkt.codingRate}`;
                    return (
                      <tr
                        key={pkt.id}
                        className={isSel ? 'selected' : ''}
                        onClick={() => setSelectedId(isSel ? null : pkt.id)}
                      >
                        <td className="mono">{formatTime(pkt.timestampMs)}</td>
                        <td>
                          <span className={`proto-pill proto-${pkt.protocol}`}>
                            {pkt.protocol === 'adsb' ? 'ADS-B' : pkt.protocol.toUpperCase()}
                          </span>
                        </td>
                        <td className="mono">
                          {(pkt.freqHz / 1_000_000).toFixed(pkt.protocol === 'adsb' ? 1 : 3)} ·{' '}
                          {phyText}
                        </td>
                        <td className="mono">+{pkt.snrDb.toFixed(1)} dB</td>
                        <td>
                          {pkt.crcValid === null ? (
                            <span className="crc-pill none">NONE</span>
                          ) : pkt.crcValid ? (
                            <span className="crc-pill ok">OK</span>
                          ) : (
                            <span className="crc-pill bad">BAD</span>
                          )}
                        </td>
                        <td className="mono">{pkt.sourceLabel}</td>
                        <td className="summary-cell">{pkt.summary}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}

            {selectedPacket && (
              <div className="packet-inspector">
                <div className="inspector-top">
                  <span className="mono">
                    {selectedPacket.protocol === 'adsb'
                      ? `Mode S DF${selectedPacket.syncWord} · ${selectedPacket.payloadBytes.length} bytes`
                      : selectedPacket.protocol === 'acars'
                        ? `ACARS VHF ${(selectedPacket.freqHz / 1_000_000).toFixed(3)} MHz · ${selectedPacket.payloadBytes.length} bytes`
                        : selectedPacket.protocol === 'ism'
                          ? `ISM OOK ${(selectedPacket.freqHz / 1_000_000).toFixed(3)} MHz · ${selectedPacket.payloadBytes.length} bytes`
                          : selectedPacket.protocol === 'pocsag' || selectedPacket.protocol === 'flex'
                            ? `${selectedPacket.protocol.toUpperCase()} ${(selectedPacket.freqHz / 1_000_000).toFixed(4)} MHz · CFO ${selectedPacket.cfoHz >= 0 ? '+' : ''}${selectedPacket.cfoHz} Hz · ${selectedPacket.payloadBytes.length} bytes`
                            : selectedPacket.protocol === 'dmr'
                              ? `DMR ${(selectedPacket.freqHz / 1_000_000).toFixed(4)} MHz · CFO ${selectedPacket.cfoHz >= 0 ? '+' : ''}${selectedPacket.cfoHz} Hz · ${selectedPacket.payloadBytes.length} bytes`
                              : `CFO: ${selectedPacket.cfoHz >= 0 ? '+' : ''}${selectedPacket.cfoHz} Hz · Sync: 0x${selectedPacket.syncWord.toString(16).padStart(2, '0').toUpperCase()} · ${selectedPacket.payloadBytes.length} bytes`}
                  </span>
                  {selectedPacket.burstId && hasSavedBurst(selectedPacket.burstId) && (
                    <button
                      className="btn-tiny"
                      onClick={() => onExportBurst(selectedPacket.burstId!)}
                    >
                      Save Burst JSON
                    </button>
                  )}
                </div>
                <div className="inspector-kv-grid">
                  {Object.entries(selectedPacket.details)
                    .filter(([k]) => k !== 'Message Text')
                    .map(([k, v]) => (
                      <div key={k} className="inspector-kv">
                        <span>{k}</span>
                        <strong className="mono">{v === null ? '—' : String(v)}</strong>
                      </div>
                    ))}
                </div>
                {typeof selectedPacket.details['Message Text'] === 'string' &&
                  selectedPacket.details['Message Text'].length > 0 && (
                    <pre className="inspector-message-box">
                      {selectedPacket.details['Message Text']}
                    </pre>
                  )}
                <div className="inspector-hex mono">{selectedPacket.payloadHex}</div>
              </div>
            )}
          </>
        )}

        {view === 'aircraft' &&
          (aircraft.length === 0 ? (
            <div className="packet-empty">
              No aircraft tracked yet. Click <strong>Tune 1090 MHz &amp; Start ADS-B</strong> in
              the Decoders tab to populate live ICAO telemetry (callsign, altitude, speed, heading,
              vertical rate, and CPR lat/lon).
            </div>
          ) : (
            <table className="packet-table">
              <thead>
                <tr>
                  <th>ICAO</th>
                  <th>Callsign</th>
                  <th>Altitude</th>
                  <th>Speed</th>
                  <th>HDG</th>
                  <th>Vert Rate</th>
                  <th>Position (CPR)</th>
                  <th>Squawk</th>
                  <th>SNR</th>
                  <th>Msgs</th>
                </tr>
              </thead>
              <tbody>
                {aircraft.map((ac) => (
                  <tr key={ac.icao}>
                    <td className="mono accent-text">{ac.icao}</td>
                    <td className="mono">{ac.callsign ?? '—'}</td>
                    <td className="mono">
                      {ac.altitudeFt !== null ? `${ac.altitudeFt.toLocaleString()} ft` : '—'}
                    </td>
                    <td className="mono">
                      {ac.groundSpeedKt !== null ? `${ac.groundSpeedKt} kt` : '—'}
                    </td>
                    <td className="mono">
                      {ac.headingDeg !== null ? `${ac.headingDeg}°` : '—'}
                    </td>
                    <td className="mono">
                      {ac.verticalRateFpm !== null
                        ? `${ac.verticalRateFpm >= 0 ? '+' : ''}${ac.verticalRateFpm} fpm`
                        : '—'}
                    </td>
                    <td className="mono">
                      {ac.lat !== null && ac.lon !== null
                        ? `${ac.lat.toFixed(4)}, ${ac.lon.toFixed(4)}`
                        : '—'}
                    </td>
                    <td className="mono">{ac.squawk ?? '—'}</td>
                    <td className="mono">+{ac.snrDb.toFixed(1)} dB</td>
                    <td className="mono">{ac.messages}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ))}

        {view === 'bursts' &&
          (burstLogs.length === 0 ? (
            <div className="packet-empty">
              No LoRa IQ bursts captured yet. When signal energy exceeds the Burst Trigger SNR,
              bursts will appear here with PHY sync diagnostics and Save JSON buttons.
            </div>
          ) : (
            <table className="packet-table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Freq</th>
                  <th>Len</th>
                  <th>Peak SNR</th>
                  <th>Stage</th>
                  <th>Diagnostic</th>
                  <th>Export</th>
                </tr>
              </thead>
              <tbody>
                {burstLogs.map((b) => (
                  <tr key={b.burstId}>
                    <td className="mono">{formatTime(b.timestampMs)}</td>
                    <td className="mono">{(b.freqHz / 1_000_000).toFixed(3)} MHz</td>
                    <td className="mono">{b.durationMs} ms</td>
                    <td className="mono">+{b.peakSnrDb.toFixed(1)} dB</td>
                    <td>
                      <span className={`crc-pill ${b.stage === 'decoded' ? 'ok' : 'bad'}`}>
                        {b.stage.toUpperCase()}
                      </span>
                    </td>
                    <td className="summary-cell">{b.note}</td>
                    <td>
                      {hasSavedBurst(b.burstId) ? (
                        <button
                          className="btn-tiny"
                          onClick={() => onExportBurst(b.burstId)}
                        >
                          Save JSON
                        </button>
                      ) : (
                        <span className="device-meta">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ))}
      </div>
    </section>
  );
};
