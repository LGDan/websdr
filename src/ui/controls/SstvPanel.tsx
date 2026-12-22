import React, { useEffect, useRef, useState } from 'react';
import { ToggleSwitch } from './ToggleSwitch';
import type { SstvStatusSnapshot } from '../../decoders/sstv/sstvDecoder';
import { SSTV_MODE_LIST, type SstvModeId } from '../../decoders/sstv/sstvModes';
import type { SstvDecoderConfig } from '../../decoders/types';
import type { DemodulationMode } from '../../types/sdr';

export interface SstvGalleryItem {
  id: string;
  timestampMs: number;
  freqHz: number;
  modeId: SstvModeId;
  modeName: string;
  width: number;
  height: number;
  dataUrl: string;
}

interface SstvPanelProps {
  centerFreqHz: number;
  vfoOffsetHz: number;
  config: SstvDecoderConfig;
  status: SstvStatusSnapshot | null;
  liveCanvas: HTMLCanvasElement | null;
  liveRevision: number;
  gallery: readonly SstvGalleryItem[];
  onUpdateConfig: (partial: Partial<SstvDecoderConfig>) => void;
  onTunePreset: (freqHz?: number, mode?: DemodulationMode, bandwidthHz?: number) => void;
  onForceStart: (modeId: SstvModeId) => void;
  onStopCurrent: () => void;
  onClear: () => void;
  onDeleteGalleryItem: (id: string) => void;
  onRunLoopback: (kind: 'sstv_pd120' | 'sstv_martin1') => void;
}

