import React, { useState } from 'react';
import type { RegionId } from '../../data/regionProfiles';
import type { DeviceInfo, DspTelemetry } from '../../types/sdr';
import type { MainViewMode } from '../controls/DeviceBar';
import type { PacketConsoleSubView } from '../controls/PacketConsole';

interface MobileTopBarProps {
  viewMode: MainViewMode;
  deviceInfo: DeviceInfo | null;
  isConnecting: boolean;
  sampleRateHz: number;
  regionId: RegionId;
  telemetry: DspTelemetry;
  iqRecording: boolean;
  iqRecordElapsedSec: number;
  errorMessage: string | null;
  // Contextual Radar props
  aircraftCount?: number;
  radarRangeNm?: number;
  radarListOpen?: boolean;
  onToggleRadarList?: () => void;
  // Contextual Packets props
  packetSubView?: PacketConsoleSubView;
  packetCounts?: {
    packets: number;
    extracted: number;
    aliases: number;
    aircraft: number;
    bursts: number;
  };
  onSelectPacketSubView?: (view: PacketConsoleSubView) => void;
  onClearPackets?: () => void;
  onOpenDeviceSheet: () => void;
  onToggleIqRecord: () => void;
  onDismissError?: () => void;
}

const PACKET_VIEW_META: Array<{ id: PacketConsoleSubView; icon: string; label: string; short: string }> = [
  { id: 'packets', icon: '▤', label: 'Packets Stream', short: 'Packets' },
  { id: 'extracted', icon: '✦', label: 'Extracted Matches', short: 'Extracted' },
  { id: 'aliases', icon: '🏷', label: 'Source Aliases', short: 'Aliases' },
  { id: 'aircraft', icon: '✈', label: 'Tracked Aircraft', short: 'Aircraft' },
  { id: 'bursts', icon: '⚡', label: 'IQ Bursts Log', short: 'Bursts' },
];

