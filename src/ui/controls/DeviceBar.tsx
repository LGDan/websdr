import React from 'react';
import { REGION_PROFILES, type RegionId } from '../../data/regionProfiles';
import type { RemoteRole } from '../../remote/remoteProtocol';
import type { RemoteLinkStats } from '../../remote/webrtcClientSource';
import { STANDARD_SAMPLE_RATES, type DeviceInfo, type DspTelemetry } from '../../types/sdr';
import type { AppOperatingMode } from '../remote/ModeSplashScreen';
import { BuildStampBadge } from './BuildStampBadge';
import { ErrorStrip } from './ErrorStrip';

export type MainViewMode = 'spectrum' | 'radar' | 'packets' | 'dmr' | 'sweep' | 'dj' | 'astronomy';

interface DeviceBarProps {
  webUsbSupported: boolean;
  deviceInfo: DeviceInfo | null;
  isConnecting: boolean;
  demodPlaying: boolean;
  viewMode: MainViewMode;
  aircraftCount: number;
  packetCount: number;
  dmrActive?: boolean;
  dmrSpeaking?: boolean;
  sweepRunning?: boolean;
  djActive?: boolean;
  astroScanning?: boolean;
  sampleRateHz: number;
  regionId: RegionId;
  telemetry: DspTelemetry;
  iqRecording: boolean;
  iqRecordElapsedSec: number;
  errorMessage: string | null;
  onDismissError?: () => void;
  onConnectWebUsb: () => void;
  onConnectSynthetic: () => void;
  onDisconnect: () => void;
  onToggleDemodPlay: () => void;
  onToggleIqRecord: () => void;
  onChangeViewMode: (mode: MainViewMode) => void;
  onChangeSampleRate: (rateHz: number) => void;
  onChangeRegion: (regionId: RegionId) => void;
  onOpenShortcuts?: () => void;
  appMode?: AppOperatingMode;
  remoteRole?: RemoteRole | null;
  remoteLinkStats?: RemoteLinkStats | null;
  remoteReaderCount?: number;
  canShareReadOnly?: boolean;
  onOpenShareReadOnly?: () => void;
  serverPeerCount?: number;
  onOpenServerDashboard?: () => void;
  onOpenModeSplash?: () => void;
}

function formatSampleRate(hz: number): string {
  if (hz >= 1_000_000) return `${(hz / 1_000_000).toFixed(3).replace(/\.?0+$/, '')} MSPS`;
  return `${Math.round(hz / 1_000)} kSPS`;
}

