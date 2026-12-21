import React from 'react';
import { REGION_PROFILES, type RegionId } from '../../data/regionProfiles';
import {
  STANDARD_SAMPLE_RATES,
  type DeviceInfo,
  type DspTelemetry,
} from '../../types/sdr';
import { useIsStandalonePwa } from './useIsMobileLayout';

interface MobileDeviceSheetProps {
  open: boolean;
  webUsbSupported: boolean;
  deviceInfo: DeviceInfo | null;
  isConnecting: boolean;
  sampleRateHz: number;
  regionId: RegionId;
  telemetry: DspTelemetry;
  gainsTenthsDb: readonly number[];
  gainTenthsDb: number;
  autoGain: boolean;
  dcRemoval: boolean;
  biasTee: boolean;
  iqRecording: boolean;
  iqRecordElapsedSec: number;
  onClose: () => void;
  onConnectWebUsb: () => void;
  onConnectSynthetic: () => void;
  onDisconnect: () => void;
  onChangeSampleRate: (rateHz: number) => void;
  onChangeRegion: (regionId: RegionId) => void;
  onChangeGain: (gainTenthsDb: number) => void;
  onToggleAutoGain: (enabled: boolean) => void;
  onToggleDcRemoval: (enabled: boolean) => void;
  onToggleBiasTee: (enabled: boolean) => void;
  onToggleIqRecord: () => void;
}

function formatShortRate(hz: number): string {
  if (hz >= 1_000_000) return `${(hz / 1_000_000).toFixed(2).replace(/\.?0+$/, '')}M`;
  return `${Math.round(hz / 1_000)}k`;
}

