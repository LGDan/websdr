import React from 'react';
import {
  STANDARD_FFT_SIZES,
  type ColormapName,
  type DisplayConfig,
} from '../../types/sdr';

interface DisplayPanelProps {
  display: DisplayConfig;
  showAstroOnMobile?: boolean;
  onToggleShowAstroOnMobile?: (enabled: boolean) => void;
  onUpdateDisplay: (partial: Partial<DisplayConfig>) => void;
  onAutoRangeContrast: () => void;
  onClearWaterfall: () => void;
}

const COLORMAPS: readonly { id: ColormapName; label: string }[] = [
  { id: 'classic', label: 'Classic SDR' },
  { id: 'viridis', label: 'Viridis' },
  { id: 'magma', label: 'Magma' },
  { id: 'turbo', label: 'Turbo' },
  { id: 'grayscale', label: 'Grayscale' },
];

export const DisplayPanel: React.FC<DisplayPanelProps> = ({
  display,
  showAstroOnMobile = false,
  onToggleShowAstroOnMobile,
  onUpdateDisplay,
  onAutoRangeContrast,
  onClearWaterfall,
}) => {
  return (
    <section className="control-card">
      <div className="card-header">
        <h3>Waterfall &amp; Spectrum</h3>
        <div className="header-actions">
          <button className="btn-tiny" onClick={onAutoRangeContrast} title="Fit Min/Max dB to current signal">
            Auto Contrast
          </button>
          <button className="btn-tiny" onClick={onClearWaterfall}>
            Clear
          </button>
        </div>
      </div>

      <div className="slider-field">
        <div className="field-label-row">
          <span>Min dB (Floor)</span>
          <span className="mono">{display.minDb} dBFS</span>
        </div>
        <input
          type="range"
          min={-130}
          max={-10}
          step={1}
          value={display.minDb}
          onChange={(e) => {
            const minDb = Number(e.target.value);
            onUpdateDisplay({
              minDb,
              maxDb: Math.max(display.maxDb, minDb + 10),
            });
          }}
        />
      </div>

      <div className="slider-field">
        <div className="field-label-row">
          <span>Max dB (Ceiling)</span>
          <span className="mono">{display.maxDb} dBFS</span>
        </div>
        <input
          type="range"
          min={-100}
          max={10}
          step={1}
          value={display.maxDb}
          onChange={(e) => {
            const maxDb = Number(e.target.value);
            onUpdateDisplay({
              maxDb,
              minDb: Math.min(display.minDb, maxDb - 10),
            });
          }}
        />
      </div>

      <div className="slider-field">
        <div className="field-label-row">
          <span>Horizontal Zoom</span>
          <span className="mono">
            {display.zoom.toFixed(1)}×{' '}
            {display.zoom > 1 && (
              <button
                className="link-reset"
                onClick={() => onUpdateDisplay({ zoom: 1, panNormalized: 0 })}
              >
                (Reset)
              </button>
            )}
          </span>
        </div>
        <input
          type="range"
          min={1}
          max={32}
          step={0.5}
          value={display.zoom}
          onChange={(e) => {
            const zoom = Number(e.target.value);
            const maxPan = Math.max(0, 0.5 - 0.5 / zoom);
            onUpdateDisplay({
              zoom,
              panNormalized: Math.max(-maxPan, Math.min(maxPan, display.panNormalized)),
            });
          }}
        />
      </div>

      <div className="two-col">
        <label className="stack-field">
          <span>Colormap</span>
          <select
            value={display.colormap}
            onChange={(e) => onUpdateDisplay({ colormap: e.target.value as ColormapName })}
          >
            {COLORMAPS.map((cm) => (
              <option key={cm.id} value={cm.id}>
                {cm.label}
              </option>
            ))}
          </select>
        </label>

        <label className="stack-field">
          <span>FFT Size</span>
          <select
            value={display.fftSize}
            onChange={(e) => onUpdateDisplay({ fftSize: Number(e.target.value) })}
          >
            {STANDARD_FFT_SIZES.map((sz) => (
              <option key={sz} value={sz}>
                {sz} bins
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="slider-field">
        <div className="field-label-row">
          <span>FFT Smoothing</span>
          <span className="mono">{Math.round(display.fftSmoothing * 100)}%</span>
        </div>
        <input
          type="range"
          min={0}
          max={0.92}
          step={0.04}
          value={display.fftSmoothing}
          onChange={(e) => onUpdateDisplay({ fftSmoothing: Number(e.target.value) })}
        />
      </div>

      <div className="toggle-row" style={{ flexWrap: 'wrap', gap: '6px 10px' }}>
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={display.showPeakHold}
            onChange={(e) => onUpdateDisplay({ showPeakHold: e.target.checked })}
          />
          <span>Peak Hold</span>
        </label>

        <label
          className="checkbox-label"
          title="Show RF band allocation brackets along the top of the FFT spectrum plot"
        >
          <input
            type="checkbox"
            checked={display.showBandPlan}
            onChange={(e) => onUpdateDisplay({ showBandPlan: e.target.checked })}
          />
          <span>Band Plan</span>
        </label>

        <label
          className="checkbox-label"
          title="Show your saved frequency labels directly on the FFT spectrum and waterfall"
        >
          <input
            type="checkbox"
            checked={display.showLabels}
            onChange={(e) => onUpdateDisplay({ showLabels: e.target.checked })}
          />
          <span>Labels</span>
        </label>

        <label
          className="checkbox-label"
          title="Highlight common HDMI, USB, Ethernet, and oscillator RFI frequencies on the spectrum"
        >
          <input
            type="checkbox"
            checked={display.showRfiMarkers}
            onChange={(e) => onUpdateDisplay({ showRfiMarkers: e.target.checked })}
          />
          <span>RFI</span>
        </label>

        {onToggleShowAstroOnMobile && (
          <label
            className="checkbox-label"
            title="Show the Radio Astronomy (HI 21 cm) tab in the mobile bottom dock"
          >
            <input
              type="checkbox"
              checked={showAstroOnMobile}
              onChange={(e) => onToggleShowAstroOnMobile(e.target.checked)}
            />
            <span>Show Astro on mobile</span>
          </label>
        )}
      </div>

      <div className="toggle-row">
        <label className="inline-compact">
          <span>Waterfall Speed</span>
          <select
            value={display.waterfallSpeed}
            onChange={(e) => onUpdateDisplay({ waterfallSpeed: Number(e.target.value) })}
          >
            <option value={1}>Fast (1×)</option>
            <option value={2}>Med (1/2×)</option>
            <option value={4}>Slow (1/4×)</option>
          </select>
        </label>
      </div>
    </section>
  );
};
