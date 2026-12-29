import React, { useState } from 'react';
import {
  DEFAULT_PEERJS_SERVER,
  buildInviteUrl,
  estimateIqMbps,
  type IqWireEncoding,
  type PeerJsServerConfig,
  type RemoteHardwareState,
  type RemoteRole,
} from '../../remote/remoteProtocol';
import type { WebRtcHostStatus } from '../../remote/webrtcHost';
import { STANDARD_SAMPLE_RATES, type DeviceInfo } from '../../types/sdr';
import { QrShareModal } from './QrShareModal';

interface ServerModeViewProps {
  webUsbSupported: boolean;
  deviceInfo: DeviceInfo | null;
  isConnectingHardware: boolean;
  hwState: RemoteHardwareState;
  hostStatus: WebRtcHostStatus | null;
  serverLogs: readonly string[];
  peerServerConfig: PeerJsServerConfig;
  onChangePeerServerConfig: (cfg: PeerJsServerConfig) => void;
  onConnectWebUsb: () => void;
  onConnectSynthetic: () => void;
  onDisconnectHardware: () => void;
  onChangeSampleRate: (rateHz: number) => void;
  onChangeEncoding: (enc: IqWireEncoding) => void;
  onRotateKeys: () => void;
  onRotateListenKeyAndKick?: () => number;
  onReconnectSignaling: () => void;
  onSetPeerRole: (peerId: string, role: RemoteRole) => void;
  onKickPeer: (peerId: string) => void;
  onAcceptManualOffer: (offerBlob: string) => Promise<string>;
  onMonitorLocally: () => void;
  onSwitchMode: () => void;
}