function formatElapsed(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

export const MobileTopBar: React.FC<MobileTopBarProps> = ({
  viewMode,
  deviceInfo,
  isConnecting,
  sampleRateHz,
  regionId,
  telemetry,
  iqRecording,
  iqRecordElapsedSec,
  errorMessage,
  aircraftCount = 0,
  radarRangeNm = 50,
  radarListOpen = false,
  onToggleRadarList,
  packetSubView = 'packets',
  packetCounts = { packets: 0, extracted: 0, aliases: 0, aircraft: 0, bursts: 0 },
  onSelectPacketSubView,
  onClearPackets,
  onOpenDeviceSheet,
  onToggleIqRecord,
  onDismissError,
}) => {
  const [packetMenuOpen, setPacketMenuOpen] = useState(false);

  const isLiveUsb = deviceInfo?.source === 'webusb';
  const isRemote = deviceInfo?.source === 'webrtc';
  const isSim = deviceInfo?.source === 'synthetic';
  const msps =
    deviceInfo && telemetry.samplesPerSecond > 50_000
      ? telemetry.samplesPerSecond / 1_000_000
      : sampleRateHz / 1_000_000;

  const compactStatus = viewMode === 'radar' || viewMode === 'packets';
  const currentPktMeta =
    PACKET_VIEW_META.find((m) => m.id === packetSubView) ?? PACKET_VIEW_META[0];
  const currentPktCount = packetCounts[packetSubView];

  return (
    <header className="m-topbar-wrap">
      <div className="m-topbar-pill">
        <button
          type="button"
          className={`m-status-chip ${compactStatus ? 'compact' : ''} ${isLiveUsb || isRemote ? 'usb' : isSim ? 'sim' : 'idle'}`}
          onClick={onOpenDeviceSheet}
          aria-label="Open receiver and hardware settings"
        >
          <span className={`m-status-dot ${isLiveUsb || isRemote ? 'usb' : isSim ? 'sim' : 'idle'}`} />
          <span className="m-status-label">
            {isConnecting
              ? '…'
              : isRemote
                ? compactStatus
                  ? 'REM'
                  : 'REMOTE'
                : isLiveUsb
                  ? compactStatus
                    ? 'USB'
                    : 'USB LIVE'
                  : isSim
                    ? 'SIM'
                    : compactStatus
                      ? 'SDR'
                      : 'Connect'}
          </span>
        </button>

        {viewMode === 'radar' ? (
          <div className="m-topbar-context">
            <strong className="m-topbar-ctx-title">{aircraftCount} Aircraft</strong>
            <span className="m-topbar-ctx-sub mono">· {radarRangeNm} NM</span>
          </div>
        ) : viewMode === 'packets' ? (
          <button
            type="button"
            className={`m-topbar-subview-pill ${packetMenuOpen ? 'open' : ''}`}
            onClick={() => setPacketMenuOpen((o) => !o)}
            aria-expanded={packetMenuOpen}
            aria-haspopup="menu"
          >
            <span>
              {currentPktMeta.short}
              {currentPktCount > 0 ? ` (${currentPktCount})` : ''}
            </span>
            <span className="m-caret">{packetMenuOpen ? '▴' : '▾'}</span>
          </button>
        ) : (
          <button
            type="button"
            className="m-topbar-meta mono"
            onClick={onOpenDeviceSheet}
            title="Sample rate & region"
          >
            <span>{msps.toFixed(2)} MSPS</span>
            <span className="m-meta-sep">·</span>
            <span>{regionId === 'global' ? 'GLB' : regionId.toUpperCase()}</span>
          </button>
        )}

        <div className="m-topbar-actions">
          {viewMode === 'radar' && onToggleRadarList ? (
            <button
              type="button"
              className={`m-topbar-action-pill ${radarListOpen ? 'active' : ''}`}
              onClick={onToggleRadarList}
            >
              List {radarListOpen ? '▴' : '▾'}
            </button>
          ) : viewMode === 'packets' && onClearPackets ? (
            <button
              type="button"
              className="m-topbar-action-pill"
              onClick={onClearPackets}
              disabled={packetCounts.packets === 0 && packetCounts.bursts === 0}
            >
              Clear
            </button>
          ) : (
            <button
              type="button"
              className={`m-rec-pill ${iqRecording ? 'recording' : ''}`}
              disabled={!deviceInfo}
              onClick={onToggleIqRecord}
              aria-label={iqRecording ? 'Stop IQ recording' : 'Record IQ WAV'}
            >
              <span className="m-rec-dot" />
              <span>{iqRecording ? formatElapsed(iqRecordElapsedSec) : 'REC'}</span>
            </button>
          )}

          <button
            type="button"
            className="m-gear-btn"
            onClick={onOpenDeviceSheet}
            aria-label="Receiver settings"
            title="Receiver & RF settings"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
          </button>
        </div>
      </div>

      {/* Integrated Sub-View Dropdown Popover for Packets View */}
      {viewMode === 'packets' && packetMenuOpen && (
        <>
          <div
            className="m-popover-dismiss"
            onClick={() => setPacketMenuOpen(false)}
          />
          <div className="m-subview-dropdown" role="menu" aria-label="Packet Console views">
            {PACKET_VIEW_META.map((item) => {
              const active = packetSubView === item.id;
              const count = packetCounts[item.id];
              return (
                <button
                  key={item.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={active}
                  className={`m-subview-item ${active ? 'active' : ''}`}
                  onClick={() => {
                    onSelectPacketSubView?.(item.id);
                    setPacketMenuOpen(false);
                  }}
                >
                  <span className="m-subview-left">
                    <span className="m-subview-ico">{active ? '✓' : item.icon}</span>
                    <span>{item.label}</span>
                  </span>
                  <span className="m-subview-count mono">{count}</span>
                </button>
              );
            })}
          </div>
        </>
      )}

      {errorMessage && (
        <div className="m-topbar-error" role="alert">
          <span>{errorMessage}</span>
          {onDismissError && (
            <button type="button" className="m-error-close" onClick={onDismissError} aria-label="Dismiss error">
              ✕
            </button>
          )}
        </div>
      )}
    </header>
  );
};
