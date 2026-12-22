import React, { useEffect, useRef } from 'react';
import { ToggleSwitch } from './ToggleSwitch';
import type { LrptCompositeMode } from '../../decoders/lrpt/lrptMsuMr';
import type { LrptDecoderConfig, LrptLiveState } from '../../decoders/types';

interface LrptPanelProps {
  centerFreqHz: number;
  vfoOffsetHz: number;
  config: LrptDecoderConfig;
  state: LrptLiveState | null;
  liveCanvas: HTMLCanvasElement | null;
  liveRevision: number;
  onUpdateConfig: (partial: Partial<LrptDecoderConfig>) => void;
  onTunePreset: (freqHz: number) => void;
  onClear: () => void;
  onRunLoopback: () => void;
}

const COMPOSITE_OPTIONS: { id: LrptCompositeMode; label: string; title: string }[] = [
  { id: 'rgb122', label: 'RGB', title: 'Natural / Vegetation RGB Composite (APID 66/65/64)' },
  { id: 'ch1', label: 'Ch1', title: 'APID 64 Visible (0.5–0.7 µm)' },
  { id: 'ch2', label: 'Ch2', title: 'APID 65 Near-IR (0.7–1.1 µm)' },
  { id: 'ch3', label: 'Ch3', title: 'APID 66 SWIR (1.6–1.8 µm)' },
  { id: 'ir', label: 'IR', title: 'APID 68 Thermal IR (10.5–11.5 µm, Night)' },
];