export const ServerModeView: React.FC<ServerModeViewProps> = ({
  webUsbSupported,
  deviceInfo,
  isConnectingHardware,
  hwState,
  hostStatus,
  serverLogs,
  peerServerConfig,
  onChangePeerServerConfig,
  onConnectWebUsb,
  onConnectSynthetic,
  onDisconnectHardware,
  onChangeSampleRate,
  onChangeEncoding,
  onRotateKeys,
  onRotateListenKeyAndKick,
  onReconnectSignaling,
  onSetPeerRole,
  onKickPeer,
  onAcceptManualOffer,
  onMonitorLocally,
  onSwitchMode,
}) => {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [maskKeys, setMaskKeys] = useState(false);
  const [qrModalRole, setQrModalRole] = useState<RemoteRole | null>(null);
  const [showCustomServer, setShowCustomServer] = useState(false);
  const [showZeroServer, setShowZeroServer] = useState(false);
  const [manualOfferIn, setManualOfferIn] = useState('');
  const [manualAnswerOut, setManualAnswerOut] = useState('');
  const [manualErr, setManualErr] = useState<string | null>(null);
  const [manualBusy, setManualBusy] = useState(false);

  const copyText = (id: string, text: string) => {
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).then(() => {
        setCopiedId(id);
        window.setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1500);
      });
    }
  };

  const creds = hostStatus?.credentials ?? null;
  const encoding = hostStatus?.encoding ?? 8;
  const estPerClientMbps = estimateIqMbps(hwState.sampleRateHz, encoding);
  const readerCount =
    hostStatus?.peers.filter((p) => p.authenticated && p.role === 'readonly').length ?? 0;

  const handleGenerateManualAnswer = async () => {
    setManualErr(null);
    setManualAnswerOut('');
    if (!manualOfferIn.trim()) return;
    setManualBusy(true);
    try {
      const ans = await onAcceptManualOffer(manualOfferIn.trim());
      setManualAnswerOut(ans);
    } catch (err) {
      setManualErr(err instanceof Error ? err.message : String(err));
    } finally {
      setManualBusy(false);
    }
  };

  return (
    <div className="remote-server-view">
      {/* Top Banner */}
      <div className="remote-server-topbar">
        <div className="remote-server-title">
          <span
            className={`remote-sig-dot ${
              hostStatus?.signalingState === 'open'
                ? 'is-open'
                : hostStatus?.signalingState === 'error'
                  ? 'is-err'
                  : 'is-wait'
            }`}
          />
          <div>
            <h2>WebSDR Server Mode</h2>
            <span className="device-meta">
              {hostStatus?.signalingState === 'open'
                ? `PeerJS Ready · Room "${creds?.roomId}"`
                : hostStatus?.signalingDetail ?? `Signaling: ${hostStatus?.signalingState ?? 'initializing'}`}
            </span>
          </div>
        </div>

        <div className="remote-server-top-actions">
          <button
            type="button"
            className="btn btn-secondary"
            disabled={!deviceInfo}
            onClick={onMonitorLocally}
            title="Switch to the local Spectrum view while Server Mode continues streaming to remote clients"
          >
            Monitor Locally (Spectrum) ↗
          </button>
          <button type="button" className="btn btn-secondary" onClick={onSwitchMode}>
            Switch Mode
          </button>
        </div>
      </div>

      {/* Main 2-column grid */}
      <div className="remote-server-grid">
        {/* LEFT COLUMN: Hardware + Room Keys + Zero-Server */}
        <div className="remote-server-col">
          {/* Card 1: Hardware Source & Stream Settings */}
          <section className="remote-card">
            <div className="remote-card-head">
              <h3>1. SDR Hardware &amp; Stream Format</h3>
              {deviceInfo ? (
                <span className="sweep-pill emerald">
                  {deviceInfo.source === 'webusb' ? 'USB LIVE' : 'SIMULATOR'}
                </span>
              ) : (
                <span className="sweep-pill rose">NO SDR ATTACHED</span>
              )}
            </div>

            {!deviceInfo ? (
              <div className="remote-hw-connect-row">
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={!webUsbSupported || isConnectingHardware}
                  onClick={onConnectWebUsb}
                >
                  {isConnectingHardware ? 'Connecting…' : 'Connect RTL-SDR (WebUSB)'}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={isConnectingHardware}
                  onClick={onConnectSynthetic}
                  title="Stream the built-in multi-band RF Simulator to test Server ↔ Client mode without hardware"
                >
                  Host Demo Simulator
                </button>
              </div>
            ) : (
              <div className="remote-hw-summary">
                <div className="remote-hw-info mono">
                  <strong>{deviceInfo.tunerName}</strong>
                  <span>{(hwState.centerFreqHz / 1e6).toFixed(4)} MHz</span>
                  <span>
                    {hwState.autoGain ? 'AGC' : `${(hwState.gainTenthsDb / 10).toFixed(1)} dB`}
                  </span>
                </div>
                <button type="button" className="btn-tiny btn-danger" onClick={onDisconnectHardware}>
                  Disconnect SDR
                </button>
              </div>
            )}

            <div className="remote-stream-opts">
              <label className="remote-opt-field">
                <span>Sample Rate (RF Span)</span>
                <select
                  value={hwState.sampleRateHz}
                  onChange={(e) => onChangeSampleRate(Number(e.target.value))}
                >
                  {STANDARD_SAMPLE_RATES.map((r) => (
                    <option key={r} value={r}>
                      {(r / 1e6).toFixed(3).replace(/\.?0+$/, '')} MSPS
                    </option>
                  ))}
                </select>
              </label>

              <div className="remote-opt-field">
                <span>IQ Wire Packing (per client: ~{estPerClientMbps} Mbps)</span>
                <div className="segmented-inline">
                  <button
                    type="button"
                    className={`btn-tiny ${encoding === 8 ? 'active' : ''}`}
                    onClick={() => onChangeEncoding(8)}
                    title="Full lossless 8-bit RTL-SDR IQ"
                  >
                    8-bit Lossless
                  </button>
                  <button
                    type="button"
                    className={`btn-tiny ${encoding === 6 ? 'active' : ''}`}
                    onClick={() => onChangeEncoding(6)}
                    title="25% less bandwidth (~36 dB dynamic range)"
                  >
                    6-bit (−25%)
                  </button>
                  <button
                    type="button"
                    className={`btn-tiny ${encoding === 4 ? 'active' : ''}`}
                    onClick={() => onChangeEncoding(4)}
                    title="50% less bandwidth — great for mobile / multi-viewer"
                  >
                    4-bit (−50%)
                  </button>
                </div>
              </div>
            </div>
          </section>

          {/* Card 2: Room Keys (Control vs Read-Only) */}
          <section className="remote-card">
            <div className="remote-card-head">
              <h3>2. Access Keys (PeerJS Room)</h3>
              <div className="header-actions">
                <button
                  type="button"
                  className="btn-tiny"
                  onClick={() => setMaskKeys((v) => !v)}
                  title="Hide or reveal access keys on screen"
                >
                  {maskKeys ? 'Reveal Keys' : 'Hide Keys'}
                </button>
                <button
                  type="button"
                  className="btn-tiny"
                  onClick={onReconnectSignaling}
                  title="Reconnect signaling WebSocket"
                >
                  ↻ Signaling
                </button>
                <button
                  type="button"
                  className="btn-tiny"
                  onClick={onRotateKeys}
                  title="Generate a brand-new Room ID and fresh Control / Read-Only keys"
                >
                  New Keys
                </button>
              </div>
            </div>

            {creds && (
              <div className="remote-keys-stack">
                <div className="remote-key-box is-control">
                  <div className="remote-key-top">
                    <span className="sweep-pill emerald">CONTROL KEY</span>
                    <span className="device-meta">
                      Full retune, sample rate, gain, Bias-T &amp; Sweep access
                    </span>
                  </div>
                  <div className="remote-key-val mono">
                    {maskKeys ? `${creds.roomId}:ctrl-••••••••••` : creds.controlKey}
                  </div>
                  <div className="remote-key-actions">
                    <button
                      type="button"
                      className="btn-tiny btn-play"
                      onClick={() => copyText('ctrl-key', creds.controlKey)}
                    >
                      {copiedId === 'ctrl-key' ? '✓ Copied Key' : 'Copy Key'}
                    </button>
                    <button
                      type="button"
                      className="btn-tiny"
                      onClick={() => copyText('ctrl-url', buildInviteUrl(creds.controlKey))}
                    >
                      {copiedId === 'ctrl-url' ? '✓ Copied Link' : 'Copy Invite Link'}
                    </button>
                    <button
                      type="button"
                      className="btn-tiny"
                      onClick={() => setQrModalRole('control')}
                      title="Display a scannable QR code for the Control invite link or key"
                    >
                      ⊞ QR Code
                    </button>
                  </div>
                </div>

                <div className="remote-key-box is-readonly">
                  <div className="remote-key-top">
                    <span className="sweep-pill cyan">READ-ONLY KEY</span>
                    <span className="device-meta">
                      Waterfall, independent VFO inside span, audio &amp; local decoders only
                    </span>
                  </div>
                  <div className="remote-key-val mono">
                    {maskKeys ? `${creds.roomId}:rx-••••••••••` : creds.listenKey}
                  </div>
                  <div className="remote-key-actions">
                    <button
                      type="button"
                      className="btn-tiny btn-play"
                      onClick={() => copyText('rx-key', creds.listenKey)}
                    >
                      {copiedId === 'rx-key' ? '✓ Copied Key' : 'Copy Key'}
                    </button>
                    <button
                      type="button"
                      className="btn-tiny"
                      onClick={() => copyText('rx-url', buildInviteUrl(creds.listenKey))}
                    >
                      {copiedId === 'rx-url' ? '✓ Copied Link' : 'Copy Invite Link'}
                    </button>
                    <button
                      type="button"
                      className="btn-tiny"
                      onClick={() => setQrModalRole('readonly')}
                      title="Display a scannable QR code for the Read-Only invite link or key"
                    >
                      ⊞ QR Code
                    </button>
                    {onRotateListenKeyAndKick && (
                      <button
                        type="button"
                        className="btn-tiny btn-warn"
                        onClick={() => onRotateListenKeyAndKick()}
                        title="Disconnect all Read-Only listeners and mint a fresh Read-Only key (keeps Control clients connected)"
                      >
                        ⟲ Kick Readers &amp; Rotate RX
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}

            <div className="remote-collapsible-links">
              <button
                type="button"
                className="btn-tiny"
                onClick={() => setShowCustomServer((v) => !v)}
              >
                {showCustomServer ? '▾' : '▸'} PeerJS Server ({peerServerConfig.host})
              </button>
              <button
                type="button"
                className="btn-tiny"
                onClick={() => setShowZeroServer((v) => !v)}
              >
                {showZeroServer ? '▾' : '▸'} Zero-Server Manual Handshake
              </button>
            </div>

            {showCustomServer && (
              <div className="remote-subbox">
                <div className="remote-server-cfg-grid">
                  <label>
                    <span>Host</span>
                    <input
                      type="text"
                      value={peerServerConfig.host}
                      onChange={(e) =>
                        onChangePeerServerConfig({ ...peerServerConfig, host: e.target.value })
                      }
                    />
                  </label>
                  <label>
                    <span>Port</span>
                    <input
                      type="number"
                      value={peerServerConfig.port}
                      onChange={(e) =>
                        onChangePeerServerConfig({
                          ...peerServerConfig,
                          port: Number(e.target.value) || 443,
                        })
                      }
                    />
                  </label>
                  <label>
                    <span>Path</span>
                    <input
                      type="text"
                      value={peerServerConfig.path}
                      onChange={(e) =>
                        onChangePeerServerConfig({ ...peerServerConfig, path: e.target.value })
                      }
                    />
                  </label>
                  <label>
                    <span>Key</span>
                    <input
                      type="text"
                      value={peerServerConfig.key}
                      onChange={(e) =>
                        onChangePeerServerConfig({ ...peerServerConfig, key: e.target.value })
                      }
                    />
                  </label>
                </div>
                <div className="header-actions" style={{ marginTop: 6 }}>
                  <button
                    type="button"
                    className="btn-tiny"
                    onClick={() => onChangePeerServerConfig(DEFAULT_PEERJS_SERVER)}
                  >
                    Reset to PeerJS Cloud
                  </button>
                  <button type="button" className="btn-tiny btn-play" onClick={onReconnectSignaling}>
                    Apply &amp; Reconnect
                  </button>
                </div>
              </div>
            )}

            {showZeroServer && (
              <div className="remote-subbox">
                <p className="device-meta" style={{ margin: '0 0 6px' }}>
                  No signaling server needed: paste a client&apos;s <code>WSDR1.</code> Offer code
                  below, generate an Answer, and send it back.
                </p>
                <textarea
                  className="remote-code-box mono"
                  rows={2}
                  placeholder="Paste Client Offer (WSDR1.…) here"
                  value={manualOfferIn}
                  onChange={(e) => setManualOfferIn(e.target.value)}
                />
                <div className="header-actions" style={{ marginTop: 6 }}>
                  <button
                    type="button"
                    className="btn-tiny btn-play"
                    disabled={manualBusy || !manualOfferIn.trim() || !deviceInfo}
                    onClick={() => void handleGenerateManualAnswer()}
                  >
                    {manualBusy ? 'Gathering ICE…' : 'Generate Answer Code'}
                  </button>
                  {manualAnswerOut && (
                    <button
                      type="button"
                      className="btn-tiny"
                      onClick={() => copyText('man-ans', manualAnswerOut)}
                    >
                      {copiedId === 'man-ans' ? '✓ Copied Answer' : 'Copy Answer'}
                    </button>
                  )}
                </div>
                {manualErr && <div className="error-strip" style={{ marginTop: 6 }}>{manualErr}</div>}
                {manualAnswerOut && (
                  <textarea
                    className="remote-code-box mono"
                    rows={2}
                    readOnly
                    value={manualAnswerOut}
                    style={{ marginTop: 6 }}
                  />
                )}
              </div>
            )}
          </section>
        </div>

        {/* RIGHT COLUMN: Live Metrics, Connected Clients, & Activity Log */}
        <div className="remote-server-col">
          <section className="remote-card">
            <div className="remote-card-head">
              <h3>3. Connected Clients ({hostStatus?.peers.length ?? 0})</h3>
              <div className="remote-metrics-pills mono">
                <span className="sweep-pill cyan">
                  ↑ {(hostStatus?.totalUploadMbps ?? 0).toFixed(1)} Mbps
                </span>
                <span className={`sweep-pill ${hostStatus?.wakeLockActive ? 'emerald' : 'slate'}`}>
                  {hostStatus?.wakeLockActive ? '☀ Wake Lock ON' : 'Wake Lock N/A'}
                </span>
              </div>
            </div>

            {!hostStatus || hostStatus.peers.length === 0 ? (
              <div className="remote-empty-peers">
                No clients connected yet. Share a <strong>Control Key</strong> or{' '}
                <strong>Read-Only Key</strong> on the left — you can even open a second tab in{' '}
                <strong>Client Mode</strong> to test right now!
              </div>
            ) : (
              <div className="remote-peers-list">
                {hostStatus.peers.map((peer) => (
                  <div key={peer.id} className="remote-peer-row">
                    <div className="remote-peer-main">
                      <div className="remote-peer-name-row">
                        <strong>{peer.name}</strong>
                        <span
                          className={`sweep-pill ${
                            peer.role === 'control' ? 'emerald' : 'cyan'
                          }`}
                        >
                          {peer.role === 'control' ? 'CONTROL' : 'READ-ONLY'}
                        </span>
                        <span className="device-meta mono">{peer.connectionState}</span>
                      </div>
                      <div className="remote-peer-stats mono">
                        <span>↑ {peer.mbps.toFixed(1)} Mbps</span>
                        <span>· {peer.droppedChunks} dropped</span>
                      </div>
                    </div>
                    <div className="remote-peer-actions">
                      {peer.authenticated && (
                        <button
                          type="button"
                          className="btn-tiny"
                          onClick={() =>
                            onSetPeerRole(
                              peer.id,
                              peer.role === 'control' ? 'readonly' : 'control',
                            )
                          }
                        >
                          {peer.role === 'control' ? 'Revoke Ctrl' : 'Grant Ctrl'}
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn-tiny btn-danger"
                        onClick={() => onKickPeer(peer.id)}
                      >
                        Kick
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="remote-card remote-log-card">
            <div className="remote-card-head">
              <h3>Server Event Log</h3>
              <span className="device-meta">Keep this tab visible for best USB throughput</span>
            </div>
            <div className="remote-log-list mono">
              {serverLogs.length === 0 ? (
                <div className="device-meta">Waiting for SDR connection &amp; remote clients…</div>
              ) : (
                serverLogs.map((line, i) => (
                  <div key={i} className="remote-log-line">
                    {line}
                  </div>
                ))
              )}
            </div>
          </section>
        </div>
      </div>
      {creds && qrModalRole && (
        <QrShareModal
          open={true}
          role={qrModalRole}
          roomId={creds.roomId}
          shareKey={qrModalRole === 'control' ? creds.controlKey : creds.listenKey}
          readerCount={qrModalRole === 'readonly' ? readerCount : undefined}
          onKickReadersAndRotate={
            qrModalRole === 'readonly' && onRotateListenKeyAndKick
              ? async () => onRotateListenKeyAndKick()
              : undefined
          }
          onClose={() => setQrModalRole(null)}
        />
      )}
    </div>
  );
};
