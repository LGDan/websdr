import React from 'react';
import type { RegionId } from '../../data/regionProfiles';
import type { DeviceInfo, DspTelemetry } from '../../types/sdr';

interface MobileTopBarProps {
  deviceInfo: DeviceInfo | null;
  isConnecting: boolean;
  sampleRateHz: number;
  regionId: RegionId;
  telemetry: DspTelemetry;
  iqRecording: boolean;
  iqRecordElapsedSec: number;
  errorMessage: string | null;
  onOpenDeviceSheet: () => void;
  onToggleIqRecord: () => void;
  onDismissError?: () => void;
}

function formatElapsed(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

export const MobileTopBar: React.FC<MobileTopBarProps> = ({
  deviceInfo,
  isConnecting,
  sampleRateHz,
  regionId,
  telemetry,
  iqRecording,
  iqRecordElapsedSec,
  errorMessage,
  onOpenDeviceSheet,
  onToggleIqRecord,
  onDismissError,
}) => {
  const isLiveUsb = deviceInfo?.source === 'webusb';
  const isSim = deviceInfo?.source === 'synthetic';
  const msps =
    deviceInfo && telemetry.samplesPerSecond > 50_000
      ? telemetry.samplesPerSecond / 1_000_000
      : sampleRateHz / 1_000_000;

  return (
    <header className="m-topbar-wrap">
      <div className="m-topbar-pill">
        <button
          type="button"
          className={`m-status-chip ${isLiveUsb ? 'usb' : isSim ? 'sim' : 'idle'}`}
          onClick={onOpenDeviceSheet}
          aria-label="Open receiver and hardware settings"
        >
          <span className={`m-status-dot ${isLiveUsb ? 'usb' : isSim ? 'sim' : 'idle'}`} />
          <span className="m-status-label">
            {isConnecting
              ? 'Linking…'
              : isLiveUsb
                ? 'USB LIVE'
                : isSim
                  ? 'SIM'
                  : 'Connect'}
          </span>
        </button>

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

        <div className="m-topbar-actions">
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