export const DeviceBar: React.FC<DeviceBarProps> = ({
  webUsbSupported,
  deviceInfo,
  isConnecting,
  demodPlaying,
  viewMode,
  aircraftCount,
  packetCount,
  dmrActive = false,
  dmrSpeaking = false,
  sweepRunning = false,
  djActive = false,
  astroScanning = false,
  sampleRateHz,
  regionId,
  telemetry,
  iqRecording,
  iqRecordElapsedSec,
  errorMessage,
  onDismissError,
  onConnectWebUsb,
  onConnectSynthetic,
  onDisconnect,
  onToggleDemodPlay,
  onToggleIqRecord,
  onChangeViewMode,
  onChangeSampleRate,
  onChangeRegion,
  onOpenShortcuts,
  appMode = 'local',
  remoteRole = null,
  remoteLinkStats = null,
  remoteReaderCount = 0,
  canShareReadOnly = false,
  onOpenShareReadOnly,
  serverPeerCount = 0,
  onOpenServerDashboard,
  onOpenModeSplash,
}) => {
  const isConnected = deviceInfo !== null;

  return (
    <header className="device-bar">
      <div className="brand-group">
        <div className={`status-dot ${isConnected ? 'active' : ''}`} />
        <div className="brand-title">
          <div className="brand-title-row">
            <strong>WebSDR</strong>
            <BuildStampBadge compact />
          </div>
          <span className="brand-sub">RTL-SDR WebUSB Receiver</span>
        </div>
        {deviceInfo ? (
          <div className="device-status-inline">
            <span className="badge badge-live">
              {deviceInfo.source === 'webusb'
                ? 'USB LIVE'
                : deviceInfo.source === 'webrtc'
                  ? remoteRole === 'control'
                    ? 'REMOTE CTRL'
                    : 'REMOTE RX'
                  : 'SIMULATOR'}
            </span>
            <span
              className="device-meta device-tuner-name"
              title={`${deviceInfo.name} — ${deviceInfo.tunerName}`}
            >
              {deviceInfo.tunerName}
            </span>
            {telemetry.samplesPerSecond > 0 && (
              <span className="mono-pill">
                {(telemetry.samplesPerSecond / 1_000_000).toFixed(2)} MSPS
              </span>
            )}
            {deviceInfo.source === 'webrtc' && remoteLinkStats && (
              <span
                className="mono-pill"
                title={`WebRTC ${remoteLinkStats.encoding}-bit IQ · ${remoteLinkStats.droppedPackets} dropped`}
              >
                {remoteLinkStats.mbps.toFixed(1)} Mbps
                {remoteLinkStats.rttMs !== null ? ` · ${remoteLinkStats.rttMs}ms` : ''}
              </span>
            )}
            {deviceInfo.source === 'webrtc' &&
              remoteRole === 'control' &&
              canShareReadOnly &&
              onOpenShareReadOnly && (
                <button
                  type="button"
                  className="btn-tiny btn-play"
                  onClick={onOpenShareReadOnly}
                  title="View Read-Only room key, generate a QR code, or kick readers & rotate the RX key"
                >
                  ⊞ Share RX / QR{remoteReaderCount > 0 ? ` (${remoteReaderCount})` : ''}
                </button>
              )}
            {appMode === 'server' && onOpenServerDashboard && (
              <button
                type="button"
                className="btn-tiny btn-warn"
                onClick={onOpenServerDashboard}
                title="Return to WebSDR Server Dashboard"
              >
                📡 Server ({serverPeerCount})
              </button>
            )}
          </div>
        ) : (
          <span className="device-meta device-idle-text">
            {webUsbSupported ? 'Disconnected' : 'WebUSB unavailable'}
          </span>
        )}
      </div>

      <div className="device-actions">
        {!isConnected ? (
          <>
            <button
              className="btn btn-primary"
              disabled={!webUsbSupported || isConnecting}
              onClick={onConnectWebUsb}
              title={
                webUsbSupported
                  ? 'Select and connect your RTL-SDR Blog V3 dongle via WebUSB'
                  : 'WebUSB requires Chrome, Edge, Brave, or Arc on https:// or localhost'
              }
            >
              {isConnecting ? 'Connecting…' : 'Connect RTL-SDR'}
            </button>
            <button
              className="btn btn-secondary"
              disabled={isConnecting}
              onClick={onConnectSynthetic}
              title="Run with simulated RF carriers to test waterfall, zoom, contrast, and tuning without hardware"
            >
              Demo Simulator
            </button>
          </>
        ) : (
          <>
            <button className="btn btn-danger" onClick={onDisconnect}>
              Disconnect
            </button>
            <button
              className={`btn btn-bar-audio ${demodPlaying ? 'btn-stop-lg' : 'btn-play-lg'}`}
              onClick={onToggleDemodPlay}
              title="Play or stop audio demodulation independently of the waterfall (P)"
            >
              {demodPlaying ? '■ Stop Audio' : '▶ Play Audio'}
            </button>
            <button
              className={`btn ${iqRecording ? 'btn-rec-active' : 'btn-secondary'}`}
              onClick={onToggleIqRecord}
              title="Record up to 5s of 256 kSPS complex baseband I/Q around your current VFO and export as standard 16-bit Stereo I/Q WAV (R)"
            >
              {iqRecording ? `■ Save IQ (${iqRecordElapsedSec.toFixed(1)}s)` : '● Rec IQ'}
            </button>
          </>
        )}

        <label className="inline-control" title="RTL-SDR ADC sample rate / visible RF span">
          <span className="inline-control-label">Sample Rate</span>
          <select
            value={sampleRateHz}
            onChange={(e) => onChangeSampleRate(Number(e.target.value))}
            aria-label="Sample rate"
          >
            {STANDARD_SAMPLE_RATES.map((rate) => (
              <option key={rate} value={rate}>
                {formatSampleRate(rate)}
              </option>
            ))}
          </select>
        </label>

        <label
          className="inline-control"
          title="Adapts quick-tune bands, multiplex presets, and frequency hints to your region without restricting any frequencies"
        >
          <span className="inline-control-label">Region</span>
          <select
            value={regionId}
            onChange={(e) => onChangeRegion(e.target.value as RegionId)}
            aria-label="Region preset hints"
          >
            {REGION_PROFILES.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="device-bar-right">
        <div className="view-mode-switch" role="tablist" aria-label="Main display view">
          <button
            role="tab"
            aria-selected={viewMode === 'spectrum'}
            className={`view-mode-btn ${viewMode === 'spectrum' ? 'active' : ''}`}
            onClick={() => onChangeViewMode('spectrum')}
          >
            Spectrum
          </button>
          <button
            role="tab"
            aria-selected={viewMode === 'radar'}
            className={`view-mode-btn ${viewMode === 'radar' ? 'active' : ''}`}
            onClick={() => onChangeViewMode('radar')}
          >
            Radar
            {aircraftCount > 0 && <span className="tab-count">{aircraftCount}</span>}
          </button>
          <button
            role="tab"
            aria-selected={viewMode === 'packets'}
            className={`view-mode-btn ${viewMode === 'packets' ? 'active' : ''}`}
            onClick={() => onChangeViewMode('packets')}
          >
            Packets
            {packetCount > 0 && <span className="tab-count">{packetCount}</span>}
          </button>
          <button
            role="tab"
            aria-selected={viewMode === 'dmr'}
            className={`view-mode-btn ${viewMode === 'dmr' ? 'active' : ''}`}
            onClick={() => onChangeViewMode('dmr')}
            title="Open DMR Studio (live TDMA visualizer, conversations, timeline, recordings & contacts)"
          >
            DMR
            {(dmrSpeaking || dmrActive) && <span className="tab-dot live" />}
          </button>
          <button
            role="tab"
            aria-selected={viewMode === 'sweep'}
            className={`view-mode-btn ${viewMode === 'sweep' ? 'active' : ''}`}
            onClick={() => onChangeViewMode('sweep')}
            title="Full-spectrum RTL-SDR Band Sweeper & RF Atlas (24–1766 MHz peak discovery & Baseline RFI diff)"
          >
            Sweep
            {sweepRunning && <span className="tab-dot live" />}
          </button>
          <button
            role="tab"
            aria-selected={viewMode === 'dj'}
            className={`view-mode-btn ${viewMode === 'dj' ? 'active' : ''}`}
            onClick={() => onChangeViewMode('dj')}
            title="Radio DJ Live Sampler — 60s ring buffer with 20s lookahead beat detection, trim/crop, quantise & 4 synced loop decks"
          >
            Radio DJ
            {djActive && <span className="tab-dot live" />}
          </button>
          <button
            role="tab"
            aria-selected={viewMode === 'astronomy'}
            className={`view-mode-btn ${viewMode === 'astronomy' ? 'active' : ''}`}
            onClick={() => onChangeViewMode('astronomy')}
          >
            Astro
            {astroScanning && <span className="tab-dot live" />}
          </button>
        </div>

        {onOpenModeSplash && (
          <button
            type="button"
            className="btn-tiny"
            onClick={onOpenModeSplash}
            title="Switch between Local Mode, Server Mode (WebRTC Host), and Client Mode"
          >
            Mode
          </button>
        )}

        {onOpenShortcuts && (
          <button
            className="btn-tiny btn-kbd-help"
            onClick={onOpenShortcuts}
            title="Keyboard shortcuts & touchpad gestures (?)"
            aria-label="Open keyboard shortcuts help"
          >
            ?
          </button>
        )}
      </div>

      <ErrorStrip message={errorMessage} onDismiss={onDismissError} />
    </header>
  );
};