export const LrptPanel: React.FC<LrptPanelProps> = ({
  centerFreqHz,
  vfoOffsetHz,
  config,
  state,
  liveCanvas,
  liveRevision,
  onUpdateConfig,
  onTunePreset,
  onClear,
  onRunLoopback,
}) => {
  const constCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const stripCanvasRef = useRef<HTMLCanvasElement | null>(null);

  // Draw live QPSK / OQPSK constellation scope
  useEffect(() => {
    const canvas = constCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const size = canvas.width;
    const half = size / 2;
    ctx.fillStyle = '#020617';
    ctx.fillRect(0, 0, size, size);

    // Subtle crosshair axes
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(half, 2);
    ctx.lineTo(half, size - 2);
    ctx.moveTo(2, half);
    ctx.lineTo(size - 2, half);
    ctx.stroke();

    // Target QPSK constellation quadrant markers (±0.707)
    const scale = half * 0.62;
    const t = Math.SQRT1_2 * scale;
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.28)';
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        ctx.beginPath();
        ctx.arc(half + sx * t, half - sy * t, 4, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    const pts = state?.constellation;
    if (pts && pts.length >= 2) {
      ctx.fillStyle = state.locked ? 'rgba(52, 211, 153, 0.85)' : 'rgba(56, 189, 248, 0.65)';
      const n = pts.length >>> 1;
      for (let i = 0; i < n; i++) {
        const px = half + pts[i * 2] * scale;
        const py = half - pts[i * 2 + 1] * scale;
        if (px >= 1 && px < size - 1 && py >= 1 && py < size - 1) {
          ctx.fillRect(px - 0.8, py - 0.8, 1.8, 1.8);
        }
      }
    }
  }, [state]);

  // Mirror persistent full-res Earth strip canvas into the display viewport
  useEffect(() => {
    const dst = stripCanvasRef.current;
    if (!dst || !liveCanvas || liveCanvas.height === 0) return;
    if (dst.width !== liveCanvas.width || dst.height !== liveCanvas.height) {
      dst.width = liveCanvas.width;
      dst.height = liveCanvas.height;
    }
    const ctx = dst.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(liveCanvas, 0, 0);
  }, [liveCanvas, liveRevision]);

  const handleSavePng = () => {
    if (!liveCanvas || liveCanvas.height === 0) return;
    const a = document.createElement('a');
    a.href = liveCanvas.toDataURL('image/png');
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    a.download = `meteor-m2-4-lrpt-${config.compositeMode}-${stamp}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const hasImage = liveCanvas !== null && liveCanvas.height > 0 && liveRevision > 0;
  const rowsDecoded = (state?.stripsDecoded ?? 0) * 8;

  return (
    <>
      <div className="card-header">
        <span className="device-meta">Meteor-M2-4 LRPT (137 MHz Digital)</span>
        <div className="header-actions">
          {(hasImage || (state?.caduFrames ?? 0) > 0) && (
            <button className="btn-tiny" onClick={onClear} title="Clear LRPT pass & image">
              Reset
            </button>
          )}
          <ToggleSwitch
            checked={config.enabled}
            onChange={(enabled) => onUpdateConfig({ enabled })}
            onLabel="Listening"
            offLabel="Off"
            ariaLabel="Enable Meteor LRPT decoder"
          />
        </div>
      </div>

      <button
        className="btn btn-primary"
        onClick={() => onTunePreset(137_900_000)}
        title="Tune to Meteor-M2-4 137.900 MHz at 1.024 MSPS (offset from DC) and start OQPSK 72k decoding"
      >
        {config.enabled
          ? `Tracking ${((centerFreqHz + vfoOffsetHz) / 1_000_000).toFixed(3)} MHz (${config.modMode.toUpperCase()} 72k)`
          : 'Tune 137.900 MHz & Start Meteor LRPT'}
      </button>

      {/* Constellation Scope + Live CCSDS / RS Telemetry */}
      <div className={`lrpt-telemetry-box ${state?.locked ? 'is-locked' : ''}`}>
        <canvas
          ref={constCanvasRef}
          width={84}
          height={84}
          className="lrpt-constellation"
          title="Live 72 ksps OQPSK/QPSK Constellation"
        />
        <div className="lrpt-stats-col mono">
          <div className="lrpt-stat-head">
            <span className={`lrpt-lock-pill ${state?.locked ? 'locked' : ''}`}>
              {state?.locked ? 'COSTAS LOCK' : config.enabled ? 'SEARCHING' : 'STANDBY'}
            </span>
            <span className="lrpt-snr-val">
              {state ? `${state.snrDb >= 0 ? '+' : ''}${state.snrDb.toFixed(1)} dB` : '—'}
            </span>
          </div>
          <div className="lrpt-stat-line">
            <span>Doppler</span>
            <strong>
              {state ? `${state.cfoHz >= 0 ? '+' : ''}${state.cfoHz} Hz` : '0 Hz'}
            </strong>
          </div>
          <div className="lrpt-stat-line">
            <span>CADU / RS</span>
            <strong>
              {state?.caduFrames ?? 0} · {state?.rsCorrected ?? 0}B
            </strong>
          </div>
          <div className="lrpt-stat-line">
            <span>Swath</span>
            <strong>{rowsDecoded > 0 ? `1568×${rowsDecoded}` : 'Waiting…'}</strong>
          </div>
          {state && state.activeApids.length > 0 && (
            <div className="lrpt-stat-line">
              <span>APIDs</span>
              <strong className="accent-text">{state.activeApids.join('·')}</strong>
            </div>
          )}
        </div>
      </div>

      {/* Live Scrolling Earth Swath Canvas */}
      <div className="lrpt-image-box">
        <div className="sstv-monitor-bar">
          <div className="lrpt-comp-row">
            {COMPOSITE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                className={`btn-tiny ${config.compositeMode === opt.id ? 'btn-play' : ''}`}
                onClick={() => onUpdateConfig({ compositeMode: opt.id })}
                title={opt.title}
              >
                {opt.label}
              </button>
            ))}
          </div>
          {hasImage && (
            <button
              className="btn-tiny btn-play"
              onClick={handleSavePng}
              title="Download full-resolution 1568 px wide PNG"
            >
              Save PNG
            </button>
          )}
        </div>

        <div className="lrpt-strip-stage">
          {hasImage ? (
            <canvas ref={stripCanvasRef} className="lrpt-strip-canvas" />
          ) : (
            <div className="sstv-placeholder">
              <div className="sstv-placeholder-title">Meteor-M2-4 Live Earth Swath</div>
              <div className="sstv-placeholder-sub">
                Decodes 72 ksps OQPSK → CCSDS Viterbi + RS(255,223) → 1568 px MSU-MR RGB &amp; IR
                strips — or click <strong>Test Meteor</strong> below.
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Frequency & Modulation Controls */}
      <div className="field-label-row">
        <span>Meteor-M2-4 Frequencies &amp; Mode</span>
      </div>
      <div className="preset-row">
        <button
          className="btn-chip"
          onClick={() => onTunePreset(137_900_000)}
          title="Primary Meteor-M2-4 LRPT frequency (137.900 MHz)"
        >
          137.900 MHz
        </button>
        <button
          className="btn-chip"
          onClick={() => onTunePreset(137_100_000)}
          title="Alternate Meteor-M2-4 LRPT frequency (137.100 MHz)"
        >
          137.100 MHz
        </button>
        <button
          className={`btn-chip ${config.modMode === 'oqpsk' ? 'active' : ''}`}
          onClick={() => onUpdateConfig({ modMode: 'oqpsk' })}
          title="Offset QPSK 72k (standard for Meteor-M2-4)"
        >
          OQPSK 72k
        </button>
        <button
          className={`btn-chip ${config.modMode === 'qpsk' ? 'active' : ''}`}
          onClick={() => onUpdateConfig({ modMode: 'qpsk' })}
          title="Standard QPSK 72k (legacy Meteor mode)"
        >
          QPSK 72k
        </button>
      </div>

      <div className="toggle-row">
        <span className="device-meta">CCSDS K=7 + RS(255,223) · MSU-MR</span>
        <button
          className="btn-tiny"
          onClick={onRunLoopback}
          title="Synthesize a noisy Doppler-shifted Meteor-M2-4 OQPSK 72k pass with coastline & cloud imagery"
        >
          Test Meteor
        </button>
      </div>

      <p className="monitor-empty">
        Best received outdoors with your RTL-SDR dipole set as a{' '}
        <strong>120° horizontal V-dipole (~53 cm per leg)</strong> during an overhead Meteor-M2-4
        pass (NOAA APT 137 MHz satellites were retired in 2025).
      </p>
    </>
  );
};