export const SstvPanel: React.FC<SstvPanelProps> = ({
  centerFreqHz,
  vfoOffsetHz,
  config,
  status,
  liveCanvas,
  liveRevision,
  gallery,
  onUpdateConfig,
  onTunePreset,
  onForceStart,
  onStopCurrent,
  onClear,
  onDeleteGalleryItem,
  onRunLoopback,
}) => {
  const displayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [forceMode, setForceMode] = useState<SstvModeId>('pd120');
  const [selectedGalleryId, setSelectedGalleryId] = useState<string | null>(null);

  const selectedItem = selectedGalleryId
    ? gallery.find((g) => g.id === selectedGalleryId) ?? null
    : null;

  // Mirror the persistent offscreen live SSTV canvas onto the visible display canvas
  useEffect(() => {
    const dst = displayCanvasRef.current;
    if (!dst || !liveCanvas || selectedItem) return;
    if (dst.width !== liveCanvas.width || dst.height !== liveCanvas.height) {
      dst.width = liveCanvas.width;
      dst.height = liveCanvas.height;
    }
    const ctx = dst.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(liveCanvas, 0, 0);
  }, [liveCanvas, liveRevision, selectedItem]);

  // If a new live transmission begins, auto-switch from gallery preview back to live view
  useEffect(() => {
    if (status?.state === 'receiving' && selectedGalleryId !== null) {
      setSelectedGalleryId(null);
    }
  }, [status?.state, selectedGalleryId]);

  const handleSavePng = () => {
    const a = document.createElement('a');
    if (selectedItem) {
      a.href = selectedItem.dataUrl;
      const mhz = (selectedItem.freqHz / 1_000_000).toFixed(3);
      a.download = `websdr-sstv-${selectedItem.modeId}-${mhz}MHz.png`;
    } else if (liveCanvas && liveCanvas.width > 0) {
      a.href = liveCanvas.toDataURL('image/png');
      const mhz = ((centerFreqHz + vfoOffsetHz) / 1_000_000).toFixed(3);
      a.download = `websdr-sstv-${status?.modeId ?? 'live'}-${mhz}MHz.png`;
    } else {
      return;
    }
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const hasLivePixels = liveCanvas !== null && liveRevision > 0;
  const isReceiving = status?.state === 'receiving';
  const progressPct =
    status && status.totalLines > 0
      ? Math.min(100, Math.round((status.lineIndex / status.totalLines) * 100))
      : 0;

  return (
    <>
      <div className="card-header">
        <span className="device-meta">SSTV Image Decoder (VIS Auto)</span>
        <div className="header-actions">
          {(hasLivePixels || gallery.length > 0) && (
            <button className="btn-tiny" onClick={onClear} title="Clear live SSTV canvas">
              Clear
            </button>
          )}
          <ToggleSwitch
            checked={config.enabled}
            onChange={(enabled) => onUpdateConfig({ enabled })}
            onLabel="Listening"
            offLabel="Off"
            ariaLabel="Enable SSTV decoder"
          />
        </div>
      </div>

      <button
        className="btn btn-primary"
        onClick={() => onTunePreset()}
        title="Tune NFM 12.5 kHz on current VFO and start VIS auto-detection"
      >
        {config.enabled
          ? `Monitoring ${((centerFreqHz + vfoOffsetHz) / 1_000_000).toFixed(4)} MHz`
          : 'Start SSTV on Current VFO (12.5 kHz)'}
      </button>

      {/* Live SSTV Monitor Frame */}
      <div className={`sstv-monitor-box ${isReceiving ? 'is-rx' : ''}`}>
        <div className="sstv-monitor-bar">
          <span className={`sstv-state-pill ${isReceiving ? 'rx' : status?.state === 'vis' ? 'vis' : ''}`}>
            {selectedItem
              ? `SAVED · ${selectedItem.modeName}`
              : isReceiving
                ? `RX ${status.modeName} · ${status.lineIndex}/${status.totalLines}`
                : status?.state === 'vis'
                  ? 'VIS HEADER LOCK'
                  : config.enabled
                    ? 'WAITING FOR VIS'
                    : 'STANDBY'}
          </span>
          <div className="header-actions">
            {status && config.enabled && !selectedItem && (
              <span className="mono sstv-tone-readout">{status.toneHz} Hz</span>
            )}
            {selectedItem && (
              <button
                className="btn-tiny"
                onClick={() => setSelectedGalleryId(null)}
                title="Return to live SSTV feed"
              >
                Live
              </button>
            )}
            {(selectedItem || hasLivePixels) && (
              <button className="btn-tiny btn-play" onClick={handleSavePng} title="Download PNG">
                Save PNG
              </button>
            )}
          </div>
        </div>

        <div className="sstv-canvas-stage">
          {selectedItem ? (
            <img
              src={selectedItem.dataUrl}
              alt={`${selectedItem.modeName} SSTV`}
              className="sstv-canvas"
            />
          ) : hasLivePixels ? (
            <canvas ref={displayCanvasRef} className="sstv-canvas" />
          ) : (
            <div className="sstv-placeholder">
              <div className="sstv-placeholder-title">No SSTV image yet</div>
              <div className="sstv-placeholder-sub">
                Auto-detects PD120 (ISS), PD180, Martin M1/M2, Scottie S1/S2, Robot 36/72 via VIS
                header — or click <strong>Test PD120</strong> below.
              </div>
            </div>
          )}
        </div>

        {isReceiving && (
          <div className="sstv-progress-track">
            <div className="sstv-progress-fill" style={{ width: `${progressPct}%` }} />
          </div>
        )}
      </div>

      {/* Saved Gallery Strip */}
      {gallery.length > 0 && (
        <div className="sstv-gallery-box">
          <div className="field-label-row">
            <span>Decoded Gallery ({gallery.length})</span>
            <span className="device-meta">Click to inspect</span>
          </div>
          <div className="sstv-gallery-grid">
            {gallery.map((item) => {
              const isSel = selectedGalleryId === item.id;
              return (
                <div
                  key={item.id}
                  className={`sstv-thumb ${isSel ? 'active' : ''}`}
                  onClick={() => setSelectedGalleryId(isSel ? null : item.id)}
                  title={`${item.modeName} · ${(item.freqHz / 1_000_000).toFixed(3)} MHz`}
                >
                  <img src={item.dataUrl} alt={item.modeName} />
                  <span className="sstv-thumb-tag mono">{item.modeId.toUpperCase()}</span>
                  <button
                    className="sstv-thumb-del"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (selectedGalleryId === item.id) setSelectedGalleryId(null);
                      onDeleteGalleryItem(item.id);
                    }}
                    title="Remove image"
                    aria-label="Remove image"
                  >
                    ×
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Manual Force Mode (Mid-Transmission Capture) */}
      <div className="sstv-force-row">
        <select
          value={forceMode}
          onChange={(e) => setForceMode(e.target.value as SstvModeId)}
          aria-label="Manual SSTV Mode"
        >
          {SSTV_MODE_LIST.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name} ({m.width}×{m.height})
            </option>
          ))}
        </select>
        {isReceiving ? (
          <button className="btn-tiny btn-danger" onClick={onStopCurrent}>
            ■ Stop
          </button>
        ) : (
          <button
            className="btn-tiny"
            onClick={() => onForceStart(forceMode)}
            title="Start capturing immediately in this mode without waiting for a VIS header"
          >
            Force Rx
          </button>
        )}
      </div>

      {/* Sync & Slant Trim */}
      <div className="toggle-row">
        <label
          className="checkbox-label"
          title="Tracks 1200 Hz horizontal sync edges per scanline to prevent clock-drift slant"
        >
          <input
            type="checkbox"
            checked={config.autoSync}
            onChange={(e) => onUpdateConfig({ autoSync: e.target.checked })}
          />
          <span>Auto Horizontal Sync</span>
        </label>
        <span className="mono device-meta">
          Slant {config.slantMsPerLine >= 0 ? '+' : ''}
          {config.slantMsPerLine.toFixed(2)} ms
        </span>
      </div>
      <input
        type="range"
        min={-2.5}
        max={2.5}
        step={0.05}
        value={config.slantMsPerLine}
        onChange={(e) => onUpdateConfig({ slantMsPerLine: Number(e.target.value) })}
        title="Manual slant fine-trim (ms per scanline)"
      />

      <div className="field-label-row">
        <span>SSTV Quick Tune</span>
      </div>
      <div className="preset-row">
        {[
          { label: 'ISS 145.800', freqHz: 145_800_000, mode: 'NFM' as const, bw: 15_000 },
          { label: '2m 144.500', freqHz: 144_500_000, mode: 'NFM' as const, bw: 12_500 },
          { label: '70cm 433.4', freqHz: 433_400_000, mode: 'NFM' as const, bw: 12_500 },
          { label: 'HF 14.230', freqHz: 14_230_000, mode: 'USB' as const, bw: 2_800 },
        ].map((p) => (
          <button
            key={p.label}
            className="btn-chip"
            onClick={() => onTunePreset(p.freqHz, p.mode, p.bw)}
            title={`Tune ${(p.freqHz / 1_000_000).toFixed(3)} MHz ${p.mode} and enable SSTV`}
          >
            {p.label}
          </button>
        ))}
      </div>

      <div className="toggle-row">
        <span className="device-meta">Loopback Test Card</span>
        <div className="header-actions">
          <button
            className="btn-tiny"
            onClick={() => onRunLoopback('sstv_pd120')}
            title="Synthesize a 640×496 ISS PD120 test card with VIS header and decode it live"
          >
            Test PD120
          </button>
          <button
            className="btn-tiny"
            onClick={() => onRunLoopback('sstv_martin1')}
            title="Synthesize a 320×256 Martin M1 test card with VIS header and decode it live"
          >
            Test M1
          </button>
        </div>
      </div>
    </>
  );
};
