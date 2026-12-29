import React from 'react';
import { parseJoinKey } from '../../remote/remoteProtocol';
import { BuildStampBadge } from '../controls/BuildStampBadge';

export type AppOperatingMode = 'local' | 'server' | 'client';

interface ModeSplashScreenProps {
  webUsbSupported: boolean;
  savedJoinKey?: string;
  onSelectMode: (mode: AppOperatingMode) => void;
  onQuickReconnectClient?: () => void;
  onForgetSavedJoinKey?: () => void;
}

export const ModeSplashScreen: React.FC<ModeSplashScreenProps> = ({
  webUsbSupported,
  savedJoinKey = '',
  onSelectMode,
  onQuickReconnectClient,
  onForgetSavedJoinKey,
}) => {
  const parsedSaved = savedJoinKey ? parseJoinKey(savedJoinKey) : null;
  return (
    <div className="mode-splash-backdrop" role="dialog" aria-modal="true" aria-label="Choose WebSDR operating mode">
      <div className="mode-splash-card">
        <div className="mode-splash-head">
          <div className="mode-splash-brand">
            <span className="mode-splash-logo" aria-hidden="true">
              ◈
            </span>
            <div>
              <div className="mode-splash-title-row">
                <h1>WebSDR</h1>
                <BuildStampBadge />
              </div>
              <p className="mode-splash-sub">
                Browser-native RTL-SDR receiver, protocol decoder suite &amp; WebRTC remote IQ streamer
              </p>
            </div>
          </div>
        </div>

        <div className="mode-splash-grid">
          <button
            type="button"
            className="mode-choice-card is-local"
            onClick={() => onSelectMode('local')}
          >
            <div className="mode-choice-top">
              <span className="mode-choice-icon" aria-hidden="true">
                ⚡
              </span>
              <span className="mode-choice-pill emerald">DIRECT USB</span>
            </div>
            <h2>Local Mode</h2>
            <p>
              Connect an RTL-SDR directly to this machine via WebUSB — or launch the built-in
              multi-band RF &amp; Milky Way simulator.
            </p>
            <div className="mode-choice-meta">
              {webUsbSupported
                ? 'WebUSB ready · Full DSP & decoders locally'
                : 'Demo Simulator ready (WebUSB requires Chrome/Edge)'}
            </div>
            <span className="mode-choice-cta">Launch Local Receiver →</span>
          </button>

          <button
            type="button"
            className="mode-choice-card is-server"
            onClick={() => onSelectMode('server')}
          >
            <div className="mode-choice-top">
              <span className="mode-choice-icon" aria-hidden="true">
                📡
              </span>
              <span className="mode-choice-pill amber">HOST STREAM</span>
            </div>
            <h2>Server Mode</h2>
            <p>
              Plug your RTL-SDR into this device and share live IQ over encrypted WebRTC P2P using a
              PeerJS Room Phrase with separate <strong>Control</strong> &amp;{' '}
              <strong>Read-Only</strong> keys.
            </p>
            <div className="mode-choice-meta">
              Multi-client fan-out · 8/6/4-bit IQ · Screen Wake Lock
            </div>
            <span className="mode-choice-cta">Start SDR Server →</span>
          </button>

          <button
            type="button"
            className="mode-choice-card is-client"
            onClick={() => onSelectMode('client')}
          >
            <div className="mode-choice-top">
              <span className="mode-choice-icon" aria-hidden="true">
                🌐
              </span>
              <span className="mode-choice-pill cyan">REMOTE RX</span>
            </div>
            <h2>Client Mode</h2>
            <p>
              Connect to a remote WebSDR Server from anywhere with a Room Key or invite link — full
              remote tuning with a Control Key, or independent VFO listening with a Read-Only Key.
            </p>
            <div className="mode-choice-meta">
              PeerJS Room Key · Zero-Server manual fallback · Full UI
            </div>
            <span className="mode-choice-cta">Connect to Remote SDR →</span>
          </button>
        </div>

        {parsedSaved && onQuickReconnectClient && (
          <div className="mode-splash-reconnect">
            <div className="mode-splash-reconnect-info">
              <span className="device-meta">Last Remote Session:</span>
              <strong className="mono">{parsedSaved.roomId}</strong>
              {parsedSaved.hintRole && (
                <span
                  className={`sweep-pill ${
                    parsedSaved.hintRole === 'control' ? 'emerald' : 'cyan'
                  }`}
                >
                  {parsedSaved.hintRole === 'control' ? 'CONTROL' : 'READ-ONLY'}
                </span>
              )}
            </div>
            <div className="mode-splash-reconnect-actions">
              <button
                type="button"
                className="btn btn-primary"
                onClick={onQuickReconnectClient}
                title="Reconnect immediately using your saved (masked) room key"
              >
                ↻ Reconnect Now
              </button>
              {onForgetSavedJoinKey && (
                <button
                  type="button"
                  className="btn-tiny"
                  onClick={onForgetSavedJoinKey}
                  title="Remove saved remote room key from this browser"
                >
                  Forget
                </button>
              )}
            </div>
          </div>
        )}

        <div className="mode-splash-foot">
          <span>
            100% peer-to-peer WebRTC (DTLS-encrypted). PeerJS only handles the ~2 KB initial room
            handshake; RF/IQ traffic flows directly between browsers.
          </span>
        </div>
      </div>
    </div>
  );
};
