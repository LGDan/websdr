import React, { useState } from 'react';
import type { BurstDiagnostic, DecodedPacket } from '../../decoders/types';

interface PacketConsoleProps {
  packets: readonly DecodedPacket[];
  burstLogs: readonly BurstDiagnostic[];
  burstsDetected: number;
  decoderEnabled: boolean;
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
  burstLogs,
  burstsDetected,
  decoderEnabled,
  onClearPackets,
  onExportBurst,
  hasSavedBurst,
  onClose,
}) => {
  const [view, setView] = useState<'packets' | 'bursts'>('packets');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selectedPacket = selectedId
    ? packets.find((p) => p.id === selectedId) ?? null
    : null;

  const latestSavedBurst = burstLogs.find((b) => hasSavedBurst(b.burstId));

  return (
    <section className="packet-console">
      <div className="packet-console-header">
        <div className="packet-console-title">
          <strong>Packet Console</strong>
          <span className={`badge ${decoderEnabled ? 'badge-live' : 'badge-scan'}`}>
            {decoderEnabled ? 'LORA ACTIVE' : 'STANDBY'}
          </span>
          <div className="console-subtabs">
            <button
              className={`btn-tiny ${view === 'packets' ? 'btn-play' : ''}`}
              onClick={() => setView('packets')}
            >
              Packets ({packets.length})
            </button>
            <button
              className={`btn-tiny ${view === 'bursts' ? 'btn-play' : ''}`}
              onClick={() => setView('bursts')}
            >
              Bursts &amp; Diagnostics ({burstsDetected})
            </button>
          </div>
        </div>
        <div className="header-actions">
          {latestSavedBurst && (
            <button
              className="btn-tiny btn-warn"
              onClick={() => onExportBurst(latestSavedBurst.burstId)}
              title="Download the most recent captured IQ burst as JSON for inspection/replay"
            >
              Save Last Burst JSON
            </button>
          )}
          {(packets.length > 0 || burstLogs.length > 0) && (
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
        {view === 'packets' ? (
          <>
            {packets.length === 0 ? (
              <div className="packet-empty">
                No decoded packets yet ({burstsDetected} bursts captured). Switch to{' '}
                <strong>Bursts &amp; Diagnostics</strong> above to see why bursts didn&apos;t decode
                or download a burst JSON.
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
                    return (
                      <tr
                        key={pkt.id}
                        className={isSel ? 'selected' : ''}
                        onClick={() => setSelectedId(isSel ? null : pkt.id)}
                      >
                        <td className="mono">{formatTime(pkt.timestampMs)}</td>
                        <td>
                          <span className={`proto-pill proto-${pkt.protocol}`}>
                            {pkt.protocol.toUpperCase()}
                          </span>
                        </td>
                        <td className="mono">
                          {(pkt.freqHz / 1_000_000).toFixed(3)} · SF{pkt.sf}/
                          {pkt.bandwidthHz / 1000}k · {pkt.codingRate}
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
                    CFO: {selectedPacket.cfoHz >= 0 ? '+' : ''}
                    {selectedPacket.cfoHz} Hz · Sync: 0x
                    {selectedPacket.syncWord.toString(16).padStart(2, '0').toUpperCase()} ·{' '}
                    {selectedPacket.payloadBytes.length} bytes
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
                  {Object.entries(selectedPacket.details).map(([k, v]) => (
                    <div key={k} className="inspector-kv">
                      <span>{k}</span>
                      <strong className="mono">{v === null ? '—' : String(v)}</strong>
                    </div>
                  ))}
                </div>
                <div className="inspector-hex mono">{selectedPacket.payloadHex}</div>
              </div>
            )}
          </>
        ) : burstLogs.length === 0 ? (
          <div className="packet-empty">
            No IQ bursts captured yet. When signal energy exceeds the Burst Trigger SNR, bursts will
            appear here with PHY sync diagnostics and Save JSON buttons.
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
        )}
      </div>
    </section>
  );
};
