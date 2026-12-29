import React, { useEffect, useRef, useState } from 'react';
import {
  DEFAULT_PEERJS_SERVER,
  parseJoinKey,
  type PeerJsServerConfig,
} from '../../remote/remoteProtocol';
import {
  WebRtcIqSource,
  type ManualClientOfferHandle,
} from '../../remote/webrtcClientSource';

interface ClientConnectModalProps {
  initialJoinKey?: string;
  savedJoinKey?: string;
  onForgetSavedJoinKey?: () => void;
  peerServerConfig: PeerJsServerConfig;
  onChangePeerServerConfig: (cfg: PeerJsServerConfig) => void;
  onConnectPeerJs: (joinKey: string, clientName: string) => Promise<void>;
  onCompleteManualConnect: (
    handle: ManualClientOfferHandle,
    answerBlob: string,
    key: string,
    clientName: string,
  ) => Promise<void>;
  progressText: string | null;
  error: string | null;
  connecting: boolean;
  onBackToSplash: () => void;
}

export const ClientConnectModal: React.FC<ClientConnectModalProps> = ({
  initialJoinKey = '',
  savedJoinKey = '',
  onForgetSavedJoinKey,
  peerServerConfig,
  onChangePeerServerConfig,
  onConnectPeerJs,
  onCompleteManualConnect,
  progressText,
  error,
  connecting,
  onBackToSplash,
}) => {
  const [tab, setTab] = useState<'peerjs' | 'manual'>('peerjs');
  const [joinKey, setJoinKey] = useState(() => initialJoinKey || savedJoinKey);
  const [showKey, setShowKey] = useState(false);
  const [clientName, setClientName] = useState(() => {
    try {
      return localStorage.getItem('websdr.remote.clientName.v1') || 'WebSDR Client';
    } catch {
      return 'WebSDR Client';
    }
  });
  const [showCustomServer, setShowCustomServer] = useState(false);

  // Zero-Server manual state
  const manualHandleRef = useRef<ManualClientOfferHandle | null>(null);
  const [manualOfferBlob, setManualOfferBlob] = useState('');
  const [manualAnswerIn, setManualAnswerIn] = useState('');
  const [manualBusy, setManualBusy] = useState(false);
  const [manualErr, setManualErr] = useState<string | null>(null);
  const [copiedOffer, setCopiedOffer] = useState(false);

  useEffect(() => {
    if (initialJoinKey) {
      setJoinKey(initialJoinKey);
    } else if (savedJoinKey) {
      setJoinKey((cur) => cur || savedJoinKey);
    }
  }, [initialJoinKey, savedJoinKey]);

  useEffect(() => {
    return () => {
      manualHandleRef.current?.cancel();
      manualHandleRef.current = null;
    };
  }, []);

  const parsed = parseJoinKey(joinKey);

  const saveClientName = (val: string) => {
    setClientName(val);
    try {
      localStorage.setItem('websdr.remote.clientName.v1', val);
    } catch {
      // ignore
    }
  };

  const handleSubmitPeerJs = (e: React.FormEvent) => {
    e.preventDefault();
    if (!joinKey.trim() || connecting) return;
    void onConnectPeerJs(joinKey.trim(), clientName.trim() || 'WebSDR Client');
  };

  const handleCreateOffer = async () => {
    setManualErr(null);
    setManualBusy(true);
    manualHandleRef.current?.cancel();
    manualHandleRef.current = null;
    try {
      const h = await WebRtcIqSource.createManualOffer();
      manualHandleRef.current = h;
      setManualOfferBlob(h.offerBlob);
    } catch (err) {
      setManualErr(err instanceof Error ? err.message : String(err));
    } finally {
      setManualBusy(false);
    }
  };

  const handleConnectManual = async () => {
    const h = manualHandleRef.current;
    if (!h || !manualAnswerIn.trim() || !joinKey.trim()) return;
    setManualErr(null);
    try {
      await onCompleteManualConnect(h, manualAnswerIn.trim(), joinKey.trim(), clientName);
      manualHandleRef.current = null;
    } catch (err) {
      setManualErr(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="mode-splash-backdrop" role="dialog" aria-modal="true" aria-label="Connect to remote WebSDR server">
      <div className="remote-connect-modal">
        <div className="remote-connect-head">
          <div>
            <h2>Connect to Remote WebSDR</h2>
            <span className="device-meta">
              Stream live IQ over WebRTC P2P from a WebSDR Server instance
            </span>
          </div>
          <button type="button" className="btn-tiny" onClick={onBackToSplash} disabled={connecting}>
            ← Modes
          </button>
        </div>

        <div className="remote-connect-tabs">
          <button
            type="button"
            className={`btn-tiny ${tab === 'peerjs' ? 'btn-play' : ''}`}
            onClick={() => setTab('peerjs')}
          >
            PeerJS Room Key (Recommended)
          </button>
          <button
            type="button"
            className={`btn-tiny ${tab === 'manual' ? 'btn-play' : ''}`}
            onClick={() => setTab('manual')}
          >
            Zero-Server Offer / Answer
          </button>
        </div>

        {tab === 'peerjs' ? (
          <form className="remote-connect-form" onSubmit={handleSubmitPeerJs}>
            <label className="remote-opt-field">
              <div className="field-label-row">
                <span>Room Key or Invite Link</span>
                {parsed && (
                  <span
                    className={`sweep-pill ${
                      parsed.hintRole === 'control' ? 'emerald' : 'cyan'
                    }`}
                  >
                    {parsed.hintRole === 'control'
                      ? 'CONTROL KEY'
                      : parsed.hintRole === 'readonly'
                        ? 'READ-ONLY KEY'
                        : parsed.roomId}
                  </span>
                )}
              </div>
              <div className="remote-key-input-wrap">
                <input
                  type={showKey ? 'text' : 'password'}
                  className="mono"
                  placeholder="e.g. cobalt-dipole-482:ctrl-... or paste Invite URL"
                  value={joinKey}
                  onChange={(e) => setJoinKey(e.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  autoFocus
                />
                <button
                  type="button"
                  className="btn-tiny"
                  onClick={() => setShowKey((v) => !v)}
                  title={showKey ? 'Hide key' : 'Reveal key'}
                >
                  {showKey ? 'Hide' : 'Show'}
                </button>
                {savedJoinKey && joinKey === savedJoinKey && onForgetSavedJoinKey && (
                  <button
                    type="button"
                    className="btn-tiny"
                    onClick={() => {
                      onForgetSavedJoinKey();
                      setJoinKey('');
                    }}
                    title="Clear remembered key from this browser"
                  >
                    Forget
                  </button>
                )}
              </div>
            </label>

            <label className="remote-opt-field">
              <span>Your Display Name (shown on host)</span>
              <input
                type="text"
                value={clientName}
                onChange={(e) => saveClientName(e.target.value)}
                placeholder="WebSDR Client"
                maxLength={28}
              />
            </label>

            <div>
              <button
                type="button"
                className="btn-tiny"
                onClick={() => setShowCustomServer((v) => !v)}
              >
                {showCustomServer ? '▾' : '▸'} PeerJS Server ({peerServerConfig.host})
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
                <button
                  type="button"
                  className="btn-tiny"
                  style={{ marginTop: 6 }}
                  onClick={() => onChangePeerServerConfig(DEFAULT_PEERJS_SERVER)}
                >
                  Reset to PeerJS Cloud
                </button>
              </div>
            )}

            {progressText && <div className="remote-progress-pill mono">{progressText}</div>}
            {error && <div className="error-strip">{error}</div>}

            <div className="remote-connect-foot">
              <button
                type="submit"
                className="btn btn-primary"
                disabled={connecting || !parsed}
              >
                {connecting ? 'Connecting…' : 'Connect to Remote SDR'}
              </button>
            </div>
          </form>
        ) : (
          <div className="remote-connect-form">
            <label className="remote-opt-field">
              <span>1. Host&apos;s Control or Read-Only Key</span>
              <div className="remote-key-input-wrap">
                <input
                  type={showKey ? 'text' : 'password'}
                  className="mono"
                  placeholder="cobalt-dipole-482:ctrl-... or :rx-..."
                  value={joinKey}
                  onChange={(e) => setJoinKey(e.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                />
                <button
                  type="button"
                  className="btn-tiny"
                  onClick={() => setShowKey((v) => !v)}
                  title={showKey ? 'Hide key' : 'Reveal key'}
                >
                  {showKey ? 'Hide' : 'Show'}
                </button>
                {savedJoinKey && joinKey === savedJoinKey && onForgetSavedJoinKey && (
                  <button
                    type="button"
                    className="btn-tiny"
                    onClick={() => {
                      onForgetSavedJoinKey();
                      setJoinKey('');
                    }}
                    title="Clear remembered key from this browser"
                  >
                    Forget
                  </button>
                )}
              </div>
            </label>

            <div className="remote-opt-field">
              <span>2. Generate Offer Code &amp; paste it into the Host Server</span>
              <div className="header-actions">
                <button
                  type="button"
                  className="btn-tiny btn-play"
                  disabled={manualBusy || connecting}
                  onClick={() => void handleCreateOffer()}
                >
                  {manualBusy ? 'Gathering ICE…' : 'Generate Offer Code'}
                </button>
                {manualOfferBlob && (
                  <button
                    type="button"
                    className="btn-tiny"
                    onClick={() => {
                      void navigator.clipboard?.writeText(manualOfferBlob).then(() => {
                        setCopiedOffer(true);
                        window.setTimeout(() => setCopiedOffer(false), 1500);
                      });
                    }}
                  >
                    {copiedOffer ? '✓ Copied Offer' : 'Copy Offer'}
                  </button>
                )}
              </div>
              {manualOfferBlob && (
                <textarea
                  className="remote-code-box mono"
                  rows={2}
                  readOnly
                  value={manualOfferBlob}
                />
              )}
            </div>

            <label className="remote-opt-field">
              <span>3. Paste Host&apos;s Answer Code</span>
              <textarea
                className="remote-code-box mono"
                rows={2}
                placeholder="Paste Host Answer (WSDR1.…) here"
                value={manualAnswerIn}
                onChange={(e) => setManualAnswerIn(e.target.value)}
              />
            </label>

            {progressText && <div className="remote-progress-pill mono">{progressText}</div>}
            {(manualErr || error) && <div className="error-strip">{manualErr || error}</div>}

            <div className="remote-connect-foot">
              <button
                type="button"
                className="btn btn-primary"
                disabled={connecting || !manualOfferBlob || !manualAnswerIn.trim() || !joinKey.trim()}
                onClick={() => void handleConnectManual()}
              >
                {connecting ? 'Connecting…' : 'Connect Direct P2P'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