export const MobileDeviceSheet: React.FC<MobileDeviceSheetProps> = ({
  open,
  webUsbSupported,
  deviceInfo,
  isConnecting,
  sampleRateHz,
  regionId,
  telemetry,
  gainsTenthsDb,
  gainTenthsDb,
  autoGain,
  dcRemoval,
  biasTee,
  iqRecording,
  iqRecordElapsedSec,
  onClose,
  onConnectWebUsb,
  onConnectSynthetic,
  onDisconnect,
  onChangeSampleRate,
  onChangeRegion,
  onChangeGain,
  onToggleAutoGain,
  onToggleDcRemoval,
  onToggleBiasTee,
  onToggleIqRecord,
}) => {
  const isStandalone = useIsStandalonePwa();

  if (!open) return null;

  const isLiveUsb = deviceInfo?.source === 'webusb';
  const isSim = deviceInfo?.source === 'synthetic';
  const gainIdx = Math.max(
    0,
    gainsTenthsDb.findIndex((g) => g >= gainTenthsDb),
  );
  const effectiveGainIdx = gainIdx === -1 ? Math.max(0, gainsTenthsDb.length - 1) : gainIdx;

  return (
    <div
      className="m-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Receiver and hardware settings"
      onClick={onClose}
    >
      <div className="m-device-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="m-sheet-grabber-row">
          <span className="m-sheet-grabber" />
        </div>

        <div className="m-modal-header">
          <h2>Receiver &amp; Hardware</h2>
          <button type="button" className="m-pill-done-btn" onClick={onClose}>
            Done
          </button>
        </div>

        <div className="m-device-sheet-body">
          {/* Card 1: Connection Status */}
          <section className={`m-card ${deviceInfo ? 'connected' : ''}`}>
            <div className="m-device-title-row">
              <span className={`m-status-dot lg ${isLiveUsb ? 'usb' : isSim ? 'sim' : 'idle'}`} />
              <div>
                <div className="m-device-name">
                  {deviceInfo ? deviceInfo.name : 'No SDR Connected'}
                </div>
                <div className="m-device-sub">
                  {deviceInfo
                    ? `${isLiveUsb ? 'WebUSB RTL-SDR' : 'Virtual RF Simulator'} · ${deviceInfo.tunerName} · ${telemetry.droppedBuffers} drops`
                    : 'Connect an RTL-SDR via USB-C OTG or launch the built-in RF simulator'}
                </div>
              </div>
            </div>

            <div className="m-device-btn-row">
              {deviceInfo ? (
                <>
                  <button type="button" className="m-btn danger" onClick={onDisconnect}>
                    Disconnect
                  </button>
                  {isLiveUsb ? (
                    <button type="button" className="m-btn secondary" onClick={onConnectSynthetic}>
                      Switch to Simulator
                    </button>
                  ) : webUsbSupported ? (
                    <button
                      type="button"
                      className="m-btn primary"
                      disabled={isConnecting}
                      onClick={onConnectWebUsb}
                    >
                      {isConnecting ? 'Connecting…' : 'Connect WebUSB'}
                    </button>
                  ) : null}
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="m-btn primary"
                    disabled={!webUsbSupported || isConnecting}
                    onClick={onConnectWebUsb}
                  >
                    {isConnecting
                      ? 'Connecting…'
                      : webUsbSupported
                        ? 'Connect WebUSB SDR'
                        : 'WebUSB Unavailable'}
                  </button>
                  <button type="button" className="m-btn secondary" onClick={onConnectSynthetic}>
                    Launch Simulator
                  </button>
                </>
              )}
            </div>
          </section>

          {/* Card 2: Sample Rate & Region */}
          <section className="m-card">
            <div className="m-card-eyebrow">SAMPLE RATE (SPAN)</div>
            <div className="m-seg-grid cols-4 mono">
              {STANDARD_SAMPLE_RATES.map((rate) => (
                <button
                  key={rate}
                  type="button"
                  className={`m-seg-pill ${sampleRateHz === rate ? 'active' : ''}`}
                  onClick={() => onChangeSampleRate(rate)}
                >
                  {formatShortRate(rate)}
                </button>
              ))}
            </div>

            <div className="m-card-eyebrow" style={{ marginTop: 14 }}>
              REGION BAND PLAN
            </div>
            <div className="m-region-grid">
              {REGION_PROFILES.map((prof) => (
                <button
                  key={prof.id}
                  type="button"
                  className={`m-seg-pill ${regionId === prof.id ? 'active' : ''}`}
                  onClick={() => onChangeRegion(prof.id)}
                >
                  {prof.name}
                </button>
              ))}
            </div>
          </section>

          {/* Card 3: RF Front-End Quick Controls */}
          <section className="m-card">
            <div className="m-card-eyebrow">RF FRONT-END</div>
            <div className="m-slider-head">
              <span>RF Tuner Gain</span>
              <span className="mono m-accent-val">
                {autoGain ? 'AUTO AGC' : `${(gainTenthsDb / 10).toFixed(1)} dB`}
              </span>
            </div>
            <input
              type="range"
              className="m-chunky-slider"
              min={0}
              max={Math.max(0, gainsTenthsDb.length - 1)}
              step={1}
              disabled={autoGain}
              value={effectiveGainIdx}
              onChange={(e) => {
                const idx = Number(e.target.value);
                if (gainsTenthsDb[idx] !== undefined) {
                  onChangeGain(gainsTenthsDb[idx]);
                }
              }}
              aria-label="RF tuner gain"
            />

            <div className="m-seg-grid cols-3" style={{ marginTop: 12 }}>
              <button
                type="button"
                className={`m-seg-pill ${autoGain ? 'active' : ''}`}
                onClick={() => onToggleAutoGain(!autoGain)}
              >
                Auto AGC
              </button>
              <button
                type="button"
                className={`m-seg-pill ${dcRemoval ? 'active' : ''}`}
                onClick={() => onToggleDcRemoval(!dcRemoval)}
              >
                DC Cut {dcRemoval ? '✓' : ''}
              </button>
              <button
                type="button"
                className={`m-seg-pill ${biasTee ? 'warn' : ''}`}
                disabled={!deviceInfo?.supportsBiasTee}
                onClick={() => onToggleBiasTee(!biasTee)}
              >
                Bias-T {biasTee ? 'ON' : 'Off'}
              </button>
            </div>

            <div className="m-iq-row">
              <span>Raw IQ WAV Recorder</span>
              <button
                type="button"
                className={`m-btn sm ${iqRecording ? 'danger' : 'secondary'}`}
                disabled={!deviceInfo}
                onClick={onToggleIqRecord}
              >
                {iqRecording
                  ? `■ Stop (${Math.floor(iqRecordElapsedSec)}s)`
                  : '● Record IQ WAV'}
              </button>
            </div>
          </section>

          {/* Card 4: PWA & Platform Status */}
          <section className="m-card pwa-card">
            <div className="m-pwa-status">
              <span className={`m-status-dot ${isStandalone ? 'usb' : 'sim'}`} />
              <span>
                {isStandalone
                  ? 'Installed Standalone PWA · Offline Ready'
                  : 'Browser Tab · Install to Home Screen for full-screen PWA'}
              </span>
            </div>
            <p className="m-pwa-note">
              All DSP decoders, offline ADS-B radar maps, and UK/US postal geocoding run 100%
              locally in Web Workers.
              {!webUsbSupported &&
                ' Note: This mobile browser does not expose WebUSB — use Chrome on Android for direct RTL-SDR USB-C, or run the built-in RF & Milky Way simulators here.'}
            </p>
          </section>
        </div>
      </div>
    </div>
  );
};
