import React, { useEffect, useRef } from 'react';
import {
  TEMPEST_VIDEO_PRESETS,
  type TempestConfig,
  type TempestPresetId,
  type TempestRasterFrame,
} from '../../decoders/tempest/tempestEngine';
import { ToggleSwitch } from './ToggleSwitch';

interface TempestPanelProps {
  config: TempestConfig;
  frame: TempestRasterFrame | null;
  sampleRateHz: number;
  tunedFreqHz: number;
  onUpdateConfig: (partial: Partial<TempestConfig>) => void;
  onReset: () => void;
}

export const TempestPanel: React.FC<TempestPanelProps> = ({
  config,
  frame,
  sampleRateHz,
  tunedFreqHz,
  onUpdateConfig,
  onReset,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const offscreenRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !frame) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let off = offscreenRef.current;
    if (!off || off.width !== frame.width || off.height !== frame.height) {
      off = document.createElement('canvas');
      off.width = frame.width;
      off.height = frame.height;
      offscreenRef.current = off;
    }
    const octx = off.getContext('2d');
    if (!octx) return;

    const img = octx.createImageData(frame.width, frame.height);
    const dst = img.data;
    const src = frame.pixels;
    for (let i = 0; i < src.length; i++) {
      const v = src[i];
      const o = i << 2;
      dst[o] = v;
      dst[o + 1] = v;
      dst[o + 2] = v;
      dst[o + 3] = 255;
    }
    octx.putImageData(img, 0, 0);

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(off, 0, 0, canvas.width, canvas.height);
  }, [frame]);

  const handleSavePng = () => {
    const canvas = canvasRef.current;
    if (!canvas || !frame) return;
    const url = canvas.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = url;
    a.download = `websdr-tempest-${(tunedFreqHz / 1e6).toFixed(3)}MHz-${config.presetId}.png`;
    a.click();
  };

  return (
    <div className="tempest-panel">
      <div className="card-header">
        <span className="device-meta">TEMPEST Video EMI Raster Sync (Experimental)</span>
        <ToggleSwitch
          checked={config.enabled}
          onChange={(enabled) => onUpdateConfig({ enabled })}
          onLabel="Live"
          offLabel="Off"
          ariaLabel="Enable TEMPEST Video EMI raster sync"
        />
      </div>

      <div className="tempest-screen-wrap">
        <canvas
          ref={canvasRef}
          width={320}
          height={180}
          className="tempest-canvas"
          aria-label="TEMPEST reconstructed video EMI raster"
        />
        {!config.enabled && (
          <div className="tempest-overlay">
            <span>Turn ON to integrate live RF envelope into a video raster</span>
          </div>
        )}
      </div>

      <div className="tempest-meta-row mono">
        {frame ? (
          <>
            <span>
              {frame.width}×{frame.height} ({frame.samplesPerLine} samp/line)
            </span>
            <span>
              {(frame.effectiveHSyncHz / 1000).toFixed(2)} kHz H · {frame.effectiveVSyncHz} Hz V
            </span>
            <span>{frame.framesIntegrated} fr</span>
          </>
        ) : (
          <span>
            {(sampleRateHz / 1e6).toFixed(2)} MSPS · tuned {(tunedFreqHz / 1e6).toFixed(3)} MHz
          </span>
        )}
      </div>

      <div className="tempest-controls">
        <label className="field-row">
          <span>Display Timing</span>
          <select
            value={config.presetId}
            onChange={(e) => onUpdateConfig({ presetId: e.target.value as TempestPresetId })}
          >
            {TEMPEST_VIDEO_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </label>

        <div className="field-row">
          <span>Detector</span>
          <div className="segmented-inline">
            <button
              type="button"
              className={`btn-tiny ${config.demodMode === 'am' ? 'active' : ''}`}
              onClick={() => onUpdateConfig({ demodMode: 'am' })}
              title="AM envelope |I+jQ| — classic luminance/carrier detector"
            >
              AM Env
            </button>
            <button
              type="button"
              className={`btn-tiny ${config.demodMode === 'fm-edge' ? 'active' : ''}`}
              onClick={() => onUpdateConfig({ demodMode: 'fm-edge' })}
              title="Complex derivative |ΔIQ| — highlights HDMI TMDS horizontal transitions"
            >
              FM Edge
            </button>
          </div>
        </div>

        <label className="field-slider">
          <div className="field-label-row">
            <span>Clock Trim (Stop Slant)</span>
            <span className="mono">
              {config.ppmOffset >= 0 ? '+' : ''}
              {config.ppmOffset.toFixed(1)} ppm
            </span>
          </div>
          <input
            type="range"
            min={-250}
            max={250}
            step={0.5}
            value={config.ppmOffset}
            onChange={(e) => onUpdateConfig({ ppmOffset: Number(e.target.value) })}
          />
          <div className="tempest-nudge-row">
            <button
              type="button"
              className="btn-tiny"
              onClick={() => onUpdateConfig({ ppmOffset: +(config.ppmOffset - 2).toFixed(1) })}
            >
              −2
            </button>
            <button
              type="button"
              className="btn-tiny"
              onClick={() => onUpdateConfig({ ppmOffset: +(config.ppmOffset - 0.5).toFixed(1) })}
            >
              −0.5
            </button>
            <button
              type="button"
              className="btn-tiny"
              onClick={() => onUpdateConfig({ ppmOffset: 0 })}
            >
              0
            </button>
            <button
              type="button"
              className="btn-tiny"
              onClick={() => onUpdateConfig({ ppmOffset: +(config.ppmOffset + 0.5).toFixed(1) })}
            >
              +0.5
            </button>
            <button
              type="button"
              className="btn-tiny"
              onClick={() => onUpdateConfig({ ppmOffset: +(config.ppmOffset + 2).toFixed(1) })}
            >
              +2
            </button>
          </div>
        </label>

        <label className="field-slider">
          <div className="field-label-row">
            <span>Frame Averaging</span>
            <span className="mono">{config.integrationFrames} frames</span>
          </div>
          <input
            type="range"
            min={1}
            max={60}
            step={1}
            value={config.integrationFrames}
            onChange={(e) => onUpdateConfig({ integrationFrames: Number(e.target.value) })}
          />
        </label>

        <div className="tempest-phase-grid">
          <label className="field-slider">
            <div className="field-label-row">
              <span>H-Shift</span>
              <span className="mono">{config.hPhasePct}%</span>
            </div>
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={config.hPhasePct}
              onChange={(e) => onUpdateConfig({ hPhasePct: Number(e.target.value) })}
            />
          </label>
          <label className="field-slider">
            <div className="field-label-row">
              <span>V-Shift</span>
              <span className="mono">{config.vPhasePct}%</span>
            </div>
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={config.vPhasePct}
              onChange={(e) => onUpdateConfig({ vPhasePct: Number(e.target.value) })}
            />
          </label>
        </div>

        <div className="tempest-actions-row">
          <ToggleSwitch
            checked={config.autoLevels}
            onChange={(autoLevels) => onUpdateConfig({ autoLevels })}
            label="Auto-Contrast"
          />
          <ToggleSwitch
            checked={config.invert}
            onChange={(invert) => onUpdateConfig({ invert })}
            label="Invert"
          />
          <div className="header-actions" style={{ marginLeft: 'auto' }}>
            <button type="button" className="btn-tiny" onClick={onReset}>
              Clear
            </button>
            <button type="button" className="btn-tiny" disabled={!frame} onClick={handleSavePng}>
              PNG
            </button>
          </div>
        </div>
      </div>

      <p className="device-meta tempest-tip">
        Tip: Use <strong>2.4 MSPS</strong> for maximum horizontal resolution (~35 samples/line at
        1080p60). Tune onto a video EMI carrier (e.g. 650.031 MHz or 148.5×N MHz), nudge{' '}
        <strong>Clock Trim</strong> until diagonal bars stand vertical, then drag a bright white
        window across your screen!
      </p>
    </div>
  );
};
