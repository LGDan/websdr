import React from 'react';
import { BAND_CATEGORY_COLORS } from '../../data/bandPlan';
import type { BandMatrixSummary } from '../../sdr/sweepEngine';

export interface SweepBandMatrixProps {
  summaries: readonly BandMatrixSummary[];
  heightPx: number;
  onZoomBand: (startHz: number, endHz: number) => void;
  onResweepBand: (startHz: number, endHz: number) => void;
}

export const SweepBandMatrix: React.FC<SweepBandMatrixProps> = ({
  summaries,
  heightPx,
  onZoomBand,
  onResweepBand,
}) => {
  if (summaries.length === 0) {
    return (
      <div className="sweep-matrix-empty" style={{ height: heightPx }}>
        Run a sweep to populate the per-band occupancy &amp; signal heatmap matrix.
      </div>
    );
  }

  return (
    <div className="sweep-matrix-scroll" style={{ height: heightPx }}>
      <div className="sweep-matrix-grid">
        {summaries.map((item) => {
          const palette = BAND_CATEGORY_COLORS[item.band.category];
          const w = 280;
          const h = 48;
          const maxScale = Math.max(25, item.maxSnrDb + 4);
          let pathD = '';
          for (let i = 0; i < item.sparkline.length; i++) {
            const v = item.sparkline[i];
            if (!Number.isFinite(v)) continue;
            const x = (i / Math.max(1, item.sparkline.length - 1)) * w;
            const y = h - 4 - Math.min(1, v / maxScale) * (h - 8);
            pathD += `${pathD ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)} `;
          }
          return (
            <div
              key={item.band.id}
              className="sweep-matrix-tile"
              style={{ borderColor: palette.stroke }}
            >
              <div className="sweep-matrix-head">
                <div className="sweep-matrix-title" style={{ color: palette.text }}>
                  <strong>{item.band.label}</strong>
                  <span className="mono">
                    {(item.band.startHz / 1e6).toFixed(1)}–{(item.band.endHz / 1e6).toFixed(1)} MHz
                  </span>
                </div>
                <span className="sweep-matrix-count mono">
                  {item.rfPeakCount} RF{item.burstyCount > 0 ? ` · ${item.burstyCount} Bst` : ''}
                </span>
              </div>

              <svg
                className="sweep-matrix-spark"
                viewBox={`0 0 ${w} ${h}`}
                preserveAspectRatio="none"
                aria-hidden="true"
              >
                <rect x="0" y="0" width={w} height={h} fill="#050a14" rx="4" />
                {pathD && (
                  <path
                    d={pathD}
                    fill="none"
                    stroke={palette.stroke}
                    strokeWidth="1.6"
                    vectorEffect="non-scaling-stroke"
                  />
                )}
              </svg>

              <div className="sweep-matrix-foot">
                <div className="sweep-matrix-stats mono">
                  <span>Occ {item.occupancyPct}%</span>
                  <span>
                    {item.topFreqHz !== null
                      ? `Top ${(item.topFreqHz / 1e6).toFixed(3)} (+${item.maxSnrDb} dB)`
                      : 'Quiet'}
                  </span>
                </div>
                <div className="sweep-matrix-actions">
                  <button
                    type="button"
                    className="btn-tiny"
                    onClick={() => onZoomBand(item.band.startHz, item.band.endHz)}
                    title={`Zoom Panorama into ${item.band.label}`}
                  >
                    Zoom
                  </button>
                  <button
                    type="button"
                    className="btn-tiny btn-primary"
                    onClick={() => onResweepBand(item.band.startHz, item.band.endHz)}
                    title={`Set sweeper range to ${item.band.label} and start scanning`}
                  >
                    Resweep
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
